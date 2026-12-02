-- =============================================================================
-- Test Script: notification_producers_test.sql
-- Description: REAL PostgreSQL integration test for Phase 1B notification
--              producers (Migration 084) including the C1/C2/C3 corrections.
--
-- What this test does that the Jest suite cannot: it exercises the trigger and
-- function definitions ACTUALLY INSTALLED in the database. Nothing here
-- re-creates a producer inline, so it verifies real PostgreSQL behaviour.
--
-- Prerequisites:
--   A DISPOSABLE database with migrations applied through
--   084_notification_event_producers.sql. Never run this against production.
--
-- Safety:
--   Everything runs inside BEGIN … ROLLBACK. No state is persisted. Fixtures
--   use gen_random_uuid() ids and a reserved '@test.kashiveda.org' domain.
--
-- Execution:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/notification_producers_test.sql
--   (or: docker exec -i <db-container> psql -U postgres -d <db> -v ON_ERROR_STOP=1 < supabase/tests/notification_producers_test.sql)
--
-- Each assertion RAISEs NOTICE '<pass>' on success and RAISEs EXCEPTION
-- 'FAIL: …' on failure, so ON_ERROR_STOP makes the script exit non-zero.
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
    v_booking      UUID := gen_random_uuid();   -- confirmation / reschedule / cancel
    v_booking_pp   UUID := gen_random_uuid();   -- payment_pending abort (C2)
    v_booking_3    UUID := gen_random_uuid();   -- insert-failure isolation

    -- Money
    v_order        UUID := gen_random_uuid();
    v_tx           UUID := gen_random_uuid();
    v_refund       UUID := gen_random_uuid();

    -- Kundli
    v_kundli       UUID := gen_random_uuid();

    -- Scratch
    v_count        INT;
    v_id           UUID;
    v_channel      public.notification_channel;
    v_related      UUID;
    v_body         TEXT;
    v_expected     TEXT;
    v_allowed      BOOLEAN;
    v_config       TEXT[];
    v_saved_fn     TEXT;
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'P1B: notification event producers (Migration 084)';
    RAISE NOTICE '=============================================================';

    -- -------------------------------------------------------------------------
    -- 0. Fixtures
    -- -------------------------------------------------------------------------
    INSERT INTO public.puja_categories (id, name)
    VALUES (v_cat_id, 'P1B Notification Category ' || substr(gen_random_uuid()::text, 1, 8));

    INSERT INTO public.puja_services (
        id, category_id, name, description, default_duration_minutes, allowed_modes, is_active
    ) VALUES (
        v_puja_id, v_cat_id, 'P1B Notification Ritual', 'Notification producer verification', 60,
        ARRAY['home', 'temple', 'remote']::public.service_mode[], true
    );

    -- profiles.id references auth.users, so the auth rows come first.
    INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
    VALUES
        (v_customer, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p1b.devotee@test.kashiveda.org', now(), now(), now()),
        (v_pandit_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p1b.acharya@test.kashiveda.org', now(), now(), now());

    -- The auth signup trigger normally creates the profile row; upsert keeps the
    -- fixture correct whether or not that trigger is present.
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES
        (v_customer, 'P1B Test Devotee', 'p1b.devotee@test.kashiveda.org', 'active'),
        (v_pandit_user, 'P1B Test Acharya', 'p1b.acharya@test.kashiveda.org', 'active')
    ON CONFLICT (id) DO UPDATE
        SET display_name = EXCLUDED.display_name,
            status = EXCLUDED.status;

    INSERT INTO public.pandit_profiles (
        id, user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km
    ) VALUES (
        v_pandit, v_pandit_user, 'approved', 'available', 25.3176, 82.9739, 25
    );

    INSERT INTO public.pandit_puja_services (
        id, pandit_id, puja_service_id, price, home_price, is_active
    ) VALUES (
        gen_random_uuid(), v_pandit, v_puja_id, 5100.00, 5100.00, true
    );

    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES
        (v_booking, 'KV-P1B-001', v_customer, v_pandit, v_puja_id, 'home',
         'payment_pending'::public.booking_status, now() + INTERVAL '2 days', now() + INTERVAL '2 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, NULL),
        (v_booking_pp, 'KV-P1B-002', v_customer, v_pandit, v_puja_id, 'home',
         'payment_pending'::public.booking_status, now() + INTERVAL '3 days', now() + INTERVAL '3 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, NULL),
        (v_booking_3, 'KV-P1B-003', v_customer, v_pandit, v_puja_id, 'home',
         'payment_pending'::public.booking_status, now() + INTERVAL '4 days', now() + INTERVAL '4 days 1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, NULL);

    -- No notification exists before any transition.
    SELECT count(*) INTO v_count FROM public.notifications WHERE recipient_id IN (v_customer, v_pandit_user);
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 0: fixtures produced % notifications before any status change', v_count;
    END IF;
    RAISE NOTICE 'PASS 0: no notification exists before a status transition';

    -- -------------------------------------------------------------------------
    -- 1 + 2. Booking confirmation: customer notification + pandit assignment
    --        auth.uid() is NULL here (service-role path) => both parties.
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claims', '', true);

    UPDATE public.bookings SET status = 'confirmed'::public.booking_status, confirmed_at = now()
    WHERE id = v_booking;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE related_booking_id = v_booking AND type = 'booking.confirmed' AND recipient_id = v_customer;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 1: expected 1 customer booking.confirmed, got %', v_count;
    END IF;

    SELECT channel, body, related_booking_id INTO v_channel, v_body, v_related
    FROM public.notifications
    WHERE related_booking_id = v_booking AND type = 'booking.confirmed';
    IF v_channel <> 'in_app'::public.notification_channel THEN
        RAISE EXCEPTION 'FAIL 12: expected channel in_app, got %', v_channel;
    END IF;
    IF v_body <> 'Your Puja booking has been confirmed successfully.' THEN
        RAISE EXCEPTION 'FAIL 1: unexpected body %', v_body;
    END IF;
    IF v_related <> v_booking THEN
        RAISE EXCEPTION 'FAIL 1: confirmation not linked to its booking';
    END IF;
    RAISE NOTICE 'PASS 1: booking confirmation writes one in_app notification to the customer';

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type = 'booking.pandit_assigned' AND recipient_id = v_pandit_user AND related_booking_id = v_booking;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 2: expected 1 pandit assignment for the pandit user, got %', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type = 'booking.pandit_assigned' AND recipient_id <> v_pandit_user;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 2: pandit assignment reached a non-pandit recipient';
    END IF;
    RAISE NOTICE 'PASS 2: pandit assignment reaches the intended pandit only';

    -- -------------------------------------------------------------------------
    -- 9. Idempotency: repeated update + duplicate key + duplicate direct call
    -- -------------------------------------------------------------------------
    UPDATE public.bookings SET status = 'confirmed'::public.booking_status WHERE id = v_booking;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE related_booking_id = v_booking AND type = 'booking.confirmed';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 9: non-transition update duplicated the confirmation (%)', v_count;
    END IF;

    v_id := public.create_in_app_notification(
        v_customer, 'booking.confirmed', 'Puja Booking Confirmed', 'duplicate attempt',
        v_booking, 'booking.confirmed:' || v_booking::text
    );
    IF v_id IS NOT NULL THEN
        RAISE EXCEPTION 'FAIL 9: duplicate event_key returned a new id instead of NULL';
    END IF;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE related_booking_id = v_booking AND type = 'booking.confirmed';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 9: duplicate event_key produced a second row (%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 9: duplicate event keys cannot produce duplicate notifications';

    -- -------------------------------------------------------------------------
    -- 10. Event key validation (C3)
    -- -------------------------------------------------------------------------
    BEGIN
        PERFORM public.create_in_app_notification(v_customer, 'booking.confirmed', 'T', 'B', NULL, NULL);
        RAISE EXCEPTION 'FAIL 10: NULL event_key was accepted';
    EXCEPTION WHEN null_value_not_allowed THEN
        RAISE NOTICE 'PASS 10a: NULL event_key is rejected';
    END;

    BEGIN
        PERFORM public.create_in_app_notification(v_customer, 'booking.confirmed', 'T', 'B', NULL, '   ');
        RAISE EXCEPTION 'FAIL 10: blank event_key was accepted';
    EXCEPTION WHEN null_value_not_allowed THEN
        RAISE NOTICE 'PASS 10b: blank event_key is rejected';
    END;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE body IN ('B', 'duplicate attempt');
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 10: a rejected call still wrote % rows', v_count;
    END IF;
    RAISE NOTICE 'PASS 10c: rejected calls never insert without idempotency protection';

    -- -------------------------------------------------------------------------
    -- 5. Reschedule: one notification per genuine event, actor excluded
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_customer)::text, true);

    UPDATE public.bookings
    SET status = 'rescheduled'::public.booking_status, reschedule_count = 1
    WHERE id = v_booking;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE related_booking_id = v_booking AND type = 'booking.rescheduled';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 5: expected exactly 1 reschedule notification, got %', v_count;
    END IF;

    SELECT recipient_id INTO v_id
    FROM public.notifications WHERE related_booking_id = v_booking AND type = 'booking.rescheduled';
    IF v_id <> v_pandit_user THEN
        RAISE EXCEPTION 'FAIL 5: customer-initiated reschedule should notify the pandit, got %', v_id;
    END IF;

    -- Re-confirmation after reschedule is deduped by design (same event key),
    -- and must not produce a second confirmation row.
    UPDATE public.bookings SET status = 'confirmed'::public.booking_status WHERE id = v_booking;
    SELECT count(*) INTO v_count
    FROM public.notifications WHERE related_booking_id = v_booking AND type = 'booking.confirmed';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 5: re-confirmation duplicated the confirmation row (%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 5: reschedule notifies once per occurrence and excludes the actor';

    -- -------------------------------------------------------------------------
    -- 3. Post-confirmation cancellation: counterparty only, both sides on
    --    service-role cancellation.
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_pandit_user)::text, true);

    UPDATE public.bookings
    SET status = 'cancelled'::public.booking_status, cancellation_reason = 'pandit_unavailable'
    WHERE id = v_booking;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE related_booking_id = v_booking AND type = 'booking.cancelled' AND recipient_id = v_customer;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 3: customer was not notified of the pandit cancellation (%)', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE related_booking_id = v_booking AND type = 'booking.cancelled' AND recipient_id = v_pandit_user;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 3: the cancelling pandit was notified of their own action (%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 3: post-confirmation cancellation notifies the counterparty only';

    -- -------------------------------------------------------------------------
    -- 4. Pre-payment cancellation: nobody is notified (C2)
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claims', '', true);

    UPDATE public.bookings
    SET status = 'cancelled'::public.booking_status, cancellation_reason = 'payment_timeout'
    WHERE id = v_booking_pp;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE related_booking_id = v_booking_pp;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 4: payment_pending -> cancelled produced % notifications', v_count;
    END IF;
    RAISE NOTICE 'PASS 4: pre-payment cancellation produces no customer or pandit notification';

    -- Genuine post-payment cancellation still notifies both parties when the
    -- cancellation comes from the service role (auth.uid() is NULL).
    UPDATE public.bookings SET status = 'confirmed'::public.booking_status, confirmed_at = now()
    WHERE id = v_booking_3;

    UPDATE public.bookings
    SET status = 'cancelled'::public.booking_status, cancellation_reason = 'admin_cancelled'
    WHERE id = v_booking_3;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE related_booking_id = v_booking_3 AND type = 'booking.cancelled';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 4: post-payment cancellation should notify both parties, got %', v_count;
    END IF;
    RAISE NOTICE 'PASS 4b: post-payment cancellation still notifies both parties';

    -- -------------------------------------------------------------------------
    -- 6 + 7. Refund: request/dispatch silent, processed notifies
    -- -------------------------------------------------------------------------
    INSERT INTO public.payment_orders (
        id, booking_id, purpose, amount, currency, status, provider, provider_order_id
    ) VALUES (
        v_order, v_booking, 'booking_advance', 5100.00, 'INR', 'paid', 'razorpay',
        'order_p1b_' || substr(v_order::text, 1, 8)
    );

    INSERT INTO public.payment_transactions (
        id, payment_order_id, provider_payment_id, amount, status, paid_at
    ) VALUES (
        v_tx, v_order, 'pay_p1b_' || substr(v_tx::text, 1, 8), 5100.00, 'captured', now()
    );

    INSERT INTO public.refunds (id, payment_transaction_id, amount, reason, status)
    VALUES (v_refund, v_tx, 5100.00, 'P1B test refund', 'requested'::public.refund_status);

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'payment.refund_processed';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 6: refund creation produced a processed notification (%)', v_count;
    END IF;

    UPDATE public.refunds SET status = 'processing'::public.refund_status WHERE id = v_refund;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'payment.refund_processed';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 6: refund dispatch produced a processed notification (%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 6: requesting or dispatching a refund notifies nobody';

    UPDATE public.refunds SET status = 'processed'::public.refund_status, processed_at = now()
    WHERE id = v_refund;

    SELECT count(*), (array_agg(recipient_id))[1], (array_agg(related_booking_id))[1]
    INTO v_count, v_id, v_related
    FROM public.notifications WHERE type = 'payment.refund_processed';

    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 7: expected 1 refund notification, got %', v_count;
    END IF;
    IF v_id <> v_customer THEN
        RAISE EXCEPTION 'FAIL 7: refund notification went to % instead of the customer', v_id;
    END IF;
    IF v_related <> v_booking THEN
        RAISE EXCEPTION 'FAIL 7: refund notification is missing booking context';
    END IF;
    RAISE NOTICE 'PASS 7: processed refund notifies the customer with booking context';

    -- Repeated processed transition is a no-op at the trigger level.
    UPDATE public.refunds SET status = 'processed'::public.refund_status WHERE id = v_refund;
    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'payment.refund_processed';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 7: repeat processed transition duplicated the notification (%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 7b: repeat processed transition produces no duplicate';

    -- -------------------------------------------------------------------------
    -- 8. Kundli status transitions
    -- -------------------------------------------------------------------------
    INSERT INTO public.kundli_orders (
        id, order_number, customer_id, pandit_id, price, date_of_birth, time_of_birth, place_of_birth
    ) VALUES (
        v_kundli, 'KV-KU-P1B-001', v_customer, v_pandit, 1100.00, DATE '1990-04-12', TIME '06:30',
        'Varanasi, Uttar Pradesh'
    );

    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'kundli.order_status';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 8: kundli insert (payment_pending) notified (%)', v_count;
    END IF;

    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_customer)::text, true);
    UPDATE public.kundli_orders SET status = 'paid'::public.kundli_order_status WHERE id = v_kundli;
    -- The customer is the actor here, so nothing is expected.
    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'kundli.order_status';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 8: actor received their own kundli notification (%)', v_count;
    END IF;

    PERFORM set_config('request.jwt.claims', '', true);
    UPDATE public.kundli_orders SET status = 'in_progress'::public.kundli_order_status WHERE id = v_kundli;

    SELECT count(*), (array_agg(body))[1] INTO v_count, v_body
    FROM public.notifications WHERE type = 'kundli.order_status';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 8: expected 1 kundli notification after in_progress, got %', v_count;
    END IF;
    IF v_body <> 'Your Kundli order is now being prepared.' THEN
        RAISE EXCEPTION 'FAIL 8: unexpected kundli body %', v_body;
    END IF;

    UPDATE public.kundli_orders SET status = 'document_uploaded'::public.kundli_order_status WHERE id = v_kundli;
    UPDATE public.kundli_orders SET status = 'completed'::public.kundli_order_status, completed_at = now()
    WHERE id = v_kundli;

    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'kundli.order_status';
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 8: expected 3 kundli notifications, got %', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type = 'kundli.order_status' AND related_booking_id IS NOT NULL;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 13: kundli notifications must not set related_booking_id';
    END IF;
    RAISE NOTICE 'PASS 8: kundli transitions notify the customer with the right copy, silent pre-payment';

    -- -------------------------------------------------------------------------
    -- 12. Every produced row is explicitly in_app
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE related_booking_id IS NOT NULL OR type LIKE 'kundli.%' OR type LIKE 'payment.%';
    IF v_count = 0 THEN
        RAISE EXCEPTION 'FAIL 12: no producer rows to check';
    END IF;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE channel <> 'in_app'::public.notification_channel;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 12: % notifications were written with a non in_app channel', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications WHERE event_key IS NULL;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 12: % notifications were written without an event_key', v_count;
    END IF;
    RAISE NOTICE 'PASS 12: producer rows are channel=in_app with an event_key';

    -- -------------------------------------------------------------------------
    -- 13. RLS and privileges unchanged
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications';
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 13: notifications should keep exactly 3 policies, found %', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications' AND cmd <> 'SELECT';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 13: notifications should keep exactly 1 write policy (read_at), found %', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications' AND cmd = 'INSERT';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 13: an INSERT policy was added to notifications';
    END IF;

    FOR v_allowed IN
        SELECT has_function_privilege('authenticated', 'public.create_in_app_notification(uuid,text,text,text,uuid,text)', 'EXECUTE')
        UNION ALL
        SELECT has_function_privilege('authenticated', 'public.trg_notify_booking_event()', 'EXECUTE')
        UNION ALL
        SELECT has_function_privilege('authenticated', 'public.trg_notify_refund_processed()', 'EXECUTE')
        UNION ALL
        SELECT has_function_privilege('authenticated', 'public.trg_notify_kundli_status()', 'EXECUTE')
        UNION ALL
        SELECT has_function_privilege('anon', 'public.create_in_app_notification(uuid,text,text,text,uuid,text)', 'EXECUTE')
    LOOP
        IF v_allowed THEN
            RAISE EXCEPTION 'FAIL 13: a client role can EXECUTE a producer function';
        END IF;
    END LOOP;

    -- A client role still cannot insert a notification directly.
    BEGIN
        EXECUTE 'SET LOCAL ROLE authenticated';
        INSERT INTO public.notifications (recipient_id, channel, type, title, body, status, event_key)
        VALUES (v_customer, 'in_app', 'booking.confirmed', 'x', 'y', 'sent', 'rls-probe-' || gen_random_uuid()::text);
        RESET ROLE;
        RAISE EXCEPTION 'FAIL 13: authenticated could INSERT into notifications';
    EXCEPTION
        WHEN insufficient_privilege OR check_violation THEN
            RESET ROLE;
            RAISE NOTICE 'PASS 13: authenticated cannot insert notifications directly';
    END;

    -- search_path is pinned empty and every reference is qualified.
    SELECT proconfig INTO v_config
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
        'create_in_app_notification', 'trg_notify_booking_event',
        'trg_notify_refund_processed', 'trg_notify_kundli_status'
    ) AND 'search_path=' = ANY (proconfig) IS TRUE;

    SELECT count(*) INTO v_count
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
        'create_in_app_notification', 'trg_notify_booking_event',
        'trg_notify_refund_processed', 'trg_notify_kundli_status'
    ) AND array_to_string(p.proconfig, ',') LIKE '%search_path=%';
    IF v_count <> 4 THEN
        RAISE EXCEPTION 'FAIL security: expected 4 functions with a pinned search_path, found %', v_count;
    END IF;
    RAISE NOTICE 'PASS security: search_path is pinned on all four functions';

    -- -------------------------------------------------------------------------
    -- 11a. C3 validation failure inside the helper cannot abort the business
    --      transaction (guard covers the call, not just the insert).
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

    UPDATE public.bookings
    SET status = 'rescheduled'::public.booking_status, reschedule_count = 1
    WHERE id = v_booking_3;

    SELECT status INTO v_expected FROM public.bookings WHERE id = v_booking_3;
    IF v_expected <> 'rescheduled' THEN
        RAISE EXCEPTION 'FAIL 11: business transaction was rolled back by a notification failure (status=%)', v_expected;
    END IF;
    RAISE NOTICE 'PASS 11a: a failing notification path cannot abort the business transaction';

    -- -------------------------------------------------------------------------
    -- 11b. A failing INSERT (recipient/lookup/insert layer) is isolated too.
    -- -------------------------------------------------------------------------
    EXECUTE v_saved_fn;

    CREATE OR REPLACE FUNCTION public.p1b_fail_notification_insert()
    RETURNS TRIGGER LANGUAGE plpgsql AS $f$
    BEGIN
        RAISE EXCEPTION 'simulated notification insert failure';
    END;
    $f$;

    CREATE TRIGGER p1b_fail_notification_insert
        BEFORE INSERT ON public.notifications
        FOR EACH ROW EXECUTE FUNCTION public.p1b_fail_notification_insert();

    UPDATE public.bookings SET status = 'confirmed'::public.booking_status WHERE id = v_booking_3;

    SELECT status INTO v_expected FROM public.bookings WHERE id = v_booking_3;
    IF v_expected <> 'confirmed' THEN
        RAISE EXCEPTION 'FAIL 11: insert failure rolled back the booking update (status=%)', v_expected;
    END IF;

    DROP TRIGGER p1b_fail_notification_insert ON public.notifications;
    DROP FUNCTION public.p1b_fail_notification_insert();
    RAISE NOTICE 'PASS 11b: a failing notification INSERT cannot abort the business transaction';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL NOTIFICATION PRODUCER CHECKS PASSED';
    RAISE NOTICE '=============================================================';
END;
$$;

ROLLBACK;
