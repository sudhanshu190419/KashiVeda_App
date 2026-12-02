-- =============================================================================
-- Migration: 091_push_notification_queue_and_tracking.sql
-- Description: Phase 7D — Server-Side FCM Push Notification Queue, Durable Outbox,
--              Delivery Tracking, Atomic Claim, and Scheduled Dispatch
--
-- Design invariants enforced here:
--   * TRANSACTIONAL OUTBOX & BOUNDED RECOVERY (Finding 1 & 6):
--     Every eligible notification has a durable record in public.push_notification_outbox
--     created inside the same database transaction as the in-app notification.
--     If queue insertion fails, the outbox captures the failure ('failed').
--     reconcile_push_notification_outbox() retries with bounded exponential backoff
--     and transitions terminal failures to 'dead_letter' after 5 attempts.
--   * ATOMIC PER-DEVICE DELIVERY CLAIM (Finding 1):
--     claim_device_delivery() uses an atomic INSERT ... ON CONFLICT DO UPDATE WHERE ...
--     statement. Completely eliminates race conditions on non-existent rows and
--     returns a clean locked_by_other_worker or already_sent response without
--     raising unhandled 23505 unique-constraint violations.
--   * WORKER OWNERSHIP FINALIZATION (Finding 2):
--     finalize_device_delivery() requires the worker identity and updates only when
--     status is still 'claimed' and claimed_by matches the caller. Stale workers
--     are strictly prevented from overwriting newer claims or final results.
--   * STRICT ADMIN EXCLUSION:
--     Admin alerts (type LIKE 'admin.alert:%' or event_key LIKE 'admin.alert:%')
--     and notifications targeted solely to administrators are strictly excluded.
--   * AUTOMATIC DISPATCH SCHEDULING (Finding 8):
--     Idempotently registers 'push-notification-dispatch-cron' via pg_cron (every 1 min)
--     calling public.cron_dispatch_push_notifications(). Requires valid Vault secrets
--     and will never silently use localhost or empty credentials in production.
--   * LEAST PRIVILEGE: All tables and RPCs have permissions revoked from PUBLIC,
--     anon, and authenticated. Only service_role and postgres may access.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Pre-execution verification (read-only)
-- -----------------------------------------------------------------------------
SELECT 'table public.notifications exists' AS check_name,
       to_regclass('public.notifications') IS NOT NULL AS ok
UNION ALL
SELECT 'table public.user_device_tokens exists (090 applied)',
       to_regclass('public.user_device_tokens') IS NOT NULL
UNION ALL
SELECT 'table public.user_notification_preferences exists (087 applied)',
       to_regclass('public.user_notification_preferences') IS NOT NULL
UNION ALL
SELECT 'pgmq extension installed',
       EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pgmq')
UNION ALL
SELECT 'table public.push_notification_deliveries does not exist yet (expected true)',
       to_regclass('public.push_notification_deliveries') IS NULL;

-- -----------------------------------------------------------------------------
-- 1. Ensure PGMQ Queue 'push_notifications' Exists
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pgmq.list_queues() WHERE queue_name = 'push_notifications') THEN
        PERFORM pgmq.create('push_notifications');
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Durable Push Notification Outbox (Finding 1 & 6)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.push_notification_outbox (
    notification_id UUID PRIMARY KEY REFERENCES public.notifications(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'enqueued', 'failed', 'dead_letter')),
    error_message TEXT,
    publication_attempt_count INT NOT NULL DEFAULT 0,
    last_attempt_at TIMESTAMPTZ,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    enqueued_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.push_notification_outbox IS
    'Durable outbox ensuring every eligible notification is reliably published to pgmq push_notifications queue.';

-- Trigger for maintaining updated_at on outbox
DROP TRIGGER IF EXISTS trg_push_notification_outbox_updated_at ON public.push_notification_outbox;
CREATE TRIGGER trg_push_notification_outbox_updated_at
    BEFORE UPDATE ON public.push_notification_outbox
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- Partial index for fast reconciliation of pending/failed queue publications with scheduled backoff
CREATE INDEX IF NOT EXISTS idx_push_notification_outbox_reconcile
    ON public.push_notification_outbox(next_attempt_at ASC)
    WHERE status IN ('pending', 'failed');

