-- =============================================================================
-- Migration: 074_balance_checkout_guard_and_overpayment_reconciliation.sql
-- Description: Backend enforcement for the balance-payment safety fixes.
--
--   1. A checkout lease on payment_orders so two concurrent balance checkouts for the same
--      payment order cannot both be authorised by the verify-payment-order Edge Function.
--   2. expire_stale_payment_orders() no longer expires a booking_balance order that already has
--      a provider_order_id. Expiring it locally while the Razorpay order is still payable is what
--      allowed a replacement order to be created and both orders to be captured.
--   3. A deferred constraint trigger queues an automatic refund when a captured balance payment
--      exceeds the booking's outstanding balance (duplicate/late capture), so an overpayment can
--      never be silently absorbed. It runs at commit and skips when a refund obligation already
--      exists for the transaction (cancellation/completion refunds are untouched).
--
-- Not changed here: confirm_booking_payment(), calculate_booking_balance(), refunds RLS,
-- mark_booking_completed(), the LiveKit balance gate, and every advance-payment path.
--
-- NOTE: FORWARD-ONLY MIGRATION. DO NOT APPLY AUTOMATICALLY. No historical data is modified.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Checkout lease
-- -----------------------------------------------------------------------------
ALTER TABLE public.payment_orders
    ADD COLUMN IF NOT EXISTS checkout_lease_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS checkout_lease_token UUID;

COMMENT ON COLUMN public.payment_orders.checkout_lease_expires_at IS
    'Short-lived lease claimed by verify-payment-order before a balance checkout opens. Prevents two concurrent checkouts for the same payment order. Advisory only: it never authorises a retry.';
COMMENT ON COLUMN public.payment_orders.checkout_lease_token IS
    'Opaque token held by the client that owns the current checkout lease, so the same screen can renew it without blocking itself.';

