-- =============================================================================
-- Migration: 084_notification_event_producers.sql
-- Description: Phase 1B — server-side in-app notification producers.
--
-- Every business event below writes its notification inside the SAME database
-- transaction as the authoritative state change, so rollbacks cannot leave
-- orphan notifications and successful commits always produce one.
--
-- Design rules enforced here:
--   * channel is ALWAYS written explicitly as 'in_app' (never the 'push' default)
--   * type values match the mobile notification centre vocabulary
--       (src/features/notifications/types.ts -> NOTIFICATION_NAV_MAP)
--   * recipient_id is resolved from the real booking/order relationship
--   * event_key gives idempotency across webhook retries / reconciliation replays
--     and is REQUIRED — no producer may insert without idempotency protection
--   * notification failures raise a WARNING only, so they can never reverse a
--     completed payment, booking or refund. Every notification-specific
--     operation (recipient lookup, label computation, payment/order joins and
--     the insert itself) is inside that guard.
--   * pre-payment cancellation aborts (payment timeout, checkout conflict,
--     abandoned cart) notify nobody: the booking was never a real assignment
--   * no historical rows are touched: producers only fire on new transitions
--
-- Status: UNRELEASED. This migration has never been applied to a shared
-- development, staging or production database, so it is corrected in place
-- rather than superseded by a follow-up migration.
--
-- Security notes:
--   * All four functions are SECURITY DEFINER. They execute as the migration
--     owner, which is what lets them insert into public.notifications: RLS is
--     enabled there with no INSERT policy, and `authenticated` holds no INSERT
--     grant. The definer owner bypasses RLS (no FORCE ROW LEVEL SECURITY).
--   * search_path is pinned to '' and every object reference is
--     schema-qualified, so no caller-controlled schema can shadow a name.
--   * EXECUTE is revoked from PUBLIC, anon and authenticated on all four.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Pre-execution verification (read-only)
-- -----------------------------------------------------------------------------
-- Run this before the DDL. Every row must read true on a schema that is at
-- migration 083. If any row reads false, STOP: the schema is not the one this
-- migration was validated against.
-- Nothing here writes data and nothing here can block the DDL below.
SELECT 'table public.notifications exists' AS check_name,
       to_regclass('public.notifications') IS NOT NULL AS ok
UNION ALL
SELECT 'table public.bookings exists',
       to_regclass('public.bookings') IS NOT NULL
UNION ALL
SELECT 'table public.refunds exists',
       to_regclass('public.refunds') IS NOT NULL
UNION ALL
SELECT 'table public.kundli_orders exists',
       to_regclass('public.kundli_orders') IS NOT NULL
UNION ALL
SELECT 'table public.pandit_profiles exists',
       to_regclass('public.pandit_profiles') IS NOT NULL
UNION ALL
SELECT 'enum notification_channel has in_app',
       EXISTS (
           SELECT 1 FROM pg_enum e
           JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = 'notification_channel' AND e.enumlabel = 'in_app'
       )
UNION ALL
SELECT 'enum notification_status has sent',
       EXISTS (
           SELECT 1 FROM pg_enum e
           JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = 'notification_status' AND e.enumlabel = 'sent'
       )
UNION ALL
SELECT 'enum booking_status has rescheduled',
       EXISTS (
           SELECT 1 FROM pg_enum e
           JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = 'booking_status' AND e.enumlabel = 'rescheduled'
       )
UNION ALL
SELECT 'enum refund_status has processed',
       EXISTS (
           SELECT 1 FROM pg_enum e
           JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = 'refund_status' AND e.enumlabel = 'processed'
       )
UNION ALL
SELECT 'notifications.event_key already absent (expected true)',
       NOT EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'notifications'
             AND column_name = 'event_key'
       )
UNION ALL
SELECT 'RLS enabled on public.notifications',
       COALESCE((
           SELECT c.relrowsecurity FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relname = 'notifications'
       ), false);

-- -----------------------------------------------------------------------------
-- 1. Minimal idempotency support
-- -----------------------------------------------------------------------------
-- A single nullable column is the smallest durable event identifier. PostgreSQL
-- unique indexes treat NULLs as distinct, so legacy rows without an event_key
-- remain valid and never collide.
ALTER TABLE public.notifications
    ADD COLUMN IF NOT EXISTS event_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_event_key
    ON public.notifications(event_key);

COMMENT ON COLUMN public.notifications.event_key IS
    'Idempotency key for server-side producers. Required for new rows; NULL for legacy rows.';

