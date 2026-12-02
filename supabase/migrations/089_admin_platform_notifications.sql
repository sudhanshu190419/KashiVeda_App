-- =============================================================================
-- Migration: 089_admin_platform_notifications.sql
-- Description: Phase 6 — admin operational alerts, admin inbox support, and
--              admin announcements with a bounded, retry-safe fan-out.
--
-- Design rules enforced here:
--   * NO second notification store. Admin alerts and announcement deliveries
--     are rows in public.notifications, addressed to real admin/customer/Pandit
--     user ids, so the existing recipient RLS, read-state grants and mobile
--     notification centre keep working unchanged.
--   * public.notifications gains three NULLABLE columns used only by admin
--     inbox rows: severity, category, action_path. Customer/Pandit rows keep
--     them NULL, so the mobile contract is untouched.
--   * Alert dedupe is incident state, not a notification counter: one open
--     incident per alert_key. A repeat while open bumps repeat_count and writes
--     no notification. After resolution the next occurrence is a new
--     generation, which produces exactly one new notification per recipient.
--   * Every producer is a trigger or a cron-called function that runs AFTER the
--     authoritative state change and wraps its own work in an exception guard,
--     so a notification defect can never roll back a payment, refund, cleanup
--     or application review.
--   * Idempotency keys are deterministic and stored in
--     notifications.event_key (unique index from 084):
--         admin.alert:<alert_key>:<generation>:<recipient_id>
--         admin.announcement:<announcement_id>:<recipient_id>
--   * Announcement fan-out is keyset-batched (profiles.id) by a cron job, so an
--     audience of any size cannot time out a single request. Re-running a batch
--     is safe because of the event_key.
--   * Alert routing uses the ONLY admin roles this schema defines
--     (admin, super_admin). No domain role such as "finance_admin" is invented;
--     categories can be narrowed by an optional platform_settings row.
--
-- Status: UNRELEASED. Never applied to a shared, staging or production
-- database. Apply manually through Supabase SQL Editor.
--
-- Security notes:
--   * All privileged functions are SECURITY DEFINER with SET search_path = ''
--     and fully qualified references.
--   * EXECUTE is revoked from PUBLIC/anon/authenticated everywhere except the
--     three admin-portal announcement RPCs (publish/save/archive), which are
--     granted to authenticated and check public.is_admin(auth.uid()) themselves.
--     authenticated has no INSERT/UPDATE privilege on admin_announcements, so
--     those RPCs are the only write path and every write is audited.
--   * resolve_admin_alert removes the incident's delivered inbox rows, so a
--     resolved/recovered alert does not linger in an admin inbox. The durable
--     record is public.admin_alert_incidents.
--   * public.notifications keeps RLS enabled with exactly 3 policies and no
--     INSERT policy.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Pre-execution verification (read-only)
-- -----------------------------------------------------------------------------
-- Every row must read true on a schema at migration 088. If any is false, STOP.
SELECT 'table public.notifications exists' AS check_name,
       to_regclass('public.notifications') IS NOT NULL AS ok
UNION ALL
SELECT 'column notifications.event_key exists',
       EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'notifications'
             AND column_name = 'event_key'
       )
UNION ALL
SELECT 'function create_in_app_notification exists',
       to_regprocedure('public.create_in_app_notification(uuid,text,text,text,uuid,text)') IS NOT NULL
UNION ALL
SELECT 'function normalize_horoscope_language exists (Phase 5 / 088)',
       to_regprocedure('public.normalize_horoscope_language(text)') IS NOT NULL
UNION ALL
SELECT 'function customer_horoscope_language exists (Phase 5 / 088)',
       to_regprocedure('public.customer_horoscope_language(uuid)') IS NOT NULL
UNION ALL
SELECT 'function is_admin(uuid) exists',
       to_regprocedure('public.is_admin(uuid)') IS NOT NULL
UNION ALL
SELECT 'table public.admin_audit_logs exists',
       to_regclass('public.admin_audit_logs') IS NOT NULL
UNION ALL
SELECT 'table public.platform_settings exists',
       to_regclass('public.platform_settings') IS NOT NULL
UNION ALL
SELECT 'table public.daily_rashi_insights exists',
       to_regclass('public.daily_rashi_insights') IS NOT NULL
UNION ALL
SELECT 'column daily_rashi_insights.language exists',
       EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'daily_rashi_insights'
             AND column_name = 'language'
       )
UNION ALL
SELECT 'enum astrology_content_status exists',
       EXISTS (
           SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname = 'public' AND t.typname = 'astrology_content_status'
       )
UNION ALL
SELECT 'column profiles.status exists',
       EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'profiles'
             AND column_name = 'status'
       )
UNION ALL
SELECT 'unique index on notifications.event_key exists',
       EXISTS (
           SELECT 1 FROM pg_indexes
           WHERE schemaname = 'public' AND tablename = 'notifications'
             AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%(event_key)%'
       )
UNION ALL
SELECT 'table public.user_roles exists',
       to_regclass('public.user_roles') IS NOT NULL
UNION ALL
SELECT 'table public.profiles exists',
       to_regclass('public.profiles') IS NOT NULL
UNION ALL
SELECT 'table public.pandit_applications exists',
       to_regclass('public.pandit_applications') IS NOT NULL
UNION ALL
SELECT 'table public.kundli_documents exists',
       to_regclass('public.kundli_documents') IS NOT NULL
UNION ALL
SELECT 'table public.refunds exists',
       to_regclass('public.refunds') IS NOT NULL
UNION ALL
SELECT 'table public.payment_reconciliation_queue exists',
       to_regclass('public.payment_reconciliation_queue') IS NOT NULL
UNION ALL
SELECT 'table public.payment_webhook_events exists',
       to_regclass('public.payment_webhook_events') IS NOT NULL
UNION ALL
SELECT 'table public.gateway_rate_limits exists',
       to_regclass('public.gateway_rate_limits') IS NOT NULL
UNION ALL
SELECT 'table public.live_sessions exists',
       to_regclass('public.live_sessions') IS NOT NULL
UNION ALL
SELECT 'column live_sessions.cleanup_status exists',
       EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'live_sessions'
             AND column_name = 'cleanup_status'
       )
UNION ALL
SELECT 'enum user_role has admin and super_admin',
       EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
               WHERE t.typname = 'user_role' AND e.enumlabel = 'super_admin')
UNION ALL
-- Informational only: false when 089 has already been applied. A false value
-- here means "re-run of an applied migration", not a defect.
SELECT 'first application: admin inbox columns not yet present',
       NOT EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'notifications'
             AND column_name IN ('severity', 'category', 'action_path')
       )
UNION ALL
SELECT 'first application: admin_announcements not yet present',
       to_regclass('public.admin_announcements') IS NULL
UNION ALL
SELECT 'pg_cron extension installed (cron jobs are skipped if false)',
       EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