CREATE OR REPLACE FUNCTION public.claim_balance_checkout_lease(
    p_payment_order_id UUID,
    p_lease_seconds INTEGER DEFAULT 180,
    p_lease_token UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_caller_id UUID;
    v_order RECORD;
    v_booking RECORD;
    v_seconds INTEGER;
    v_new_token UUID;
    v_now TIMESTAMPTZ := now();
BEGIN
    IF p_payment_order_id IS NULL THEN
        RAISE EXCEPTION 'A payment order ID is required to claim a checkout lease.';
    END IF;

    v_seconds := LEAST(GREATEST(COALESCE(p_lease_seconds, 180), 30), 900);

    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = p_payment_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment order % not found.', p_payment_order_id;
    END IF;

    -- Ownership: the caller must own the booking, or be a trusted backend caller.
    v_caller_id := auth.uid();
    IF v_caller_id IS NOT NULL
       AND current_user NOT IN ('postgres', 'service_role', 'supabase_admin')
       AND COALESCE(auth.jwt()->>'role', '') != 'service_role' THEN
        SELECT * INTO v_booking FROM public.bookings WHERE id = v_order.booking_id;

        IF v_booking.id IS NULL
           OR (v_booking.customer_id != v_caller_id AND NOT public.is_admin(v_caller_id)) THEN
            RAISE EXCEPTION 'Access denied: you can only pay the balance for your own bookings.';
        END IF;
    END IF;

    IF v_order.purpose != 'booking_balance'::public.payment_order_purpose THEN
        RAISE EXCEPTION 'Checkout leases apply only to balance payment orders.';
    END IF;

    -- An active lease held by someone else blocks this attempt. The lease never grants a retry;
    -- it only prevents two checkouts from opening at the same time.
    IF v_order.checkout_lease_expires_at IS NOT NULL
       AND v_order.checkout_lease_expires_at > v_now
       AND v_order.checkout_lease_token IS DISTINCT FROM p_lease_token THEN
        RETURN jsonb_build_object(
            'claimed', false,
            'lease_expires_at', v_order.checkout_lease_expires_at,
            'lease_token', NULL,
            'retry_after_seconds', GREATEST(
                1,
                CEIL(EXTRACT(EPOCH FROM (v_order.checkout_lease_expires_at - v_now)))::INTEGER
            )
        );
    END IF;

    v_new_token := COALESCE(v_order.checkout_lease_token, p_lease_token, gen_random_uuid());
    IF v_order.checkout_lease_expires_at IS NULL OR v_order.checkout_lease_expires_at <= v_now THEN
        v_new_token := COALESCE(p_lease_token, gen_random_uuid());
    END IF;

    UPDATE public.payment_orders
    SET checkout_lease_expires_at = v_now + (v_seconds || ' seconds')::INTERVAL,
        checkout_lease_token = v_new_token,
        updated_at = now()
    WHERE id = v_order.id;

    RETURN jsonb_build_object(
        'claimed', true,
        'lease_expires_at', v_now + (v_seconds || ' seconds')::INTERVAL,
        'lease_token', v_new_token,
        'retry_after_seconds', v_seconds
    );
END;
$$;

COMMENT ON FUNCTION public.claim_balance_checkout_lease(UUID, INTEGER, UUID) IS
    'Atomically claims a short-lived checkout lease for a balance payment order. Advisory concurrency control only: authorisation to retry comes exclusively from provider reconciliation.';

REVOKE ALL ON FUNCTION public.claim_balance_checkout_lease(UUID, INTEGER, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_balance_checkout_lease(UUID, INTEGER, UUID)
    TO authenticated, service_role, postgres;


-- -----------------------------------------------------------------------------
-- 2. Do not expire a provider-linked balance order
-- -----------------------------------------------------------------------------
-- A booking_balance order with a provider_order_id points at a Razorpay order that stays payable
-- until it is paid. Expiring the local row does not expire the gateway order: it only makes the
-- app create a *replacement* Razorpay order, which is the sequence that allowed two captures.
-- Those rows therefore stay open; the app is unblocked by authoritative reconciliation instead.
CREATE OR REPLACE FUNCTION public.expire_stale_payment_orders(
    p_batch_limit INTEGER DEFAULT 100
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_candidate RECORD;
    v_order RECORD;
    v_booking_status public.booking_status;
    v_still_expirable BOOLEAN;
    v_expired_count INTEGER := 0;
    v_cancelled_bookings INTEGER := 0;
    v_expired_reschedules INTEGER := 0;
    v_preserved_provider_linked INTEGER := 0;
BEGIN
    -- Lock order (unchanged from 072): booking row -> payment order row, with SKIP LOCKED on the
    -- order. Candidate selection does not lock, then locks are taken in the canonical order.
    FOR v_candidate IN
        SELECT po.id, po.booking_id
        FROM public.payment_orders po
        LEFT JOIN public.bookings b ON b.id = po.booking_id
        WHERE po.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
          AND (
              (
                  COALESCE(po.due_at, po.created_at + interval '30 minutes') < now()
                  -- H-2: never expire an order whose gateway creation may still be running
                  AND NOT (
                      po.status = 'pending'::public.payment_order_status
                      AND po.provider_order_id IS NULL
                      AND COALESCE(po.updated_at, po.created_at) > now() - interval '10 minutes'
                  )
              )
              OR (po.booking_id IS NOT NULL AND b.status IN ('cancelled'::public.booking_status, 'completed'::public.booking_status))
          )
          -- F-1: a booking_balance order that already owns a Razorpay order is NEVER expired
          -- locally while the booking is still active. The gateway order remains payable, so
          -- expiring the local row is what let the app create a replacement order and end up
          -- with two chargeable orders. These rows stay open and are resolved by provider
          -- reconciliation instead. Excluding them here also stops them from consuming the
          -- batch limit on every run.
          AND NOT (
              po.purpose = 'booking_balance'::public.payment_order_purpose
              AND po.provider_order_id IS NOT NULL
              AND (b.status IS NULL OR b.status NOT IN ('cancelled'::public.booking_status, 'completed'::public.booking_status))
          )
        ORDER BY COALESCE(po.due_at, po.created_at + interval '30 minutes') ASC
        LIMIT COALESCE(p_batch_limit, 100)
    LOOP
        v_booking_status := NULL;

        -- 1. Owning booking first (canonical order).
        IF v_candidate.booking_id IS NOT NULL THEN
            SELECT b.status INTO v_booking_status
            FROM public.bookings b
            WHERE b.id = v_candidate.booking_id
            FOR UPDATE;

            IF NOT FOUND THEN
                CONTINUE;
            END IF;
        END IF;

        -- 2. Then the payment order, skipping rows another session already owns.
        SELECT po.id, po.booking_id, po.purpose, po.status, po.due_at,
               po.created_at, po.updated_at, po.provider_order_id
        INTO v_order
        FROM public.payment_orders po
        WHERE po.id = v_candidate.id
        FOR UPDATE SKIP LOCKED;

        IF NOT FOUND THEN
            CONTINUE;
        END IF;

        -- 3. Revalidate under both locks.
        v_still_expirable :=
            v_order.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
            AND (
                (
                    COALESCE(v_order.due_at, v_order.created_at + interval '30 minutes') < now()
                    AND NOT (
                        v_order.status = 'pending'::public.payment_order_status
                        AND v_order.provider_order_id IS NULL
                        AND COALESCE(v_order.updated_at, v_order.created_at) > now() - interval '10 minutes'
                    )
                )
                OR (v_order.booking_id IS NOT NULL
                    AND v_booking_status IN ('cancelled'::public.booking_status, 'completed'::public.booking_status))
            );

        IF NOT v_still_expirable THEN
            CONTINUE;
        END IF;

        -- 3b. Defensive re-check of the provider-linked balance guard after locking.
        IF v_order.purpose = 'booking_balance'::public.payment_order_purpose
           AND v_order.provider_order_id IS NOT NULL
           AND (v_booking_status IS NULL
                OR v_booking_status NOT IN ('cancelled'::public.booking_status, 'completed'::public.booking_status)) THEN
            v_preserved_provider_linked := v_preserved_provider_linked + 1;
            CONTINUE;
        END IF;

        -- If associated booking was already cancelled or completed, transition order to 'cancelled'
        IF v_order.booking_id IS NOT NULL AND v_booking_status IN ('cancelled'::public.booking_status, 'completed'::public.booking_status) THEN
            UPDATE public.payment_orders
            SET status = 'cancelled'::public.payment_order_status,
                checkout_lease_expires_at = NULL,
                checkout_lease_token = NULL,
                updated_at = now()
            WHERE id = v_order.id;
        ELSE
            -- Transition payment order to expired
            UPDATE public.payment_orders
            SET status = 'expired'::public.payment_order_status,
                checkout_lease_expires_at = NULL,
                checkout_lease_token = NULL,
                updated_at = now()
            WHERE id = v_order.id;
        END IF;

        v_expired_count := v_expired_count + 1;

        -- If booking advance order, cancel associated payment_pending booking
        IF v_order.purpose = 'booking_advance'::public.payment_order_purpose AND v_order.booking_id IS NOT NULL THEN
            UPDATE public.bookings
            SET status = 'cancelled'::public.booking_status,
                cancellation_reason = 'payment_timeout',
                cancelled_at = COALESCE(cancelled_at, now()),
                updated_at = now()
            WHERE id = v_order.booking_id
              AND status = 'payment_pending'::public.booking_status;

            IF FOUND THEN
                v_cancelled_bookings := v_cancelled_bookings + 1;
            END IF;

        -- If prepone fee order, expire associated requested reschedule request
        ELSIF v_order.purpose = 'prepone_fee'::public.payment_order_purpose THEN
            UPDATE public.booking_reschedule_requests
            SET status = 'expired'::public.reschedule_request_status,
                updated_at = now()
            WHERE payment_order_id = v_order.id
              AND status = 'requested'::public.reschedule_request_status;

            IF FOUND THEN
                v_expired_reschedules := v_expired_reschedules + 1;
            END IF;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'expired_orders', v_expired_count,
        'cancelled_bookings', v_cancelled_bookings,
        'expired_reschedules', v_expired_reschedules,
        'preserved_provider_linked_balance_orders', v_preserved_provider_linked,
        'executed_at', now()
    );
END;
$$;

COMMENT ON FUNCTION public.expire_stale_payment_orders(INTEGER) IS
    'Authoritative housekeeping for stale payment orders. Never expires a booking_balance order that already owns a Razorpay order, because the gateway order remains payable and a replacement would create a second chargeable order.';

REVOKE ALL ON FUNCTION public.expire_stale_payment_orders(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_payment_orders(INTEGER) TO service_role, postgres;



-- -----------------------------------------------------------------------------
-- 3. Overpayment reconciliation for balance captures
-- -----------------------------------------------------------------------------
-- A late capture on an older balance order, or a second capture on a replacement order, must not
-- be silently absorbed. The trigger runs at COMMIT (deferred), so a refund obligation inserted by
-- confirm_booking_payment() in the same transaction is already visible and is never duplicated.
CREATE OR REPLACE FUNCTION public.queue_balance_overpayment_refund()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_order RECORD;
    v_total_amount NUMERIC(12,2) := 0;
    v_line_items NUMERIC(12,2) := 0;
    v_paid_excluding NUMERIC(12,2) := 0;
    v_refunded NUMERIC(12,2) := 0;
    v_outstanding_before NUMERIC(12,2) := 0;
    v_excess NUMERIC(12,2) := 0;
BEGIN
    IF NEW.status != 'captured'::public.payment_transaction_status THEN
        RETURN NEW;
    END IF;

    SELECT po.id, po.purpose, po.booking_id
    INTO v_order
    FROM public.payment_orders po
    WHERE po.id = NEW.payment_order_id;

    IF NOT FOUND
       OR v_order.purpose != 'booking_balance'::public.payment_order_purpose
       OR v_order.booking_id IS NULL THEN
        RETURN NEW;
    END IF;

    -- A refund obligation already exists (cancellation/completion refund or a previous run of this
    -- trigger): never stack a second refund on the same capture.
    IF EXISTS (
        SELECT 1 FROM public.refunds r WHERE r.payment_transaction_id = NEW.id
    ) THEN
        RETURN NEW;
    END IF;

    SELECT COALESCE(SUM(li.total_price), 0) INTO v_line_items
    FROM public.booking_line_items li
    WHERE li.booking_id = v_order.booking_id;

    SELECT COALESCE(b.total_amount, 0) INTO v_total_amount
    FROM public.bookings b
    WHERE b.id = v_order.booking_id;

    IF v_line_items > 0 THEN
        v_total_amount := v_line_items;
    END IF;

    -- Captured funds on this booking excluding the row being reconciled.
    SELECT COALESCE(SUM(pt.amount), 0) INTO v_paid_excluding
    FROM public.payment_transactions pt
    JOIN public.payment_orders po ON po.id = pt.payment_order_id
    WHERE po.booking_id = v_order.booking_id
      AND pt.status IN ('captured'::public.payment_transaction_status,
                        'refunded'::public.payment_transaction_status,
                        'partially_refunded'::public.payment_transaction_status)
      AND pt.id != NEW.id;

    SELECT COALESCE(SUM(r.amount), 0) INTO v_refunded
    FROM public.refunds r
    JOIN public.payment_transactions pt ON pt.id = r.payment_transaction_id
    JOIN public.payment_orders po ON po.id = pt.payment_order_id
    WHERE po.booking_id = v_order.booking_id
      AND r.status = 'processed'::public.refund_status;

    v_outstanding_before := GREATEST(v_total_amount - (v_paid_excluding - v_refunded), 0);
    v_excess := LEAST(NEW.amount, GREATEST(NEW.amount - v_outstanding_before, 0));

    IF v_excess > 0 THEN
        INSERT INTO public.refunds (
            payment_transaction_id,
            booking_cancellation_id,
            amount,
            reason,
            status
        ) VALUES (
            NEW.id,
            NULL,
            v_excess,
            'Automatic refund: captured balance payment exceeded the outstanding booking balance.',
            'requested'::public.refund_status
        );
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_queue_balance_overpayment_refund ON public.payment_transactions;

CREATE CONSTRAINT TRIGGER trg_queue_balance_overpayment_refund
    AFTER INSERT OR UPDATE OF status, amount ON public.payment_transactions
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION public.queue_balance_overpayment_refund();

COMMENT ON FUNCTION public.queue_balance_overpayment_refund() IS
    'Queues an automatic refund when a captured booking_balance payment exceeds the outstanding balance (late or duplicate capture). Deferred to commit so existing refund obligations are visible and never duplicated.';
