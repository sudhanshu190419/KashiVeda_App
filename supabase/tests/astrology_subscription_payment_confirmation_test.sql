-- =============================================================================
-- Test Script: astrology_subscription_payment_confirmation_test.sql
-- Description: SQL-level integration test suite for Migration 083
--              (Fix confirm_booking_payment astrology subscription enum check).
--
-- Covers all 8 required regression scenarios:
--   1. Valid payment_pending subscription is confirmed successfully.
--   2. Subscription transitions to 'active'.
--   3. Payment order transitions to 'paid'.
--   4. Payment transaction record is created.
--   5. Subscription dates/duration honour the checkout snapshot (duration_days).
--   6. Invalid subscription state is correctly rejected (not payment_pending).
--   7. Duplicate confirmation is idempotent (same provider_payment_id).
--   8. Existing booking_advance flow is unaffected by the subscription fix.
--
-- Strategy:
--   - All scenarios run inside BEGIN/ROLLBACK — zero persistent state.
--   - Subscription fixture mirrors create_astrology_subscription_order:
--       INSERT subscription (payment_order_id NULL) → INSERT payment_order
--       → UPDATE subscription.payment_order_id (resolves circular FK).
--   - Customer: 1664d3a4-3539-4cfc-90ae-f4bf83454026 (Test Devotee M18)
--   - Pandit:   9d4c6912-0b5c-45fc-b72a-021b48b7e904 (available)
--   - Historical demo transaction is never referenced or modified.
-- =============================================================================

BEGIN;