UNION ALL
SELECT 'RLS enabled on public.notifications',
       COALESCE((
           SELECT c.relrowsecurity FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relname = 'notifications'
       ), false);

-- -----------------------------------------------------------------------------
-- 1. Admin inbox support on the existing notification table
-- -----------------------------------------------------------------------------
ALTER TABLE public.notifications
    ADD COLUMN IF NOT EXISTS severity TEXT,
    ADD COLUMN IF NOT EXISTS category TEXT,
    ADD COLUMN IF NOT EXISTS action_path TEXT;

ALTER TABLE public.notifications
    DROP CONSTRAINT IF EXISTS notifications_severity_check;
ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_severity_check
    CHECK (severity IS NULL OR severity IN ('info', 'warning', 'critical'));

ALTER TABLE public.notifications
    DROP CONSTRAINT IF EXISTS notifications_category_check;
ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_category_check
    CHECK (category IS NULL OR category IN
        ('onboarding', 'kundli', 'finance', 'system', 'content', 'announcement'));

ALTER TABLE public.notifications
    DROP CONSTRAINT IF EXISTS notifications_action_path_check;
ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_action_path_check
    CHECK (action_path IS NULL OR action_path LIKE '/%');

COMMENT ON COLUMN public.notifications.severity IS
    'Admin inbox only: info | warning | critical. NULL for customer/Pandit rows.';
COMMENT ON COLUMN public.notifications.category IS
    'Admin inbox only: onboarding | kundli | finance | system | content | announcement. NULL for customer/Pandit rows.';
COMMENT ON COLUMN public.notifications.action_path IS
    'Admin inbox only: existing admin portal route the row navigates to. NULL for customer/Pandit rows.';

-- Unread-count and filtered inbox scans stay on one recipient's admin rows.
CREATE INDEX IF NOT EXISTS idx_notifications_admin_inbox
    ON public.notifications(recipient_id, created_at DESC)
    WHERE type LIKE 'admin.%';

CREATE INDEX IF NOT EXISTS idx_notifications_admin_unread
    ON public.notifications(recipient_id, severity)
    WHERE read_at IS NULL AND type LIKE 'admin.%';

