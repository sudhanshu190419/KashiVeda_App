-- =============================================================================
-- Test Script: notification_phase1_money_test.sql
-- Description: REAL PostgreSQL integration test for the Coverage Phase 1
--              money/trust notification producers (Migration 085).
--
-- What this proves that Jest cannot: the triggers and functions ACTUALLY
-- INSTALLED in the database behave correctly on real state transitions, with
-- real constraints, real joins and real exception guards. Nothing here
-- re-creates a producer inline.
--
-- Prerequisites:
--   A DISPOSABLE database (or one transaction) at the schema produced by
--   migrations 001–085. NEVER run against production.
--
-- Safety:
--   Everything runs inside BEGIN … ROLLBACK. No state persists. Fixtures use
--   gen_random_uuid() ids and the reserved '@test.kashiveda.org' domain.
--
-- Execution (standalone, schema already at 085):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/notification_phase1_money_test.sql
--
-- Execution without a migrated database (applies 077–085 inside the same
-- transaction and rolls all of it back):
--   see the driver snippet in KASHIVEDA_COVERAGE_PHASE_1_MONEY_AND_TRUST_REPORT.md
--
-- Every assertion RAISEs NOTICE '<PASS>' or EXCEPTION 'FAIL: …', so
-- ON_ERROR_STOP makes the script exit non-zero on the first failure.
-- =============================================================================

BEGIN;