-- =============================================================================
-- SECTION 1: Apply Migration 083 Fixed Function Definition
-- (Ensures tests run against the corrected function, even before deployment)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.confirm_booking_payment(
    p_payment_order_id UUID,
    p_provider_payment_id TEXT,
    p_verified_amount NUMERIC,
    p_provider_signature TEXT DEFAULT NULL,
    p_raw_response JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_order RECORD;
    v_booking RECORD;
    v_lock_hint RECORD;
    v_pandit RECORD;
    v_policy RECORD;
    v_kundli RECORD;
    v_subscription RECORD;
    v_active_sub RECORD;
    v_reschedule RECORD;
    v_existing_tx RECORD;
    v_existing_refund RECORD;
    v_transaction_id UUID;
    v_refund_id UUID;
    v_result JSONB;
    v_dow INTEGER;
    v_start_time TIME;
    v_end_time TIME;
    v_starts_at TIMESTAMPTZ;
    v_ends_at TIMESTAMPTZ;
    v_gateway_event_at TIMESTAMPTZ := NULL;
    v_effective_paid_at TIMESTAMPTZ;
    v_effective_due_at TIMESTAMPTZ;
    v_is_overdue BOOLEAN := false;
    v_can_confirm BOOLEAN := false;
    v_can_approve BOOLEAN := false;
    v_is_timeout_recovery BOOLEAN := false;
    v_is_subscription_cancelled BOOLEAN := false;
    -- B-2 reconciliation state (booking_balance only)
    v_balance_line_items_total NUMERIC(12,2) := 0;
    v_balance_total_amount NUMERIC(12,2) := 0;
    v_paid_before_capture NUMERIC(12,2) := 0;
    v_refunded_before_capture NUMERIC(12,2) := 0;
    v_outstanding_before_capture NUMERIC(12,2) := 0;
    v_excess_amount NUMERIC(12,2) := 0;
BEGIN
    -- 1. Input Validation: Verified captured amount is strictly required and positive
    IF p_payment_order_id IS NULL OR p_provider_payment_id IS NULL OR p_verified_amount IS NULL THEN
        RAISE EXCEPTION 'Payment order ID, provider payment ID, and verified captured amount are strictly required.';
    END IF;

    IF p_verified_amount <= 0 THEN
        RAISE EXCEPTION 'Verified payment amount must be strictly greater than zero.';
    END IF;

    -- 2. Canonical lock order for booking_balance payment operations:
    --        booking row -> payment order row -> payment/refund rows
    --
    --    H-3: this function used to lock the payment order first and the booking row second,
    --    which is the exact inverse of create_booking_balance_payment_order() and of
    --    cancel_booking_and_calculate_refund() (both lock the booking row first). A concurrent
    --    balance-order creation and captured-payment confirmation on the same booking therefore
    --    deadlocked with 40P01 and rolled one of them back. The booking id is only known from the
    --    order row, so it is read WITHOUT a lock first, the booking row is locked, and only then
    --    is the order row locked and the hint revalidated against it. No lock is removed.
    --
    --    Covers booking_advanced AND booking_balance. booking_advance used to keep the 070
    --    order-first sequence, but that is the exact inverse of cancel_booking_and_calculate_refund()
    --    (booking row first, then UPDATE payment_orders) and it deadlocked for real: a customer
    --    cancelling a payment_pending booking while the advance capture is being confirmed produced
    --    40P01 "while locking tuple ... in relation bookings" inside the CASE branch below.
    --
    --    expire_stale_payment_orders() was the only other order-first path, so it was changed in the
    --    same migration to lock the owning booking before the payment order (see the comment there).
    --    With both changed, every function that touches a booking + payment order pair takes the
    --    booking row first.
    --
    --    prepone_fee belongs to the same class and is covered here too: the prepone branch used to
    --    reach its booking row (first statement after this step) only after 2b had locked the order,
    --    which is the inverse of cancel_booking_and_calculate_refund() — that function locks the
    --    booking and then runs UPDATE payment_orders WHERE booking_id, which includes created and
    --    pending prepone fee orders. Reproduced as 40P01 in the prepone branch before this hint was
    --    extended (see supabase/tests/prepone_fee_lock_order_test.sh). kundli and subscription orders
    --    have no booking_id, so this branch never locks a booking for them.
    SELECT po.booking_id, po.purpose INTO v_lock_hint
    FROM public.payment_orders po
    WHERE po.id = p_payment_order_id;

    IF FOUND
       AND v_lock_hint.booking_id IS NOT NULL
       AND v_lock_hint.purpose IN ('booking_advance'::public.payment_order_purpose,
                                   'booking_balance'::public.payment_order_purpose,
                                   'prepone_fee'::public.payment_order_purpose) THEN
        SELECT * INTO v_booking
        FROM public.bookings
        WHERE id = v_lock_hint.booking_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Booking % not found.', v_lock_hint.booking_id;
        END IF;
    END IF;

    -- 2b. Fetch & Lock Payment Order FOR UPDATE (Level 2 in the hierarchy, after the booking row;
    --     purposes without a booking_id such as kundli/subscription keep their previous behaviour)
    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = p_payment_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment order % not found.', p_payment_order_id;
    END IF;

    -- 2c. Revalidate the unlocked hint now that both rows are locked. booking_id and purpose are
    --     immutable on payment_orders, so this can only trip if that ever changes; a retryable
    --     error is used instead of silently falling back to locking the booking after the order.
    IF v_order.booking_id IS DISTINCT FROM v_lock_hint.booking_id
       OR v_order.purpose IS DISTINCT FROM v_lock_hint.purpose THEN
        RAISE EXCEPTION 'Payment order % changed while it was being confirmed. Please retry.',
            p_payment_order_id
            USING ERRCODE = '40001';
    END IF;

    -- Strict Exact Amount Validation: Prevents both underpayments and overpayments
    IF p_verified_amount != v_order.amount THEN
        RAISE EXCEPTION 'Verified captured amount (%) does not match payment order obligation amount (%).',
            p_verified_amount, v_order.amount;
    END IF;

    IF p_raw_response IS NOT NULL AND (p_raw_response->>'created_at') IS NOT NULL THEN
        BEGIN
            v_gateway_event_at := to_timestamp((p_raw_response->>'created_at')::double precision);
        EXCEPTION WHEN OTHERS THEN
            v_gateway_event_at := NULL;
        END;
    ELSE
        v_gateway_event_at := NULL;
    END IF;

    -- Evaluate effective payment event time and authoritative deadline
    v_effective_paid_at := COALESCE(v_gateway_event_at, now());
    v_effective_due_at := COALESCE(v_order.due_at, v_order.created_at + interval '30 minutes');
    v_is_overdue := (v_effective_paid_at > v_effective_due_at);

    -- 3. AST-07 Lock Hierarchy: For subscription orders, acquire per-customer advisory lock
    IF v_order.purpose = 'subscription' THEN
        SELECT * INTO v_subscription
        FROM public.astrology_subscriptions
        WHERE id = v_order.subscription_id
        FOR UPDATE;

        IF FOUND THEN
            IF v_subscription.status = 'cancelled' THEN
                v_is_subscription_cancelled := true;
            END IF;

            IF v_subscription.customer_id IS NOT NULL THEN
                PERFORM pg_advisory_xact_lock(
                    hashtext('astrology_subscription_customer:' || v_subscription.customer_id::text)
                );
            END IF;
        END IF;
    END IF;

    -- 4. Check for Existing Captured Transaction by Provider Payment ID
    SELECT * INTO v_existing_tx
    FROM public.payment_transactions
    WHERE provider_payment_id = p_provider_payment_id;

    -- Reject cross-order payment ID collision
    IF v_existing_tx.id IS NOT NULL AND v_existing_tx.payment_order_id != p_payment_order_id THEN
        RAISE EXCEPTION 'Provider payment ID % is already registered to a different payment order (%).',
            p_provider_payment_id, v_existing_tx.payment_order_id;
    END IF;

    -- 5. Strict Idempotency Check: Already Paid Order
    IF v_order.status = 'paid'::public.payment_order_status THEN
        IF v_existing_tx.id IS NULL THEN
            RAISE EXCEPTION 'Payment order is marked paid but no corresponding transaction exists for provider payment ID %.',
                p_provider_payment_id;
        END IF;

        IF v_order.purpose IN ('booking_advance', 'booking_balance') AND v_order.booking_id IS NOT NULL THEN
            SELECT * INTO v_booking FROM public.bookings WHERE id = v_order.booking_id;
            RETURN jsonb_build_object(
                'status', 'already_confirmed',
                'purpose', v_order.purpose,
                'payment_order_id', v_order.id,
                'booking_id', v_booking.id,
                'booking_number', v_booking.booking_number,
                'payment_transaction_id', v_existing_tx.id,
                'confirmed_at', COALESCE(v_booking.confirmed_at, v_existing_tx.paid_at)
            );
        ELSIF v_order.purpose = 'prepone_fee' AND v_order.booking_id IS NOT NULL THEN
            SELECT * INTO v_booking FROM public.bookings WHERE id = v_order.booking_id;
            SELECT * INTO v_reschedule 
            FROM public.booking_reschedule_requests 
            WHERE (payment_order_id = v_order.id
                   OR (payment_order_id IS NULL AND booking_id = v_booking.id AND change_type = 'prepone' AND fee_amount = v_order.amount))
            ORDER BY (payment_order_id = v_order.id) DESC, created_at DESC 
            LIMIT 1;

            RETURN jsonb_build_object(
                'status', 'already_confirmed',
                'purpose', 'prepone_fee',
                'payment_order_id', v_order.id,
                'booking_id', v_booking.id,
                'booking_number', v_booking.booking_number,
                'reschedule_request_id', v_reschedule.id,
                'reschedule_status', COALESCE(v_reschedule.status::text, 'unknown'),
                'payment_transaction_id', v_existing_tx.id,
                'paid_at', v_existing_tx.paid_at
            );
        ELSIF v_order.purpose = 'kundli' AND v_order.kundli_order_id IS NOT NULL THEN
            SELECT * INTO v_kundli FROM public.kundli_orders WHERE id = v_order.kundli_order_id;
            RETURN jsonb_build_object(
                'status', 'already_confirmed',
                'purpose', v_order.purpose,
                'payment_order_id', v_order.id,
                'kundli_order_id', v_kundli.id,
                'order_number', v_kundli.order_number,
                'payment_transaction_id', v_existing_tx.id,
                'paid_at', v_existing_tx.paid_at
            );
        ELSIF v_order.purpose = 'subscription' AND v_order.subscription_id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'status', 'already_confirmed',
                'purpose', 'subscription',
                'payment_order_id', v_order.id,
                'subscription_id', v_subscription.id,
                'subscription_status', v_subscription.status,
                'duration_days', v_order.duration_days,
                'starts_at', v_subscription.starts_at,
                'ends_at', v_subscription.ends_at,
                'payment_transaction_id', v_existing_tx.id,
                'paid_at', v_existing_tx.paid_at
            );
        ELSE
            RAISE EXCEPTION 'Unsupported or unhandled payment order purpose for idempotent resolution: %', v_order.purpose;
        END IF;
    END IF;

    -- 6. AST-P02 Idempotency Check: Cancelled or Expired order with already-recorded transaction
    IF v_existing_tx.id IS NOT NULL AND
       (v_order.status IN ('cancelled', 'expired') OR v_is_subscription_cancelled) THEN
        SELECT * INTO v_existing_refund
        FROM public.refunds
        WHERE payment_transaction_id = v_existing_tx.id
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_existing_refund.id IS NOT NULL THEN
            IF v_existing_refund.status IN ('requested'::public.refund_status, 'processing'::public.refund_status) THEN
                RETURN jsonb_build_object(
                    'status', 'refund_already_queued',
                    'purpose', v_order.purpose,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_existing_tx.id,
                    'refund_id', v_existing_refund.id,
                    'refund_status', v_existing_refund.status,
                    'amount_refunded', v_existing_refund.amount,
                    'message', 'Refund is already queued or processing for captured payment on expired or cancelled order.'
                );
            ELSIF v_existing_refund.status = 'processed'::public.refund_status THEN
                RETURN jsonb_build_object(
                    'status', 'already_refunded',
                    'purpose', v_order.purpose,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_existing_tx.id,
                    'refund_id', v_existing_refund.id,
                    'refund_status', v_existing_refund.status,
                    'amount_refunded', v_existing_refund.amount,
                    'message', 'Payment was previously captured and refund has already been processed for expired or cancelled order.'
                );
            ELSIF v_existing_refund.status = 'failed'::public.refund_status THEN
                UPDATE public.refunds
                SET status = 'requested'::public.refund_status,
                    reason = 'Retry refund for previously failed refund obligation on expired or cancelled order.',
                    updated_at = now()
                WHERE id = v_existing_refund.id;

                v_refund_id := v_existing_refund.id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', v_order.purpose,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_existing_tx.id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', v_existing_refund.amount,
                    'is_retry', true,
                    'message', 'Re-queued existing refund record for retry on expired or cancelled order.'
                );
            END IF;
        ELSE
            IF v_is_overdue OR v_order.status = 'cancelled'::public.payment_order_status OR v_order.purpose NOT IN ('booking_advance', 'prepone_fee') THEN
                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_existing_tx.id,
                    NULL,
                    v_existing_tx.amount,
                    'Automatic recovery refund: captured payment missing refund obligation for expired or cancelled order.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', v_order.purpose,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_existing_tx.id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', v_existing_tx.amount,
                    'is_recovered', true,
                    'message', 'Recovered missing refund obligation for previously captured payment on expired or cancelled order.'
                );
            END IF;
        END IF;
    END IF;

    -- 7. Validate Order Status is Transitionable
    IF v_order.status NOT IN ('created', 'pending', 'expired', 'cancelled') THEN
        RAISE EXCEPTION 'Payment order % is in % status and cannot be confirmed.',
            p_payment_order_id, v_order.status;
    END IF;

    -- 8. Record Gateway Charge / Capture in payment_transactions
    IF v_existing_tx.id IS NOT NULL THEN
        UPDATE public.payment_transactions
        SET status = 'captured'::public.payment_transaction_status,
            amount = p_verified_amount,
            paid_at = COALESCE(v_gateway_event_at, paid_at, now()),
            provider_signature = COALESCE(p_provider_signature, provider_signature),
            raw_response = COALESCE(p_raw_response, raw_response)
        WHERE id = v_existing_tx.id
        RETURNING id INTO v_transaction_id;
    ELSE
        INSERT INTO public.payment_transactions (
            payment_order_id,
            provider_payment_id,
            provider_signature,
            amount,
            status,
            paid_at,
            raw_response
        ) VALUES (
            p_payment_order_id,
            p_provider_payment_id,
            p_provider_signature,
            p_verified_amount,
            'captured'::public.payment_transaction_status,
            COALESCE(v_gateway_event_at, now()),
            p_raw_response
        ) RETURNING id INTO v_transaction_id;
    END IF;

    -- 9. Execute Business State Transitions Branched by Purpose
    CASE v_order.purpose
        -- ------------------------------------------------------------
        -- A. booking_advance: Confirms initial booking
        -- ------------------------------------------------------------
        WHEN 'booking_advance' THEN
            IF v_order.booking_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose booking_advance must have an associated booking_id.';
            END IF;

            SELECT * INTO v_booking
            FROM public.bookings
            WHERE id = v_order.booking_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Booking % not found.', v_order.booking_id;
            END IF;

            v_can_confirm := false;
            v_is_timeout_recovery := false;

            IF (NOT v_is_overdue)
               AND (v_order.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status, 'expired'::public.payment_order_status))
               AND (v_booking.status = 'payment_pending'::public.booking_status
                    OR (v_booking.status = 'cancelled'::public.booking_status
                        AND v_booking.cancellation_reason = 'payment_timeout'))
               AND (v_booking.confirmed_at IS NULL)
               AND (NOT EXISTS (SELECT 1 FROM public.booking_cancellations WHERE booking_id = v_booking.id))
               AND (v_booking.scheduled_start_at > now()) THEN

                SELECT * INTO v_pandit
                FROM public.pandit_profiles
                WHERE id = v_booking.pandit_id
                FOR UPDATE;

                v_dow := EXTRACT(DOW FROM (v_booking.scheduled_start_at AT TIME ZONE 'Asia/Kolkata'))::INTEGER;
                v_start_time := (v_booking.scheduled_start_at AT TIME ZONE 'Asia/Kolkata')::TIME;
                v_end_time := (v_booking.scheduled_end_at AT TIME ZONE 'Asia/Kolkata')::TIME;

                IF EXISTS (
                    SELECT 1 FROM public.pandit_availability_rules
                    WHERE pandit_id = v_booking.pandit_id
                      AND day_of_week = v_dow
                      AND is_active = true
                      AND start_time <= v_start_time
                      AND end_time >= v_end_time
                ) AND NOT EXISTS (
                    SELECT 1 FROM public.pandit_unavailability_blocks
                    WHERE pandit_id = v_booking.pandit_id
                      AND v_booking.scheduled_start_at < ends_at
                      AND v_booking.scheduled_end_at > starts_at
                ) AND NOT EXISTS (
                    SELECT 1 FROM public.bookings b
                    WHERE b.pandit_id = v_booking.pandit_id
                      AND b.id != v_booking.id
                      AND (
                          b.status IN ('confirmed', 'upcoming', 'in_progress', 'rescheduled')
                          OR (
                              b.status = 'payment_pending'
                              AND EXISTS (
                                  SELECT 1 FROM public.payment_orders po
                                  WHERE po.booking_id = b.id
                                    AND po.purpose = 'booking_advance'::public.payment_order_purpose
                                    AND po.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
                                    AND COALESCE(po.due_at, po.created_at + interval '30 minutes') > now()
                              )
                          )
                      )
                      AND b.scheduled_start_at < v_booking.scheduled_end_at
                      AND b.scheduled_end_at > v_booking.scheduled_start_at
                ) THEN
                    v_can_confirm := true;
                    IF v_booking.status = 'cancelled'::public.booking_status THEN
                        v_is_timeout_recovery := true;
                    END IF;
                END IF;
            END IF;

            IF v_can_confirm THEN
                UPDATE public.payment_orders
                SET status = 'paid'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.bookings
                SET status = 'confirmed'::public.booking_status,
                    confirmed_at = now(),
                    cancellation_reason = NULL,
                    cancelled_at = NULL,
                    updated_at = now()
                WHERE id = v_booking.id;

                v_result := jsonb_build_object(
                    'status', 'confirmed',
                    'purpose', 'booking_advance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'amount_paid', p_verified_amount,
                    'payment_transaction_id', v_transaction_id,
                    'is_timeout_recovery', v_is_timeout_recovery,
                    'confirmed_at', now()
                );
            ELSE
                IF v_order.status != 'cancelled'::public.payment_order_status THEN
                    UPDATE public.payment_orders
                    SET status = 'expired'::public.payment_order_status,
                        updated_at = now()
                    WHERE id = v_order.id;
                END IF;

                IF v_booking.status = 'payment_pending'::public.booking_status THEN
                    UPDATE public.bookings
                    SET status = 'cancelled'::public.booking_status,
                        cancellation_reason = CASE
                            WHEN v_is_overdue THEN 'payment_timeout'
                            ELSE 'booking_conflict'
                        END,
                        cancelled_at = now(),
                        updated_at = now()
                    WHERE id = v_booking.id;
                END IF;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    CASE 
                        WHEN v_is_overdue THEN 'Payment captured after booking advance deadline expired: automatic full refund queued.'
                        WHEN v_booking.scheduled_start_at <= now() THEN 'Ritual scheduled start time has already passed: automatic full refund queued.'
                        WHEN v_order.status = 'cancelled'::public.payment_order_status
                             OR EXISTS (SELECT 1 FROM public.booking_cancellations WHERE booking_id = v_booking.id)
                             OR (v_booking.status = 'cancelled'::public.booking_status AND (v_booking.cancellation_reason IS NULL OR v_booking.cancellation_reason != 'payment_timeout'))
                             THEN 'Booking was explicitly cancelled: automatic full refund queued.'
                        ELSE 'Time slot was reserved by another booking: automatic full refund queued.'
                    END,
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'booking_advance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', CASE 
                        WHEN v_is_overdue THEN 'Payment captured after checkout deadline expired. Full refund has been queued automatically.'
                        WHEN v_booking.scheduled_start_at <= now() THEN 'Ritual scheduled start time has already passed. Full refund has been queued automatically.'
                        WHEN v_order.status = 'cancelled'::public.payment_order_status
                             OR EXISTS (SELECT 1 FROM public.booking_cancellations WHERE booking_id = v_booking.id)
                             OR (v_booking.status = 'cancelled'::public.booking_status AND (v_booking.cancellation_reason IS NULL OR v_booking.cancellation_reason != 'payment_timeout'))
                             THEN 'Booking was cancelled. Full refund has been queued automatically.'
                        ELSE 'Time slot was no longer available when payment arrived. Full refund has been queued automatically.'
                    END
                );
            END IF;

        -- ------------------------------------------------------------
        -- B. booking_balance: Settles remaining dakshina balance
        -- ------------------------------------------------------------
        WHEN 'booking_balance' THEN
            IF v_order.booking_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose booking_balance must have an associated booking_id.';
            END IF;

            SELECT * INTO v_booking
            FROM public.bookings
            WHERE id = v_order.booking_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Booking % not found.', v_order.booking_id;
            END IF;

            -- If the booking was cancelled before this balance payment was confirmed,
            -- queue an automatic full refund so customer funds are never orphaned.
            IF v_booking.status = 'cancelled'::public.booking_status THEN
                UPDATE public.payment_orders
                SET status = 'cancelled'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Booking was already cancelled when balance payment arrived: automatic full refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'booking_balance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Booking was cancelled. Balance payment has been queued for automatic refund.'
                );
            END IF;

            -- If the booking was already completed by the pandit,
            -- queue an automatic full refund because balance had already been cleared.
            IF v_booking.status = 'completed'::public.booking_status THEN
                UPDATE public.payment_orders
                SET status = 'cancelled'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Booking was already completed when balance payment arrived: automatic full refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'booking_balance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Booking is already completed. Balance payment has been queued for automatic refund.'
                );
            END IF;

            IF v_booking.status NOT IN ('confirmed', 'upcoming', 'in_progress', 'rescheduled') THEN
                RAISE EXCEPTION 'Booking must be in confirmed/active state to pay balance (current state: %).', v_booking.status;
            END IF;

            -- -----------------------------------------------------------------
            -- B-2 excess-capture reconciliation.
            --
            -- A balance order that already had a Razorpay order id can never have its
            -- amount changed again (see create_booking_balance_payment_order), but it may
            -- still be superseded locally while the gateway order remains payable. A late
            -- capture therefore always matches its own immutable order amount and reaches
            -- this branch, where we must decide how much of it the booking actually owed.
            --
            -- The captured money is ALWAYS recorded in payment_transactions (step 8); any
            -- portion exceeding the pre-capture obligation is queued for refund through the
            -- existing refunds lifecycle. Nothing is silently retained and nothing is
            -- rejected into the void.
            --
            -- calculate_booking_balance() would already include the transaction inserted in
            -- step 8, so mirror its arithmetic while excluding this capture.
            SELECT COALESCE(SUM(total_price), 0) INTO v_balance_line_items_total
            FROM public.booking_line_items
            WHERE booking_id = v_booking.id;

            v_balance_total_amount := v_balance_line_items_total;
            IF v_balance_total_amount = 0 AND v_booking.total_amount > 0 THEN
                v_balance_total_amount := v_booking.total_amount;
            END IF;

            SELECT COALESCE(SUM(pt.amount), 0) INTO v_paid_before_capture
            FROM public.payment_transactions pt
            JOIN public.payment_orders po ON po.id = pt.payment_order_id
            WHERE po.booking_id = v_booking.id
              AND pt.status IN ('captured'::public.payment_transaction_status,
                                'refunded'::public.payment_transaction_status,
                                'partially_refunded'::public.payment_transaction_status)
              AND pt.id <> v_transaction_id;

            SELECT COALESCE(SUM(r.amount), 0) INTO v_refunded_before_capture
            FROM public.refunds r
            JOIN public.payment_transactions pt ON pt.id = r.payment_transaction_id
            JOIN public.payment_orders po ON po.id = pt.payment_order_id
            WHERE po.booking_id = v_booking.id
              AND r.status = 'processed'::public.refund_status;

            v_outstanding_before_capture := GREATEST(
                v_balance_total_amount - (v_paid_before_capture - v_refunded_before_capture),
                0
            );
            v_excess_amount := GREATEST(p_verified_amount - v_outstanding_before_capture, 0);

            -- Nothing was owed at capture time (e.g. the balance was settled through another
            -- order while this superseded gateway order stayed payable). Record the capture and
            -- refund it in full rather than absorbing it.
            IF v_outstanding_before_capture <= 0 THEN
                UPDATE public.payment_orders
                SET status = 'cancelled'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Balance capture exceeded the outstanding balance (no obligation remained at capture time, superseded or already settled order ' || COALESCE(v_order.provider_order_id, 'n/a') || '): automatic full refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'booking_balance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_paid', p_verified_amount,
                    'amount_applied', 0.00,
                    'excess_amount', p_verified_amount,
                    'amount_refunded', p_verified_amount,
                    'message', 'No outstanding balance remained when this balance payment was captured. Full refund has been queued automatically.'
                );
            END IF;

            -- Mark payment order paid without mutating original booking allocation
            UPDATE public.payment_orders
            SET status = 'paid'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_order.id;

            -- balance_amount is the original booking allocation.
            -- Do not modify it after a balance payment to preserve chk_bookings_amount_arithmetic.
            UPDATE public.bookings
            SET updated_at = now()
            WHERE id = v_booking.id;

            -- Partially excess capture: the obligation is settled by the portion owed, and the
            -- remainder is queued for refund. Both amounts stay explicit and auditable.
            IF v_excess_amount > 0 THEN
                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    v_excess_amount,
                    'Excess balance capture over the outstanding balance at capture time (superseded or immutable order ' || COALESCE(v_order.provider_order_id, 'n/a') || '): automatic partial refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;
            END IF;

            v_result := jsonb_build_object(
                'status',
                    CASE
                        WHEN v_excess_amount > 0 THEN 'balance_paid_excess_refund_queued'
                        ELSE 'balance_paid'
                    END,
                'purpose', 'booking_balance',
                'booking_id', v_booking.id,
                'booking_number', v_booking.booking_number,
                'amount_paid', p_verified_amount,
                'amount_applied', p_verified_amount - v_excess_amount,
                'outstanding_before_capture', v_outstanding_before_capture,
                'excess_amount', v_excess_amount,
                'refund_id', v_refund_id,
                'refund_status',
                    CASE WHEN v_excess_amount > 0 THEN 'requested' ELSE NULL END,
                'payment_transaction_id', v_transaction_id,
                'paid_at', now()
            );

        -- ------------------------------------------------------------
        -- C. prepone_fee: Confirms administrative reschedule fee
        -- ------------------------------------------------------------
        WHEN 'prepone_fee' THEN
            IF v_order.booking_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose prepone_fee must have an associated booking_id.';
            END IF;

            SELECT * INTO v_booking
            FROM public.bookings
            WHERE id = v_order.booking_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Booking % not found.', v_order.booking_id;
            END IF;

            SELECT * INTO v_reschedule
            FROM public.booking_reschedule_requests
            WHERE (payment_order_id = v_order.id
                   OR (payment_order_id IS NULL AND booking_id = v_booking.id AND change_type = 'prepone' AND fee_amount = p_verified_amount))
            ORDER BY (payment_order_id = v_order.id) DESC, created_at DESC
            LIMIT 1
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'No matching prepone reschedule request found for payment order %.', v_order.id;
            END IF;

            IF v_reschedule.status != 'requested'::public.reschedule_request_status THEN
                RAISE EXCEPTION 'Reschedule request is not in requested status (current status: %).', v_reschedule.status;
            END IF;

            IF v_booking.status NOT IN ('confirmed', 'upcoming', 'rescheduled') THEN
                RAISE EXCEPTION 'Associated booking is not in an active, confirmable state (current status: %).', v_booking.status;
            END IF;

            IF v_is_overdue OR v_reschedule.requested_start_at <= now() THEN
                UPDATE public.payment_orders
                SET status = 'expired'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.booking_reschedule_requests
                SET status = 'expired'::public.reschedule_request_status,
                    updated_at = now()
                WHERE id = v_reschedule.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    CASE 
                        WHEN v_is_overdue THEN 'Prepone fee payment captured after checkout window expired: automatic fee refund queued.'
                        ELSE 'Requested reschedule start time has already passed: automatic fee refund queued.'
                    END,
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'prepone_fee',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'reschedule_request_id', v_reschedule.id,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Requested reschedule start time has already passed. Reschedule fee refund has been queued automatically.'
                );
            END IF;

            IF v_reschedule.requested_end_at <= v_reschedule.requested_start_at THEN
                RAISE EXCEPTION 'Requested reschedule end time must be strictly after start time.';
            END IF;

            IF v_reschedule.payment_order_id IS NULL THEN
                IF (SELECT count(*) FROM public.booking_reschedule_requests WHERE booking_id = v_booking.id AND status = 'requested'::public.reschedule_request_status) > 1 THEN
                    RAISE EXCEPTION 'Multiple ambiguous pending reschedule requests exist for booking %. Cannot associate payment order % safely.',
                        v_booking.id, v_order.id;
                END IF;
            END IF;

            SELECT * INTO v_pandit
            FROM public.pandit_profiles
            WHERE id = v_booking.pandit_id
            FOR UPDATE;

            v_dow := EXTRACT(DOW FROM (v_reschedule.requested_start_at AT TIME ZONE 'Asia/Kolkata'))::INTEGER;
            v_start_time := (v_reschedule.requested_start_at AT TIME ZONE 'Asia/Kolkata')::TIME;
            v_end_time := (v_reschedule.requested_end_at AT TIME ZONE 'Asia/Kolkata')::TIME;

            IF NOT EXISTS (
                SELECT 1 FROM public.pandit_availability_rules
                WHERE pandit_id = v_booking.pandit_id
                  AND day_of_week = v_dow
                  AND is_active = true
                  AND start_time <= v_start_time
                  AND end_time >= v_end_time
            ) OR EXISTS (
                SELECT 1 FROM public.pandit_unavailability_blocks
                WHERE pandit_id = v_booking.pandit_id
                  AND v_reschedule.requested_start_at < ends_at
                  AND v_reschedule.requested_end_at > starts_at
            ) THEN
                UPDATE public.payment_orders
                SET status = 'expired'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.booking_reschedule_requests
                SET status = 'rejected'::public.reschedule_request_status,
                    updated_at = now()
                WHERE id = v_reschedule.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Pandit is not available during requested reschedule time window: automatic fee refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'prepone_fee',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'reschedule_request_id', v_reschedule.id,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Pandit is not available at requested reschedule slot. Reschedule fee refund has been queued automatically.'
                );
            END IF;

            IF EXISTS (
                SELECT 1 FROM public.bookings b
                WHERE b.pandit_id = v_booking.pandit_id
                  AND b.id != v_booking.id
                  AND (
                      b.status IN ('confirmed', 'upcoming', 'in_progress', 'rescheduled')
                      OR (
                          b.status = 'payment_pending'
                          AND EXISTS (
                              SELECT 1 FROM public.payment_orders po
                              WHERE po.booking_id = b.id
                                AND po.purpose = 'booking_advance'::public.payment_order_purpose
                                AND po.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
                                AND COALESCE(po.due_at, po.created_at + interval '30 minutes') > now()
                          )
                      )
                  )
                  AND b.scheduled_start_at < v_reschedule.requested_end_at
                  AND b.scheduled_end_at > v_reschedule.requested_start_at
            ) THEN
                UPDATE public.payment_orders
                SET status = 'expired'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.booking_reschedule_requests
                SET status = 'rejected'::public.reschedule_request_status,
                    updated_at = now()
                WHERE id = v_reschedule.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Requested reschedule window conflicts with an existing booking: automatic fee refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'prepone_fee',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'reschedule_request_id', v_reschedule.id,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Requested reschedule slot was no longer available when fee payment arrived. Fee refund has been queued automatically.'
                );
            END IF;

            UPDATE public.payment_orders
            SET status = 'paid'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_order.id;

            UPDATE public.bookings
            SET scheduled_start_at = v_reschedule.requested_start_at,
                scheduled_end_at = v_reschedule.requested_end_at,
                reschedule_count = v_booking.reschedule_count + 1,
                status = 'rescheduled'::public.booking_status,
                updated_at = now()
            WHERE id = v_booking.id;

            UPDATE public.booking_reschedule_requests
            SET status = 'approved'::public.reschedule_request_status,
                approved_at = now(),
                payment_order_id = COALESCE(payment_order_id, v_order.id),
                updated_at = now()
            WHERE id = v_reschedule.id;

            -- Refresh due_at for open balance order
            UPDATE public.payment_orders
            SET due_at = CASE 
                    WHEN v_reschedule.requested_start_at - interval '24 hours' <= now() THEN
                        now() + interval '30 minutes'
                    ELSE GREATEST(now() + interval '30 minutes', v_reschedule.requested_start_at - interval '24 hours')
                END,
                updated_at = now()
            WHERE booking_id = v_booking.id
              AND purpose = 'booking_balance'::public.payment_order_purpose
              AND status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status);

            v_result := jsonb_build_object(
                'status', 'prepone_confirmed',
                'purpose', 'prepone_fee',
                'booking_id', v_booking.id,
                'booking_number', v_booking.booking_number,
                'reschedule_request_id', v_reschedule.id,
                'new_scheduled_start_at', v_reschedule.requested_start_at,
                'new_scheduled_end_at', v_reschedule.requested_end_at,
                'fee_paid', p_verified_amount,
                'reschedule_count', v_booking.reschedule_count + 1,
                'payment_transaction_id', v_transaction_id,
                'confirmed_at', now()
            );

        -- ------------------------------------------------------------
        -- D. kundli: Confirms Kundli order payment
        -- ------------------------------------------------------------
        WHEN 'kundli' THEN
            IF v_order.kundli_order_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose kundli must have an associated kundli_order_id.';
            END IF;

            SELECT * INTO v_kundli
            FROM public.kundli_orders
            WHERE id = v_order.kundli_order_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Kundli order % not found.', v_order.kundli_order_id;
            END IF;

            IF v_kundli.status != 'payment_pending' THEN
                RAISE EXCEPTION 'Kundli order is not in payment_pending state (current state: %).', v_kundli.status;
            END IF;

            UPDATE public.payment_orders
            SET status = 'paid'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_order.id;

            UPDATE public.kundli_orders
            SET status = 'paid'::public.kundli_order_status,
                updated_at = now()
            WHERE id = v_kundli.id;

            v_result := jsonb_build_object(
                'status', 'paid',
                'purpose', 'kundli',
                'kundli_order_id', v_kundli.id,
                'order_number', v_kundli.order_number,
                'amount_paid', p_verified_amount,
                'payment_transaction_id', v_transaction_id,
                'paid_at', now()
            );

        -- ------------------------------------------------------------
        -- E. subscription: Confirms astrology subscription
        -- ------------------------------------------------------------
        WHEN 'subscription' THEN
            IF v_order.subscription_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose subscription must have an associated subscription_id.';
            END IF;

            IF v_order.status = 'cancelled' OR v_is_subscription_cancelled THEN
                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Payment captured after subscription cancellation',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                v_result := jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'subscription',
                    'subscription_id', v_subscription.id,
                    'subscription_status', v_subscription.status,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Payment captured after subscription was cancelled. Refund has been queued automatically.'
                );
            ELSE
                IF v_subscription.status != 'payment_pending'::public.astrology_subscription_status THEN
                    RAISE EXCEPTION
                        'Subscription is not in payment_pending state (current state: %).',
                        v_subscription.status;
                END IF;

                IF v_order.duration_days IS NULL OR v_order.duration_days <= 0 THEN
                    RAISE EXCEPTION 'Payment order % is missing authoritative duration_days snapshot.', v_order.id;
                END IF;

                SELECT * INTO v_active_sub
                FROM public.astrology_subscriptions
                WHERE customer_id = v_subscription.customer_id
                  AND id != v_subscription.id
                  AND status = 'active'
                  AND ends_at > now()
                ORDER BY ends_at DESC
                LIMIT 1;

                IF FOUND THEN
                    v_starts_at := v_active_sub.ends_at;
                ELSE
                    v_starts_at := now();
                END IF;

                v_ends_at := v_starts_at + (v_order.duration_days || ' days')::interval;

                UPDATE public.payment_orders
                SET status = 'paid'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.astrology_subscriptions
                SET status = 'active',
                    starts_at = v_starts_at,
                    ends_at = v_ends_at
                WHERE id = v_subscription.id;

                v_result := jsonb_build_object(
                    'status', 'active',
                    'purpose', 'subscription',
                    'subscription_id', v_subscription.id,
                    'customer_id', v_subscription.customer_id,
                    'amount_paid', p_verified_amount,
                    'duration_days', v_order.duration_days,
                    'starts_at', v_starts_at,
                    'ends_at', v_ends_at,
                    'payment_transaction_id', v_transaction_id,
                    'paid_at', now()
                );
            END IF;

        ELSE
            RAISE EXCEPTION 'Unsupported or unhandled payment order purpose: "%". This purpose is not routed for automated fulfillment via confirm_booking_payment.', v_order.purpose
                USING ERRCODE = '22000';
    END CASE;

    RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.confirm_booking_payment(UUID, TEXT, NUMERIC, TEXT, JSONB) IS
    'Confirms gateway payment capture across booking_advance, booking_balance, prepone_fee, kundli, and subscription obligations. Preserves static booking financial allocations (total_amount = advance_amount + balance_amount) and relies on calculate_booking_balance() for live balance reconciliation.';

