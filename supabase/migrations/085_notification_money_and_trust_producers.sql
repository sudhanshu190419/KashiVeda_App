-- =============================================================================
-- Migration: 085_notification_money_and_trust_producers.sql
-- Description: Coverage Phase 1 — money and trust in-app notification producers.
--
-- Adds five customer-facing events on top of the 084 infrastructure and reuses
-- public.create_in_app_notification() unchanged:
--
--   1. booking.payment_failed        payment order -> failed / expired
--   2. booking.payment_succeeded     balance payment order -> paid
--   3. payment.refund_initiated      refund row created in 'requested'
--   4. payment.refund_failed         refund row -> 'failed'
--   5. booking.completed             booking -> 'completed'
--
-- Migration 084 is NOT modified and MUST NOT be re-run. Everything here is
-- additive: four new trigger functions and four new triggers.
--
-- Design rules (identical to 084):
--   * channel is always written as 'in_app' by the shared writer
--   * event_key is required and derives from the authoritative row identity
--     (payment order id / refund id / booking id), so webhook retries,
--     reconciliation replays and repeated housekeeping cannot duplicate a row
--   * every notification-only operation (recipient lookup, body selection,
--     dedupe probes, the insert itself) sits inside an exception guard that
--     raises a WARNING only. A notification defect can therefore never reverse
--     a payment confirmation, a refund, a refund reconciliation or a booking
--     completion.
--   * recipients are resolved from the real relationship, never from a caller
--     supplied id; related_booking_id is populated whenever a booking exists
--   * no historical row is read for modification and none is written: these
--     triggers fire only on new transitions
--
-- Scope guards, deliberately enforced in SQL:
--   * payment_orders producers ignore kundli and subscription orders
--     (purpose must be booking_advance or booking_balance, booking_id NOT NULL)
--   * refunds producers require an order that belongs to a booking, so kundli
--     and astrology refunds stay silent until their own module phase
--   * a payment order that already has a captured/refunded transaction never
--     produces "payment not completed": the refund producer explains that case
--   * pre-payment booking cancellations stay silent (084 C2 behaviour)
--
-- Security:
--   * all four functions are SECURITY DEFINER (needed to INSERT into a table
--     whose RLS has no INSERT policy and where `authenticated` holds no INSERT
--     grant), pin search_path to '' and schema-qualify every object
--   * EXECUTE is revoked from PUBLIC, anon and authenticated
--   * RLS policies, grants and the Realtime publication are untouched
--
-- Status: UNRELEASED. Manual execution only, after migration 084 is confirmed
-- applied. Do not apply automatically and do not re-apply 084.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Pre-execution verification (read-only)
-- -----------------------------------------------------------------------------
-- Every row must read true on a schema already at migration 084. If any row is
-- false, STOP: this migration was validated against the 084 schema only.
-- Nothing here writes data and nothing here can block the DDL below.
SELECT 'migration 084 writer public.create_in_app_notification exists' AS check_name,
       to_regprocedure('public.create_in_app_notification(uuid,text,text,text,uuid,text)') IS NOT NULL AS ok
UNION ALL
SELECT 'notifications.event_key column exists (084 applied)',
       EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'notifications'
             AND column_name = 'event_key'
       )
UNION ALL
SELECT 'unique index uq_notifications_event_key exists',
       EXISTS (
           SELECT 1 FROM pg_indexes
           WHERE schemaname = 'public' AND tablename = 'notifications'
             AND indexname = 'uq_notifications_event_key'
       )
UNION ALL
SELECT 'table public.payment_orders exists',
       to_regclass('public.payment_orders') IS NOT NULL
UNION ALL
SELECT 'table public.payment_transactions exists',
       to_regclass('public.payment_transactions') IS NOT NULL
UNION ALL
SELECT 'table public.refunds exists',
       to_regclass('public.refunds') IS NOT NULL
UNION ALL
SELECT 'table public.bookings exists',
       to_regclass('public.bookings') IS NOT NULL
UNION ALL
SELECT 'enum payment_order_status has failed/expired/paid',
       (
           SELECT count(*) = 3 FROM pg_enum e
           JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = 'payment_order_status'
             AND e.enumlabel IN ('failed', 'expired', 'paid')
       )
UNION ALL
SELECT 'enum refund_status has requested/failed',
       (
           SELECT count(*) = 2 FROM pg_enum e
           JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = 'refund_status'
             AND e.enumlabel IN ('requested', 'failed')
       )