-- RLS & Privileges
ALTER TABLE public.push_notification_outbox ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.push_notification_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_notification_outbox TO service_role, postgres;

DROP POLICY IF EXISTS "service_role_manage_push_outbox" ON public.push_notification_outbox;
CREATE POLICY "service_role_manage_push_outbox"
    ON public.push_notification_outbox
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 3. Delivery Tracking Table with Atomic Claim Support (Finding 1 & 2)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.push_notification_deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    notification_id UUID NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
    device_token_id UUID NOT NULL REFERENCES public.user_device_tokens(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'claimed', 'sent', 'failed', 'skipped', 'suppressed')),
    attempt_count INT NOT NULL DEFAULT 0,
    claimed_at TIMESTAMPTZ,
    claim_expires_at TIMESTAMPTZ,
    claimed_by TEXT,
    fcm_message_id TEXT,
    error_message TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_push_notification_deliveries_notification_device UNIQUE (notification_id, device_token_id)
);

COMMENT ON TABLE public.push_notification_deliveries IS
    'Authoritative dispatch and delivery tracking for push notifications with atomic per-device claim leases.';

-- Trigger for maintaining updated_at on deliveries
DROP TRIGGER IF EXISTS trg_push_notification_deliveries_updated_at ON public.push_notification_deliveries;
CREATE TRIGGER trg_push_notification_deliveries_updated_at
    BEFORE UPDATE ON public.push_notification_deliveries
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- Indexes for status querying, retries, and recipient lookups
CREATE INDEX IF NOT EXISTS idx_push_deliveries_notification_id
    ON public.push_notification_deliveries(notification_id);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_recipient_id
    ON public.push_notification_deliveries(recipient_id);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_status
    ON public.push_notification_deliveries(status);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_device_token_id
    ON public.push_notification_deliveries(device_token_id);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_claim_lease
    ON public.push_notification_deliveries(claim_expires_at)
    WHERE status = 'claimed';

-- RLS & Security Grants
ALTER TABLE public.push_notification_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.push_notification_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_notification_deliveries TO service_role, postgres;

DROP POLICY IF EXISTS "service_role_manage_push_deliveries" ON public.push_notification_deliveries;
CREATE POLICY "service_role_manage_push_deliveries"
    ON public.push_notification_deliveries
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 4. Database Trigger: trg_enqueue_push_notification
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_enqueue_push_notification()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_is_admin_only BOOLEAN;
BEGIN
    -- 1. Explicitly exclude admin alerts and internal operational alerts
    IF NEW.type LIKE 'admin.alert:%' OR (NEW.event_key IS NOT NULL AND NEW.event_key LIKE 'admin.alert:%') THEN
        RETURN NEW;
    END IF;

    -- 2. Explicitly exclude notifications without a valid end-user recipient
    IF NEW.recipient_id IS NULL THEN
        RETURN NEW;
    END IF;

    -- 3. Exclude admin-only operational recipients (users who possess admin/super_admin roles and NOT customer/pandit)
    SELECT EXISTS (
        SELECT 1 FROM public.user_roles ur
        WHERE ur.user_id = NEW.recipient_id
          AND ur.role IN ('admin', 'super_admin')
    ) AND NOT EXISTS (
        SELECT 1 FROM public.user_roles ur
        WHERE ur.user_id = NEW.recipient_id
          AND ur.role IN ('customer', 'pandit')
    ) INTO v_is_admin_only;

    IF v_is_admin_only THEN
        RETURN NEW;
    END IF;

    -- 4. Record durable requirement in outbox inside primary transaction
    INSERT INTO public.push_notification_outbox (notification_id, status, publication_attempt_count, next_attempt_at)
    VALUES (NEW.id, 'pending', 1, clock_timestamp())
    ON CONFLICT (notification_id) DO NOTHING;

    -- 5. Transactionally enqueue minimal reference into pgmq push_notifications
    BEGIN
        PERFORM pgmq.send('push_notifications', jsonb_build_object('notification_id', NEW.id));
        UPDATE public.push_notification_outbox
        SET status = 'enqueued',
            enqueued_at = clock_timestamp(),
            last_attempt_at = clock_timestamp(),
            error_message = NULL
        WHERE notification_id = NEW.id;
    EXCEPTION WHEN OTHERS THEN
        -- Capture queue insertion failure in durable outbox without rolling back in-app notification
        UPDATE public.push_notification_outbox
        SET status = 'failed',
            last_attempt_at = clock_timestamp(),
            next_attempt_at = clock_timestamp() + INTERVAL '20 seconds',
            error_message = SQLERRM
        WHERE notification_id = NEW.id;
        RAISE WARNING 'trg_enqueue_push_notification: queue publication failed for %, recorded in outbox: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.trg_enqueue_push_notification() IS
    'Durable transactional trigger enqueuing customer/pandit notifications into pgmq push_notifications queue with outbox fallback.';