DO $$
DECLARE
    -- Actors
    v_customer     UUID := gen_random_uuid();
    v_pandit_user  UUID := gen_random_uuid();
    v_pandit       UUID := gen_random_uuid();
    v_cat_id       UUID := gen_random_uuid();
    v_puja_id      UUID := gen_random_uuid();

    -- Bookings
    v_b_exp        UUID := gen_random_uuid();  -- advance order expires
    v_b_fail       UUID := gen_random_uuid();  -- advance order fails
    v_b_cancel     UUID := gen_random_uuid();  -- order cancelled (silent)
    v_b_bal        UUID := gen_random_uuid();  -- balance paid
    v_b_comp       UUID := gen_random_uuid();  -- completed
    v_b_isolation  UUID := gen_random_uuid();  -- guard test
    v_b_done       UUID := gen_random_uuid();  -- completed with dangling balance
    v_b_cx         UUID := gen_random_uuid();  -- cancelled by pandit

    -- Payment orders
    v_o_exp        UUID := gen_random_uuid();
    v_o_fail       UUID := gen_random_uuid();
    v_o_cancel     UUID := gen_random_uuid();
    v_o_bal        UUID := gen_random_uuid();
    v_o_bal_iso    UUID := gen_random_uuid();
    v_o_adv_paid   UUID := gen_random_uuid();  -- ordinary advance (no receipt)
    v_o_paid       UUID := gen_random_uuid();  -- paid advance, refund source
    v_o_sub        UUID := gen_random_uuid();  -- subscription (must stay silent)
    v_o_done       UUID := gen_random_uuid();  -- balance order expired by completion
    v_o_cx         UUID := gen_random_uuid();  -- balance order expired after cancel

    -- Astrology subscription target (non-booking obligation)
    v_plan_id      UUID := gen_random_uuid();
    v_sub_id       UUID := gen_random_uuid();

    -- Transactions / refunds
    v_tx1          UUID := gen_random_uuid();
    v_tx2          UUID := gen_random_uuid();
    v_tx3          UUID := gen_random_uuid();
    v_refund1      UUID := gen_random_uuid();
    v_refund2      UUID := gen_random_uuid();
    v_refund3      UUID := gen_random_uuid();

    -- Scratch
    v_count        INT;
    v_channel      public.notification_channel;
    v_recipient    UUID;
    v_related      UUID;
    v_body         TEXT;
    v_title        TEXT;
    v_status       public.booking_status;
    v_order_status public.payment_order_status;
    v_exists       BOOLEAN;
    v_saved_fn     TEXT;
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'P1: money and trust notification producers (Migration 085)';
    RAISE NOTICE '=============================================================';

    -- -------------------------------------------------------------------------
    -- 0. Fixtures
    -- -------------------------------------------------------------------------
    INSERT INTO public.puja_categories (id, name)
    VALUES (v_cat_id, 'P1 Money Category ' || substr(gen_random_uuid()::text, 1, 8));

    INSERT INTO public.puja_services (
        id, category_id, name, description, default_duration_minutes, allowed_modes, is_active
    ) VALUES (
        v_puja_id, v_cat_id, 'P1 Money Ritual', 'Phase 1 producer verification', 60,
        ARRAY['home', 'temple', 'remote']::public.service_mode[], true
    );

    INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
    VALUES
        (v_customer, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p1.devotee@test.kashiveda.org', now(), now(), now()),
        (v_pandit_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p1.acharya@test.kashiveda.org', now(), now(), now());

    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES
        (v_customer, 'P1 Test Devotee', 'p1.devotee@test.kashiveda.org', 'active'),
        (v_pandit_user, 'P1 Test Acharya', 'p1.acharya@test.kashiveda.org', 'active')
    ON CONFLICT (id) DO UPDATE
        SET display_name = EXCLUDED.display_name, status = EXCLUDED.status;

    INSERT INTO public.pandit_profiles (
        id, user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km
    ) VALUES (v_pandit, v_pandit_user, 'approved', 'available', 25.3176, 82.9739, 25);

    INSERT INTO public.pandit_puja_services (id, pandit_id, puja_service_id, price, home_price, is_active)
    VALUES (gen_random_uuid(), v_pandit, v_puja_id, 5100.00, 5100.00, true);

    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES
        (v_b_exp, 'KV-P1-EXP', v_customer, v_pandit, v_puja_id, 'home',
         'payment_pending', now() + INTERVAL '2 days', now() + INTERVAL '2 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, NULL),
        (v_b_fail, 'KV-P1-FAIL', v_customer, v_pandit, v_puja_id, 'home',
         'payment_pending', now() + INTERVAL '3 days', now() + INTERVAL '3 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, NULL),
        (v_b_cancel, 'KV-P1-CANCEL', v_customer, v_pandit, v_puja_id, 'home',
         'payment_pending', now() + INTERVAL '3 days', now() + INTERVAL '3 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, NULL),
        (v_b_bal, 'KV-P1-BAL', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', now() + INTERVAL '4 days', now() + INTERVAL '4 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, now()),
        (v_b_comp, 'KV-P1-COMP', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', now() + INTERVAL '5 days', now() + INTERVAL '5 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, now()),
        (v_b_isolation, 'KV-P1-ISO', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', now() + INTERVAL '6 days', now() + INTERVAL '6 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, now()),
        (v_b_done, 'KV-P1-DONE', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', now() + INTERVAL '7 days', now() + INTERVAL '7 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, now()),
        (v_b_cx, 'KV-P1-CX', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', now() + INTERVAL '8 days', now() + INTERVAL '8 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, now());

    -- Astrology subscription order needs its own target row (chk_payment_orders_target).
    INSERT INTO public.astrology_subscription_plans (id, name, duration_days, price)
    VALUES (v_plan_id, 'P1 Test Plan ' || substr(gen_random_uuid()::text, 1, 8), 30, 999.00);

    INSERT INTO public.astrology_subscriptions (
        id, customer_id, plan_id, starts_at, ends_at, status
    ) VALUES (
        v_sub_id, v_customer, v_plan_id, now(), now() + INTERVAL '30 days',
        'payment_pending'::public.astrology_subscription_status
    );

    INSERT INTO public.payment_orders (
        id, booking_id, subscription_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES
        (v_o_exp, v_b_exp, NULL, 'booking_advance', 5100.00, 'INR', 'pending', 'razorpay',
         'order_p1_exp_' || substr(v_o_exp::text, 1, 8)),
        (v_o_fail, v_b_fail, NULL, 'booking_advance', 5100.00, 'INR', 'pending', 'razorpay',
         'order_p1_fail_' || substr(v_o_fail::text, 1, 8)),
        (v_o_cancel, v_b_cancel, NULL, 'booking_advance', 5100.00, 'INR', 'pending', 'razorpay',
         'order_p1_cancel_' || substr(v_o_cancel::text, 1, 8)),
        (v_o_bal, v_b_bal, NULL, 'booking_balance', 5100.00, 'INR', 'pending', 'razorpay',
         'order_p1_bal_' || substr(v_o_bal::text, 1, 8)),
        (v_o_bal_iso, v_b_isolation, NULL, 'booking_balance', 5100.00, 'INR', 'pending', 'razorpay',
         'order_p1_biso_' || substr(v_o_bal_iso::text, 1, 8)),
        (v_o_adv_paid, v_b_comp, NULL, 'booking_advance', 5100.00, 'INR', 'pending', 'razorpay',
         'order_p1_adv_' || substr(v_o_adv_paid::text, 1, 8)),
        (v_o_paid, v_b_comp, NULL, 'booking_advance', 5100.00, 'INR', 'paid', 'razorpay',
         'order_p1_paid_' || substr(v_o_paid::text, 1, 8)),
        (v_o_sub, NULL, v_sub_id, 'subscription', 999.00, 'INR', 'pending', 'razorpay',
         'order_p1_sub_' || substr(v_o_sub::text, 1, 8)),
        (v_o_done, v_b_done, NULL, 'booking_balance', 5100.00, 'INR', 'pending', 'razorpay',
         'order_p1_done_' || substr(v_o_done::text, 1, 8)),
        (v_o_cx, v_b_cx, NULL, 'booking_balance', 5100.00, 'INR', 'pending', 'razorpay',
         'order_p1_cx_' || substr(v_o_cx::text, 1, 8));

    -- A captured advance charge for v_b_comp, used as the refund source.
    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES
        (v_tx1, v_o_paid, 'pay_p1_1_' || substr(v_tx1::text, 1, 8), 5100.00, 'captured', now());

    -- No producer may have fired during fixture setup.
    SELECT count(*) INTO v_count FROM public.notifications WHERE recipient_id IN (v_customer, v_pandit_user);
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 0: fixtures produced % notifications before any transition', v_count;
    END IF;
    RAISE NOTICE 'PASS 0: no notification exists before a money/trust transition';

    -- Service-role style execution: no JWT.
    PERFORM set_config('request.jwt.claims', '', true);

    -- -------------------------------------------------------------------------
    -- 1. Booking payment order expires -> one customer notification
    -- -------------------------------------------------------------------------
    UPDATE public.payment_orders SET status = 'expired'::public.payment_order_status WHERE id = v_o_exp;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type = 'booking.payment_failed' AND related_booking_id = v_b_exp;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 1: expired advance payment produced % notifications (expected 1)', v_count;
    END IF;

    SELECT recipient_id, related_booking_id, channel, body, title
    INTO v_recipient, v_related, v_channel, v_body, v_title
    FROM public.notifications
    WHERE type = 'booking.payment_failed' AND related_booking_id = v_b_exp;

    IF v_recipient <> v_customer THEN
        RAISE EXCEPTION 'FAIL 14: payment failure went to % instead of the booking customer', v_recipient;
    END IF;
    IF v_related <> v_b_exp THEN
        RAISE EXCEPTION 'FAIL 14: payment failure is not linked to its booking';
    END IF;
    IF v_channel <> 'in_app'::public.notification_channel THEN
        RAISE EXCEPTION 'FAIL 13: expected channel in_app, got %', v_channel;
    END IF;
    IF v_title <> 'Payment Not Completed' THEN
        RAISE EXCEPTION 'FAIL 1: unexpected title %', v_title;
    END IF;
    IF v_body <> 'Your booking payment was not completed before the checkout expired. If any amount was deducted, it will be refunded automatically.' THEN
        RAISE EXCEPTION 'FAIL 2: expiry copy does not describe an expired checkout: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 1: expired booking payment notifies the customer once';
    RAISE NOTICE 'PASS 2: expiry copy is distinct from a gateway failure';
    RAISE NOTICE 'PASS 13/14: channel is in_app with the correct recipient and booking';

    -- -------------------------------------------------------------------------
    -- 2. Booking payment order fails -> one customer notification, failure copy
    -- -------------------------------------------------------------------------
    UPDATE public.payment_orders SET status = 'failed'::public.payment_order_status WHERE id = v_o_fail;

    SELECT count(*), (array_agg(body))[1] INTO v_count, v_body
    FROM public.notifications
    WHERE type = 'booking.payment_failed' AND related_booking_id = v_b_fail;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 1: failed advance payment produced % notifications', v_count;
    END IF;
    IF v_body <> 'Your payment could not be completed. If any amount was deducted, it will be refunded automatically.' THEN
        RAISE EXCEPTION 'FAIL 2: failure copy is wrong: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 1b/2b: failed booking payment notifies once with failure-specific copy';

    -- 'cancelled' is not a checkout outcome (booking ended) and stays silent.
    UPDATE public.payment_orders SET status = 'cancelled'::public.payment_order_status WHERE id = v_o_cancel;
    SELECT count(*) INTO v_count
    FROM public.notifications WHERE related_booking_id = v_b_cancel;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 2: cancelled payment order produced % notifications', v_count;
    END IF;
    RAISE NOTICE 'PASS 2c: a cancelled payment order stays silent';

    -- -------------------------------------------------------------------------
    -- 3. Non-booking (astrology subscription) order expiry stays silent
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'booking.payment_failed';

    UPDATE public.payment_orders SET status = 'expired'::public.payment_order_status WHERE id = v_o_sub;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'booking.payment_failed';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 3: subscription order expiry produced a booking failure notification (%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 3: astrology subscription expiry does not generate a booking failure notification';

    -- -------------------------------------------------------------------------
    -- 4. Duplicate webhook / housekeeping processing cannot duplicate
    -- -------------------------------------------------------------------------
    -- Same-status update (webhook replay touching an already-expired row).
    UPDATE public.payment_orders SET status = 'expired'::public.payment_order_status WHERE id = v_o_exp;

    -- Re-entry through the same terminal state (housekeeping replay / a retry
    -- that re-marks the order). The event key must suppress the second insert.
    UPDATE public.payment_orders SET status = 'pending'::public.payment_order_status WHERE id = v_o_exp;
    UPDATE public.payment_orders SET status = 'expired'::public.payment_order_status WHERE id = v_o_exp;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'booking.payment_failed' AND related_booking_id = v_b_exp;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 4: repeated expiry processing duplicated the notification (%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 4: duplicate expiry/webhook processing produces exactly one notification';

    -- -------------------------------------------------------------------------
    -- 5. Successful balance payment notifies the customer once
    -- -------------------------------------------------------------------------
    UPDATE public.payment_orders SET status = 'paid'::public.payment_order_status WHERE id = v_o_bal;

    SELECT count(*), (array_agg(recipient_id))[1], (array_agg(related_booking_id))[1], (array_agg(body))[1]
    INTO v_count, v_recipient, v_related, v_body
    FROM public.notifications
    WHERE type = 'booking.payment_succeeded' AND related_booking_id = v_b_bal;

    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 5: balance payment produced % notifications (expected 1)', v_count;
    END IF;
    IF v_recipient <> v_customer THEN
        RAISE EXCEPTION 'FAIL 14: balance receipt went to % instead of the customer', v_recipient;
    END IF;
    IF v_related <> v_b_bal THEN
        RAISE EXCEPTION 'FAIL 14: balance receipt is not linked to its booking';
    END IF;
    IF v_body <> 'Your remaining dakshina balance has been received successfully.' THEN
        RAISE EXCEPTION 'FAIL 5: unexpected balance receipt copy %', v_body;
    END IF;
    RAISE NOTICE 'PASS 5: a verified balance payment notifies the customer with booking context';

    -- -------------------------------------------------------------------------
    -- 6. Ordinary advance payment does not add a payment-success notification
    -- -------------------------------------------------------------------------
    -- An unverified client callback only writes a payment_transactions row; it
    -- must not notify anything (the order is still pending).
    INSERT INTO public.payment_transactions (
        payment_order_id, provider_payment_id, amount, status
    ) VALUES (
        v_o_adv_paid, 'pay_p1_unverified_' || substr(gen_random_uuid()::text, 1, 8), 5100.00, 'created'
    );

    UPDATE public.payment_orders SET status = 'paid'::public.payment_order_status WHERE id = v_o_adv_paid;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'booking.payment_succeeded';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 6: an advance payment produced a payment-success notification (%)', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'booking.payment_succeeded' AND related_booking_id = v_b_comp;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 6: ordinary advance payment duplicated booking confirmation';
    END IF;
    RAISE NOTICE 'PASS 6: advance payments create no payment-success notification, unverified callbacks stay silent';

    -- -------------------------------------------------------------------------
    -- 7. Refund creation notifies once ("initiated", never "credited")
    -- -------------------------------------------------------------------------
    INSERT INTO public.refunds (id, payment_transaction_id, amount, reason, status)
    VALUES (v_refund1, v_tx1, 5100.00, 'P1 cancellation refund', 'requested'::public.refund_status);

    SELECT count(*), (array_agg(recipient_id))[1], (array_agg(related_booking_id))[1], (array_agg(body))[1]
    INTO v_count, v_recipient, v_related, v_body
    FROM public.notifications
    WHERE type = 'payment.refund_initiated' AND related_booking_id = v_b_comp;

    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 7: refund creation produced % initiation notifications', v_count;
    END IF;
    IF v_recipient <> v_customer THEN
        RAISE EXCEPTION 'FAIL 14: refund initiation went to % instead of the customer', v_recipient;
    END IF;
    IF v_related <> v_b_comp THEN
        RAISE EXCEPTION 'FAIL 14: refund initiation is not linked to the booking';
    END IF;
    IF v_body <> 'Your refund has been initiated. It will be credited to your original payment method within 5-7 business days.' THEN
        RAISE EXCEPTION 'FAIL 7: refund initiation copy must not claim the money arrived: %', v_body;
    END IF;
    IF v_body ILIKE '%processed%' OR v_body ILIKE '%bank account%' THEN
        RAISE EXCEPTION 'FAIL 7: refund initiation claims completion: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 7: refund creation notifies the customer once with "initiated" copy';

    -- -------------------------------------------------------------------------
    -- 8. Dispatch / processing does not produce a second initiation
    -- -------------------------------------------------------------------------
    UPDATE public.refunds SET status = 'processed'::public.refund_status, processed_at = now()
    WHERE id = v_refund1;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'payment.refund_initiated' AND related_booking_id = v_b_comp;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 8: refund dispatch produced another initiation notification (%)', v_count;
    END IF;

    -- 084's processed producer still fires exactly once alongside it.
    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'payment.refund_processed' AND related_booking_id = v_b_comp;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 8: refund processed notification count is % (expected 1)', v_count;
    END IF;
    RAISE NOTICE 'PASS 8: dispatch/processing creates no second initiation and 084 still fires once';

    -- -------------------------------------------------------------------------
    -- 9. Failed refund notifies once
    -- -------------------------------------------------------------------------
    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES (
        v_tx2, v_o_paid, 'pay_p1_2_' || substr(v_tx2::text, 1, 8), 500.00, 'captured', now()
    );

    INSERT INTO public.refunds (id, payment_transaction_id, amount, reason, status)
    VALUES (v_refund2, v_tx2, 500.00, 'P1 failed refund', 'requested'::public.refund_status);

    UPDATE public.refunds
    SET status = 'failed'::public.refund_status, provider_refund_id = 'rfnd_p1_fail_' || substr(v_refund2::text, 1, 8)
    WHERE id = v_refund2;

    SELECT count(*), (array_agg(recipient_id))[1], (array_agg(body))[1]
    INTO v_count, v_recipient, v_body
    FROM public.notifications WHERE type = 'payment.refund_failed';

    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 9: failed refund produced % notifications (expected 1)', v_count;
    END IF;
    IF v_recipient <> v_customer THEN
        RAISE EXCEPTION 'FAIL 14: refund failure went to % instead of the customer', v_recipient;
    END IF;
    IF v_body <> 'We could not complete your refund automatically. Our support team will contact you to finish it.' THEN
        RAISE EXCEPTION 'FAIL 9: unexpected refund failure copy %', v_body;
    END IF;
    RAISE NOTICE 'PASS 9: a genuinely failed refund notifies the customer once';

    -- -------------------------------------------------------------------------
    -- 10. Repeated failure reconciliation cannot duplicate
    -- -------------------------------------------------------------------------
    -- Reconciler called again while already failed.
    UPDATE public.refunds SET status = 'failed'::public.refund_status WHERE id = v_refund2;

    -- A retry cycle that re-queues and fails again keeps the same event key.
    UPDATE public.refunds SET status = 'requested'::public.refund_status WHERE id = v_refund2;
    UPDATE public.refunds SET status = 'failed'::public.refund_status WHERE id = v_refund2;

    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'payment.refund_failed';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 10: repeated failure processing duplicated the notification (%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 10: repeated refund-failure processing produces exactly one notification';

    -- -------------------------------------------------------------------------
    -- 11. Booking completion notifies the customer once
    -- -------------------------------------------------------------------------
    UPDATE public.bookings
    SET status = 'completed'::public.booking_status, completed_at = now()
    WHERE id = v_b_comp;

    SELECT count(*), (array_agg(recipient_id))[1], (array_agg(related_booking_id))[1], (array_agg(body))[1]
    INTO v_count, v_recipient, v_related, v_body
    FROM public.notifications WHERE type = 'booking.completed' AND related_booking_id = v_b_comp;

    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 11: completion produced % notifications (expected 1)', v_count;
    END IF;
    IF v_recipient <> v_customer THEN
        RAISE EXCEPTION 'FAIL 14: completion went to % instead of the customer', v_recipient;
    END IF;
    IF v_related <> v_b_comp THEN
        RAISE EXCEPTION 'FAIL 14: completion is not linked to its booking';
    END IF;
    IF v_body <> 'Your puja has been completed. Thank you for choosing Kashi Veda.' THEN
        RAISE EXCEPTION 'FAIL 11: unexpected completion copy %', v_body;
    END IF;
    RAISE NOTICE 'PASS 11: completion notifies the customer once with booking context';

    -- -------------------------------------------------------------------------
    -- 12. Repeated completion operations cannot duplicate
    -- -------------------------------------------------------------------------
    UPDATE public.bookings
    SET status = 'completed'::public.booking_status, completed_at = now()
    WHERE id = v_b_comp;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'booking.completed' AND related_booking_id = v_b_comp;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 12: repeated completion duplicated the notification (%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 12: repeated completion produces exactly one notification';

    -- -------------------------------------------------------------------------
    -- 2d. No second "expired checkout" message for a booking that has already
    --     ended. Completion expires dangling balance orders; cancellation has
    --     its own notification.
    -- -------------------------------------------------------------------------
    UPDATE public.bookings
    SET status = 'completed'::public.booking_status, completed_at = now()
    WHERE id = v_b_done;

    UPDATE public.payment_orders SET status = 'expired'::public.payment_order_status WHERE id = v_o_done;

    UPDATE public.bookings
    SET status = 'cancelled'::public.booking_status,
        cancellation_reason = 'pandit_unavailable', cancelled_at = now()
    WHERE id = v_b_cx;

    UPDATE public.payment_orders SET status = 'expired'::public.payment_order_status WHERE id = v_o_cx;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE related_booking_id IN (v_b_done, v_b_cx)
      AND type = 'booking.payment_failed';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 2d: ended bookings produced % payment-failure notices', v_count;
    END IF;
    RAISE NOTICE 'PASS 2d: a completed/cancelled booking never gets a second expired-checkout message';

    -- -------------------------------------------------------------------------
    -- 13. Every Phase 1 row is explicitly in_app with an event_key
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type IN ('booking.payment_failed', 'booking.payment_succeeded',
                   'payment.refund_initiated', 'payment.refund_failed', 'booking.completed');
    IF v_count < 6 THEN
        RAISE EXCEPTION 'FAIL 13: expected at least 6 Phase 1 rows, found %', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type IN ('booking.payment_failed', 'booking.payment_succeeded',
                   'payment.refund_initiated', 'payment.refund_failed', 'booking.completed')
      AND (channel <> 'in_app'::public.notification_channel OR event_key IS NULL);
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 13: % Phase 1 rows are not in_app / lack an event_key', v_count;
    END IF;
    RAISE NOTICE 'PASS 13: every Phase 1 notification is channel=in_app and idempotent';

    -- -------------------------------------------------------------------------
    -- 15. A failing notification path cannot reverse the business transaction
    -- -------------------------------------------------------------------------
    v_saved_fn := pg_get_functiondef('public.create_in_app_notification(uuid,text,text,text,uuid,text)'::regprocedure);

    CREATE OR REPLACE FUNCTION public.create_in_app_notification(
        p_recipient_id UUID, p_type TEXT, p_title TEXT, p_body TEXT,
        p_related_booking_id UUID DEFAULT NULL, p_event_key TEXT DEFAULT NULL
    ) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
    BEGIN
        RAISE EXCEPTION 'simulated notification failure';
    END;
    $f$;

    -- a) booking completion survives
    UPDATE public.bookings
    SET status = 'completed'::public.booking_status, completed_at = now()
    WHERE id = v_b_isolation;
    SELECT status INTO v_status FROM public.bookings WHERE id = v_b_isolation;
    IF v_status <> 'completed'::public.booking_status THEN
        RAISE EXCEPTION 'FAIL 15: notification failure rolled back booking completion (status=%)', v_status;
    END IF;

    -- b) balance payment confirmation survives
    UPDATE public.payment_orders SET status = 'paid'::public.payment_order_status WHERE id = v_o_bal_iso;
    SELECT status INTO v_order_status FROM public.payment_orders WHERE id = v_o_bal_iso;
    IF v_order_status <> 'paid'::public.payment_order_status THEN
        RAISE EXCEPTION 'FAIL 15: notification failure rolled back a balance payment (status=%)', v_order_status;
    END IF;

    -- c) refund creation survives
    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES (
        v_tx3, v_o_paid, 'pay_p1_3_' || substr(v_tx3::text, 1, 8), 250.00, 'captured', now()
    );

    INSERT INTO public.refunds (id, payment_transaction_id, amount, reason, status)
    VALUES (v_refund3, v_tx3, 250.00, 'P1 isolation refund', 'requested'::public.refund_status);

    SELECT EXISTS (SELECT 1 FROM public.refunds WHERE id = v_refund3) INTO v_exists;
    IF NOT v_exists THEN
        RAISE EXCEPTION 'FAIL 15: notification failure rolled back refund creation';
    END IF;

    -- d) refund failure reconciliation survives
    UPDATE public.refunds SET status = 'failed'::public.refund_status WHERE id = v_refund3;
    SELECT status INTO v_status FROM public.bookings WHERE id = v_b_isolation;
    IF v_status <> 'completed'::public.booking_status THEN
        RAISE EXCEPTION 'FAIL 15: state drifted during failure isolation test';
    END IF;

    RAISE NOTICE 'PASS 15: notification failures cannot reverse payment, refund or completion';

    -- Restore the real writer so the RLS section runs against the real object.
    EXECUTE v_saved_fn;

    -- -------------------------------------------------------------------------
    -- 16. RLS and client permissions remain unchanged
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notifications';
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 16: notifications should keep exactly 3 policies, found %', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications' AND cmd = 'INSERT';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 16: an INSERT policy was added to notifications';
    END IF;

    IF has_table_privilege('authenticated', 'public.notifications', 'INSERT') THEN
        RAISE EXCEPTION 'FAIL 16: authenticated gained INSERT on notifications';
    END IF;

    FOR v_exists IN
        SELECT has_function_privilege('authenticated', 'public.trg_notify_payment_order_event()', 'EXECUTE')
        UNION ALL
        SELECT has_function_privilege('authenticated', 'public.trg_notify_refund_initiated()', 'EXECUTE')
        UNION ALL
        SELECT has_function_privilege('authenticated', 'public.trg_notify_refund_failed()', 'EXECUTE')
        UNION ALL
        SELECT has_function_privilege('authenticated', 'public.trg_notify_booking_completed()', 'EXECUTE')
        UNION ALL
        SELECT has_function_privilege('anon', 'public.trg_notify_payment_order_event()', 'EXECUTE')
    LOOP
        IF v_exists THEN
            RAISE EXCEPTION 'FAIL 16: a client role can EXECUTE a Phase 1 producer';
        END IF;
    END LOOP;

    BEGIN
        EXECUTE 'SET LOCAL ROLE authenticated';
        INSERT INTO public.notifications (recipient_id, channel, type, title, body, status, event_key)
        VALUES (v_customer, 'in_app', 'booking.completed', 'x', 'y', 'sent',
                'p1-rls-probe-' || gen_random_uuid()::text);
        RESET ROLE;
        RAISE EXCEPTION 'FAIL 16: authenticated could INSERT into notifications';
    EXCEPTION
        WHEN insufficient_privilege OR check_violation THEN
            RESET ROLE;
            RAISE NOTICE 'PASS 16: authenticated still cannot insert notifications directly';
    END;

    SELECT count(*) INTO v_count
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('trg_notify_payment_order_event', 'trg_notify_refund_initiated',
                        'trg_notify_refund_failed', 'trg_notify_booking_completed')
      AND p.prosecdef
      AND array_to_string(p.proconfig, ',') = 'search_path=""';
    IF v_count <> 4 THEN
        RAISE EXCEPTION 'FAIL 16: expected 4 SECURITY DEFINER producers with pinned search_path, found %', v_count;
    END IF;

    -- Migration 084 producers still attached and untouched.
    SELECT count(*) INTO v_count
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND NOT t.tgisinternal
      AND t.tgname IN ('trg_notify_booking_event', 'trg_notify_refund_processed', 'trg_notify_kundli_status');
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 16: 084 producers were altered (attached=%)', v_count;
    END IF;

    RAISE NOTICE 'PASS 16: RLS, grants, search_path and 084 producers are unchanged';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL PHASE 1 MONEY/TRUST PRODUCER CHECKS PASSED';
    RAISE NOTICE '=============================================================';
END;
$$;

ROLLBACK;
