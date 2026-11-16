-- =============================================================================
-- Test Script: balance_payment_order_immutability_test.sql
-- Description: REAL PostgreSQL integration test for B-2
--              (Migration 072 — balance payment order amount immutability).
--
-- IMPORTANT — what makes this test different from earlier SQL scripts in this
-- folder: this script does NOT re-create any function inline. It exercises the
-- definitions actually installed in the database, so it verifies real
-- PostgreSQL behaviour rather than a copy of the migration text.
--
-- Prerequisites:
--   Run against a DISPOSABLE database (local supabase start, or a throwaway
--   project) with migrations applied through
--   072_fix_balance_payment_order_amount_immutability.sql.
--   Do NOT run this against production.
--
-- Safety:
--   Everything runs inside BEGIN … ROLLBACK. No state is persisted.
--
-- Execution:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/balance_payment_order_immutability_test.sql
-- =============================================================================

BEGIN;

DO $$
DECLARE
    -- Fixtures: actors
    v_user_customer UUID := gen_random_uuid();
    v_user_pandit   UUID := gen_random_uuid();
    v_pandit_id     UUID := gen_random_uuid();
    v_puja_id       UUID := gen_random_uuid();
    v_cat_id        UUID := gen_random_uuid();

    -- Booking 1: the desynchronisation scenario (total 50100, advance 5100, balance 45000)
    v_booking_1     UUID := gen_random_uuid();
    v_advance_order UUID := gen_random_uuid();
    v_advance_tx    UUID := gen_random_uuid();
    v_credit_order  UUID := gen_random_uuid();
    v_credit_tx     UUID := gen_random_uuid();

    -- Booking 2: transient in-flight creation guard
    v_booking_2     UUID := gen_random_uuid();
    v_pending_order UUID := gen_random_uuid();

    -- Booking 3: capture with no outstanding balance remaining
    v_booking_3     UUID := gen_random_uuid();
    v_settled_order UUID := gen_random_uuid();
    v_settled_tx    UUID := gen_random_uuid();
    v_superseded_order UUID := gen_random_uuid();

    -- Booking 4: H-2 abandoned / in-flight pending order recovery
    v_booking_4     UUID := gen_random_uuid();
    v_abandoned_order UUID := gen_random_uuid();
    v_recovered_order UUID;

    -- Booking 6: sweeper behaviour for overdue advance orders
    v_booking_6      UUID := gen_random_uuid();
    v_advance_order_6 UUID := gen_random_uuid();

    -- Booking 5: H-1 stale returned amount (8000 -> 7000)
    v_booking_5     UUID := gen_random_uuid();
    v_h1_order_id   UUID;
    v_h1_credit_order UUID := gen_random_uuid();
    v_h1_credit_tx  UUID := gen_random_uuid();
    v_h1_advance    UUID := gen_random_uuid();
    v_h1_advance_tx UUID := gen_random_uuid();

    -- Test state
    v_result        JSONB;
    v_order_1       RECORD;
    v_order_2       RECORD;
    v_open_count    INT;
    v_tx            RECORD;
    v_refund        RECORD;
    v_tx_count      INT;
    v_refund_count  INT;
    v_balance       JSONB;
    v_sweep         JSONB;
    v_booking_rec   RECORD;
    v_claim         JSONB;
    v_reconcile     JSONB;
    v_excess_refund_id UUID;
    v_refund_status public.refund_status;
    v_tx_status     public.payment_transaction_status;
    v_net_paid      NUMERIC(12,2);

    c_balance_order_id UUID;
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'B-2: balance payment order amount immutability (Migration 072)';
    RAISE NOTICE '=============================================================';

    -- -------------------------------------------------------------------------
    -- 0. Fixtures
    -- -------------------------------------------------------------------------
    INSERT INTO public.puja_categories (id, name)
    VALUES (v_cat_id, 'B2 Test Category ' || substr(gen_random_uuid()::text, 1, 8));

    INSERT INTO public.puja_services (
        id, category_id, name, description, default_duration_minutes, allowed_modes, is_active
    ) VALUES (
        v_puja_id, v_cat_id, 'B2 Balance Ritual', 'Immutability verification ritual', 90,
        ARRAY['home', 'temple', 'remote']::public.service_mode[], true
    );

    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES
        (v_user_customer, 'B2 Test Devotee', 'b2.devotee@test.kashiveda.org', 'active'),
        (v_user_pandit, 'B2 Test Acharya', 'b2.acharya@test.kashiveda.org', 'active');

    INSERT INTO public.pandit_profiles (
        id, user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km
    ) VALUES (
        v_pandit_id, v_user_pandit, 'approved', 'available', 25.3176, 82.9739, 25
    );

    INSERT INTO public.pandit_puja_services (
        id, pandit_id, puja_service_id, price, home_price, is_active
    ) VALUES (
        gen_random_uuid(), v_pandit_id, v_puja_id, 50100.00, 50100.00, true
    );

    -- Booking 1
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES (
        v_booking_1, 'KV-BK-TEST-B2-001', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'confirmed'::public.booking_status, now() + INTERVAL '2 days', now() + INTERVAL '2 days 2 hours',
        50100.00, 'INR', 10.18, 5100.00, 45000.00, 50100.00, now()
    );

    INSERT INTO public.booking_line_items (
        booking_id, item_type, name_snapshot, unit_price, quantity, total_price
    ) VALUES (
        v_booking_1, 'puja', 'B2 Balance Ritual', 50100.00, 1, 50100.00
    );

    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_advance_order, v_booking_1, 'booking_advance', 5100.00, 'INR', 'paid', 'razorpay', 'order_b2_adv_001'
    );

    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES (
        v_advance_tx, v_advance_order, 'pay_b2_adv_001', 5100.00, 'captured', now()
    );

    -- -------------------------------------------------------------------------
    -- SCENARIO A: new balance order without a provider order id
    -- Expected: order created for the exact outstanding amount, provider id NULL.
    -- -------------------------------------------------------------------------
    v_result := public.create_booking_balance_payment_order(v_booking_1);
    c_balance_order_id := (v_result->>'payment_order_id')::UUID;

    SELECT * INTO v_order_1 FROM public.payment_orders WHERE id = c_balance_order_id;

    IF (v_result->>'amount')::NUMERIC <> 45000.00 THEN
        RAISE EXCEPTION 'FAIL A: expected amount 45000.00, got %', v_result->>'amount';
    END IF;
    IF v_order_1.provider_order_id IS NOT NULL OR v_order_1.amount <> 45000.00 THEN
        RAISE EXCEPTION 'FAIL A: new order must have NULL provider_order_id and amount 45000.00';
    END IF;
    RAISE NOTICE 'PASS A: new balance order created for 45000.00 with no provider order id';

    -- -------------------------------------------------------------------------
    -- SCENARIO B: re-request while still unlinked -> safe reuse, no duplicates
    -- -------------------------------------------------------------------------
    v_result := public.create_booking_balance_payment_order(v_booking_1);

    IF (v_result->>'payment_order_id')::UUID <> c_balance_order_id THEN
        RAISE EXCEPTION 'FAIL B: expected the existing unlinked order to be reused';
    END IF;

    SELECT COUNT(*) INTO v_open_count
    FROM public.payment_orders
    WHERE booking_id = v_booking_1
      AND purpose = 'booking_balance'
      AND status IN ('created', 'pending');

    IF v_open_count <> 1 THEN
        RAISE EXCEPTION 'FAIL B: expected exactly 1 open balance order, found %', v_open_count;
    END IF;
    RAISE NOTICE 'PASS B: unlinked order reused without creating a duplicate';

    -- -------------------------------------------------------------------------
    -- SCENARIO C: provider-linked order, obligation unchanged -> frozen reuse
    -- Expected: amount and provider_order_id never change.
    -- -------------------------------------------------------------------------
    UPDATE public.payment_orders
    SET provider_order_id = 'order_b2_bal_45000'
    WHERE id = c_balance_order_id;

    v_result := public.create_booking_balance_payment_order(v_booking_1);

    SELECT * INTO v_order_1 FROM public.payment_orders WHERE id = c_balance_order_id;

    IF (v_result->>'payment_order_id')::UUID <> c_balance_order_id THEN
        RAISE EXCEPTION 'FAIL C: expected the provider-linked order to be reused';
    END IF;
    IF v_order_1.amount <> 45000.00 THEN
        RAISE EXCEPTION 'FAIL C: provider-linked amount mutated to %', v_order_1.amount;
    END IF;
    IF v_order_1.provider_order_id IS DISTINCT FROM 'order_b2_bal_45000' THEN
        RAISE EXCEPTION 'FAIL C: provider_order_id was cleared or replaced (%)', v_order_1.provider_order_id;
    END IF;
    IF (v_result->>'amount')::NUMERIC <> 45000.00 THEN
        RAISE EXCEPTION 'FAIL C: RPC reported a different amount than the frozen order (%)', v_result->>'amount';
    END IF;
    RAISE NOTICE 'PASS C: provider-linked order reused with amount and provider id unchanged';

    -- -------------------------------------------------------------------------
    -- SCENARIO D: obligation changes while a provider-linked order is open
    -- Expected: old row frozen + expired, a NEW order is created, provider id kept.
    -- -------------------------------------------------------------------------
    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_credit_order, v_booking_1, 'booking_balance', 5000.00, 'INR', 'paid', 'razorpay', 'order_b2_credit_001'
    );

    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES (
        v_credit_tx, v_credit_order, 'pay_b2_credit_001', 5000.00, 'captured', now()
    );

    v_result := public.create_booking_balance_payment_order(v_booking_1);

    IF (v_result->>'payment_order_id')::UUID = c_balance_order_id THEN
        RAISE EXCEPTION 'FAIL D: superseded order was reused instead of replaced';
    END IF;
    IF (v_result->>'amount')::NUMERIC <> 40000.00 THEN
        RAISE EXCEPTION 'FAIL D: expected new order for 40000.00, got %', v_result->>'amount';
    END IF;

    SELECT * INTO v_order_1 FROM public.payment_orders WHERE id = c_balance_order_id;

    IF v_order_1.status <> 'expired'::public.payment_order_status THEN
        RAISE EXCEPTION 'FAIL D: superseded order status should be expired, got %', v_order_1.status;
    END IF;
    IF v_order_1.amount <> 45000.00 THEN
        RAISE EXCEPTION 'FAIL D: superseded order amount was mutated to %', v_order_1.amount;
    END IF;
    IF v_order_1.provider_order_id IS DISTINCT FROM 'order_b2_bal_45000' THEN
        RAISE EXCEPTION 'FAIL D: superseded order lost its provider_order_id (%)', v_order_1.provider_order_id;
    END IF;

    SELECT * INTO v_order_2 FROM public.payment_orders
    WHERE id = (v_result->>'payment_order_id')::UUID;

    IF v_order_2.provider_order_id IS NOT NULL THEN
        RAISE EXCEPTION 'FAIL D: replacement order must start without a provider order id';
    END IF;
    IF v_order_2.amount <> 40000.00 THEN
        RAISE EXCEPTION 'FAIL D: replacement order amount should be 40000.00, got %', v_order_2.amount;
    END IF;
    RAISE NOTICE 'PASS D: provider-linked order frozen and superseded; replacement created for 40000.00';

    -- -------------------------------------------------------------------------
    -- SCENARIO E: late capture on the now-expired, original ₹45,000 order
    -- Expected: full capture recorded, ₹5,000 excess refunded, order paid.
    -- -------------------------------------------------------------------------
    v_result := public.confirm_booking_payment(
        c_balance_order_id,
        'pay_b2_late_45000',
        45000.00,
        'sig_b2_late',
        '{"order_id": "order_b2_bal_45000", "status": "captured"}'::jsonb
    );

    IF (v_result->>'status') <> 'balance_paid_excess_refund_queued' THEN
        RAISE EXCEPTION 'FAIL E: expected balance_paid_excess_refund_queued, got %', v_result->>'status';
    END IF;
    IF (v_result->>'excess_amount')::NUMERIC <> 5000.00 THEN
        RAISE EXCEPTION 'FAIL E: expected excess 5000.00, got %', v_result->>'excess_amount';
    END IF;
    IF (v_result->>'amount_applied')::NUMERIC <> 40000.00 THEN
        RAISE EXCEPTION 'FAIL E: expected 40000.00 applied, got %', v_result->>'amount_applied';
    END IF;

    SELECT * INTO v_tx FROM public.payment_transactions WHERE provider_payment_id = 'pay_b2_late_45000';
    IF v_tx.id IS NULL THEN
        RAISE EXCEPTION 'FAIL E: captured payment was NOT recorded in payment_transactions';
    END IF;
    IF v_tx.amount <> 45000.00 OR v_tx.status <> 'captured'::public.payment_transaction_status THEN
        RAISE EXCEPTION 'FAIL E: transaction should be captured 45000.00, got % %', v_tx.status, v_tx.amount;
    END IF;

    SELECT * INTO v_refund FROM public.refunds WHERE payment_transaction_id = v_tx.id;
    IF v_refund.id IS NULL THEN
        RAISE EXCEPTION 'FAIL E: no refund obligation was queued for the excess';
    END IF;
    IF v_refund.amount <> 5000.00 THEN
        RAISE EXCEPTION 'FAIL E: excess refund should be 5000.00, got %', v_refund.amount;
    END IF;
    IF v_refund.status <> 'requested'::public.refund_status THEN
        RAISE EXCEPTION 'FAIL E: excess refund should be requested, got %', v_refund.status;
    END IF;

    SELECT * INTO v_order_1 FROM public.payment_orders WHERE id = c_balance_order_id;
    IF v_order_1.status <> 'paid'::public.payment_order_status THEN
        RAISE EXCEPTION 'FAIL E: order should be paid, got %', v_order_1.status;
    END IF;

    v_balance := public.calculate_booking_balance(v_booking_1);
    IF (v_balance->>'outstanding_balance')::NUMERIC <> 0 THEN
        RAISE EXCEPTION 'FAIL E: outstanding should be 0 after capture, got %', v_balance->>'outstanding_balance';
    END IF;
    RAISE NOTICE 'PASS E: late 45000.00 capture recorded, 40000.00 applied, 5000.00 refund queued';

    -- -------------------------------------------------------------------------
    -- SCENARIO F: duplicate webhook for the same capture
    -- Expected: idempotent already_confirmed, no extra transaction or refund.
    -- -------------------------------------------------------------------------
    SELECT COUNT(*) INTO v_refund_count FROM public.refunds WHERE payment_transaction_id = v_tx.id;

    v_result := public.confirm_booking_payment(
        c_balance_order_id,
        'pay_b2_late_45000',
        45000.00,
        'sig_b2_late',
        '{"order_id": "order_b2_bal_45000", "status": "captured"}'::jsonb
    );

    IF (v_result->>'status') <> 'already_confirmed' THEN
        RAISE EXCEPTION 'FAIL F: expected already_confirmed, got %', v_result->>'status';
    END IF;

    SELECT COUNT(*) INTO v_tx_count FROM public.payment_transactions WHERE provider_payment_id = 'pay_b2_late_45000';
    IF v_tx_count <> 1 THEN
        RAISE EXCEPTION 'FAIL F: duplicate webhook created % transactions', v_tx_count;
    END IF;

    SELECT COUNT(*) INTO v_open_count FROM public.refunds WHERE payment_transaction_id = v_tx.id;
    IF v_open_count <> v_refund_count THEN
        RAISE EXCEPTION 'FAIL F: duplicate webhook created an extra refund (% -> %)', v_refund_count, v_open_count;
    END IF;
    RAISE NOTICE 'PASS F: duplicate webhook is idempotent (no extra transaction or refund)';

    -- -------------------------------------------------------------------------
    -- SCENARIO K: the excess refund is claimable and reconciles cleanly
    -- Expected: a refund without booking_cancellation_id can be claimed, and a
    --           processed refund leaves the captured transaction partially_refunded
    --           and the booking fully settled (no remaining outstanding balance).
    -- -------------------------------------------------------------------------
    v_excess_refund_id := v_refund.id;

    IF v_refund.booking_cancellation_id IS NOT NULL THEN
        RAISE EXCEPTION 'FAIL K: excess refund must not require a booking_cancellation_id';
    END IF;

    v_claim := public.claim_refund_for_execution(v_excess_refund_id);
    IF (v_claim->>'amount')::NUMERIC <> 5000.00 THEN
        RAISE EXCEPTION 'FAIL K: claim returned amount %, expected 5000.00', v_claim->>'amount';
    END IF;
    IF (v_claim->>'provider_payment_id') IS DISTINCT FROM 'pay_b2_late_45000' THEN
        RAISE EXCEPTION 'FAIL K: claim must expose the original provider payment id, got %', v_claim->>'provider_payment_id';
    END IF;

    v_reconcile := public.reconcile_processed_refund(
        v_excess_refund_id, 'rfnd_b2_excess_001', 500000
    );

    SELECT status INTO v_refund_status FROM public.refunds WHERE id = v_excess_refund_id;
    IF v_refund_status <> 'processed'::public.refund_status THEN
        RAISE EXCEPTION 'FAIL K: refund should be processed, got %', v_refund_status;
    END IF;

    SELECT status INTO v_tx_status FROM public.payment_transactions WHERE provider_payment_id = 'pay_b2_late_45000';
    IF v_tx_status <> 'partially_refunded'::public.payment_transaction_status THEN
        RAISE EXCEPTION 'FAIL K: 45000.00 capture with a 5000.00 refund should be partially_refunded, got %', v_tx_status;
    END IF;

    v_balance := public.calculate_booking_balance(v_booking_1);
    v_net_paid := (v_balance->>'net_paid')::NUMERIC;
    IF (v_balance->>'outstanding_balance')::NUMERIC <> 0 THEN
        RAISE EXCEPTION 'FAIL K: outstanding should be 0 after the excess refund, got %', v_balance->>'outstanding_balance';
    END IF;
    IF v_net_paid <> 50100.00 THEN
        RAISE EXCEPTION 'FAIL K: net paid should be exactly 50100.00, got %', v_net_paid;
    END IF;
    RAISE NOTICE 'PASS K: excess refund claimed, processed and reconciled to a zero balance';

    -- -------------------------------------------------------------------------
    -- SCENARIO G: capture with nothing outstanding remaining
    -- Expected: full refund queued, order cancelled, capture still recorded.
    -- -------------------------------------------------------------------------
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES (
        v_booking_3, 'KV-BK-TEST-B2-003', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'confirmed'::public.booking_status, now() + INTERVAL '3 days', now() + INTERVAL '3 days 2 hours',
        10000.00, 'INR', 100.00, 10000.00, 0.00, 10000.00, now()
    );

    INSERT INTO public.booking_line_items (
        booking_id, item_type, name_snapshot, unit_price, quantity, total_price
    ) VALUES (
        v_booking_3, 'puja', 'B2 Settled Ritual', 10000.00, 1, 10000.00
    );

    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_settled_order, v_booking_3, 'booking_advance', 10000.00, 'INR', 'paid', 'razorpay', 'order_b2_settled_adv'
    );

    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES (
        v_settled_tx, v_settled_order, 'pay_b2_settled_adv', 10000.00, 'captured', now()
    );

    -- A superseded balance order that is still payable at the gateway.
    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_superseded_order, v_booking_3, 'booking_balance', 5000.00, 'INR', 'expired', 'razorpay', 'order_b2_stale_5000'
    );

    v_result := public.confirm_booking_payment(
        v_superseded_order,
        'pay_b2_stale_5000',
        5000.00,
        'sig_b2_stale',
        '{"order_id": "order_b2_stale_5000", "status": "captured"}'::jsonb
    );

    IF (v_result->>'status') <> 'refund_queued' THEN
        RAISE EXCEPTION 'FAIL G: expected refund_queued, got %', v_result->>'status';
    END IF;
    IF (v_result->>'amount_refunded')::NUMERIC <> 5000.00 THEN
        RAISE EXCEPTION 'FAIL G: expected full 5000.00 refund, got %', v_result->>'amount_refunded';
    END IF;

    SELECT r.* INTO v_refund
    FROM public.refunds r
    JOIN public.payment_transactions pt ON pt.id = r.payment_transaction_id
    WHERE pt.provider_payment_id = 'pay_b2_stale_5000';

    IF v_refund.id IS NULL OR v_refund.amount <> 5000.00 THEN
        RAISE EXCEPTION 'FAIL G: expected a 5000.00 refund obligation for the stale capture';
    END IF;

    SELECT * INTO v_order_1 FROM public.payment_orders WHERE id = v_superseded_order;
    IF v_order_1.status <> 'cancelled'::public.payment_order_status THEN
        RAISE EXCEPTION 'FAIL G: stale order should be cancelled, got %', v_order_1.status;
    END IF;
    RAISE NOTICE 'PASS G: capture with no obligation is recorded and refunded in full';

    -- -------------------------------------------------------------------------
    -- SCENARIO H: in-flight creation (H-2)
    -- Expected: SQLSTATE 40001, no supersede, no duplicate payable order, and the
    --           in-flight row is left byte-for-byte untouched.
    -- -------------------------------------------------------------------------
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES (
        v_booking_2, 'KV-BK-TEST-B2-002', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'confirmed'::public.booking_status, now() + INTERVAL '4 days', now() + INTERVAL '4 days 2 hours',
        10000.00, 'INR', 20.00, 2000.00, 8000.00, 10000.00, now()
    );

    INSERT INTO public.booking_line_items (
        booking_id, item_type, name_snapshot, unit_price, quantity, total_price
    ) VALUES (
        v_booking_2, 'puja', 'B2 In-flight Ritual', 10000.00, 1, 10000.00
    );

    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_pending_order, v_booking_2, 'booking_balance', 1.00, 'INR', 'pending', 'razorpay', NULL
    );

    BEGIN
        PERFORM public.create_booking_balance_payment_order(v_booking_2);
        RAISE EXCEPTION 'FAIL H: expected the transient in-flight guard to raise';
    EXCEPTION
        WHEN SQLSTATE '40001' THEN
            RAISE NOTICE 'PASS H: in-flight pending order is rejected (40001) regardless of amount';
    END;

    SELECT COUNT(*) INTO v_open_count
    FROM public.payment_orders
    WHERE booking_id = v_booking_2
      AND purpose = 'booking_balance'
      AND status IN ('created', 'pending');

    IF v_open_count <> 1 THEN
        RAISE EXCEPTION 'FAIL H: expected the single in-flight order to remain, found %', v_open_count;
    END IF;

    SELECT * INTO v_order_2 FROM public.payment_orders WHERE id = v_pending_order;
    IF v_order_2.status <> 'pending'::public.payment_order_status OR v_order_2.amount <> 1.00
       OR v_order_2.provider_order_id IS NOT NULL THEN
        RAISE EXCEPTION 'FAIL H: the in-flight row was mutated (status %, amount %, provider %)',
            v_order_2.status, v_order_2.amount, v_order_2.provider_order_id;
    END IF;

    -- -------------------------------------------------------------------------
    -- SCENARIO I: abandoned in-flight attempt (H-2 recovery)
    -- Expected: a pending row without a provider order id that is older than the
    --           in-flight window is retired and replaced, so a dead gateway attempt
    --           can never block the customer forever.
    -- -------------------------------------------------------------------------
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES (
        v_booking_4, 'KV-BK-TEST-B2-004', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'confirmed'::public.booking_status, now() + INTERVAL '5 days', now() + INTERVAL '5 days 2 hours',
        10000.00, 'INR', 20.00, 2000.00, 8000.00, 10000.00, now()
    );

    INSERT INTO public.booking_line_items (
        booking_id, item_type, name_snapshot, unit_price, quantity, total_price
    ) VALUES (
        v_booking_4, 'puja', 'B2 Recovery Ritual', 10000.00, 1, 10000.00
    );

    -- The 2000.00 advance is already captured, so the outstanding balance is 8000.00.
    WITH adv AS (
        INSERT INTO public.payment_orders (
            booking_id, purpose, amount, currency, status, provider, provider_order_id
        ) VALUES (
            v_booking_4, 'booking_advance', 2000.00, 'INR', 'paid', 'razorpay',
            'order_b2_rec_adv_' || substr(gen_random_uuid()::text, 1, 8)
        ) RETURNING id
    )
    INSERT INTO public.payment_transactions (
        payment_order_id, provider_payment_id, amount, status, paid_at
    )
    SELECT id, 'pay_b2_rec_adv_' || substr(gen_random_uuid()::text, 1, 8), 2000.00, 'captured', now()
    FROM adv;

    -- updated_at is set explicitly: the set_updated_at trigger only fires on UPDATE, so an
    -- INSERT is the only way to fabricate a claim that started 40 minutes ago.
    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id,
        due_at, created_at, updated_at
    ) VALUES (
        v_abandoned_order, v_booking_4, 'booking_balance', 8000.00, 'INR', 'pending', 'razorpay', NULL,
        now() - INTERVAL '35 minutes', now() - INTERVAL '40 minutes', now() - INTERVAL '40 minutes'
    );

    v_result := public.create_booking_balance_payment_order(v_booking_4);
    v_recovered_order := (v_result->>'payment_order_id')::UUID;

    IF v_recovered_order = v_abandoned_order THEN
        RAISE EXCEPTION 'FAIL I: an abandoned pending row must not be reused';
    END IF;
    IF (v_result->>'amount')::NUMERIC <> 8000.00 THEN
        RAISE EXCEPTION 'FAIL I: replacement order should be 8000.00, got %', v_result->>'amount';
    END IF;

    SELECT * INTO v_order_2 FROM public.payment_orders WHERE id = v_abandoned_order;
    IF v_order_2.status <> 'expired'::public.payment_order_status THEN
        RAISE EXCEPTION 'FAIL I: abandoned order should be expired, got %', v_order_2.status;
    END IF;
    RAISE NOTICE 'PASS I: abandoned in-flight attempt retired and replaced safely';

    -- -------------------------------------------------------------------------
    -- SCENARIO J: in-flight attempt whose due_at already passed (H-2)
    -- Expected: the stale-order sweeper skips it and the RPC rejects it with
    --           SQLSTATE 40001, even though the obligation amount is unchanged.
    -- -------------------------------------------------------------------------
    UPDATE public.payment_orders
    SET status = 'pending'::public.payment_order_status,
        due_at = now() - INTERVAL '5 minutes'
    WHERE id = v_recovered_order;

    v_sweep := public.expire_stale_payment_orders();

    SELECT * INTO v_order_2 FROM public.payment_orders WHERE id = v_recovered_order;
    IF v_order_2.status <> 'pending'::public.payment_order_status THEN
        RAISE EXCEPTION 'FAIL J: sweeper expired an in-flight attempt (status %)', v_order_2.status;
    END IF;

    BEGIN
        PERFORM public.create_booking_balance_payment_order(v_booking_4);
        RAISE EXCEPTION 'FAIL J: expected the in-flight guard to raise';
    EXCEPTION
        WHEN SQLSTATE '40001' THEN
            RAISE NOTICE 'PASS J: in-flight attempt past due_at is protected from both sweeper and RPC';
    END;

    SELECT COUNT(*) INTO v_open_count
    FROM public.payment_orders
    WHERE booking_id = v_booking_4
      AND purpose = 'booking_balance'
      AND status IN ('created', 'pending');

    IF v_open_count <> 1 THEN
        RAISE EXCEPTION 'FAIL J: expected exactly 1 open order for the booking, found %', v_open_count;
    END IF;

    -- -------------------------------------------------------------------------
    -- SCENARIO L: H-1 — the RPC must report the REFRESHED amount (8000 -> 7000)
    -- Expected: database amount 7000.00 and response amount 7000.00 for the same
    --           unlinked order (the exact defect reproduced during validation).
    -- -------------------------------------------------------------------------
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES (
        v_booking_5, 'KV-BK-TEST-B2-005', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'confirmed'::public.booking_status, now() + INTERVAL '6 days', now() + INTERVAL '6 days 2 hours',
        10000.00, 'INR', 20.00, 2000.00, 8000.00, 10000.00, now()
    );

    INSERT INTO public.booking_line_items (
        booking_id, item_type, name_snapshot, unit_price, quantity, total_price
    ) VALUES (
        v_booking_5, 'puja', 'B2 Returned Amount Ritual', 10000.00, 1, 10000.00
    );

    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_h1_advance, v_booking_5, 'booking_advance', 2000.00, 'INR', 'paid', 'razorpay', 'order_b2_h1_adv'
    );

    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES (
        v_h1_advance_tx, v_h1_advance, 'pay_b2_h1_adv', 2000.00, 'captured', now()
    );

    v_result := public.create_booking_balance_payment_order(v_booking_5);
    v_h1_order_id := (v_result->>'payment_order_id')::UUID;
    IF (v_result->>'amount')::NUMERIC <> 8000.00 THEN
        RAISE EXCEPTION 'FAIL L: expected an 8000.00 order, got %', v_result->>'amount';
    END IF;

    -- The obligation drops to 7000.00 while the order is still unlinked.
    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_h1_credit_order, v_booking_5, 'booking_balance', 1000.00, 'INR', 'paid', 'razorpay', 'order_b2_h1_credit'
    );

    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES (
        v_h1_credit_tx, v_h1_credit_order, 'pay_b2_h1_credit', 1000.00, 'captured', now()
    );

    v_result := public.create_booking_balance_payment_order(v_booking_5);

    IF (v_result->>'payment_order_id')::UUID <> v_h1_order_id THEN
        RAISE EXCEPTION 'FAIL L: expected the unlinked order to be refreshed, not replaced';
    END IF;

    SELECT * INTO v_order_2 FROM public.payment_orders WHERE id = v_h1_order_id;
    IF v_order_2.amount <> 7000.00 THEN
        RAISE EXCEPTION 'FAIL L: database amount should be 7000.00, got %', v_order_2.amount;
    END IF;
    IF v_order_2.provider_order_id IS NOT NULL THEN
        RAISE EXCEPTION 'FAIL L: refresh must not fabricate a provider order id';
    END IF;
    IF (v_result->>'amount')::NUMERIC <> 7000.00 THEN
        RAISE EXCEPTION 'FAIL L: RPC returned stale amount % while the database holds 7000.00', v_result->>'amount';
    END IF;

    v_balance := public.calculate_booking_balance(v_booking_5);
    IF (v_balance->>'outstanding_balance')::NUMERIC <> (v_result->>'amount')::NUMERIC THEN
        RAISE EXCEPTION 'FAIL L: customer-facing amount % must equal the authoritative outstanding balance %',
            v_result->>'amount', v_balance->>'outstanding_balance';
    END IF;
    RAISE NOTICE 'PASS L: RPC reports the refreshed 7000.00 amount (DB = response = authoritative balance)';

    -- -------------------------------------------------------------------------
    -- SCENARIO M: the H-2 sweeper guard must not weaken normal sweeping
    -- Expected: an overdue booking_advance order is still expired and its
    --           payment_pending booking is still cancelled.
    -- -------------------------------------------------------------------------
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount
    ) VALUES (
        v_booking_6, 'KV-BK-TEST-B2-006', v_user_customer, v_pandit_id, v_puja_id, 'home',
        'payment_pending'::public.booking_status, now() + INTERVAL '2 days', now() + INTERVAL '2 days 2 hours',
        10000.00, 'INR', 20.00, 2000.00, 8000.00, 10000.00
    );

    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id,
        due_at, created_at, updated_at
    ) VALUES (
        v_advance_order_6, v_booking_6, 'booking_advance', 2000.00, 'INR', 'created', 'razorpay', NULL,
        now() - INTERVAL '5 minutes', now() - INTERVAL '40 minutes', now() - INTERVAL '40 minutes'
    );

    PERFORM public.expire_stale_payment_orders();

    SELECT * INTO v_order_2 FROM public.payment_orders WHERE id = v_advance_order_6;
    IF v_order_2.status <> 'expired'::public.payment_order_status THEN
        RAISE EXCEPTION 'FAIL M: overdue advance order should be expired, got %', v_order_2.status;
    END IF;

    SELECT * INTO v_booking_rec FROM public.bookings WHERE id = v_booking_6;
    IF v_booking_rec.status <> 'cancelled'::public.booking_status THEN
        RAISE EXCEPTION 'FAIL M: payment_pending booking should be cancelled, got %', v_booking_rec.status;
    END IF;
    IF v_booking_rec.cancellation_reason IS DISTINCT FROM 'payment_timeout' THEN
        RAISE EXCEPTION 'FAIL M: cancellation reason should be payment_timeout, got %', v_booking_rec.cancellation_reason;
    END IF;
    RAISE NOTICE 'PASS M: overdue advance orders are still swept and their bookings cancelled';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL B-2 INTEGRATION SCENARIOS PASSED';
    RAISE NOTICE '=============================================================';
END $$;

-- Nothing is persisted.
ROLLBACK;
