-- =============================================================================
-- Test Script: booking_balance_payment_confirmation_test.sql
-- Description: Complete SQL-level integration test suite for Migration 070
--              (Remediation for confirm_booking_payment booking_balance branch).
--              Executed inside an explicit transaction block that rolls back.
--              Guarantees zero persistent state or production mutation.
--
-- Prerequisites:
--   Can be executed in Supabase SQL Editor or psql against any database
--   containing KashiVeda schema through Migration 062/069.
-- =============================================================================

BEGIN;

DO $$
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'Starting Booking Balance Confirmation SQL Integration Tests';
    RAISE NOTICE '=============================================================';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 1: Apply Migration 070 Function Definition
-- -----------------------------------------------------------------------------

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
BEGIN
    -- 1. Input Validation: Verified captured amount is strictly required and positive
    IF p_payment_order_id IS NULL OR p_provider_payment_id IS NULL OR p_verified_amount IS NULL THEN
        RAISE EXCEPTION 'Payment order ID, provider payment ID, and verified captured amount are strictly required.';
    END IF;

    IF p_verified_amount <= 0 THEN
        RAISE EXCEPTION 'Verified payment amount must be strictly greater than zero.';
    END IF;

    -- 2. Fetch & Lock Payment Order FOR UPDATE (Level 1 Lock in hierarchy)
    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = p_payment_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment order % not found.', p_payment_order_id;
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

            v_result := jsonb_build_object(
                'status', 'balance_paid',
                'purpose', 'booking_balance',
                'booking_id', v_booking.id,
                'booking_number', v_booking.booking_number,
                'amount_paid', p_verified_amount,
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
                IF v_subscription.status != 'pending_payment' THEN
                    RAISE EXCEPTION 'Subscription is not in pending_payment state (current state: %).', v_subscription.status;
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
                    ends_at = v_ends_at,
                    updated_at = now()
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



-- -----------------------------------------------------------------------------
-- SECTION 2: Create Test Fixtures & Run Scenarios
-- -----------------------------------------------------------------------------

DO $$
DECLARE
    -- User & Profile IDs
    v_user_customer UUID := gen_random_uuid();
    v_user_pandit   UUID := gen_random_uuid();
    v_pandit_id     UUID := gen_random_uuid();
    v_puja_id       UUID := gen_random_uuid();
    v_cat_id        UUID := gen_random_uuid();

    -- Booking & Order IDs for Scenario A (Balance payment)
    v_booking_a         UUID := gen_random_uuid();
    v_advance_order_a   UUID := gen_random_uuid();
    v_balance_order_a   UUID := gen_random_uuid();
    v_advance_tx_a      UUID := gen_random_uuid();

    -- Order & Booking for Cancelled scenario
    v_booking_can       UUID := gen_random_uuid();
    v_balance_order_can UUID := gen_random_uuid();

    -- Order & Booking for Completed scenario
    v_booking_cmp       UUID := gen_random_uuid();
    v_balance_order_cmp UUID := gen_random_uuid();

    -- Order & Booking for Advance scenario
    v_booking_adv       UUID := gen_random_uuid();
    v_advance_order_adv UUID := gen_random_uuid();

    -- Test Variables
    v_result JSONB;
    v_calc_balance JSONB;
    v_booking_rec RECORD;
    v_order_rec RECORD;
    v_tx_rec RECORD;
    v_refund_rec RECORD;
    v_err_caught BOOLEAN := false;
    v_tx_count INT;
BEGIN
    -- 2.1 Puja Category & Master Puja
    INSERT INTO public.puja_categories (id, name, slug)
    VALUES (v_cat_id, 'Incident Test Category', 'incident-test-cat-' || substr(gen_random_uuid()::text, 1, 8));

    INSERT INTO public.puja_services (
        id, category_id, name, description, default_duration_minutes, allowed_modes, is_active
    ) VALUES (
        v_puja_id, v_cat_id, 'Kashi Maha Abhishek Test', 'Incident verification ritual', 90,
        ARRAY['home', 'temple', 'remote']::public.service_mode[], true
    );

    -- 2.2 Profiles
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES 
        (v_user_customer, 'Test Devotee Sharma', 'devotee.sharma@test.kashiveda.org', 'active'),
        (v_user_pandit, 'Test Acharya Shastri', 'acharya.shastri@test.kashiveda.org', 'active');

    -- 2.3 Pandit Profile
    INSERT INTO public.pandit_profiles (
        id, user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km
    ) VALUES (
        v_pandit_id, v_user_pandit, 'approved', 'available', 25.3176, 82.9739, 25
    );

    -- Base offering in pandit_puja_services
    INSERT INTO public.pandit_puja_services (
        id, pandit_id, puja_service_id, price, home_price, is_active
    ) VALUES (
        gen_random_uuid(), v_pandit_id, v_puja_id, 50100.00, 50100.00, true
    );

    -- -------------------------------------------------------------------------
    -- SCENARIO A: Booking Balance Payment Confirmation
    -- Initial: Total = ₹50,100, Advance = ₹5,100, Balance = ₹45,000.
    -- Balance payment order of ₹45,000 confirmed via confirm_booking_payment().
    -- -------------------------------------------------------------------------
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES (
        v_booking_a, 'KV-BK-TEST-INCIDENT-A', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'confirmed'::public.booking_status, now() + INTERVAL '2 days', now() + INTERVAL '2 days 2 hours',
        50100.00, 'INR', 10.18, 5100.00, 45000.00, 50100.00, now()
    );

    -- Line items matching total ₹50,100
    INSERT INTO public.booking_line_items (
        booking_id, item_type, name_snapshot, unit_price, quantity, total_price
    ) VALUES (
        v_booking_a, 'puja', 'Kashi Maha Abhishek Test', 50100.00, 1, 50100.00
    );

    -- Advance order & transaction (already paid/captured)
    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_advance_order_a, v_booking_a, 'booking_advance', 5100.00, 'INR', 'paid', 'razorpay', 'order_adv_test_001'
    );

    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES (
        v_advance_tx_a, v_advance_order_a, 'pay_adv_test_001', 5100.00, 'captured', now()
    );

    -- Balance payment order (pending ₹45,000, identical to incident order_Tyy7HKAmq6YZ2j)
    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_balance_order_a, v_booking_a, 'booking_balance', 45000.00, 'INR', 'created', 'razorpay', 'order_Tyy7HKAmq6YZ2j'
    );

    -- Execute confirm_booking_payment for the balance payment
    v_result := public.confirm_booking_payment(
        v_balance_order_a,
        'pay_bal_captured_001',
        45000.00,
        'sig_test_bal_001',
        '{"order_id": "order_Tyy7HKAmq6YZ2j", "status": "captured"}'::jsonb
    );

    -- Assertions for Scenario A:
    IF v_result->>'status' != 'balance_paid' THEN
        RAISE EXCEPTION 'Scenario A Failed: Expected status balance_paid, got %', v_result->>'status';
    END IF;

    -- 1. Payment Order status must be 'paid'
    SELECT * INTO v_order_rec FROM public.payment_orders WHERE id = v_balance_order_a;
    IF v_order_rec.status != 'paid'::public.payment_order_status THEN
        RAISE EXCEPTION 'Scenario A Failed: payment_orders status is %, expected paid', v_order_rec.status;
    END IF;

    -- 2. Payment Transaction must be 'captured'
    SELECT * INTO v_tx_rec FROM public.payment_transactions WHERE provider_payment_id = 'pay_bal_captured_001';
    IF v_tx_rec.status != 'captured'::public.payment_transaction_status OR v_tx_rec.amount != 45000.00 THEN
        RAISE EXCEPTION 'Scenario A Failed: payment_transaction invalid or missing. Status: %, amount: %',
            v_tx_rec.status, v_tx_rec.amount;
    END IF;

    -- 3. CRITICAL INVARIANT: bookings.balance_amount MUST remain 45000.00 (NOT decremented)
    SELECT * INTO v_booking_rec FROM public.bookings WHERE id = v_booking_a;
    IF v_booking_rec.balance_amount != 45000.00 THEN
        RAISE EXCEPTION 'Scenario A Failed: bookings.balance_amount was mutated to %! Expected 45000.00',
            v_booking_rec.balance_amount;
    END IF;

    -- 4. Check constraint chk_bookings_amount_arithmetic remains intact
    IF v_booking_rec.total_amount != (v_booking_rec.advance_amount + v_booking_rec.balance_amount) THEN
        RAISE EXCEPTION 'Scenario A Failed: chk_bookings_amount_arithmetic violated! Total %, Adv %, Bal %',
            v_booking_rec.total_amount, v_booking_rec.advance_amount, v_booking_rec.balance_amount;
    END IF;

    -- 5. Authoritative outstanding balance from calculate_booking_balance() must be 0.00
    PERFORM set_config('request.jwt.claim.sub', v_user_customer::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user_customer)::text, true);

    v_calc_balance := public.calculate_booking_balance(v_booking_a);
    IF (v_calc_balance->>'outstanding_balance')::NUMERIC != 0.00 THEN
        RAISE EXCEPTION 'Scenario A Failed: calculate_booking_balance outstanding_balance is %, expected 0.00',
            v_calc_balance->>'outstanding_balance';
    END IF;
    IF (v_calc_balance->>'net_paid')::NUMERIC != 50100.00 THEN
        RAISE EXCEPTION 'Scenario A Failed: calculate_booking_balance net_paid is %, expected 50100.00',
            v_calc_balance->>'net_paid';
    END IF;

    RAISE NOTICE 'Scenario A Passed: Booking balance payment confirmed successfully; balance_amount allocation preserved at 45000.00; dynamic outstanding_balance is 0.00; constraint satisfied.';

    -- -------------------------------------------------------------------------
    -- SCENARIO B: Duplicate Webhook Idempotency
    -- Replaying the exact same provider payment ID must be harmless and return
    -- already_confirmed without creating duplicate transactions.
    -- -------------------------------------------------------------------------
    v_result := public.confirm_booking_payment(
        v_balance_order_a,
        'pay_bal_captured_001',
        45000.00,
        'sig_test_bal_001',
        '{"order_id": "order_Tyy7HKAmq6YZ2j", "status": "captured"}'::jsonb
    );

    IF v_result->>'status' != 'already_confirmed' THEN
        RAISE EXCEPTION 'Scenario B Failed: Expected already_confirmed status, got %', v_result;
    END IF;

    SELECT COUNT(*) INTO v_tx_count
    FROM public.payment_transactions
    WHERE provider_payment_id = 'pay_bal_captured_001';

    IF v_tx_count != 1 THEN
        RAISE EXCEPTION 'Scenario B Failed: Duplicate transaction rows created! Count: %', v_tx_count;
    END IF;

    RAISE NOTICE 'Scenario B Passed: Replayed webhook handled idempotently with already_confirmed status and zero duplicate transactions.';

    -- -------------------------------------------------------------------------
    -- SCENARIO C: Strict Amount Mismatch Rejection
    -- Underpayment and overpayment attempts must be rejected with an exception.
    -- -------------------------------------------------------------------------
    -- C1: Underpayment (₹40,000 against ₹45,000 order)
    v_err_caught := false;
    BEGIN
        PERFORM public.confirm_booking_payment(
            v_balance_order_a,
            'pay_bal_underpay_001',
            40000.00
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Scenario C1 Failed: Underpayment was not rejected!';
    END IF;

    -- C2: Overpayment (₹50,000 against ₹45,000 order)
    v_err_caught := false;
    BEGIN
        PERFORM public.confirm_booking_payment(
            v_balance_order_a,
            'pay_bal_overpay_001',
            50000.00
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Scenario C2 Failed: Overpayment was not rejected!';
    END IF;

    RAISE NOTICE 'Scenario C Passed: Strict amount validation rejects underpayment and overpayment.';

    -- -------------------------------------------------------------------------
    -- SCENARIO D: Cancelled Booking Balance Arrival
    -- When a balance payment arrives for a cancelled booking, the payment order
    -- must be marked cancelled and an automatic full refund must be queued.
    -- -------------------------------------------------------------------------
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, cancelled_at
    ) VALUES (
        v_booking_can, 'KV-BK-TEST-CANCELLED', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'cancelled'::public.booking_status, now() + INTERVAL '3 days', now() + INTERVAL '3 days 2 hours',
        50100.00, 'INR', 10.18, 5100.00, 45000.00, 50100.00, now()
    );

    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_balance_order_can, v_booking_can, 'booking_balance', 45000.00, 'INR', 'created', 'razorpay', 'order_can_bal_001'
    );

    v_result := public.confirm_booking_payment(
        v_balance_order_can,
        'pay_can_bal_001',
        45000.00
    );

    IF v_result->>'status' != 'refund_queued' OR v_result->>'refund_status' != 'requested' THEN
        RAISE EXCEPTION 'Scenario D Failed: Expected refund_queued status, got %', v_result;
    END IF;

    SELECT * INTO v_order_rec FROM public.payment_orders WHERE id = v_balance_order_can;
    IF v_order_rec.status != 'cancelled'::public.payment_order_status THEN
        RAISE EXCEPTION 'Scenario D Failed: payment order status is %, expected cancelled', v_order_rec.status;
    END IF;

    SELECT * INTO v_refund_rec FROM public.refunds WHERE id = (v_result->>'refund_id')::UUID;
    IF v_refund_rec.amount != 45000.00 OR v_refund_rec.status != 'requested'::public.refund_status THEN
        RAISE EXCEPTION 'Scenario D Failed: refund row invalid: amount %, status %',
            v_refund_rec.amount, v_refund_rec.status;
    END IF;

    RAISE NOTICE 'Scenario D Passed: Cancelled booking balance payment correctly routed to automatic refund queue.';

    -- -------------------------------------------------------------------------
    -- SCENARIO E: Completed Booking Balance Arrival
    -- When a balance payment arrives for an already completed booking, the order
    -- must be marked cancelled and an automatic full refund must be queued.
    -- -------------------------------------------------------------------------
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, completed_at
    ) VALUES (
        v_booking_cmp, 'KV-BK-TEST-COMPLETED', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'completed'::public.booking_status, now() - INTERVAL '1 day', now() - INTERVAL '1 day - 2 hours',
        50100.00, 'INR', 10.18, 5100.00, 45000.00, 50100.00, now()
    );

    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_balance_order_cmp, v_booking_cmp, 'booking_balance', 45000.00, 'INR', 'created', 'razorpay', 'order_cmp_bal_001'
    );

    v_result := public.confirm_booking_payment(
        v_balance_order_cmp,
        'pay_cmp_bal_001',
        45000.00
    );

    IF v_result->>'status' != 'refund_queued' OR v_result->>'refund_status' != 'requested' THEN
        RAISE EXCEPTION 'Scenario E Failed: Expected refund_queued status, got %', v_result;
    END IF;

    SELECT * INTO v_order_rec FROM public.payment_orders WHERE id = v_balance_order_cmp;
    IF v_order_rec.status != 'cancelled'::public.payment_order_status THEN
        RAISE EXCEPTION 'Scenario E Failed: payment order status is %, expected cancelled', v_order_rec.status;
    END IF;

    RAISE NOTICE 'Scenario E Passed: Completed booking balance payment correctly routed to automatic refund queue.';

    -- -------------------------------------------------------------------------
    -- SCENARIO F: Invariant Preservation Across Other Payment Purposes
    -- F1: booking_advance confirmation transitions booking from payment_pending to confirmed.
    -- F2: Cross-order collision protection prevents reusing provider_payment_id.
    -- -------------------------------------------------------------------------
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount
    ) VALUES (
        v_booking_adv, 'KV-BK-TEST-ADVANCE', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'payment_pending'::public.booking_status, now() + INTERVAL '5 days', now() + INTERVAL '5 days 2 hours',
        50100.00, 'INR', 10.18, 5100.00, 45000.00, 50100.00
    );

    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_advance_order_adv, v_booking_adv, 'booking_advance', 5100.00, 'INR', 'created', 'razorpay', 'order_adv_fresh_001'
    );

    v_result := public.confirm_booking_payment(
        v_advance_order_adv,
        'pay_adv_fresh_001',
        5100.00
    );

    IF v_result->>'status' != 'confirmed' THEN
        RAISE EXCEPTION 'Scenario F1 Failed: Expected status confirmed, got %', v_result;
    END IF;

    SELECT * INTO v_booking_rec FROM public.bookings WHERE id = v_booking_adv;
    IF v_booking_rec.status != 'confirmed'::public.booking_status THEN
        RAISE EXCEPTION 'Scenario F1 Failed: booking status is %, expected confirmed', v_booking_rec.status;
    END IF;

    -- F2: Cross-order collision test: Try to use 'pay_adv_fresh_001' with v_balance_order_a
    v_err_caught := false;
    BEGIN
        PERFORM public.confirm_booking_payment(
            v_balance_order_a,
            'pay_adv_fresh_001',
            45000.00
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Scenario F2 Failed: Cross-order provider_payment_id reuse was not rejected!';
    END IF;

    RAISE NOTICE 'Scenario F Passed: booking_advance and cross-order collision invariants verified.';

END $$;

DO $$
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'All SQL Integration Tests Completed Successfully! (Rolling back)';
    RAISE NOTICE '=============================================================';
END $$;

ROLLBACK;