REVOKE ALL ON FUNCTION public.trg_enqueue_push_notification() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_enqueue_push_notification() TO service_role, postgres;

DROP TRIGGER IF EXISTS trg_enqueue_push_notification ON public.notifications;
CREATE TRIGGER trg_enqueue_push_notification
    AFTER INSERT ON public.notifications
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_enqueue_push_notification();

-- -----------------------------------------------------------------------------
-- 5. Outbox Reconciler RPC with Bounded Exponential Backoff (Finding 6)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reconcile_push_notification_outbox(
    p_batch_limit INTEGER DEFAULT 50
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    r RECORD;
    v_reconciled INTEGER := 0;
    v_attempts INTEGER;
    v_delay_sec INTEGER;
BEGIN
    FOR r IN
        SELECT notification_id, publication_attempt_count
        FROM public.push_notification_outbox
        WHERE status IN ('pending', 'failed')
          AND next_attempt_at <= clock_timestamp()
        ORDER BY next_attempt_at ASC
        LIMIT p_batch_limit
        FOR UPDATE SKIP LOCKED
    LOOP
        v_attempts := r.publication_attempt_count + 1;
        BEGIN
            PERFORM pgmq.send('push_notifications', jsonb_build_object('notification_id', r.notification_id));
            UPDATE public.push_notification_outbox
            SET status = 'enqueued',
                publication_attempt_count = v_attempts,
                enqueued_at = clock_timestamp(),
                last_attempt_at = clock_timestamp(),
                error_message = NULL
            WHERE notification_id = r.notification_id;
            v_reconciled := v_reconciled + 1;
        EXCEPTION WHEN OTHERS THEN
            IF v_attempts >= 5 THEN
                UPDATE public.push_notification_outbox
                SET status = 'dead_letter',
                    publication_attempt_count = v_attempts,
                    last_attempt_at = clock_timestamp(),
                    error_message = 'Terminal outbox failure: ' || SQLERRM
                WHERE notification_id = r.notification_id;
            ELSE
                v_delay_sec := LEAST(300, (2 ^ v_attempts) * 10);
                UPDATE public.push_notification_outbox
                SET status = 'failed',
                    publication_attempt_count = v_attempts,
                    last_attempt_at = clock_timestamp(),
                    next_attempt_at = clock_timestamp() + (v_delay_sec || ' seconds')::INTERVAL,
                    error_message = SQLERRM
                WHERE notification_id = r.notification_id;
            END IF;
        END;
    END LOOP;

    RETURN v_reconciled;
END;
$$;

COMMENT ON FUNCTION public.reconcile_push_notification_outbox(INTEGER) IS
    'Safely retries pending or failed push notification queue publications from outbox with bounded exponential backoff.';

REVOKE ALL ON FUNCTION public.reconcile_push_notification_outbox(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_push_notification_outbox(INTEGER) TO service_role, postgres;

-- -----------------------------------------------------------------------------
-- 6. Atomic Per-Device Delivery Claim RPC (Finding 1)
-- -----------------------------------------------------------------------------
-- Atomic claim using INSERT ... ON CONFLICT DO UPDATE WHERE ...
-- Prevents race conditions on non-existent rows and returns locked_by_other_worker
-- without 23505 unique-constraint violations.
CREATE OR REPLACE FUNCTION public.claim_device_delivery(
    p_notification_id UUID,
    p_device_token_id UUID,
    p_recipient_id UUID,
    p_worker_id TEXT,
    p_lease_seconds INTEGER DEFAULT 60
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_now TIMESTAMPTZ := clock_timestamp();
    v_lease_until TIMESTAMPTZ;
    v_row public.push_notification_deliveries%ROWTYPE;
    v_existing public.push_notification_deliveries%ROWTYPE;
BEGIN
    IF p_worker_id IS NULL OR length(trim(p_worker_id)) = 0 THEN
        RAISE EXCEPTION 'Worker ID is required to claim delivery';
    END IF;

    IF p_lease_seconds IS NULL OR p_lease_seconds < 5 OR p_lease_seconds > 300 THEN
        RAISE EXCEPTION 'Lease duration must be between 5 and 300 seconds (received: %)', p_lease_seconds;
    END IF;

    v_lease_until := v_now + (p_lease_seconds || ' seconds')::INTERVAL;

    -- Atomic claim attempt
    WITH claim_attempt AS (
        INSERT INTO public.push_notification_deliveries (
            notification_id,
            device_token_id,
            recipient_id,
            status,
            attempt_count,
            claimed_at,
            claim_expires_at,
            claimed_by,
            created_at,
            updated_at
        ) VALUES (
            p_notification_id,
            p_device_token_id,
            p_recipient_id,
            'claimed',
            1,
            v_now,
            v_lease_until,
            p_worker_id,
            v_now,
            v_now
        )
        ON CONFLICT (notification_id, device_token_id) DO UPDATE
        SET status = 'claimed',
            attempt_count = push_notification_deliveries.attempt_count + 1,
            claimed_at = v_now,
            claim_expires_at = v_lease_until,
            claimed_by = p_worker_id,
            updated_at = v_now
        WHERE push_notification_deliveries.status <> 'sent'
          AND push_notification_deliveries.attempt_count < 5
          AND (
              push_notification_deliveries.status <> 'claimed'
              OR push_notification_deliveries.claim_expires_at <= v_now
          )
        RETURNING *
    )
    SELECT * INTO v_row FROM claim_attempt;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'claimed', true,
            'status', 'claimed',
            'delivery_id', v_row.id,
            'attempt_count', v_row.attempt_count,
            'claim_expires_at', v_row.claim_expires_at,
            'claimed_by', v_row.claimed_by
        );
    END IF;

    -- Claim was not obtained: inspect current authoritative state
    SELECT * INTO v_existing
    FROM public.push_notification_deliveries
    WHERE notification_id = p_notification_id
      AND device_token_id = p_device_token_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'claimed', false,
            'status', 'locked_by_other_worker',
            'delivery_id', NULL
        );
    ELSIF v_existing.status = 'sent' THEN
        RETURN jsonb_build_object(
            'claimed', false,
            'status', 'already_sent',
            'delivery_id', v_existing.id,
            'attempt_count', v_existing.attempt_count,
            'fcm_message_id', v_existing.fcm_message_id
        );
    ELSIF v_existing.attempt_count >= 5 AND v_existing.status = 'failed' THEN
        RETURN jsonb_build_object(
            'claimed', false,
            'status', 'max_attempts_exceeded',
            'delivery_id', v_existing.id,
            'attempt_count', v_existing.attempt_count
        );
    ELSE
        RETURN jsonb_build_object(
            'claimed', false,
            'status', 'locked_by_other_worker',
            'delivery_id', v_existing.id,
            'claimed_by', v_existing.claimed_by,
            'claim_expires_at', v_existing.claim_expires_at
        );
    END IF;
END;
$$;

COMMENT ON FUNCTION public.claim_device_delivery(UUID, UUID, UUID, TEXT, INTEGER) IS
    'Atomically claims a push notification device delivery with lease timeout and bounded retry limit.';

REVOKE ALL ON FUNCTION public.claim_device_delivery(UUID, UUID, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_device_delivery(UUID, UUID, UUID, TEXT, INTEGER) TO service_role, postgres;

-- -----------------------------------------------------------------------------
-- 7. Protected Finalize Delivery RPC (Strict Lease & Ownership Validation)
-- -----------------------------------------------------------------------------
-- Finalizes delivery status only when caller matches current claimed_by worker
-- AND the claim lease has NOT expired (claim_expires_at > clock_timestamp()).
-- Prevents stale workers from overwriting newer claims or final results.
CREATE OR REPLACE FUNCTION public.finalize_device_delivery(
    p_delivery_id UUID,
    p_worker_id TEXT,
    p_status TEXT,
    p_fcm_message_id TEXT DEFAULT NULL,
    p_error_message TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_row public.push_notification_deliveries%ROWTYPE;
BEGIN
    IF p_delivery_id IS NULL THEN
        RAISE EXCEPTION 'Delivery ID is required to finalize delivery';
    END IF;

    IF p_worker_id IS NULL OR length(trim(p_worker_id)) = 0 THEN
        RAISE EXCEPTION 'Worker ID is required to finalize delivery';
    END IF;

    IF p_status NOT IN ('sent', 'failed', 'skipped', 'suppressed') THEN
        RAISE EXCEPTION 'Invalid final delivery status: %', p_status;
    END IF;

    -- Strict finalization: must be 'claimed', owned by p_worker_id, AND active lease!
    UPDATE public.push_notification_deliveries
    SET status = p_status,
        fcm_message_id = COALESCE(p_fcm_message_id, fcm_message_id),
        error_message = p_error_message,
        claim_expires_at = NULL,
        sent_at = CASE WHEN p_status = 'sent' THEN clock_timestamp() ELSE sent_at END,
        updated_at = clock_timestamp()
    WHERE id = p_delivery_id
      AND status = 'claimed'
      AND claimed_by = p_worker_id
      AND claim_expires_at > clock_timestamp()
    RETURNING * INTO v_row;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'finalized', true,
            'status', v_row.status,
            'delivery_id', v_row.id
        );
    END IF;

    -- Update did not modify row: check diagnostic cause
    SELECT * INTO v_row
    FROM public.push_notification_deliveries
    WHERE id = p_delivery_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('finalized', false, 'reason', 'not_found');
    ELSIF v_row.status <> 'claimed' THEN
        RETURN jsonb_build_object(
            'finalized', false,
            'reason', 'already_finalized',
            'current_status', v_row.status
        );
    ELSIF v_row.claimed_by <> p_worker_id THEN
        RETURN jsonb_build_object(
            'finalized', false,
            'reason', 'stale_worker_ownership_lost',
            'claimed_by', v_row.claimed_by,
            'current_status', v_row.status
        );
    ELSIF v_row.claim_expires_at <= clock_timestamp() THEN
        RETURN jsonb_build_object(
            'finalized', false,
            'reason', 'lease_expired',
            'claim_expires_at', v_row.claim_expires_at,
            'current_status', v_row.status
        );
    ELSE
        RETURN jsonb_build_object(
            'finalized', false,
            'reason', 'invalid_state',
            'current_status', v_row.status
        );
    END IF;
END;
$$;

COMMENT ON FUNCTION public.finalize_device_delivery(UUID, TEXT, TEXT, TEXT, TEXT) IS
    'Updates final delivery status and releases claim lease only when caller owns the claim and lease is active.';

REVOKE ALL ON FUNCTION public.finalize_device_delivery(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_device_delivery(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role, postgres;

-- -----------------------------------------------------------------------------
-- 8. Queue Operations & Token Deactivation RPCs in public Schema
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.read_push_notification_queue(
    p_vt INTEGER DEFAULT 60,
    p_limit INTEGER DEFAULT 3
)
RETURNS TABLE (
    msg_id BIGINT,
    read_ct INTEGER,
    enqueued_at TIMESTAMPTZ,
    vt TIMESTAMPTZ,
    message JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    RETURN QUERY
    SELECT q.msg_id, q.read_ct, q.enqueued_at, q.vt, q.message
    FROM pgmq.read('push_notifications', p_vt, p_limit) q;
END;
$$;

COMMENT ON FUNCTION public.read_push_notification_queue(INTEGER, INTEGER) IS
    'Reads a bounded batch of push notification messages from pgmq with a visibility timeout.';

REVOKE ALL ON FUNCTION public.read_push_notification_queue(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_push_notification_queue(INTEGER, INTEGER) TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.archive_push_notification_message(p_msg_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    RETURN pgmq.archive('push_notifications', p_msg_id);
END;
$$;

COMMENT ON FUNCTION public.archive_push_notification_message(BIGINT) IS
    'Archives a completed message from pgmq push_notifications queue into archive.';

REVOKE ALL ON FUNCTION public.archive_push_notification_message(BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.archive_push_notification_message(BIGINT) TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.delete_push_notification_message(p_msg_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    RETURN pgmq.delete('push_notifications', p_msg_id);
END;
$$;

COMMENT ON FUNCTION public.delete_push_notification_message(BIGINT) IS
    'Deletes a message from pgmq push_notifications queue.';

REVOKE ALL ON FUNCTION public.delete_push_notification_message(BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_push_notification_message(BIGINT) TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.deactivate_invalid_device_token(
    p_device_token_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    UPDATE public.user_device_tokens
    SET is_active = false,
        updated_at = clock_timestamp()
    WHERE id = p_device_token_id;

    RETURN FOUND;
END;
$$;

COMMENT ON FUNCTION public.deactivate_invalid_device_token(UUID) IS
    'Deactivates an unregistered or invalid FCM device token upon permanent provider failure.';

REVOKE ALL ON FUNCTION public.deactivate_invalid_device_token(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deactivate_invalid_device_token(UUID) TO service_role, postgres;

-- -----------------------------------------------------------------------------
-- 9. Scheduled Dispatcher & pg_cron Registration (Finding 8)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cron_dispatch_push_notifications()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_setting_row public.platform_settings%ROWTYPE;
    v_enabled BOOLEAN := false;
    v_reconciled INTEGER := 0;
    v_queue_count BIGINT := 0;
    v_supabase_url TEXT;
    v_internal_worker_secret TEXT;
    v_supabase_publishable_key TEXT;
    v_has_pg_net BOOLEAN;
BEGIN
    -- 1. Strictly fail-closed check on platform_settings.push_notification_dispatch_enabled
    SELECT * INTO v_setting_row
    FROM public.platform_settings
    WHERE key = 'push_notification_dispatch_enabled';

    -- Must exist and have non-null value_json
    IF NOT FOUND OR v_setting_row.value_json IS NULL THEN
        RAISE NOTICE 'cron_dispatch_push_notifications: push_notification_dispatch_enabled setting not found or null; fail-closed dispatch disabled.';
        RETURN 0;
    END IF;

    -- Must parse boolean cleanly without exceptions
    BEGIN
        v_enabled := (v_setting_row.value_json->>'enabled')::BOOLEAN;
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'cron_dispatch_push_notifications: push_notification_dispatch_enabled value is malformed (%); fail-closed dispatch disabled.', SQLERRM;
        RETURN 0;
    END;

    -- Must be strictly and explicitly true
    IF v_enabled IS NOT TRUE THEN
        RAISE NOTICE 'cron_dispatch_push_notifications: push_notification_dispatch_enabled is false or non-boolean; dispatch skipped.';
        RETURN 0;
    END IF;

    -- 2. Reconcile any pending or failed outbox records into pgmq (with bounded backoff)
    v_reconciled := public.reconcile_push_notification_outbox(50);

    -- 3. Check if pg_net extension is available
    SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') INTO v_has_pg_net;
    IF NOT v_has_pg_net THEN
        RAISE WARNING 'cron_dispatch_push_notifications: Required extension pg_net is not installed; cannot dispatch Edge Function.';
        RETURN v_reconciled;
    END IF;

    -- 4. Check if queue has pending messages
    BEGIN
        SELECT count(*) INTO v_queue_count FROM pgmq.q_push_notifications;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'cron_dispatch_push_notifications: Could not query pgmq.q_push_notifications: %', SQLERRM;
        RETURN v_reconciled;
    END;

    IF v_queue_count = 0 THEN
        RETURN v_reconciled;
    END IF;

    -- 5. Retrieve Vault credentials strictly without silent fallback
    BEGIN
        SELECT decrypted_secret INTO v_supabase_url
        FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1;

        SELECT decrypted_secret INTO v_internal_worker_secret
        FROM vault.decrypted_secrets WHERE name = 'internal_worker_secret' LIMIT 1;

        SELECT decrypted_secret INTO v_supabase_publishable_key
        FROM vault.decrypted_secrets WHERE name = 'supabase_publishable_key' LIMIT 1;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'cron_dispatch_push_notifications: Error accessing Supabase Vault secrets: %', SQLERRM;
        RETURN v_reconciled;
    END;

    IF v_supabase_url IS NULL OR length(trim(v_supabase_url)) = 0 OR
       v_internal_worker_secret IS NULL OR length(trim(v_internal_worker_secret)) = 0 OR
       v_supabase_publishable_key IS NULL OR length(trim(v_supabase_publishable_key)) = 0 THEN
        RAISE WARNING 'cron_dispatch_push_notifications: Required Vault secrets (supabase_url, internal_worker_secret, supabase_publishable_key) are missing or empty. Skipping HTTP dispatch.';
        RETURN v_reconciled;
    END IF;

    -- 6. Dispatch Edge Function via pg_net with bounded batch configuration
    BEGIN
        PERFORM net.http_post(
            url := rtrim(v_supabase_url, '/') || '/functions/v1/dispatch-push-notifications',
            headers := jsonb_build_object(
                'Content-Type', 'application/json',
                'apikey', v_supabase_publishable_key,
                'x-worker-secret', v_internal_worker_secret
            ),
            body := jsonb_build_object(
                'batch_size', 3,
                'visibility_timeout_seconds', 60,
                'dispatched_at', clock_timestamp()
            )
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'cron_dispatch_push_notifications: pg_net dispatch error: %', SQLERRM;
    END;

    RETURN v_reconciled;
END;
$$;

COMMENT ON FUNCTION public.cron_dispatch_push_notifications() IS
    'Scheduled cron worker: reconciles push outbox failures and triggers asynchronous push dispatch via pg_net.';

REVOKE ALL ON FUNCTION public.cron_dispatch_push_notifications() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cron_dispatch_push_notifications() TO service_role, postgres;

-- Register 1-minute recurring pg_cron schedule if pg_cron is installed
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        BEGIN
            PERFORM cron.unschedule('push-notification-dispatch-cron');
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;

        PERFORM cron.schedule(
            'push-notification-dispatch-cron',
            '* * * * *',
            'SELECT public.cron_dispatch_push_notifications();'
        );
        RAISE NOTICE 'OK pg_cron push-notification-dispatch-cron scheduled every minute';
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron registration skipped: %', SQLERRM;
END $$;

-- -----------------------------------------------------------------------------
-- 10. Post-execution verification block (read-only assertions)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_ok BOOLEAN;
BEGIN
    -- Check outbox table exists
    SELECT to_regclass('public.push_notification_outbox') IS NOT NULL INTO v_ok;
    IF NOT v_ok THEN
        RAISE EXCEPTION 'push_notification_outbox table was not created';
    END IF;

    -- Check deliveries table exists
    SELECT to_regclass('public.push_notification_deliveries') IS NOT NULL INTO v_ok;
    IF NOT v_ok THEN
        RAISE EXCEPTION 'push_notification_deliveries table was not created';
    END IF;

    -- Check trigger exists
    SELECT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_enqueue_push_notification' AND NOT tgisinternal
    ) INTO v_ok;
    IF NOT v_ok THEN
        RAISE EXCEPTION 'trg_enqueue_push_notification trigger was not created';
    END IF;

    -- Check queue exists
    SELECT EXISTS (
        SELECT 1 FROM pgmq.list_queues() WHERE queue_name = 'push_notifications'
    ) INTO v_ok;
    IF NOT v_ok THEN
        RAISE EXCEPTION 'push_notifications queue does not exist in pgmq';
    END IF;

    -- Check RLS enabled
    SELECT c.relrowsecurity INTO v_ok
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'push_notification_deliveries';
    IF NOT COALESCE(v_ok, false) THEN
        RAISE EXCEPTION 'RLS is not enabled on public.push_notification_deliveries';
    END IF;

    -- Check privileges
    IF has_table_privilege('authenticated', 'public.push_notification_deliveries', 'SELECT') OR
       has_table_privilege('anon', 'public.push_notification_deliveries', 'SELECT') OR
       has_table_privilege('authenticated', 'public.push_notification_outbox', 'SELECT') OR
       has_table_privilege('anon', 'public.push_notification_outbox', 'SELECT') THEN
        RAISE EXCEPTION 'Client roles must NOT have access to push infrastructure tables';
    END IF;

    -- Check cron schedule if extension present
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        SELECT EXISTS (
            SELECT 1 FROM cron.job WHERE jobname = 'push-notification-dispatch-cron'
        ) INTO v_ok;
        IF NOT v_ok THEN
            RAISE EXCEPTION 'push-notification-dispatch-cron schedule is missing from cron.job';
        END IF;
    END IF;

    RAISE NOTICE 'Migration 091 verified successfully: Outbox, PGMQ trigger, atomic claim tracking, and scheduler ready.';
END $$;
