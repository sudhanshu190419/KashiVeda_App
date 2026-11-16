-- =============================================================================
-- Test Suite: mark_booking_completed_balance_arithmetic_test.sql
-- Description: Integration test for Migration 071 remediating the
--              chk_bookings_amount_arithmetic check constraint violation.
-- =============================================================================

BEGIN;

DO $$
DECLARE
    v_customer_id UUID;
    v_pandit_user_id UUID;
    v_pandit_id UUID;
    v_puja_id UUID;
    v_bank_id UUID;
    v_booking_id UUID;
    v_payout_id UUID;
    v_order_id UUID;
    v_tx_id UUID;
    v_result JSONB;
    v_total NUMERIC := 50150.00;
    v_advance NUMERIC := 5150.00;
    v_balance NUMERIC := 45000.00;
BEGIN
    RAISE NOTICE '=== Running Test Suite: mark_booking_completed Remediation ===';

    -- 1. Create Test Identities
    v_customer_id := gen_random_uuid();
    INSERT INTO public.profiles (id, phone, role, full_name)
    VALUES (v_customer_id, '+919999900001', 'customer', 'Test Devotee');

    v_pandit_user_id := gen_random_uuid();
    INSERT INTO public.profiles (id, phone, role, full_name)
    VALUES (v_pandit_user_id, '+919999900002', 'pandit', 'Test Acharya');

    INSERT INTO public.pandit_profiles (
        user_id, bio, experience_years, verification_status, is_active, is_available
    ) VALUES (
        v_pandit_user_id, 'Vedic Scholar', 15, 'approved', true, true
    ) RETURNING id INTO v_pandit_id;

    -- Verified Default Bank Account
    INSERT INTO public.pandit_bank_accounts (
        pandit_id, account_holder_name, account_number, ifsc_code, bank_name,
        is_default, verification_status
    ) VALUES (
        v_pandit_id, 'Acharya Test', '123456789012', 'SBIN0001234', 'State Bank of India',
        true, 'verified'
    ) RETURNING id INTO v_bank_id;

    -- Puja Service
    INSERT INTO public.puja_services (
        name, description, duration_minutes, base_price, is_active
    ) VALUES (
        'Maha Griha Shanti', 'Sacred Vedic Ritual', 120, 50150.00, true
    ) RETURNING id INTO v_puja_id;

    -- 2. Create Confirmed Booking with Split Payment
    -- Notice: total_amount = advance_amount + balance_amount (50150 = 5150 + 45000)
    INSERT INTO public.bookings (
        booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at,
        total_amount, advance_amount, balance_amount, currency
    ) VALUES (
        'KV-BK-TEST-COMPL-001', v_customer_id, v_pandit_id, v_puja_id, 'home',
        'confirmed', now() - interval '2 hours', now() - interval '30 minutes',
        v_total, v_advance, v_balance, 'INR'
    ) RETURNING id INTO v_booking_id;

    INSERT INTO public.booking_line_items (
        booking_id, item_type, title, unit_price, quantity, total_price
    ) VALUES (
        v_booking_id, 'puja', 'Maha Griha Shanti', 50150.00, 1, 50150.00
    );

    -- 3. Simulate Full Payment of Advance (5150) and Balance (45000)
    INSERT INTO public.payment_transactions (
        booking_id, amount, currency, status, payment_method, provider_payment_id
    ) VALUES (
        v_booking_id, v_advance, 'INR', 'captured', 'upi', 'pay_advance_001'
    );

    INSERT INTO public.payment_transactions (
        booking_id, amount, currency, status, payment_method, provider_payment_id
    ) VALUES (
        v_booking_id, v_balance, 'INR', 'captured', 'upi', 'pay_balance_001'
    );

    -- 4. Execute mark_booking_completed as service_role/postgres
    v_result := public.mark_booking_completed(v_booking_id);

    IF v_result->>'status' != 'completed' THEN
        RAISE EXCEPTION 'Expected status "completed", got: %', v_result->>'status';
    END IF;

    -- 5. Verify chk_bookings_amount_arithmetic holds on updated booking
    DECLARE
        v_chk_total NUMERIC;
        v_chk_advance NUMERIC;
        v_chk_balance NUMERIC;
        v_chk_status public.booking_status;
    BEGIN
        SELECT total_amount, advance_amount, balance_amount, status
        INTO v_chk_total, v_chk_advance, v_chk_balance, v_chk_status
        FROM public.bookings
        WHERE id = v_booking_id;

        IF v_chk_status != 'completed' THEN
            RAISE EXCEPTION 'Booking status was not updated to completed.';
        END IF;

        IF v_chk_total != (v_chk_advance + v_chk_balance) THEN
            RAISE EXCEPTION 'chk_bookings_amount_arithmetic violated! Total: %, Adv: %, Bal: %',
                v_chk_total, v_chk_advance, v_chk_balance;
        END IF;

        RAISE NOTICE 'SUCCESS: chk_bookings_amount_arithmetic preserved: % = % + %',
            v_chk_total, v_chk_advance, v_chk_balance;
    END;

    -- 6. Verify pandit_payouts record generated
    SELECT id INTO v_payout_id
    FROM public.pandit_payouts
    WHERE booking_id = v_booking_id
      AND pandit_id = v_pandit_id
      AND status = 'pending'
      AND net_amount = 50150.00;

    IF v_payout_id IS NULL THEN
        RAISE EXCEPTION 'Expected pandit_payouts record with net_amount 50150.00 was not created!';
    END IF;

    RAISE NOTICE 'SUCCESS: Pandit payout created successfully with ID: %', v_payout_id;

    -- 7. Test Idempotency: Second call should safely return already_completed
    v_result := public.mark_booking_completed(v_booking_id);

    IF (v_result->>'already_completed')::boolean != true THEN
        RAISE EXCEPTION 'Expected already_completed = true on duplicate invocation, got: %', v_result;
    END IF;

    RAISE NOTICE 'SUCCESS: Idempotency verified on duplicate mark_booking_completed invocation.';
    RAISE NOTICE '=== All Integration Tests Passed ===';
END $$;

ROLLBACK;

