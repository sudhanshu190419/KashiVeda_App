-- =============================================================================
-- Migration: 071_fix_mark_booking_completed_balance_arithmetic.sql
-- Description: Remediate PostgreSQL check constraint violation in
--              public.mark_booking_completed(uuid) on ritual completion.
--
-- Incident:
--   When marking a ritual completed from the Pandit mobile app, PostgreSQL throws:
--   "new row for relation \"bookings\" violates check constraint \"chk_bookings_amount_arithmetic\""
--
-- Root Cause:
--   In Migration 062, Step 7 of mark_booking_completed() executed:
--     UPDATE public.bookings
--     SET status = 'completed'::public.booking_status,
--         balance_amount = 0.00,
--         completed_at = COALESCE(completed_at, now()),
--         updated_at = now()
--     WHERE id = v_booking.id;
--   Mutating balance_amount to 0.00 violates:
--     chk_bookings_amount_arithmetic CHECK (total_amount = advance_amount + balance_amount)
--   for any booking with a split payment structure (e.g., Total: ₹50,150, Advance: ₹5,150,
--   Balance: ₹45,000 -> 50,150 != 5,150 + 0.00).
--
-- Solution:
--   bookings.balance_amount represents the immutable agreed financial allocation.
--   Real-time balance settlement is already verified in Step 5 using
--   public.calculate_booking_balance(p_booking_id), which asserts outstanding_balance = 0.
--   Remove "balance_amount = 0.00" from the UPDATE statement.
--
-- Source of Truth: Migration 062 deployed definition (lines 295–466).
-- Permissions: REVOKE from PUBLIC, anon; GRANT to authenticated, service_role, postgres.
-- NOTE: FORWARD-ONLY MIGRATION. DO NOT APPLY AUTOMATICALLY.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.mark_booking_completed(
    p_booking_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_caller_id UUID;
    v_booking RECORD;
    v_bank_account_id UUID;
    v_balance_json JSONB;
    v_outstanding_balance NUMERIC(12,2) := 0.00;
    v_gross_amount NUMERIC(12,2) := 0.00;
    v_platform_fee NUMERIC(12,2) := 0.00;
    v_net_amount NUMERIC(12,2) := 0.00;
    v_payout_id UUID;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL AND current_user NOT IN ('postgres', 'service_role') AND COALESCE(auth.jwt()->>'role', '') != 'service_role' THEN
        RAISE EXCEPTION 'Authentication required to mark booking completed.';
    END IF;

    IF p_booking_id IS NULL THEN
        RAISE EXCEPTION 'Valid booking ID is strictly required.';
    END IF;

    -- 1. Fetch & Lock Booking
    SELECT b.*, pp.user_id AS pandit_user_id 
    INTO v_booking
    FROM public.bookings b
    JOIN public.pandit_profiles pp ON pp.id = b.pandit_id
    WHERE b.id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking % not found.', p_booking_id;
    END IF;

    -- 2. Authorization: Assigned Pandit or Admin
    IF v_caller_id IS NOT NULL AND v_booking.pandit_user_id != v_caller_id AND NOT public.is_admin(v_caller_id) THEN
        RAISE EXCEPTION 'Access denied: Only the assigned Pandit or Admin can complete this booking.';
    END IF;

    -- 3. Idempotency Check: Already completed
    IF v_booking.status = 'completed'::public.booking_status THEN
        SELECT id, net_amount INTO v_payout_id, v_net_amount
        FROM public.pandit_payouts
        WHERE booking_id = v_booking.id;

        RETURN jsonb_build_object(
            'status', 'completed',
            'booking_id', v_booking.id,
            'completed_at', v_booking.completed_at,
            'payout_id', v_payout_id,
            'payout_amount', COALESCE(v_net_amount, 0.00),
            'already_completed', true
        );
    END IF;

    -- 4. State validation: Only active bookings can be completed
    IF v_booking.status NOT IN ('confirmed', 'upcoming', 'in_progress', 'rescheduled') THEN
        RAISE EXCEPTION 'Booking cannot be completed from state %.', v_booking.status;
    END IF;

    -- 5. Outstanding Balance Gate: Devotee must have settled all dakshina/balance
    v_balance_json := public.calculate_booking_balance(p_booking_id);
    v_outstanding_balance := COALESCE((v_balance_json->>'outstanding_balance')::NUMERIC(12,2), 0.00);

    IF v_outstanding_balance > 0 THEN
        RAISE EXCEPTION 'Cannot complete ritual: Devotee has an outstanding balance of ₹% that must be settled before completion.', v_outstanding_balance;
    END IF;

    -- 6. Verify Verified Default Pandit Bank Account Prior to State Transition
    SELECT id INTO v_bank_account_id
    FROM public.pandit_bank_accounts
    WHERE pandit_id = v_booking.pandit_id
      AND is_default = true
      AND verification_status = 'verified'
    LIMIT 1;

    IF v_bank_account_id IS NULL THEN
        RAISE EXCEPTION 'Pandit does not have a verified default bank account.';
    END IF;

    -- 7. Transition Booking to Completed (Preserving static balance_amount allocation)
    UPDATE public.bookings
    SET status = 'completed'::public.booking_status,
        completed_at = COALESCE(completed_at, now()),
        updated_at = now()
    WHERE id = v_booking.id;

    -- 8. Cleanly expire any dangling open balance payment orders
    UPDATE public.payment_orders
    SET status = 'expired'::public.payment_order_status,
        updated_at = now()
    WHERE booking_id = v_booking.id
      AND status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status);

    -- 9. Calculate Payout from Authoritative Booking Line Items
    SELECT COALESCE(SUM(total_price), 0) INTO v_gross_amount
    FROM public.booking_line_items
    WHERE booking_id = v_booking.id;

    IF v_gross_amount = 0 AND v_booking.total_amount > 0 THEN
        v_gross_amount := v_booking.total_amount;
    END IF;

    v_net_amount := v_gross_amount - v_platform_fee;

    -- 10. Idempotently Insert Payout Record with Verified Bank Account
    SELECT id INTO v_payout_id
    FROM public.pandit_payouts
    WHERE booking_id = v_booking.id;

    IF v_payout_id IS NULL THEN
        INSERT INTO public.pandit_payouts (
            pandit_id,
            booking_id,
            bank_account_id,
            gross_amount,
            platform_fee,
            net_amount,
            status
        ) VALUES (
            v_booking.pandit_id,
            v_booking.id,
            v_bank_account_id,
            v_gross_amount,
            v_platform_fee,
            v_net_amount,
            'pending'::public.payout_status
        ) RETURNING id INTO v_payout_id;
    END IF;

    -- 11. Authoritative Audit Trail for Admin Execution
    IF v_caller_id IS NOT NULL AND public.is_admin(v_caller_id) THEN
        INSERT INTO public.admin_audit_logs (
            actor_user_id,
            action,
            entity_type,
            entity_id,
            details
        ) VALUES (
            v_caller_id,
            'booking_marked_completed_by_admin',
            'booking',
            v_booking.id,
            jsonb_build_object(
                'payout_id', v_payout_id,
                'payout_amount', v_net_amount,
                'bank_account_id', v_bank_account_id
            )
        );
    END IF;

    RETURN jsonb_build_object(
        'status', 'completed',
        'booking_id', v_booking.id,
        'completed_at', now(),
        'payout_id', v_payout_id,
        'payout_amount', v_net_amount
    );
END;
$$;

COMMENT ON FUNCTION public.mark_booking_completed(UUID) IS
    'Transitions an active booking to completed, creates a pending payout for the pandit default verified bank account, and preserves static booking financial allocations (total_amount = advance_amount + balance_amount).';

REVOKE EXECUTE ON FUNCTION public.mark_booking_completed(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_booking_completed(UUID) TO authenticated, service_role, postgres;