UNION ALL
SELECT 'enum booking_status has completed',
       EXISTS (
           SELECT 1 FROM pg_enum e
           JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = 'booking_status' AND e.enumlabel = 'completed'
       )
UNION ALL
SELECT 'RLS still enabled on public.notifications',
       COALESCE((
           SELECT c.relrowsecurity FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relname = 'notifications'
       ), false);

-- -----------------------------------------------------------------------------
-- 1. Payment order lifecycle producer
--    booking.payment_failed   (failed / expired, money did NOT move)
--    booking.payment_succeeded (booking_balance order paid)
-- -----------------------------------------------------------------------------
-- Driven by the authoritative row instead of the RPCs, so every path is
-- covered exactly once: gateway reconciliation, webhook capture, stale-order
-- housekeeping (expire_stale_payment_orders) and the refund-recovery branches
-- inside confirm_booking_payment().
CREATE OR REPLACE FUNCTION public.trg_notify_payment_order_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_customer_id       UUID;
    v_booking_status    public.booking_status;
    v_cancel_reason     TEXT;
    v_body              TEXT;
BEGIN
    BEGIN
        -- Only real booking obligations notify. Kundli, subscription, samagri
        -- and live_service orders belong to their own modules.
        IF NEW.booking_id IS NULL THEN
            RETURN NEW;
        END IF;

        IF NEW.purpose NOT IN ('booking_advance'::public.payment_order_purpose,
                               'booking_balance'::public.payment_order_purpose) THEN
            RETURN NEW;
        END IF;

        SELECT b.customer_id, b.status, b.cancellation_reason
        INTO v_customer_id, v_booking_status, v_cancel_reason
        FROM public.bookings b
        WHERE b.id = NEW.booking_id;

        IF v_customer_id IS NULL THEN
            RETURN NEW;
        END IF;

        -- A. Balance payment received. The initial advance needs no second
        -- message because trg_notify_booking_event already sends
        -- booking.confirmed, and prepone fees are out of Phase 1 scope.
        IF NEW.status = 'paid'::public.payment_order_status
           AND NEW.purpose = 'booking_balance'::public.payment_order_purpose THEN
            PERFORM public.create_in_app_notification(
                v_customer_id,
                'booking.payment_succeeded',
                'Balance Payment Received',
                'Your remaining dakshina balance has been received successfully.',
                NEW.booking_id,
                'booking.payment_succeeded:' || NEW.id::text
            );
            RETURN NEW;
        END IF;

        -- B. Payment did not complete. 'failed' and 'expired' are the only
        -- terminal non-paid states that represent a customer-facing checkout
        -- outcome; 'cancelled' means the booking itself ended (cancellation or
        -- completion already notify) and stays silent.
        IF NEW.status NOT IN ('failed'::public.payment_order_status,
                              'expired'::public.payment_order_status) THEN
            RETURN NEW;
        END IF;

        -- Suppress noise the customer already understands from another
        -- notification:
        --   * completing a ritual expires its dangling balance orders
        --     (mark_booking_completed step 8) — booking.completed covers that
        --   * a booking cancelled for any reason other than checkout expiry has
        --     already produced booking.cancelled
        IF v_booking_status = 'completed'::public.booking_status THEN
            RETURN NEW;
        END IF;

        IF v_booking_status = 'cancelled'::public.booking_status
           AND COALESCE(v_cancel_reason, '') <> 'payment_timeout' THEN
            RETURN NEW;
        END IF;

        -- Money actually moved: a refund obligation explains this, so a
        -- "payment not completed" message would be wrong and duplicated.
        IF EXISTS (
            SELECT 1 FROM public.payment_transactions pt
            WHERE pt.payment_order_id = NEW.id
              AND pt.status IN ('captured'::public.payment_transaction_status,
                                'refunded'::public.payment_transaction_status,
                                'partially_refunded'::public.payment_transaction_status)
        ) THEN
            RETURN NEW;
        END IF;

        -- Distinguish an abandoned/expired checkout from a gateway failure, and
        -- an advance payment from a balance payment. Never claim a deduction.
        v_body := CASE
            WHEN NEW.status = 'expired'::public.payment_order_status
                 AND NEW.purpose = 'booking_advance'::public.payment_order_purpose
                THEN 'Your booking payment was not completed before the checkout expired. If any amount was deducted, it will be refunded automatically.'
            WHEN NEW.status = 'expired'::public.payment_order_status
                THEN 'Your balance payment checkout expired. You can retry the balance payment from your booking.'
            WHEN NEW.purpose = 'booking_advance'::public.payment_order_purpose
                THEN 'Your payment could not be completed. If any amount was deducted, it will be refunded automatically.'
            ELSE 'Your balance payment could not be completed. If any amount was deducted, it will be refunded automatically.'
        END;

        PERFORM public.create_in_app_notification(
            v_customer_id,
            'booking.payment_failed',
            'Payment Not Completed',
            v_body,
            NEW.booking_id,
            'booking.payment_failed:' || NEW.status::text || ':' || NEW.id::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for payment order %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.trg_notify_payment_order_event() IS
    'Phase 1 producer: balance-payment receipt and payment-failure/expiry for booking payment orders only. Never notifies when money was captured (refund producer covers that).';

REVOKE ALL ON FUNCTION public.trg_notify_payment_order_event() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_payment_order_event ON public.payment_orders;
CREATE TRIGGER trg_notify_payment_order_event
    AFTER UPDATE OF status ON public.payment_orders
    FOR EACH ROW
    WHEN (NEW.status IS DISTINCT FROM OLD.status)
    EXECUTE FUNCTION public.trg_notify_payment_order_event();

-- -----------------------------------------------------------------------------
-- 2. Refund initiated producer (payment.refund_initiated)
-- -----------------------------------------------------------------------------
-- Fires when a genuine refund obligation row is created. Covers every creation
-- path without editing any of them:
--   * cancel_booking_and_calculate_refund()
--   * the automatic recovery refunds inside confirm_booking_payment()
--   * queue_balance_overpayment_refund() (deferred constraint trigger, so the
--     insert is still seen at commit time)
-- Dispatch (a later status) does not re-notify: the event key is the refund id.
CREATE OR REPLACE FUNCTION public.trg_notify_refund_initiated()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_booking_id  UUID;
    v_customer_id UUID;
BEGIN
    BEGIN
        -- refunds -> payment_transactions -> payment_orders -> bookings.
        -- The INNER JOIN on bookings intentionally excludes kundli and
        -- astrology refunds: those modules have no booking and no deep link.
        SELECT po.booking_id, b.customer_id
        INTO v_booking_id, v_customer_id
        FROM public.payment_transactions pt
        JOIN public.payment_orders po ON po.id = pt.payment_order_id
        JOIN public.bookings b ON b.id = po.booking_id
        WHERE pt.id = NEW.payment_transaction_id;

        IF v_customer_id IS NULL OR v_booking_id IS NULL THEN
            RETURN NEW;
        END IF;

        PERFORM public.create_in_app_notification(
            v_customer_id,
            'payment.refund_initiated',
            'Refund Initiated',
            'Your refund has been initiated. It will be credited to your original payment method within 5-7 business days.',
            v_booking_id,
            'payment.refund_initiated:' || NEW.id::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for refund %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.trg_notify_refund_initiated() IS
    'Phase 1 producer: notifies the booking customer when a refund obligation is created. Says "initiated" only; never claims the money reached the bank.';

REVOKE ALL ON FUNCTION public.trg_notify_refund_initiated() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_refund_initiated ON public.refunds;
CREATE TRIGGER trg_notify_refund_initiated
    AFTER INSERT ON public.refunds
    FOR EACH ROW
    WHEN (NEW.status = 'requested'::public.refund_status)
    EXECUTE FUNCTION public.trg_notify_refund_initiated();

-- -----------------------------------------------------------------------------
-- 3. Refund failed producer (payment.refund_failed)
-- -----------------------------------------------------------------------------
-- Only the authoritative failed transition notifies. reconcile_failed_refund()
-- writes that state; repeated reconciliation attempts keep status='failed', so
-- the WHEN clause and the event key both suppress duplicates.
CREATE OR REPLACE FUNCTION public.trg_notify_refund_failed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_booking_id  UUID;
    v_customer_id UUID;
BEGIN
    BEGIN
        SELECT po.booking_id, b.customer_id
        INTO v_booking_id, v_customer_id
        FROM public.payment_transactions pt
        JOIN public.payment_orders po ON po.id = pt.payment_order_id
        JOIN public.bookings b ON b.id = po.booking_id
        WHERE pt.id = NEW.payment_transaction_id;

        IF v_customer_id IS NULL OR v_booking_id IS NULL THEN
            RETURN NEW;
        END IF;

        PERFORM public.create_in_app_notification(
            v_customer_id,
            'payment.refund_failed',
            'Refund Update Needed',
            'We could not complete your refund automatically. Our support team will contact you to finish it.',
            v_booking_id,
            'payment.refund_failed:' || NEW.id::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for refund %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.trg_notify_refund_failed() IS
    'Phase 1 producer: notifies the booking customer when a refund reaches the authoritative failed state.';

REVOKE ALL ON FUNCTION public.trg_notify_refund_failed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_refund_failed ON public.refunds;
CREATE TRIGGER trg_notify_refund_failed
    AFTER UPDATE OF status ON public.refunds
    FOR EACH ROW
    WHEN (NEW.status = 'failed'::public.refund_status
          AND OLD.status IS DISTINCT FROM 'failed'::public.refund_status)
    EXECUTE FUNCTION public.trg_notify_refund_failed();

-- -----------------------------------------------------------------------------
-- 4. Booking completed producer (booking.completed)
-- -----------------------------------------------------------------------------
-- Separate trigger so migration 084's booking function is left untouched.
-- mark_booking_completed() is the only writer of this status; it performs the
-- transition, the payout row and (for admins) the audit entry in one
-- transaction, and none of that is altered here.
CREATE OR REPLACE FUNCTION public.trg_notify_booking_completed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID;
BEGIN
    BEGIN
        IF NEW.customer_id IS NULL THEN
            RETURN NEW;
        END IF;

        BEGIN
            v_actor := auth.uid();
        EXCEPTION WHEN OTHERS THEN
            v_actor := NULL;
        END;

        -- Same convention as 084: never notify the acting user about their own
        -- action. Completion is normally done by the pandit or an admin.
        IF v_actor IS NOT NULL AND v_actor = NEW.customer_id THEN
            RETURN NEW;
        END IF;

        PERFORM public.create_in_app_notification(
            NEW.customer_id,
            'booking.completed',
            'Puja Completed',
            'Your puja has been completed. Thank you for choosing Kashi Veda.',
            NEW.id,
            'booking.completed:' || NEW.id::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for completed booking %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.trg_notify_booking_completed() IS
    'Phase 1 producer: notifies the booking customer once when the ritual reaches completed.';

REVOKE ALL ON FUNCTION public.trg_notify_booking_completed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_booking_completed ON public.bookings;
CREATE TRIGGER trg_notify_booking_completed
    AFTER UPDATE OF status ON public.bookings
    FOR EACH ROW
    WHEN (NEW.status = 'completed'::public.booking_status
          AND OLD.status IS DISTINCT FROM 'completed'::public.booking_status)
    EXECUTE FUNCTION public.trg_notify_booking_completed();

-- -----------------------------------------------------------------------------
-- 5. Post-execution verification (read-only, cannot fail the migration)
-- -----------------------------------------------------------------------------
-- Emits NOTICE/WARNING only; it never raises, so it cannot undo a committed
-- migration. Expected: ten OK notices and no warnings.
DO $verify$
DECLARE
    v_ok    BOOLEAN;
    v_n     INTEGER;
    v_fn    TEXT;
    v_msg   TEXT;
    v_names TEXT[] := ARRAY[
        'trg_notify_payment_order_event',
        'trg_notify_refund_initiated',
        'trg_notify_refund_failed',
        'trg_notify_booking_completed'
    ];
BEGIN
    -- 1. Every new function: SECURITY DEFINER, pinned search_path, not callable
    --    by anon/authenticated.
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

    -- 2. Every new trigger is attached to the expected table.
    SELECT count(*) INTO v_n
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND NOT t.tgisinternal
      AND (
          (t.tgname = 'trg_notify_payment_order_event' AND c.relname = 'payment_orders')
          OR (t.tgname = 'trg_notify_refund_initiated' AND c.relname = 'refunds')
          OR (t.tgname = 'trg_notify_refund_failed' AND c.relname = 'refunds')
          OR (t.tgname = 'trg_notify_booking_completed' AND c.relname = 'bookings')
      );
    IF v_n = 4 THEN RAISE NOTICE 'OK   all four Phase 1 triggers attached';
    ELSE RAISE WARNING 'FAIL Phase 1 triggers attached=% (expected 4)', v_n; END IF;

    -- 3. Migration 084's producers are still present and untouched.
    SELECT count(*) INTO v_n
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND NOT t.tgisinternal
      AND t.tgname IN ('trg_notify_booking_event',
                       'trg_notify_refund_processed',
                       'trg_notify_kundli_status');
    IF v_n = 3 THEN RAISE NOTICE 'OK   084 producers still attached (3)';
    ELSE RAISE WARNING 'FAIL 084 producers attached=% (expected 3)', v_n; END IF;

    -- 4. Writer and idempotency support unchanged.
    SELECT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'notifications'
          AND indexname = 'uq_notifications_event_key'
    ) INTO v_ok;
    IF v_ok THEN RAISE NOTICE 'OK   uq_notifications_event_key still present';
    ELSE RAISE WARNING 'FAIL uq_notifications_event_key missing'; END IF;

    -- 5. RLS surface unchanged: enabled, 3 policies, no INSERT policy, and
    --    authenticated still holds no INSERT privilege on the table.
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
    WHERE schemaname = 'public' AND tablename = 'notifications' AND cmd = 'INSERT';
    IF v_n = 0 THEN RAISE NOTICE 'OK   notifications still has no INSERT policy';
    ELSE RAISE WARNING 'FAIL notifications now has % INSERT policy(ies)', v_n; END IF;

    SELECT count(*) INTO v_n
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND table_name = 'notifications'
      AND grantee = 'authenticated' AND privilege_type = 'INSERT';
    IF v_n = 0 THEN RAISE NOTICE 'OK   authenticated still has no INSERT grant';
    ELSE RAISE WARNING 'FAIL authenticated now has an INSERT grant'; END IF;

    -- 6. No data was written by the DDL itself.
    SELECT count(*) INTO v_n FROM public.notifications;
    RAISE NOTICE 'INFO notification row count after migration: % (unchanged by 085)', v_n;
END;
$verify$;

-- -----------------------------------------------------------------------------
-- 6. Recovery plan (notes only; nothing to run unless something failed)
-- -----------------------------------------------------------------------------
-- 085 is object-only and additive: no DML, no backfill, no historical row is
-- read or written. Every statement is re-runnable (CREATE OR REPLACE FUNCTION,
-- DROP TRIGGER IF EXISTS + CREATE TRIGGER). The Supabase SQL Editor runs the
-- whole script in one transaction, so a mid-script error rolls everything back
-- to the post-084 schema.
--
-- If the script reports an error:
--   1. Read the failing statement in the editor output.
--   2. Do not patch by hand. The transaction rolled back; re-run the corrected
--      file. If the editor reports an aborted transaction, open a NEW query tab.
--
-- If post-execution verification emitted a WARNING, the migration committed but
-- a check failed. Inspect:
--   SELECT p.proname, p.prosecdef, p.proconfig
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public'
--     AND p.proname IN ('trg_notify_payment_order_event',
--                       'trg_notify_refund_initiated',
--                       'trg_notify_refund_failed',
--                       'trg_notify_booking_completed');
--
-- To disable ONLY the Phase 1 producers (they can raise WARNINGs but never block
-- business logic), drop the four triggers and leave the functions in place:
--   DROP TRIGGER IF EXISTS trg_notify_payment_order_event ON public.payment_orders;
--   DROP TRIGGER IF EXISTS trg_notify_refund_initiated     ON public.refunds;
--   DROP TRIGGER IF EXISTS trg_notify_refund_failed        ON public.refunds;
--   DROP TRIGGER IF EXISTS trg_notify_booking_completed    ON public.bookings;
-- Re-running this migration re-creates them.
--
-- Full removal of Phase 1 also drops the functions. Migration 084's objects,
-- the notifications.event_key column, its unique index and every existing
-- notification row are never touched by any step below:
--   DROP TRIGGER IF EXISTS trg_notify_payment_order_event ON public.payment_orders;
--   DROP TRIGGER IF EXISTS trg_notify_refund_initiated     ON public.refunds;
--   DROP TRIGGER IF EXISTS trg_notify_refund_failed        ON public.refunds;
--   DROP TRIGGER IF EXISTS trg_notify_booking_completed    ON public.bookings;
--   DROP FUNCTION IF EXISTS public.trg_notify_payment_order_event();
--   DROP FUNCTION IF EXISTS public.trg_notify_refund_initiated();
--   DROP FUNCTION IF EXISTS public.trg_notify_refund_failed();
--   DROP FUNCTION IF EXISTS public.trg_notify_booking_completed();
-- Notifications already written by Phase 1 stay in public.notifications; delete
-- them only if the product decision reverses:
--   DELETE FROM public.notifications
--   WHERE event_key LIKE 'booking.payment_failed:%'
--      OR event_key LIKE 'booking.payment_succeeded:%'
--      OR event_key LIKE 'payment.refund_initiated:%'
--      OR event_key LIKE 'payment.refund_failed:%'
--      OR event_key LIKE 'booking.completed:%';
-- -----------------------------------------------------------------------------