-- -----------------------------------------------------------------------------
-- 2. Authoritative in-app notification writer
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_in_app_notification(
    p_recipient_id UUID,
    p_type TEXT,
    p_title TEXT,
    p_body TEXT,
    p_related_booking_id UUID DEFAULT NULL,
    p_event_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id UUID;
BEGIN
    -- C3: an absent event key would silently disable idempotency, so it is
    -- rejected instead. The callers are triggers whose notification work is
    -- wrapped in an exception guard, so this error can never abort the
    -- business transaction that fired them.
    IF p_event_key IS NULL OR btrim(p_event_key) = '' THEN
        RAISE EXCEPTION 'create_in_app_notification: p_event_key is required'
            USING ERRCODE = 'null_value_not_allowed';
    END IF;

    IF p_recipient_id IS NULL OR p_type IS NULL OR p_body IS NULL THEN
        RETURN NULL;
    END IF;

    INSERT INTO public.notifications (
        recipient_id,
        channel,
        type,
        title,
        body,
        related_booking_id,
        status,
        sent_at,
        event_key
    ) VALUES (
        p_recipient_id,
        'in_app'::public.notification_channel,
        p_type,
        p_title,
        p_body,
        p_related_booking_id,
        'sent'::public.notification_status,
        now(),
        p_event_key
    )
    ON CONFLICT (event_key) DO NOTHING
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.create_in_app_notification(UUID, TEXT, TEXT, TEXT, UUID, TEXT) IS
    'Single writer for in-app notifications. Always channel=in_app; idempotent on a required event_key.';

REVOKE ALL ON FUNCTION public.create_in_app_notification(UUID, TEXT, TEXT, TEXT, UUID, TEXT)
    FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Booking lifecycle producers (confirmation, cancellation, reschedule,
--    pandit assignment)
-- -----------------------------------------------------------------------------
-- Implemented as a status-transition trigger rather than by editing each RPC:
-- the trigger runs inside the RPC's transaction, so it inherits atomicity and
-- rollback behaviour, and no existing business logic is duplicated or altered.
CREATE OR REPLACE FUNCTION public.trg_notify_booking_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_customer_user UUID;
    v_pandit_user   UUID;
    v_actor         UUID;
    v_booking_label TEXT;
BEGIN
    -- C1: the guard opens BEFORE recipient resolution. Every notification-only
    -- operation — pandit lookup, label computation, actor detection and the
    -- inserts themselves — lives inside it, so no notification defect can
    -- abort the booking/payment transaction that fired this trigger.
    BEGIN
        -- Resolve real recipients from the booking relationship.
        v_customer_user := NEW.customer_id;

        SELECT pp.user_id INTO v_pandit_user
        FROM public.pandit_profiles pp
        WHERE pp.id = NEW.pandit_id;

        v_booking_label := COALESCE(' ' || NEW.booking_number, '');

        -- The acting user is excluded from counterparty notifications. auth.uid()
        -- is NULL for service-role RPCs and Edge Function calls, in which case
        -- both parties are notified.
        BEGIN
            v_actor := auth.uid();
        EXCEPTION WHEN OTHERS THEN
            v_actor := NULL;
        END;

        -- A. Booking confirmed after verified payment.
        IF NEW.status = 'confirmed'::public.booking_status THEN
            PERFORM public.create_in_app_notification(
                v_customer_user,
                'booking.confirmed',
                'Puja Booking Confirmed',
                'Your Puja booking has been confirmed successfully.',
                NEW.id,
                'booking.confirmed:' || NEW.id::text
            );

            -- E. Pandit assignment: the selected pandit receives the assignment
            -- the first time the booking becomes a valid (paid) assignment.
            IF v_pandit_user IS NOT NULL
               AND (v_actor IS NULL OR v_actor <> v_pandit_user) THEN
                PERFORM public.create_in_app_notification(
                    v_pandit_user,
                    'booking.pandit_assigned',
                    'New Booking Assigned',
                    'A new Puja booking has been assigned to you.' || v_booking_label || '.',
                    NEW.id,
                    'booking.pandit_assigned:' || NEW.id::text
                );
            END IF;

        -- C. Booking cancelled — notify every affected party except the actor.
        ELSIF NEW.status = 'cancelled'::public.booking_status THEN
            -- C2: a booking cancelled straight out of payment_pending never
            -- completed a payment and was never a real assignment. Payment
            -- timeout, checkout conflict and abandoned-cart cleanup all land
            -- here; notifying either party would be noise (and would tell the
            -- pandit about a booking that never existed for them).
            IF OLD.status = 'payment_pending'::public.booking_status THEN
                RETURN NEW;
            END IF;

            IF v_customer_user IS NOT NULL
               AND (v_actor IS NULL OR v_actor <> v_customer_user) THEN
                PERFORM public.create_in_app_notification(
                    v_customer_user,
                    'booking.cancelled',
                    'Booking Cancelled',
                    'Your Puja booking has been cancelled.',
                    NEW.id,
                    'booking.cancelled:customer:' || NEW.id::text
                );
            END IF;

            IF v_pandit_user IS NOT NULL
               AND (v_actor IS NULL OR v_actor <> v_pandit_user) THEN
                PERFORM public.create_in_app_notification(
                    v_pandit_user,
                    'booking.cancelled',
                    'Booking Cancelled',
                    'A Puja booking assigned to you has been cancelled.',
                    NEW.id,
                    'booking.cancelled:pandit:' || NEW.id::text
                );
            END IF;

        -- D. Booking rescheduled — counterparty notification, keyed per
        -- reschedule occurrence so repeat reschedules each notify once.
        ELSIF NEW.status = 'rescheduled'::public.booking_status THEN
            IF v_customer_user IS NOT NULL
               AND (v_actor IS NULL OR v_actor <> v_customer_user) THEN
                PERFORM public.create_in_app_notification(
                    v_customer_user,
                    'booking.rescheduled',
                    'Booking Rescheduled',
                    'Your booking schedule has been updated.',
                    NEW.id,
                    'booking.rescheduled:customer:' || NEW.id::text
                        || ':' || NEW.reschedule_count::text
                );
            END IF;

            IF v_pandit_user IS NOT NULL
               AND (v_actor IS NULL OR v_actor <> v_pandit_user) THEN
                PERFORM public.create_in_app_notification(
                    v_pandit_user,
                    'booking.rescheduled',
                    'Booking Rescheduled',
                    'A booking assigned to you has been rescheduled.',
                    NEW.id,
                    'booking.rescheduled:pandit:' || NEW.id::text
                        || ':' || NEW.reschedule_count::text
                );
            END IF;
        END IF;

    EXCEPTION WHEN OTHERS THEN
        -- Notification delivery must never roll back a completed business event.
        RAISE WARNING 'in-app notification skipped for booking %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_booking_event() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_booking_event ON public.bookings;
CREATE TRIGGER trg_notify_booking_event
    AFTER UPDATE OF status ON public.bookings
    FOR EACH ROW
    WHEN (NEW.status IS DISTINCT FROM OLD.status)
    EXECUTE FUNCTION public.trg_notify_booking_event();

-- -----------------------------------------------------------------------------
-- 4. Refund processed producer
-- -----------------------------------------------------------------------------
-- Only the authoritative 'processed' transition notifies. Requesting a refund
-- or dispatching it to the gateway produces nothing.
CREATE OR REPLACE FUNCTION public.trg_notify_refund_processed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_booking_id   UUID;
    v_customer_id  UUID;
BEGIN
    -- C1: the payment/order/refund join is notification-only work and is inside
    -- the guard along with the insert.
    BEGIN
        -- refunds -> payment_transactions -> payment_orders -> bookings
        SELECT po.booking_id, b.customer_id
        INTO v_booking_id, v_customer_id
        FROM public.payment_transactions pt
        JOIN public.payment_orders po ON po.id = pt.payment_order_id
        LEFT JOIN public.bookings b ON b.id = po.booking_id
        WHERE pt.id = NEW.payment_transaction_id;

        IF v_customer_id IS NULL THEN
            RETURN NEW;
        END IF;

        PERFORM public.create_in_app_notification(
            v_customer_id,
            'payment.refund_processed',
            'Refund Processed',
            'Your refund has been successfully processed.',
            v_booking_id,
            'payment.refund_processed:' || NEW.id::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for refund %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_refund_processed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_refund_processed ON public.refunds;
CREATE TRIGGER trg_notify_refund_processed
    AFTER UPDATE OF status ON public.refunds
    FOR EACH ROW
    WHEN (NEW.status = 'processed'::public.refund_status
          AND OLD.status IS DISTINCT FROM 'processed'::public.refund_status)
    EXECUTE FUNCTION public.trg_notify_refund_processed();

-- -----------------------------------------------------------------------------
-- 5. Kundli order status producer
-- -----------------------------------------------------------------------------
-- Pre-payment bookkeeping transitions are intentionally silent.
CREATE OR REPLACE FUNCTION public.trg_notify_kundli_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID;
    v_body  TEXT;
BEGIN
    -- C1: status->copy mapping, actor detection and the insert all sit inside
    -- the notification guard.
    BEGIN
        v_body := CASE NEW.status
            WHEN 'paid'::public.kundli_order_status
                THEN 'Your Kundli order payment has been received.'
            WHEN 'in_progress'::public.kundli_order_status
                THEN 'Your Kundli order is now being prepared.'
            WHEN 'document_uploaded'::public.kundli_order_status
                THEN 'Your Kundli is ready for review.'
            WHEN 'customer_confirmed'::public.kundli_order_status
                THEN 'Your Kundli order confirmation has been recorded.'
            WHEN 'completed'::public.kundli_order_status
                THEN 'Your Kundli order has been completed.'
            WHEN 'cancelled'::public.kundli_order_status
                THEN 'Your Kundli order has been cancelled.'
            WHEN 'disputed'::public.kundli_order_status
                THEN 'Your Kundli order has been flagged as disputed.'
            ELSE NULL
        END;

        IF v_body IS NULL OR NEW.customer_id IS NULL THEN
            RETURN NEW;
        END IF;

        BEGIN
            v_actor := auth.uid();
        EXCEPTION WHEN OTHERS THEN
            v_actor := NULL;
        END;

        IF v_actor IS NULL OR v_actor <> NEW.customer_id THEN
            PERFORM public.create_in_app_notification(
                NEW.customer_id,
                'kundli.order_status',
                'Kundli Order Updated',
                v_body,
                NULL, -- related_booking_id references bookings, not kundli orders
                'kundli.order_status:' || NEW.id::text || ':' || NEW.status::text
            );
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for kundli order %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_kundli_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_kundli_status ON public.kundli_orders;
CREATE TRIGGER trg_notify_kundli_status
    AFTER UPDATE OF status ON public.kundli_orders
    FOR EACH ROW
    WHEN (NEW.status IS DISTINCT FROM OLD.status)
    EXECUTE FUNCTION public.trg_notify_kundli_status();

-- -----------------------------------------------------------------------------
-- 6. Post-execution verification (read-only, cannot fail the migration)
-- -----------------------------------------------------------------------------
-- Runs as part of the same script. It only emits NOTICE/WARNING; it never
-- raises, so it can never undo a half-committed migration. Expected output:
-- six "OK" notices and no warnings.
DO $verify$
DECLARE
    v_ok    BOOLEAN;
    v_n     INTEGER;
    v_names TEXT[] := ARRAY[
        'create_in_app_notification',
        'trg_notify_booking_event',
        'trg_notify_refund_processed',
        'trg_notify_kundli_status'
    ];
    v_fn    TEXT;
    v_msg   TEXT;
BEGIN
    -- 1. Idempotency column and unique index.
    SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'notifications'
          AND column_name = 'event_key'
    ) INTO v_ok;
    v_msg := 'notifications.event_key exists';
    IF v_ok THEN RAISE NOTICE 'OK   %', v_msg;
    ELSE RAISE WARNING 'FAIL %', v_msg; END IF;

    SELECT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'notifications'
          AND indexname = 'uq_notifications_event_key'
    ) INTO v_ok;
    v_msg := 'unique index uq_notifications_event_key exists';
    IF v_ok THEN RAISE NOTICE 'OK   %', v_msg;
    ELSE RAISE WARNING 'FAIL %', v_msg; END IF;

    -- 2. All four functions exist, are SECURITY DEFINER, pin search_path and
    --    are not executable by PUBLIC, anon or authenticated.
    FOREACH v_fn IN ARRAY v_names LOOP
        SELECT count(*) INTO v_n
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = v_fn
          AND p.prosecdef
          AND 'search_path=""' = ANY (COALESCE(p.proconfig, ARRAY[]::TEXT[]));

        v_msg := format('function public.%s is SECURITY DEFINER with search_path=''''', v_fn);
        IF v_n = 1 THEN RAISE NOTICE 'OK   %', v_msg;
        ELSE RAISE WARNING 'FAIL % (matches=%)', v_msg, v_n; END IF;

        SELECT count(*) INTO v_n
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = v_fn
          AND (
              has_function_privilege('anon', p.oid, 'EXECUTE')
              OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
          );

        v_msg := format('public.%s is not executable by anon/authenticated', v_fn);
        IF v_n = 0 THEN RAISE NOTICE 'OK   %', v_msg;
        ELSE RAISE WARNING 'FAIL % (granted=%)', v_msg, v_n; END IF;
    END LOOP;

    -- 3. All three triggers are attached.
    SELECT count(*) INTO v_n
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND NOT t.tgisinternal
      AND t.tgname IN (
          'trg_notify_booking_event',
          'trg_notify_refund_processed',
          'trg_notify_kundli_status'
      );
    v_msg := 'all three notification triggers attached';
    IF v_n = 3 THEN RAISE NOTICE 'OK   %', v_msg;
    ELSE RAISE WARNING 'FAIL % (attached=%)', v_msg, v_n; END IF;

    -- 4. Recipient-scoped RLS is untouched: still enabled, same policy count,
    --    and still no INSERT policy or INSERT grant for authenticated.
    SELECT COALESCE(c.relrowsecurity, false) INTO v_ok
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'notifications';
    IF v_ok THEN RAISE NOTICE 'OK   RLS still enabled on public.notifications';
    ELSE RAISE WARNING 'FAIL RLS is disabled on public.notifications'; END IF;

    SELECT count(*) INTO v_n
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications';
    IF v_n = 3 THEN RAISE NOTICE 'OK   notifications still has 3 RLS policies';
    ELSE RAISE WARNING 'FAIL notifications policy count is %, expected 3', v_n; END IF;

    SELECT count(*) INTO v_n
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications'
      AND cmd = 'INSERT';
    IF v_n = 0 THEN RAISE NOTICE 'OK   notifications still has no INSERT policy';
    ELSE RAISE WARNING 'FAIL notifications now has % INSERT policy(ies)', v_n; END IF;

    -- 5. No historical rows were touched by the DDL.
    SELECT count(*) INTO v_n FROM public.notifications;
    RAISE NOTICE 'INFO notification row count after migration: % (unchanged by 084)', v_n;
END;
$verify$;

-- -----------------------------------------------------------------------------
-- 7. Recovery plan (read-only notes; nothing to run unless something failed)
-- -----------------------------------------------------------------------------
-- Migration 084 is object-only and additive: no DML, no backfill, no historical
-- row is read or written. Every statement is re-runnable:
--   * ALTER TABLE ... ADD COLUMN IF NOT EXISTS, CREATE UNIQUE INDEX IF NOT EXISTS
--   * CREATE OR REPLACE FUNCTION
--   * drop-then-create trigger definitions
-- and the whole script runs in one transaction in the Supabase SQL Editor, so
-- a mid-script error leaves the schema exactly as it was before migration 084.
--
-- If the script reports an error:
--   1. Read the failing statement from the editor output.
--   2. Fix nothing by hand. The transaction rolled back; the schema is still at
--      migration 083 state. Re-paste the corrected file and run it again.
--   3. If the editor says the transaction was aborted, start a NEW query tab
--      (a stale aborted session rejects every following statement).
--
-- If post-execution verification emitted a WARNING, the migration committed but
-- a check failed. Investigate with:
--   SELECT p.proname, p.prosecdef, p.proconfig
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public'
--     AND p.proname IN ('create_in_app_notification','trg_notify_booking_event',
--                       'trg_notify_refund_processed','trg_notify_kundli_status');
--
-- If the producers themselves must be disabled after deployment (they cause
-- WARNINGs but never block business logic), drop only the triggers and leave
-- the functions and the event_key column in place:
--   DROP TRIGGER IF EXISTS trg_notify_booking_event    ON public.bookings;
--   DROP TRIGGER IF EXISTS trg_notify_refund_processed ON public.refunds;
--   DROP TRIGGER IF EXISTS trg_notify_kundli_status    ON public.kundli_orders;
-- Re-running this migration re-creates them.
--
-- Full rollback (only if the column must go): dropping notifications.event_key
-- discards every deduplication key written by the producers, so the producers
-- must be dropped first:
--   DROP TRIGGER IF EXISTS trg_notify_booking_event    ON public.bookings;
--   DROP TRIGGER IF EXISTS trg_notify_refund_processed ON public.refunds;
--   DROP TRIGGER IF EXISTS trg_notify_kundli_status    ON public.kundli_orders;
--   DROP FUNCTION IF EXISTS public.trg_notify_booking_event();
--   DROP FUNCTION IF EXISTS public.trg_notify_refund_processed();
--   DROP FUNCTION IF EXISTS public.trg_notify_kundli_status();
--   DROP FUNCTION IF EXISTS public.create_in_app_notification(UUID, TEXT, TEXT, TEXT, UUID, TEXT);
--   DROP INDEX IF EXISTS public.uq_notifications_event_key;
--   ALTER TABLE public.notifications DROP COLUMN IF EXISTS event_key;
-- Existing notification rows are never deleted by any step above.
-- -----------------------------------------------------------------------------