-- -----------------------------------------------------------------------------
-- 2. Incident state (dedupe / repeat suppression / recovery)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_alert_incidents (
    alert_key       TEXT PRIMARY KEY,
    type            TEXT NOT NULL,
    category        TEXT NOT NULL,
    severity        TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    generation      INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
    title           TEXT,
    action_path     TEXT,
    recipient_count INTEGER NOT NULL DEFAULT 0,
    repeat_count    INTEGER NOT NULL DEFAULT 0,
    first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at     TIMESTAMPTZ,
    notification_id UUID REFERENCES public.notifications(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_alert_incidents_open
    ON public.admin_alert_incidents(category, first_seen_at DESC)
    WHERE status = 'open';

ALTER TABLE public.admin_alert_incidents ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.admin_alert_incidents IS
    'One row per unresolved operational incident. Suppresses repeat alerts and records recovery. Written only by definer functions.';

REVOKE ALL ON TABLE public.admin_alert_incidents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_alert_incidents TO service_role;

-- -----------------------------------------------------------------------------
-- 3. Alert routing (existing roles only)
-- -----------------------------------------------------------------------------
-- The schema defines exactly two administrative roles. Rather than inventing
-- domain roles such as finance_admin, routing defaults to both and can be
-- narrowed per category through platform_settings:
--   { "categories": { "finance": ["admin", "super_admin"] } }
CREATE OR REPLACE FUNCTION public.admin_alert_roles(p_category TEXT)
RETURNS public.user_role[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_default public.user_role[] := ARRAY['admin', 'super_admin']::public.user_role[];
    v_raw     JSONB;
    v_roles   public.user_role[];
BEGIN
    SELECT ps.value_json -> 'categories' -> COALESCE(p_category, '')
      INTO v_raw
    FROM public.platform_settings ps
    WHERE ps.key = 'notification_admin_alert_routing';

    IF v_raw IS NULL OR jsonb_typeof(v_raw) <> 'array' THEN
        RETURN v_default;
    END IF;

    SELECT array_agg(DISTINCT r.role::public.user_role)
      INTO v_roles
    FROM jsonb_array_elements_text(v_raw) AS r(role)
    WHERE r.role IN ('admin', 'super_admin');

    IF v_roles IS NULL OR array_length(v_roles, 1) IS NULL THEN
        RETURN v_default;
    END IF;

    RETURN v_roles;
END;
$$;

COMMENT ON FUNCTION public.admin_alert_roles(TEXT) IS
    'Admin roles that receive a category of operational alert. Defaults to the only two admin roles in the schema.';

REVOKE ALL ON FUNCTION public.admin_alert_roles(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_alert_roles(TEXT) TO service_role, postgres;

-- -----------------------------------------------------------------------------
-- 4. Alert raise / resolve
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.raise_admin_alert(
    p_alert_key           TEXT,
    p_type                TEXT,
    p_category            TEXT,
    p_severity            TEXT,
    p_title               TEXT,
    p_body                TEXT,
    p_action_path         TEXT DEFAULT NULL,
    p_related_booking_id  UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_incident      public.admin_alert_incidents%ROWTYPE;
    v_generation    INTEGER;
    v_recipient     UUID;
    v_recipients    UUID[];
    v_notification  UUID;
    v_first         UUID;
    v_key           TEXT;
BEGIN
    IF p_alert_key IS NULL OR btrim(p_alert_key) = '' THEN
        RETURN NULL;
    END IF;
    IF p_type IS NULL OR p_title IS NULL OR p_body IS NULL THEN
        RETURN NULL;
    END IF;
    IF p_category IS NULL OR p_severity IS NULL
       OR p_severity NOT IN ('info', 'warning', 'critical') THEN
        RETURN NULL;
    END IF;

    SELECT * INTO v_incident
    FROM public.admin_alert_incidents
    WHERE alert_key = p_alert_key
    FOR UPDATE;

    IF FOUND THEN
        IF v_incident.status = 'open' THEN
            -- Same unresolved incident: remember it happened again, notify nobody.
            UPDATE public.admin_alert_incidents
            SET last_seen_at = now(),
                repeat_count = repeat_count + 1
            WHERE alert_key = p_alert_key;
            RETURN NULL;
        END IF;

        v_generation := v_incident.generation + 1;

        UPDATE public.admin_alert_incidents
        SET status = 'open',
            generation = v_generation,
            type = p_type,
            category = p_category,
            severity = p_severity,
            title = p_title,
            action_path = p_action_path,
            recipient_count = 0,
            repeat_count = 0,
            first_seen_at = now(),
            last_seen_at = now(),
            resolved_at = NULL,
            notification_id = NULL
        WHERE alert_key = p_alert_key;
    ELSE
        v_generation := 1;

        INSERT INTO public.admin_alert_incidents (
            alert_key, type, category, severity, status, generation, title, action_path
        ) VALUES (
            p_alert_key, p_type, p_category, p_severity, 'open', 1, p_title, p_action_path
        );
    END IF;

    SELECT array_agg(DISTINCT ur.user_id)
      INTO v_recipients
    FROM public.user_roles ur
    JOIN public.profiles p ON p.id = ur.user_id
    WHERE ur.role = ANY (public.admin_alert_roles(p_category))
      AND p.status = 'active';

    IF v_recipients IS NULL THEN
        RETURN NULL;
    END IF;

    v_key := 'admin.alert:' || p_alert_key || ':' || v_generation::TEXT;

    FOREACH v_recipient IN ARRAY v_recipients LOOP
        v_notification := public.create_in_app_notification(
            v_recipient,
            p_type,
            p_title,
            p_body,
            p_related_booking_id,
            v_key || ':' || v_recipient::TEXT
        );
        IF v_notification IS NOT NULL THEN
            UPDATE public.notifications
            SET severity = p_severity,
                category = p_category,
                action_path = p_action_path
            WHERE id = v_notification;

            IF v_first IS NULL THEN
                v_first := v_notification;
            END IF;
        END IF;
    END LOOP;

    UPDATE public.admin_alert_incidents
    SET notification_id = COALESCE(v_first, notification_id),
        recipient_count = COALESCE(array_length(v_recipients, 1), 0)
    WHERE alert_key = p_alert_key;

    RETURN v_first;
END;
$$;

COMMENT ON FUNCTION public.raise_admin_alert(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID) IS
    'Raises one operational incident and notifies routed admins once. Repeats while open are suppressed; a re-occurrence after resolution is a new generation.';

REVOKE ALL ON FUNCTION public.raise_admin_alert(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.raise_admin_alert(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID)
    TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.resolve_admin_alert(p_alert_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_alert_key IS NULL OR btrim(p_alert_key) = '' THEN
        RETURN FALSE;
    END IF;

    UPDATE public.admin_alert_incidents
    SET status = 'resolved',
        resolved_at = now()
    WHERE alert_key = p_alert_key
      AND status = 'open';

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated > 0 THEN
        -- The inbox is an operational queue: once the incident is resolved or
        -- recovered, the alert is no longer actionable and is removed from every
        -- admin inbox. public.admin_alert_incidents keeps the durable record
        -- (status, generation, repeat_count, first/last seen, resolved_at), and
        -- the FK on notification_id is ON DELETE SET NULL.
        -- The prefix is matched with starts_with so alert keys containing '_' or
        -- '%' (e.g. gateway bucket names) are treated literally.
        DELETE FROM public.notifications
        WHERE type LIKE 'admin.%'
          AND starts_with(event_key, 'admin.alert:' || p_alert_key || ':');
    END IF;

    RETURN v_updated > 0;
END;
$$;

COMMENT ON FUNCTION public.resolve_admin_alert(TEXT) IS
    'Closes an open operational incident, removes its delivered inbox rows and notifies nobody. The incident row is the durable history; the next occurrence re-arms the key.';

REVOKE ALL ON FUNCTION public.resolve_admin_alert(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_admin_alert(TEXT) TO service_role, postgres;

-- -----------------------------------------------------------------------------
-- 5. Producers
-- -----------------------------------------------------------------------------
-- 5.1 Pandit application submitted (onboarding)
CREATE OR REPLACE FUNCTION public.trg_admin_alert_pandit_application()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.status = 'submitted' AND OLD.status IS DISTINCT FROM NEW.status THEN
        PERFORM public.raise_admin_alert(
            'pandit.application:' || NEW.id::TEXT,
            'admin.pandit_application_submitted',
            'onboarding',
            'info',
            'New Pandit application',
            'A Pandit application was submitted and is waiting for onboarding review.',
            '/pandit-applications/' || NEW.id::TEXT
        );
    ELSIF NEW.status IN ('under_review', 'approved', 'rejected')
          AND OLD.status = 'submitted' THEN
        PERFORM public.resolve_admin_alert('pandit.application:' || NEW.id::TEXT);
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'admin alert (pandit application %): %', NEW.id, SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_alert_pandit_application ON public.pandit_applications;
CREATE TRIGGER trg_admin_alert_pandit_application
    AFTER UPDATE OF status ON public.pandit_applications
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_admin_alert_pandit_application();

-- 5.2 Kundli document uploaded and awaiting review
CREATE OR REPLACE FUNCTION public.trg_admin_alert_kundli_document()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_status public.kundli_order_status;
BEGIN
    IF COALESCE(NEW.is_current, TRUE) IS NOT TRUE THEN
        RETURN NULL;
    END IF;

    SELECT ko.status INTO v_status FROM public.kundli_orders ko WHERE ko.id = NEW.kundli_order_id;

    IF v_status = 'document_uploaded' THEN
        PERFORM public.raise_admin_alert(
            'kundli.review:' || NEW.kundli_order_id::TEXT,
            'admin.kundli_document_pending',
            'kundli',
            'info',
            'Kundli document needs review',
            'A Pandit uploaded a Kundli document that is awaiting review.',
            '/kundli/' || NEW.kundli_order_id::TEXT
        );
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'admin alert (kundli document %): %', NEW.id, SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_alert_kundli_document ON public.kundli_documents;
CREATE TRIGGER trg_admin_alert_kundli_document
    AFTER INSERT ON public.kundli_documents
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_admin_alert_kundli_document();

-- A review completing (or the order leaving the review state) closes the alert.
CREATE OR REPLACE FUNCTION public.trg_admin_alert_kundli_order_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF OLD.status = 'document_uploaded'
       AND NEW.status IN ('customer_confirmed', 'completed', 'cancelled') THEN
        PERFORM public.resolve_admin_alert('kundli.review:' || NEW.id::TEXT);
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'admin alert (kundli order %): %', NEW.id, SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_alert_kundli_order_status ON public.kundli_orders;
CREATE TRIGGER trg_admin_alert_kundli_order_status
    AFTER UPDATE OF status ON public.kundli_orders
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_admin_alert_kundli_order_status();

-- 5.3 Refund failed / requires manual intervention
CREATE OR REPLACE FUNCTION public.trg_admin_alert_refund()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.status = 'failed' AND OLD.status IS DISTINCT FROM NEW.status THEN
        PERFORM public.raise_admin_alert(
            'refund.failed:' || NEW.id::TEXT,
            'admin.refund_failed',
            'finance',
            'critical',
            'Refund failed',
            'A refund failed and needs manual intervention.',
            '/payments?tab=refunds'
        );
    ELSIF NEW.status IN ('processed', 'cancelled') AND OLD.status = 'failed' THEN
        PERFORM public.resolve_admin_alert('refund.failed:' || NEW.id::TEXT);
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'admin alert (refund %): %', NEW.id, SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_alert_refund ON public.refunds;
CREATE TRIGGER trg_admin_alert_refund
    AFTER UPDATE OF status ON public.refunds
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_admin_alert_refund();

-- 5.4 Payment reconciliation escalated to manual review
CREATE OR REPLACE FUNCTION public.trg_admin_alert_reconciliation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.status = 'manual_review' AND OLD.status IS DISTINCT FROM NEW.status THEN
        PERFORM public.raise_admin_alert(
            'reconciliation.manual_review:' || NEW.id::TEXT,
            'admin.reconciliation_manual_review',
            'finance',
            'warning',
            'Payment reconciliation needs manual review',
            'A payment reconciliation was escalated to manual review.',
            '/payments?tab=action_required'
        );
    ELSIF NEW.status IN ('reconciled', 'rejected') AND OLD.status = 'manual_review' THEN
        PERFORM public.resolve_admin_alert('reconciliation.manual_review:' || NEW.id::TEXT);
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'admin alert (reconciliation %): %', NEW.id, SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_alert_reconciliation ON public.payment_reconciliation_queue;
CREATE TRIGGER trg_admin_alert_reconciliation
    AFTER UPDATE OF status ON public.payment_reconciliation_queue
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_admin_alert_reconciliation();

-- 5.5 Webhook permanently failed (dead letter)
CREATE OR REPLACE FUNCTION public.trg_admin_alert_webhook()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.status = 'dead_letter' AND OLD.status IS DISTINCT FROM NEW.status THEN
        PERFORM public.raise_admin_alert(
            'webhook.dead_letter:' || NEW.id::TEXT,
            'admin.webhook_dead_letter',
            'system',
            'critical',
            'Payment webhook permanently failed',
            'A payment webhook exhausted its retries and was moved to the dead-letter state.',
            '/payments?tab=orders'
        );
    ELSIF NEW.status IN ('processed', 'ignored') AND OLD.status = 'dead_letter' THEN
        PERFORM public.resolve_admin_alert('webhook.dead_letter:' || NEW.id::TEXT);
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    -- Never includes the stored payload: no secrets reach the alert.
    RAISE WARNING 'admin alert (webhook %): %', NEW.id, SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_alert_webhook ON public.payment_webhook_events;
CREATE TRIGGER trg_admin_alert_webhook
    AFTER UPDATE OF status ON public.payment_webhook_events
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_admin_alert_webhook();

-- 5.6 Gateway rate-limit threshold (bucket at or below 10% of capacity)
CREATE OR REPLACE FUNCTION public.trg_admin_alert_gateway_rate_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.max_capacity <= 0 THEN
        RETURN NULL;
    END IF;

    IF NEW.available_tokens <= NEW.max_capacity * 0.10
       AND (OLD.available_tokens > OLD.max_capacity * 0.10
            OR OLD.available_tokens IS DISTINCT FROM NEW.available_tokens) THEN
        PERFORM public.raise_admin_alert(
            'gateway.rate_limit:' || NEW.bucket_name,
            'admin.gateway_rate_limit',
            'system',
            'warning',
            'Payment gateway rate limit reached',
            'The payment gateway token bucket "' || NEW.bucket_name
                || '" reached its reserve threshold.',
            '/dashboard'
        );
    ELSIF NEW.available_tokens >= NEW.max_capacity * 0.50 THEN
        PERFORM public.resolve_admin_alert('gateway.rate_limit:' || NEW.bucket_name);
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'admin alert (rate limit %): %', NEW.bucket_name, SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_alert_gateway_rate_limit ON public.gateway_rate_limits;
CREATE TRIGGER trg_admin_alert_gateway_rate_limit
    AFTER UPDATE OF available_tokens ON public.gateway_rate_limits
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_admin_alert_gateway_rate_limit();

-- 5.7 LiveKit room cleanup failed
CREATE OR REPLACE FUNCTION public.trg_admin_alert_livekit_cleanup()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.cleanup_status = 'failed'
       AND OLD.cleanup_status IS DISTINCT FROM NEW.cleanup_status THEN
        PERFORM public.raise_admin_alert(
            'livekit.cleanup:' || NEW.id::TEXT,
            'admin.livekit_cleanup_failed',
            'system',
            'warning',
            'LiveKit room cleanup failed',
            'A LiveKit room cleanup failed and needs attention.',
            '/bookings/' || NEW.booking_id::TEXT,
            NEW.booking_id
        );
    ELSIF NEW.cleanup_status IN ('completed', 'not_applicable')
          AND OLD.cleanup_status = 'failed' THEN
        PERFORM public.resolve_admin_alert('livekit.cleanup:' || NEW.id::TEXT);
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    -- cleanup_error may contain provider text; it is never copied into a notification.
    RAISE WARNING 'admin alert (livekit cleanup %): %', NEW.id, SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_alert_livekit_cleanup ON public.live_sessions;
CREATE TRIGGER trg_admin_alert_livekit_cleanup
    AFTER UPDATE OF cleanup_status ON public.live_sessions
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_admin_alert_livekit_cleanup();

-- 5.8 Daily horoscope content incomplete when expected (06:00 IST)
CREATE OR REPLACE FUNCTION public.check_horoscope_content_readiness(
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_now      TIMESTAMPTZ := COALESCE(p_now, now());
    v_date     DATE := ((COALESCE(p_now, now())) AT TIME ZONE 'Asia/Kolkata')::DATE;
    v_expected INTEGER := 12;
    v_published INTEGER;
    v_key      TEXT;
    v_stale    TEXT;
BEGIN
    SELECT count(DISTINCT d.rashi_id)
      INTO v_published
    FROM public.daily_rashi_insights d
    WHERE d.insight_date = v_date
      AND d.status = 'published'::public.astrology_content_status
      AND btrim(COALESCE(d.general_outlook, '')) <> ''
      AND public.normalize_horoscope_language(d.language) = 'en';

    v_key := 'horoscope.incomplete:' || v_date::TEXT;

    IF v_published >= v_expected THEN
        PERFORM public.resolve_admin_alert(v_key);
        -- Older incomplete days are no longer actionable. Resolve them through
        -- resolve_admin_alert so their inbox rows are removed as well.
        FOR v_stale IN
            SELECT ai.alert_key
            FROM public.admin_alert_incidents ai
            WHERE ai.status = 'open'
              AND ai.alert_key LIKE 'horoscope.incomplete:%'
              AND ai.alert_key <> v_key
        LOOP
            PERFORM public.resolve_admin_alert(v_stale);
        END LOOP;
    ELSE
        PERFORM public.raise_admin_alert(
            v_key,
            'admin.horoscope_incomplete',
            'content',
            'warning',
            'Daily horoscope content incomplete',
            'The English daily horoscope for ' || v_date::TEXT || ' has '
                || v_published::TEXT || ' of ' || v_expected::TEXT
                || ' Rashis published. Customers are not notified until the set is complete.',
            '/astrology/daily-insights'
        );
    END IF;

    RETURN jsonb_build_object(
        'date', v_date,
        'published', v_published,
        'expected', v_expected,
        'complete', v_published >= v_expected
    );
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'horoscope readiness check failed: %', SQLERRM;
    RETURN jsonb_build_object('date', v_date, 'published', v_published,
                              'expected', v_expected, 'complete', false,
                              'error', SQLERRM);
END;
$$;

COMMENT ON FUNCTION public.check_horoscope_content_readiness(TIMESTAMPTZ) IS
    'Raises or clears the content alert for the English daily horoscope set of a date. Read-only against content.';

REVOKE ALL ON FUNCTION public.check_horoscope_content_readiness(TIMESTAMPTZ)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_horoscope_content_readiness(TIMESTAMPTZ)
    TO service_role, postgres;

-- -----------------------------------------------------------------------------
-- 6. Announcements
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_announcements (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title              TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    body               TEXT NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
    audience           TEXT NOT NULL CHECK (audience IN ('all', 'customers', 'pandits')),
    status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
    created_by         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    published_at       TIMESTAMPTZ,
    archived_at        TIMESTAMPTZ,
    fanout_last_user_id UUID,
    fanout_completed_at TIMESTAMPTZ,
    recipient_count    INTEGER NOT NULL DEFAULT 0,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_announcements_status
    ON public.admin_announcements(status, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_announcements_pending_fanout
    ON public.admin_announcements(published_at)
    WHERE status = 'published' AND fanout_completed_at IS NULL;

DROP TRIGGER IF EXISTS trg_admin_announcements_updated_at ON public.admin_announcements;
CREATE TRIGGER trg_admin_announcements_updated_at
    BEFORE UPDATE ON public.admin_announcements
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.admin_announcements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admin_announcements_select_admin" ON public.admin_announcements;
CREATE POLICY "admin_announcements_select_admin"
    ON public.admin_announcements FOR SELECT
    USING (public.is_admin());

-- Writes are RPC-only by design. A direct INSERT would skip the
-- announcement.created audit entry and a direct UPDATE could flip status to
-- 'published' or edit a published title without audit, published_at stamping or
-- the bounded fan-out. Earlier drafts of this migration created admin write
-- policies; they are dropped here so the workflow cannot be bypassed.
DROP POLICY IF EXISTS "admin_announcements_insert_admin" ON public.admin_announcements;
DROP POLICY IF EXISTS "admin_announcements_update_admin" ON public.admin_announcements;

COMMENT ON TABLE public.admin_announcements IS
    'Admin-authored announcements. Draft rows never notify; publication fans out through public.notifications. Selectable by admins; all writes go through the audited SECURITY DEFINER RPCs.';

REVOKE ALL ON TABLE public.admin_announcements FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_announcements TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.admin_announcements TO service_role;

-- 6.1 Batched, retry-safe fan-out.
-- Keyset pagination on profiles.id means memory and time per call are bounded
-- by p_limit regardless of audience size; the cron job drains the remainder.
CREATE OR REPLACE FUNCTION public.process_admin_announcement_fanout(
    p_limit INTEGER DEFAULT 200
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_limit       INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 200), 1000));
    v_ann          public.admin_announcements%ROWTYPE;
    v_batch        UUID[];
    v_last         UUID;
    v_inserted     INTEGER := 0;
    v_total        INTEGER := 0;
    v_recipient_id UUID;
    v_notification UUID;
    v_title        TEXT;
BEGIN
    -- One batch per call keeps the work bounded no matter how many
    -- announcements are pending; the cron job advances the queue every minute.
    FOR v_ann IN
        SELECT * FROM public.admin_announcements
        WHERE status = 'published' AND fanout_completed_at IS NULL
        ORDER BY published_at
        LIMIT 1
        FOR UPDATE SKIP LOCKED
    LOOP
        v_last := v_ann.fanout_last_user_id;
        v_title := v_ann.title;

        LOOP
            SELECT array_agg(b.id ORDER BY b.id) INTO v_batch
            FROM (
                SELECT p.id
                FROM public.profiles p
                WHERE p.status = 'active'
                  AND (v_last IS NULL OR p.id > v_last)
                  -- Every signup receives the baseline 'customer' role (002), so
                  -- administrators hold it too. Broadcasts are for end users:
                  -- administrative accounts are excluded explicitly.
                  AND NOT EXISTS (
                      SELECT 1 FROM public.user_roles ar
                      WHERE ar.user_id = p.id
                        AND ar.role IN ('admin', 'super_admin')
                  )
                  AND (
                      (v_ann.audience = 'customers'
                          AND EXISTS (SELECT 1 FROM public.user_roles r
                                      WHERE r.user_id = p.id AND r.role = 'customer'))
                   OR (v_ann.audience = 'pandits'
                          AND EXISTS (SELECT 1 FROM public.user_roles r
                                      WHERE r.user_id = p.id AND r.role = 'pandit'))
                   OR (v_ann.audience = 'all'
                          AND EXISTS (SELECT 1 FROM public.user_roles r
                                      WHERE r.user_id = p.id
                                        AND r.role IN ('customer', 'pandit')))
                  )
                ORDER BY p.id
                LIMIT v_limit
            ) AS b;

            EXIT WHEN v_batch IS NULL OR array_length(v_batch, 1) IS NULL;

            v_inserted := 0;
            FOREACH v_recipient_id IN ARRAY v_batch LOOP
                v_notification := public.create_in_app_notification(
                    v_recipient_id,
                    'admin.announcement',
                    v_title,
                    v_ann.body,
                    NULL,
                    'admin.announcement:' || v_ann.id::TEXT || ':' || v_recipient_id::TEXT
                );

                IF v_notification IS NOT NULL THEN
                    UPDATE public.notifications
                    SET severity = 'info',
                        category = 'announcement',
                        action_path = NULL
                    WHERE id = v_notification;
                    v_inserted := v_inserted + 1;
                END IF;
            END LOOP;

            v_last := v_batch[array_length(v_batch, 1)];
            v_total := v_total + v_inserted;

            UPDATE public.admin_announcements
            SET fanout_last_user_id = v_last,
                recipient_count = recipient_count + v_inserted
            WHERE id = v_ann.id;

            -- One batch is all this call may write; the pointer above makes the
            -- next call continue exactly where this one stopped.
            EXIT;
        END LOOP;

        -- A short (or empty) batch means the audience is exhausted.
        IF v_batch IS NULL OR array_length(v_batch, 1) < v_limit THEN
            UPDATE public.admin_announcements
            SET fanout_completed_at = now()
            WHERE id = v_ann.id;
        END IF;
    END LOOP;

    RETURN v_total;
END;
$$;

COMMENT ON FUNCTION public.process_admin_announcement_fanout(INTEGER) IS
    'Delivers one bounded batch of pending announcement notifications. Idempotent per recipient through notifications.event_key.';

REVOKE ALL ON FUNCTION public.process_admin_announcement_fanout(INTEGER)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_admin_announcement_fanout(INTEGER)
    TO service_role, postgres;

-- 6.2 Publication RPC (admin-session callable, idempotent).
CREATE OR REPLACE FUNCTION public.publish_admin_announcement(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := auth.uid();
    v_ann   public.admin_announcements%ROWTYPE;
    v_count INTEGER;
BEGIN
    IF v_actor IS NULL OR NOT public.is_admin(v_actor) THEN
        RAISE EXCEPTION 'publish_admin_announcement: administrator role required'
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    SELECT * INTO v_ann
    FROM public.admin_announcements
    WHERE id = p_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'publish_admin_announcement: announcement % not found', p_id
            USING ERRCODE = 'no_data_found';
    END IF;

    IF v_ann.status = 'published' THEN
        -- Retry of a publish: no new publication instant, no duplicate rows.
        RETURN jsonb_build_object(
            'status', 'published',
            'announcement_id', v_ann.id,
            'already_published', true,
            'recipient_count', v_ann.recipient_count
        );
    END IF;

    IF v_ann.status = 'archived' THEN
        RAISE EXCEPTION 'publish_admin_announcement: archived announcements cannot be published'
            USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.admin_announcements
    SET status = 'published',
        published_at = now(),
        archived_at = NULL,
        fanout_last_user_id = NULL,
        fanout_completed_at = NULL,
        recipient_count = 0
    WHERE id = p_id;

    INSERT INTO public.admin_audit_logs (
        actor_user_id, action, entity_type, entity_id, after_json
    ) VALUES (
        v_actor,
        'announcement.published',
        'admin_announcements',
        p_id::TEXT,
        jsonb_build_object('audience', v_ann.audience, 'status', 'published')
    );

    v_count := public.process_admin_announcement_fanout(200);

    RETURN jsonb_build_object(
        'status', 'published',
        'announcement_id', p_id,
        'already_published', false,
        'delivered_first_batch', v_count
    );
END;
$$;

COMMENT ON FUNCTION public.publish_admin_announcement(UUID) IS
    'Publishes a draft announcement, writes the audit entry, and starts the batched fan-out. Calling it twice is safe.';

REVOKE ALL ON FUNCTION public.publish_admin_announcement(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_admin_announcement(UUID) TO authenticated, service_role, postgres;

-- 6.3 Draft create/update and archive RPCs.
-- Audit rows are written here, not by the browser: public.admin_audit_logs has
-- no client INSERT grant or policy, and privileged writes belong in the definer.
CREATE OR REPLACE FUNCTION public.save_admin_announcement(
    p_id       UUID,
    p_title    TEXT,
    p_body     TEXT,
    p_audience TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := auth.uid();
    v_status TEXT;
    v_id    UUID := p_id;
BEGIN
    IF v_actor IS NULL OR NOT public.is_admin(v_actor) THEN
        RAISE EXCEPTION 'save_admin_announcement: administrator role required'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_title IS NULL OR btrim(p_title) = '' OR length(btrim(p_title)) > 200 THEN
        RAISE EXCEPTION 'save_admin_announcement: title must be 1..200 characters'
            USING ERRCODE = 'check_violation';
    END IF;
    IF p_body IS NULL OR btrim(p_body) = '' OR length(btrim(p_body)) > 4000 THEN
        RAISE EXCEPTION 'save_admin_announcement: body must be 1..4000 characters'
            USING ERRCODE = 'check_violation';
    END IF;
    IF p_audience IS NULL OR p_audience NOT IN ('all', 'customers', 'pandits') THEN
        RAISE EXCEPTION 'save_admin_announcement: unsupported audience %', p_audience
            USING ERRCODE = 'check_violation';
    END IF;

    IF p_id IS NULL THEN
        INSERT INTO public.admin_announcements (title, body, audience, status, created_by)
        VALUES (btrim(p_title), btrim(p_body), p_audience, 'draft', v_actor)
        RETURNING id INTO v_id;

        INSERT INTO public.admin_audit_logs (
            actor_user_id, action, entity_type, entity_id, after_json
        ) VALUES (
            v_actor, 'announcement.created', 'admin_announcements', v_id::TEXT,
            jsonb_build_object('audience', p_audience, 'status', 'draft')
        );
        RETURN v_id;
    END IF;

    SELECT status INTO v_status
    FROM public.admin_announcements
    WHERE id = p_id
    FOR UPDATE;

    IF v_status IS NULL THEN
        RAISE EXCEPTION 'save_admin_announcement: announcement % not found', p_id
            USING ERRCODE = 'no_data_found';
    END IF;
    IF v_status <> 'draft' THEN
        RAISE EXCEPTION 'save_admin_announcement: only drafts can be edited (status=%)', v_status
            USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.admin_announcements
    SET title = btrim(p_title),
        body = btrim(p_body),
        audience = p_audience
    WHERE id = p_id;

    INSERT INTO public.admin_audit_logs (
        actor_user_id, action, entity_type, entity_id, after_json
    ) VALUES (
        v_actor, 'announcement.updated', 'admin_announcements', p_id::TEXT,
        jsonb_build_object('audience', p_audience, 'status', 'draft')
    );

    RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.save_admin_announcement(UUID, TEXT, TEXT, TEXT) IS
    'Creates or edits a draft announcement and writes its audit entry. Published announcements are immutable.';

REVOKE ALL ON FUNCTION public.save_admin_announcement(UUID, TEXT, TEXT, TEXT)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_admin_announcement(UUID, TEXT, TEXT, TEXT)
    TO authenticated, service_role, postgres;

CREATE OR REPLACE FUNCTION public.archive_admin_announcement(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor  UUID := auth.uid();
    v_status TEXT;
BEGIN
    IF v_actor IS NULL OR NOT public.is_admin(v_actor) THEN
        RAISE EXCEPTION 'archive_admin_announcement: administrator role required'
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    SELECT status INTO v_status
    FROM public.admin_announcements
    WHERE id = p_id
    FOR UPDATE;

    IF v_status IS NULL THEN
        RAISE EXCEPTION 'archive_admin_announcement: announcement % not found', p_id
            USING ERRCODE = 'no_data_found';
    END IF;

    IF v_status = 'archived' THEN
        RETURN jsonb_build_object('announcement_id', p_id, 'status', 'archived',
                                  'already_archived', true);
    END IF;

    UPDATE public.admin_announcements
    SET status = 'archived',
        archived_at = now()
    WHERE id = p_id;

    INSERT INTO public.admin_audit_logs (
        actor_user_id, action, entity_type, entity_id, after_json
    ) VALUES (
        v_actor, 'announcement.archived', 'admin_announcements', p_id::TEXT,
        jsonb_build_object('status', 'archived', 'previous_status', v_status)
    );

    RETURN jsonb_build_object('announcement_id', p_id, 'status', 'archived',
                              'already_archived', false);
END;
$$;

COMMENT ON FUNCTION public.archive_admin_announcement(UUID) IS
    'Archives an announcement (never deletes it) and writes the audit entry. Idempotent.';

REVOKE ALL ON FUNCTION public.archive_admin_announcement(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.archive_admin_announcement(UUID)
    TO authenticated, service_role, postgres;

-- -----------------------------------------------------------------------------
-- 7. Routing defaults, cron jobs, privileges
-- -----------------------------------------------------------------------------
INSERT INTO public.platform_settings (key, value_json)
VALUES (
    'notification_admin_alert_routing',
    '{"categories": {"onboarding": ["admin", "super_admin"], "kundli": ["admin", "super_admin"], "finance": ["admin", "super_admin"], "system": ["admin", "super_admin"], "content": ["admin", "super_admin"]}}'::jsonb
)
ON CONFLICT (key) DO NOTHING;

-- Horoscope readiness: 06:00 IST (00:30 UTC) daily.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'daily-horoscope-content-readiness') THEN
        PERFORM cron.unschedule('daily-horoscope-content-readiness');
    END IF;
    PERFORM cron.schedule(
        'daily-horoscope-content-readiness',
        '30 0 * * *',
        'SELECT public.check_horoscope_content_readiness();'
    );
    RAISE NOTICE 'OK   cron job daily-horoscope-content-readiness scheduled daily at 06:00 IST';
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'FAIL could not schedule daily-horoscope-content-readiness: %', SQLERRM;
END;
$$;

-- Announcement fan-out drain: every minute, bounded batch.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'admin-announcement-fanout') THEN
        PERFORM cron.unschedule('admin-announcement-fanout');
    END IF;
    PERFORM cron.schedule(
        'admin-announcement-fanout',
        '* * * * *',
        'SELECT public.process_admin_announcement_fanout(200);'
    );
    RAISE NOTICE 'OK   cron job admin-announcement-fanout scheduled every minute';
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'FAIL could not schedule admin-announcement-fanout: %', SQLERRM;
END;
$$;

-- Trigger/producer functions are internal: no client execution.
DO $$
DECLARE
    v_fn TEXT;
BEGIN
    FOREACH v_fn IN ARRAY ARRAY[
        'public.trg_admin_alert_pandit_application()',
        'public.trg_admin_alert_kundli_document()',
        'public.trg_admin_alert_kundli_order_status()',
        'public.trg_admin_alert_refund()',
        'public.trg_admin_alert_reconciliation()',
        'public.trg_admin_alert_webhook()',
        'public.trg_admin_alert_gateway_rate_limit()',
        'public.trg_admin_alert_livekit_cleanup()'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role, postgres', v_fn);
    END LOOP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. Post-execution verification
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_n INTEGER;
    v_bool BOOLEAN;
    v_fn TEXT;
    v_ok BOOLEAN;
BEGIN
    -- 8.1 inbox columns
    SELECT count(*) INTO v_n FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications'
      AND column_name IN ('severity', 'category', 'action_path');
    IF v_n = 3 THEN RAISE NOTICE 'OK   notifications has severity/category/action_path';
    ELSE RAISE WARNING 'FAIL notifications inbox column count is %', v_n; END IF;

    -- 8.2 incident table + RLS
    SELECT c.relrowsecurity INTO v_bool
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'admin_alert_incidents';
    IF COALESCE(v_bool, false) THEN RAISE NOTICE 'OK   RLS enabled on admin_alert_incidents';
    ELSE RAISE WARNING 'FAIL RLS is not enabled on admin_alert_incidents'; END IF;

    SELECT count(*) INTO v_n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admin_announcements';
    IF v_n = 1 THEN RAISE NOTICE 'OK   admin_announcements has exactly the one admin SELECT policy';
    ELSE RAISE WARNING 'FAIL admin_announcements policy count is %, expected 1', v_n; END IF;

    SELECT count(*) INTO v_n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admin_announcements' AND cmd = 'SELECT'
      AND qual LIKE '%is_admin%';
    IF v_n = 1 THEN RAISE NOTICE 'OK   admin_announcements is admin-gated';
    ELSE RAISE WARNING 'FAIL admin_announcements SELECT policy is not admin-gated'; END IF;

    SELECT count(*) INTO v_n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admin_announcements'
      AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL');
    IF v_n = 0 THEN RAISE NOTICE 'OK   admin_announcements has no client write policy';
    ELSE RAISE WARNING 'FAIL admin_announcements has % write policy(ies)', v_n; END IF;

    SELECT has_table_privilege('authenticated', 'public.admin_announcements', 'SELECT')
           AND NOT has_table_privilege('authenticated', 'public.admin_announcements', 'INSERT')
           AND NOT has_any_column_privilege('authenticated', 'public.admin_announcements', 'UPDATE')
           AND NOT has_table_privilege('authenticated', 'public.admin_announcements', 'DELETE')
      INTO v_ok;
    IF v_ok THEN RAISE NOTICE 'OK   authenticated can only read admin_announcements (writes are RPC-only)';
    ELSE RAISE WARNING 'FAIL authenticated still has direct write privileges on admin_announcements'; END IF;

    -- 8.3 triggers
    SELECT count(*) INTO v_n FROM pg_trigger
    WHERE NOT tgisinternal AND tgname IN (
        'trg_admin_alert_pandit_application',
        'trg_admin_alert_kundli_document',
        'trg_admin_alert_kundli_order_status',
        'trg_admin_alert_refund',
        'trg_admin_alert_reconciliation',
        'trg_admin_alert_webhook',
        'trg_admin_alert_gateway_rate_limit',
        'trg_admin_alert_livekit_cleanup'
    );
    IF v_n = 8 THEN RAISE NOTICE 'OK   all 8 admin alert triggers attached';
    ELSE RAISE WARNING 'FAIL admin alert trigger count is %, expected 8', v_n; END IF;

    -- 8.4 definer + empty search_path, and no client execution
    FOREACH v_fn IN ARRAY ARRAY[
        'admin_alert_roles(text)',
        'raise_admin_alert(text,text,text,text,text,text,text,uuid)',
        'resolve_admin_alert(text)',
        'process_admin_announcement_fanout(integer)',
        'check_horoscope_content_readiness(timestamptz)',
        'publish_admin_announcement(uuid)',
        'save_admin_announcement(uuid,text,text,text)',
        'archive_admin_announcement(uuid)'
    ] LOOP
        SELECT p.prosecdef AND EXISTS (
                   SELECT 1
                   FROM unnest(COALESCE(p.proconfig, ARRAY[]::TEXT[])) AS c
                   WHERE c IN ('search_path=', 'search_path=""')
               )
          INTO v_ok
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.oid = to_regprocedure('public.' || v_fn);
        IF COALESCE(v_ok, false) THEN
            RAISE NOTICE 'OK   function public.% is SECURITY DEFINER with search_path=''''', v_fn;
        ELSE
            RAISE WARNING 'FAIL public.% is not definer with an empty search_path', v_fn;
        END IF;

        SELECT NOT has_function_privilege('anon', 'public.' || v_fn, 'EXECUTE')
           AND NOT has_function_privilege('authenticated', 'public.' || v_fn, 'EXECUTE')
          INTO v_ok;
        IF v_ok THEN
            RAISE NOTICE 'OK   public.% is not executable by anon/authenticated', v_fn;
        ELSIF v_fn IN ('publish_admin_announcement(uuid)',
                       'save_admin_announcement(uuid,text,text,text)',
                       'archive_admin_announcement(uuid)') THEN
            -- Admin-portal entry points are callable by an authenticated session
            -- and enforce is_admin(auth.uid()) inside. They are the only write
            -- path: authenticated holds no INSERT/UPDATE privilege on the table.
            NULL;
        ELSE
            RAISE WARNING 'FAIL public.% is executable by anon/authenticated', v_fn;
        END IF;
    END LOOP;

    SELECT has_function_privilege('authenticated',
               'public.publish_admin_announcement(uuid)', 'EXECUTE')
       AND NOT has_function_privilege('anon',
               'public.publish_admin_announcement(uuid)', 'EXECUTE')
      INTO v_ok;
    IF v_ok THEN RAISE NOTICE 'OK   publish_admin_announcement is admin-portal callable only';
    ELSE RAISE WARNING 'FAIL publish_admin_announcement privileges are incorrect'; END IF;

    -- 8.5 cron jobs
    SELECT count(*) INTO v_n FROM cron.job
    WHERE jobname IN ('daily-horoscope-content-readiness', 'admin-announcement-fanout');
    IF v_n = 2 THEN RAISE NOTICE 'OK   both Phase 6 cron jobs exist';
    ELSE RAISE WARNING 'FAIL Phase 6 cron job count is %, expected 2', v_n; END IF;

    -- 8.6 existing notification security unchanged
    SELECT c.relrowsecurity INTO v_bool
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'notifications';
    IF COALESCE(v_bool, false) THEN RAISE NOTICE 'OK   RLS still enabled on public.notifications';
    ELSE RAISE WARNING 'FAIL RLS is not enabled on public.notifications'; END IF;

    SELECT count(*) INTO v_n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications';
    IF v_n = 3 THEN RAISE NOTICE 'OK   notifications still has 3 RLS policies';
    ELSE RAISE WARNING 'FAIL notifications policy count is %, expected 3', v_n; END IF;

    SELECT count(*) INTO v_n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications' AND cmd = 'INSERT';
    IF v_n = 0 THEN RAISE NOTICE 'OK   notifications still has no INSERT policy';
    ELSE RAISE WARNING 'FAIL notifications now has % INSERT policy(ies)', v_n; END IF;

    SELECT count(*) INTO v_n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications' AND cmd = 'UPDATE'
      AND qual LIKE '%recipient_id = auth.uid()%';
    IF v_n >= 1 THEN RAISE NOTICE 'OK   recipient read-state policy preserved';
    ELSE RAISE WARNING 'FAIL notifications recipient UPDATE policy is missing'; END IF;

    -- 8.7 announcements start empty; no backfill of any kind
    SELECT count(*) INTO v_n FROM public.admin_announcements;
    IF v_n = 0 THEN RAISE NOTICE 'OK   admin_announcements created empty (no backfill)';
    ELSE RAISE WARNING 'FAIL admin_announcements unexpectedly contains % row(s)', v_n; END IF;

    RAISE NOTICE 'INFO notification row count after migration: % (unchanged by 089)',
        (SELECT count(*) FROM public.notifications);
    RAISE NOTICE 'INFO admin alert incident row count: %',
        (SELECT count(*) FROM public.admin_alert_incidents);
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. Recovery (manual, only if Phase 6 must be removed)
-- -----------------------------------------------------------------------------
--   SELECT cron.unschedule('admin-announcement-fanout');
--   SELECT cron.unschedule('daily-horoscope-content-readiness');
--   DROP TRIGGER IF EXISTS trg_admin_alert_livekit_cleanup ON public.live_sessions;
--   DROP TRIGGER IF EXISTS trg_admin_alert_gateway_rate_limit ON public.gateway_rate_limits;
--   DROP TRIGGER IF EXISTS trg_admin_alert_webhook ON public.payment_webhook_events;
--   DROP TRIGGER IF EXISTS trg_admin_alert_reconciliation ON public.payment_reconciliation_queue;
--   DROP TRIGGER IF EXISTS trg_admin_alert_refund ON public.refunds;
--   DROP TRIGGER IF EXISTS trg_admin_alert_kundli_order_status ON public.kundli_orders;
--   DROP TRIGGER IF EXISTS trg_admin_alert_kundli_document ON public.kundli_documents;
--   DROP TRIGGER IF EXISTS trg_admin_alert_pandit_application ON public.pandit_applications;
--   DROP FUNCTION IF EXISTS public.trg_admin_alert_livekit_cleanup();
--   DROP FUNCTION IF EXISTS public.trg_admin_alert_gateway_rate_limit();
--   DROP FUNCTION IF EXISTS public.trg_admin_alert_webhook();
--   DROP FUNCTION IF EXISTS public.trg_admin_alert_reconciliation();
--   DROP FUNCTION IF EXISTS public.trg_admin_alert_refund();
--   DROP FUNCTION IF EXISTS public.trg_admin_alert_kundli_order_status();
--   DROP FUNCTION IF EXISTS public.trg_admin_alert_kundli_document();
--   DROP FUNCTION IF EXISTS public.trg_admin_alert_pandit_application();
--   DROP FUNCTION IF EXISTS public.publish_admin_announcement(UUID);
--   DROP FUNCTION IF EXISTS public.process_admin_announcement_fanout(INTEGER);
--   DROP FUNCTION IF EXISTS public.check_horoscope_content_readiness(TIMESTAMPTZ);
--   DROP FUNCTION IF EXISTS public.resolve_admin_alert(TEXT);
--   DROP FUNCTION IF EXISTS public.raise_admin_alert(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,UUID);
--   DROP FUNCTION IF EXISTS public.admin_alert_roles(TEXT);
--   DROP TABLE IF EXISTS public.admin_announcements;
--   DROP TABLE IF EXISTS public.admin_alert_incidents;
--   DELETE FROM public.platform_settings WHERE key = 'notification_admin_alert_routing';
--   ALTER TABLE public.notifications DROP COLUMN IF EXISTS action_path;
--   ALTER TABLE public.notifications DROP COLUMN IF EXISTS category;
--   ALTER TABLE public.notifications DROP COLUMN IF EXISTS severity;
--   -- Notification rows already delivered are never deleted by a rollback.