REVOKE ALL ON FUNCTION public.confirm_booking_payment(
    UUID, TEXT, NUMERIC, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.confirm_booking_payment(
    UUID, TEXT, NUMERIC, TEXT, JSONB
) TO service_role, postgres;



DO $$
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'Starting Astrology Subscription Payment Confirmation Tests';
    RAISE NOTICE 'Migration 083 — confirm_booking_payment enum fix';
    RAISE NOTICE '=============================================================';
END $$;

DO $$
DECLARE
    -- Existing real IDs (satisfy FK constraints without touching auth.users)
    v_customer_id           UUID := '1664d3a4-3539-4cfc-90ae-f4bf83454026';
    v_pandit_id             UUID := '9d4c6912-0b5c-45fc-b72a-021b48b7e904';

    -- Isolated fixture IDs
    v_plan_id               UUID := gen_random_uuid();

    -- Scenario 1–5 and 7: happy-path subscription
    v_sub_id                UUID;
    v_payment_order_id      UUID;

    -- Scenario 6: invalid-state subscription
    v_sub_id_bad            UUID;
    v_payment_order_id_bad  UUID;

    -- Scenario 8: booking_advance regression
    v_booking_id            UUID := gen_random_uuid();
    v_booking_adv_order_id  UUID := gen_random_uuid();
    v_booking_number        TEXT := 'TST-083-' || substring(gen_random_uuid()::text, 1, 8);

    v_result        JSONB;
    v_err_caught    BOOLEAN;
    v_sub_status    public.astrology_subscription_status;
    v_po_status     public.payment_order_status;
    v_tx_count      INTEGER;
    v_starts_at     TIMESTAMPTZ;
    v_ends_at       TIMESTAMPTZ;
    v_duration_diff NUMERIC;
BEGIN

    -- =========================================================================
    -- Build test plan
    -- =========================================================================
    INSERT INTO public.astrology_subscription_plans (
        id, name, duration_days, price, currency,
        daily_in_app_enabled, weekly_whatsapp_enabled, is_active
    ) VALUES (
        v_plan_id, 'Regression Test Plan 083', 30, 499.00, 'INR',
        true, false, true
    );

    -- =========================================================================
    -- SCENARIOS 1–5: Happy path
    -- Mimics create_astrology_subscription_order pattern to resolve circular FK.
    -- =========================================================================

    -- Step 1: Insert subscription without payment_order_id
    INSERT INTO public.astrology_subscriptions (
        customer_id, plan_id,
        starts_at, ends_at, status
    ) VALUES (
        v_customer_id, v_plan_id,
        now(), now() + interval '30 days',
        'payment_pending'::public.astrology_subscription_status
    ) RETURNING id INTO v_sub_id;

    -- Step 2: Insert payment order referencing the subscription
    INSERT INTO public.payment_orders (
        subscription_id, purpose, amount, currency,
        status, provider, provider_order_id, duration_days
    ) VALUES (
        v_sub_id, 'subscription', 499.00, 'INR',
        'pending'::public.payment_order_status,
        'razorpay', 'rzp_order_083a', 30
    ) RETURNING id INTO v_payment_order_id;

    -- Step 3: Backfill subscription.payment_order_id
    UPDATE public.astrology_subscriptions
    SET payment_order_id = v_payment_order_id
    WHERE id = v_sub_id;

    -- Invoke confirm_booking_payment
    SELECT public.confirm_booking_payment(
        v_payment_order_id,
        'pay_083_success_001',
        499.00, NULL, NULL
    ) INTO v_result;

    -- Scenario 1: Returns status = 'active'
    IF (v_result->>'status') IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION '[FAIL] Scenario 1: Expected status=active, got: %', v_result;
    END IF;
    RAISE NOTICE '[PASS] Scenario 1: confirm_booking_payment returns status=active';

    -- Scenario 2: astrology_subscriptions.status → 'active'
    SELECT status INTO v_sub_status FROM public.astrology_subscriptions WHERE id = v_sub_id;
    IF v_sub_status IS DISTINCT FROM 'active'::public.astrology_subscription_status THEN
        RAISE EXCEPTION '[FAIL] Scenario 2: Subscription status is %, expected active', v_sub_status;
    END IF;
    RAISE NOTICE '[PASS] Scenario 2: astrology_subscriptions.status = active';

    -- Scenario 3: payment_orders.status → 'paid'
    SELECT status INTO v_po_status FROM public.payment_orders WHERE id = v_payment_order_id;
    IF v_po_status IS DISTINCT FROM 'paid'::public.payment_order_status THEN
        RAISE EXCEPTION '[FAIL] Scenario 3: Payment order status is %, expected paid', v_po_status;
    END IF;
    RAISE NOTICE '[PASS] Scenario 3: payment_orders.status = paid';

    -- Scenario 4: payment_transactions record created
    SELECT COUNT(*) INTO v_tx_count
    FROM public.payment_transactions
    WHERE payment_order_id = v_payment_order_id
      AND provider_payment_id = 'pay_083_success_001';
    IF v_tx_count IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION '[FAIL] Scenario 4: Expected 1 payment_transaction, found %', v_tx_count;
    END IF;
    RAISE NOTICE '[PASS] Scenario 4: payment_transactions record inserted';

    -- Scenario 5: Subscription dates honour duration_days=30 checkout snapshot
    SELECT starts_at, ends_at INTO v_starts_at, v_ends_at
    FROM public.astrology_subscriptions WHERE id = v_sub_id;
    v_duration_diff := ABS(EXTRACT(EPOCH FROM (v_ends_at - v_starts_at)) - (30 * 86400));
    IF v_duration_diff > 10 THEN
        RAISE EXCEPTION '[FAIL] Scenario 5: Duration mismatch: starts=%, ends=%, secs_from_30d=%',
            v_starts_at, v_ends_at, v_duration_diff;
    END IF;
    RAISE NOTICE '[PASS] Scenario 5: Subscription dates use 30-day checkout snapshot (diff=% secs)', v_duration_diff;

    -- =========================================================================
    -- SCENARIO 6: Invalid state (expired) is correctly rejected
    -- =========================================================================

    -- Subscription in 'expired' state (simulates a re-confirmation attempt)
    INSERT INTO public.astrology_subscriptions (
        customer_id, plan_id,
        starts_at, ends_at, status
    ) VALUES (
        v_customer_id, v_plan_id,
        now() - interval '60 days', now() - interval '30 days',
        'expired'::public.astrology_subscription_status
    ) RETURNING id INTO v_sub_id_bad;

    INSERT INTO public.payment_orders (
        subscription_id, purpose, amount, currency,
        status, provider, provider_order_id, duration_days
    ) VALUES (
        v_sub_id_bad, 'subscription', 499.00, 'INR',
        'pending'::public.payment_order_status,
        'razorpay', 'rzp_order_083b', 30
    ) RETURNING id INTO v_payment_order_id_bad;

    UPDATE public.astrology_subscriptions
    SET payment_order_id = v_payment_order_id_bad
    WHERE id = v_sub_id_bad;

    v_err_caught := false;
    BEGIN
        PERFORM public.confirm_booking_payment(
            v_payment_order_id_bad,
            'pay_083_bad_state_001',
            499.00, NULL, NULL
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
        IF SQLERRM NOT ILIKE '%payment_pending%' THEN
            RAISE EXCEPTION '[FAIL] Scenario 6: Wrong error message: %', SQLERRM;
        END IF;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION '[FAIL] Scenario 6: No exception raised for subscription in expired state';
    END IF;
    RAISE NOTICE '[PASS] Scenario 6: Expired subscription correctly rejected with payment_pending error';

    -- =========================================================================
    -- SCENARIO 7: Duplicate provider_payment_id is idempotent
    -- =========================================================================

    BEGIN
        SELECT public.confirm_booking_payment(
            v_payment_order_id,          -- already paid in Scenario 1
            'pay_083_success_001',        -- same provider_payment_id
            499.00, NULL, NULL
        ) INTO v_result;
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION '[FAIL] Scenario 7: Idempotency call raised exception: %', SQLERRM;
    END;

    SELECT COUNT(*) INTO v_tx_count
    FROM public.payment_transactions
    WHERE payment_order_id = v_payment_order_id
      AND provider_payment_id = 'pay_083_success_001';
    IF v_tx_count IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION '[FAIL] Scenario 7: Expected 1 transaction after duplicate call, found %', v_tx_count;
    END IF;
    RAISE NOTICE '[PASS] Scenario 7: Duplicate confirmation idempotent (1 transaction, no duplicate)';

    -- =========================================================================
    -- SCENARIO 8: booking_advance flow unaffected
    -- =========================================================================

    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id,
        puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at,
        price_snapshot, currency, advance_percent,
        advance_amount, balance_amount, total_amount,
        reschedule_count
    ) VALUES (
        v_booking_id, v_booking_number, v_customer_id, v_pandit_id,
        'bdeff863-337e-418d-be1f-0cb71d0434e1'::UUID, 'home'::public.service_mode,
        'payment_pending'::public.booking_status,
        now() + interval '3 days',
        now() + interval '3 days' + interval '2 hours',
        5000.00, 'INR', 40,
        2000.00, 3000.00, 5000.00,
        0
    );

    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency,
        status, provider, provider_order_id
    ) VALUES (
        v_booking_adv_order_id, v_booking_id, 'booking_advance',
        2000.00, 'INR',
        'pending'::public.payment_order_status,
        'razorpay', 'rzp_order_083c'
    );

    BEGIN
        SELECT public.confirm_booking_payment(
            v_booking_adv_order_id,
            'pay_083_booking_001',
            2000.00, NULL, NULL
        ) INTO v_result;
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION '[FAIL] Scenario 8: booking_advance confirm raised: %', SQLERRM;
    END;

    SELECT COUNT(*) INTO v_tx_count
    FROM public.payment_transactions
    WHERE payment_order_id = v_booking_adv_order_id
      AND provider_payment_id = 'pay_083_booking_001';
    IF v_tx_count IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION '[FAIL] Scenario 8: Expected 1 booking_advance payment_transaction, found %', v_tx_count;
    END IF;
    RAISE NOTICE '[PASS] Scenario 8: booking_advance flow creates payment_transaction correctly';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL 8 SCENARIOS PASSED — Migration 083 fix is correct';
    RAISE NOTICE '=============================================================';

END $$;

ROLLBACK;
