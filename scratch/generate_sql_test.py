import os

with open(r'supabase/migrations/070_fix_booking_balance_payment_confirmation.sql', 'r', encoding='utf-8') as f:
    sql070 = f.read()

idx = sql070.find('CREATE OR REPLACE FUNCTION public.confirm_booking_payment')
sql_migration_core = sql070[idx:]

fixture_text = r"""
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
"""

header = """-- =============================================================================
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
"""

with open(r'supabase/tests/booking_balance_payment_confirmation_test.sql', 'w', encoding='utf-8') as f:
    f.write(header + '\n' + sql_migration_core + '\n' + fixture_text)

print('Done writing complete test SQL.')

