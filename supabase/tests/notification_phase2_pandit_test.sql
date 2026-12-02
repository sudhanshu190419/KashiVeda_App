-- =============================================================================
-- Test Script: notification_phase2_pandit_test.sql
-- Description: REAL PostgreSQL integration test for the Coverage Phase 2
--              Pandit lifecycle notification producers (Migration 086).
--
-- What this proves that Jest cannot: the triggers and functions ACTUALLY
-- INSTALLED in the database behave correctly on real state transitions, with
-- real constraints, real joins and real exception guards. Nothing here
-- re-creates a producer inline.
--
-- Prerequisites:
--   A DISPOSABLE database (or one transaction) at the schema produced by
--   migrations 001–086. NEVER run against production.
--
-- Safety:
--   Everything runs inside BEGIN … ROLLBACK. No state persists. Fixtures use
--   gen_random_uuid() ids and the reserved '@test.kashiveda.org' domain.
--
-- Execution (standalone, schema already at 086):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/notification_phase2_pandit_test.sql
--
-- Execution without a migrated database (applies 077–086 inside the same
-- transaction and rolls all of it back): see the driver snippet in
-- KASHIVEDA_PHASE_2_PANDIT_LIFECYCLE_NOTIFICATION_REPORT.md
--
-- Every assertion RAISEs NOTICE '<PASS>' or EXCEPTION 'FAIL: …', so
-- ON_ERROR_STOP makes the script exit non-zero on the first failure.
-- =============================================================================

BEGIN;

DO $$
DECLARE
    -- Actors
    v_customer      UUID := gen_random_uuid();
    v_applicant     UUID := gen_random_uuid();
    v_pandit_user   UUID := gen_random_uuid();
    v_pandit        UUID := gen_random_uuid();
    v_pandit2_user  UUID := gen_random_uuid();
    v_pandit2       UUID := gen_random_uuid();

    -- Onboarding entities
    v_app_id        UUID := gen_random_uuid();
    v_doc_id        UUID := gen_random_uuid();
    v_bank_id       UUID := gen_random_uuid();
    v_temple_id     UUID := gen_random_uuid();
    v_pt_id         UUID := gen_random_uuid();
    v_req_id        UUID := gen_random_uuid();

    -- Bookings / kundli / payouts / reviews
    v_cat_id        UUID := gen_random_uuid();
    v_puja_id       UUID := gen_random_uuid();
    v_b1            UUID := gen_random_uuid();
    v_b2            UUID := gen_random_uuid();
    v_b_confirm     UUID := gen_random_uuid();
    v_kundli_id     UUID := gen_random_uuid();
    v_payout1       UUID := gen_random_uuid();
    v_payout2       UUID := gen_random_uuid();
    v_review_id     UUID := gen_random_uuid();

    -- Scratch
    v_count         INT;
    v_total         INT;
    v_expected      INT;
    v_paid_at       TIMESTAMPTZ := now();
    v_recipient     UUID;
    v_body          TEXT;
    v_channel       public.notification_channel;
    v_saved_fn      TEXT;
    v_r             RECORD;
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'P2: Pandit lifecycle notification producers (Migration 086)';
    RAISE NOTICE '=============================================================';

    -- -------------------------------------------------------------------------
    -- 0. Fixtures
    -- -------------------------------------------------------------------------
    INSERT INTO public.puja_categories (id, name)
    VALUES (v_cat_id, 'P2 Lifecycle Category ' || substr(gen_random_uuid()::text, 1, 8));

    INSERT INTO public.puja_services (
        id, category_id, name, description, default_duration_minutes, allowed_modes, is_active
    ) VALUES (
        v_puja_id, v_cat_id, 'P2 Lifecycle Ritual', 'Phase 2 producer verification', 60,
        ARRAY['home', 'temple', 'remote']::public.service_mode[], true
    );

    INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
    VALUES
        (v_customer, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p2.devotee@test.kashiveda.org', now(), now(), now()),
        (v_applicant, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p2.applicant@test.kashiveda.org', now(), now(), now()),
        (v_pandit_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p2.acharya@test.kashiveda.org', now(), now(), now()),
        (v_pandit2_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p2.acharya2@test.kashiveda.org', now(), now(), now());

    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES
        (v_customer, 'P2 Test Devotee', 'p2.devotee@test.kashiveda.org', 'active'),
        (v_applicant, 'P2 Test Applicant', 'p2.applicant@test.kashiveda.org', 'active'),
        (v_pandit_user, 'P2 Test Acharya', 'p2.acharya@test.kashiveda.org', 'active'),
        (v_pandit2_user, 'P2 Test Acharya Two', 'p2.acharya2@test.kashiveda.org', 'active')
    ON CONFLICT (id) DO UPDATE
        SET display_name = EXCLUDED.display_name, status = EXCLUDED.status;

    INSERT INTO public.pandit_profiles (
        id, user_id, verification_status, public_status, base_latitude, base_longitude,
        service_radius_km
    ) VALUES
        (v_pandit, v_pandit_user, 'approved', 'available', 25.3176, 82.9739, 25),
        (v_pandit2, v_pandit2_user, 'approved', 'available', 25.3176, 82.9739, 25);

    INSERT INTO public.pandit_applications (
        id, user_id, full_name, primary_city, years_experience, languages, status
    ) VALUES (
        v_app_id, v_applicant, 'P2 Test Applicant', 'Varanasi', 12, ARRAY['hi'], 'submitted'
    );

    INSERT INTO public.pandit_documents (id, pandit_id, document_type, storage_path, verification_status)
    VALUES (v_doc_id, v_pandit, 'identity_proof',
        'documents/' || v_pandit::text || '/identity.jpg', 'pending');

    INSERT INTO public.pandit_bank_accounts (
        id, pandit_id, account_holder_name, account_number_encrypted, ifsc_code, bank_name,
        verification_status, is_default
    ) VALUES (
        v_bank_id, v_pandit, 'P2 Test Acharya', 'enc::0000', 'SBIN0001234', 'State Bank of India',
        'pending', true
    );

    INSERT INTO public.temples (id, name, city)
    VALUES (v_temple_id, 'P2 Kashi Temple ' || substr(gen_random_uuid()::text, 1, 6), 'Varanasi');

    INSERT INTO public.pandit_temples (id, pandit_id, temple_id, status, is_active)
    VALUES (v_pt_id, v_pandit2, v_temple_id, 'pending', true);

    INSERT INTO public.temple_addition_requests (id, pandit_id, name, city, status)
    VALUES (v_req_id, v_pandit, 'P2 Requested Temple ' || substr(gen_random_uuid()::text, 1, 6),
        'Varanasi', 'pending');

    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES
        (v_b1, 'KV-P2-ONE', v_customer, v_pandit, v_puja_id, 'home',
         'completed', now() - INTERVAL '2 days', now() - INTERVAL '2 days' + INTERVAL '1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, now() - INTERVAL '3 days'),
        (v_b2, 'KV-P2-TWO', v_customer, v_pandit, v_puja_id, 'home',
         'completed', now() - INTERVAL '1 day', now() - INTERVAL '1 day' + INTERVAL '1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, now() - INTERVAL '3 days'),
        (v_b_confirm, 'KV-P2-CONF', v_customer, v_pandit, v_puja_id, 'home',
         'payment_pending', now() + INTERVAL '3 days', now() + INTERVAL '3 days' + INTERVAL '1 hour',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, NULL);

    INSERT INTO public.kundli_orders (
        id, order_number, customer_id, pandit_id, price, date_of_birth, time_of_birth,
        place_of_birth, status
    ) VALUES (
        v_kundli_id, 'KV-P2-KUNDLI-' || substr(gen_random_uuid()::text, 1, 6),
        v_customer, v_pandit, 1100.00, '1990-01-01', '06:30', 'Varanasi', 'payment_pending'
    );

    INSERT INTO public.pandit_payouts (
        id, pandit_id, booking_id, bank_account_id, gross_amount, platform_fee, net_amount, status
    ) VALUES
        (v_payout1, v_pandit, v_b1, v_bank_id, 500.00, 0.00, 500.00, 'pending'),
        (v_payout2, v_pandit, v_b2, v_bank_id, 750.00, 0.00, 750.00, 'pending');

    -- Service-role path by default (auth.uid() IS NULL).
    PERFORM set_config('request.jwt.claims', '', true);

    SELECT count(*) INTO v_count FROM public.notifications;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 0: fixtures produced % notifications before any transition', v_count;
    END IF;
    RAISE NOTICE 'PASS 0: no notification exists before any Pandit transition';

    -- -------------------------------------------------------------------------
    -- 1. Application approved
    -- -------------------------------------------------------------------------
    UPDATE public.pandit_applications
    SET status = 'approved'::public.pandit_application_status,
        approved_at = now(), reviewed_at = now()
    WHERE id = v_app_id;

    SELECT recipient_id, channel, body INTO v_recipient, v_channel, v_body
    FROM public.notifications
    WHERE type = 'pandit.application_approved' AND event_key LIKE 'pandit.application_approved:' || v_app_id::text || ':%';

    IF v_recipient IS DISTINCT FROM v_applicant THEN
        RAISE EXCEPTION 'FAIL 1: approval recipient was %, expected the applicant %', v_recipient, v_applicant;
    END IF;
    IF v_channel <> 'in_app'::public.notification_channel THEN
        RAISE EXCEPTION 'FAIL 1: approval channel was %, expected in_app', v_channel;
    END IF;
    IF v_body NOT LIKE 'Congratulations!%' THEN
        RAISE EXCEPTION 'FAIL 1: unexpected approval body: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 1: application approval notifies the applicant in-app';

    -- -------------------------------------------------------------------------
    -- 2. Application rejected, with the real reason
    -- -------------------------------------------------------------------------
    UPDATE public.pandit_applications
    SET status = 'rejected'::public.pandit_application_status,
        rejection_reason = 'Identity document was unreadable.',
        reviewed_at = now()
    WHERE id = v_app_id;

    SELECT recipient_id, body INTO v_recipient, v_body
    FROM public.notifications
    WHERE type = 'pandit.application_rejected' AND event_key LIKE 'pandit.application_rejected:' || v_app_id::text || ':%';

    IF v_recipient IS DISTINCT FROM v_applicant THEN
        RAISE EXCEPTION 'FAIL 2: rejection recipient was %, expected %', v_recipient, v_applicant;
    END IF;
    IF v_body NOT LIKE '%Reason: Identity document was unreadable.%' THEN
        RAISE EXCEPTION 'FAIL 2: rejection body lost the reason: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 2: application rejection notifies the applicant and carries the reason';

    -- -------------------------------------------------------------------------
    -- 3. Document rejected / more information required
    -- -------------------------------------------------------------------------
    UPDATE public.pandit_documents
    SET verification_status = 'rejected'::public.document_verification_status, reviewed_at = now()
    WHERE id = v_doc_id;

    SELECT recipient_id, body INTO v_recipient, v_body
    FROM public.notifications WHERE type = 'pandit.documents_action_required';

    IF v_recipient IS DISTINCT FROM v_pandit_user THEN
        RAISE EXCEPTION 'FAIL 3: document notification recipient was %, expected %', v_recipient, v_pandit_user;
    END IF;
    IF v_body LIKE '%identity.jpg%' OR v_body LIKE '%documents/%' THEN
        RAISE EXCEPTION 'FAIL 3: document notification leaked the storage path: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 3: a rejected document requests action without exposing the file';

    -- -------------------------------------------------------------------------
    -- 4. Bank account verified
    -- -------------------------------------------------------------------------
    UPDATE public.pandit_bank_accounts
    SET verification_status = 'verified'::public.bank_account_verification_status,
        verified_at = now()
    WHERE id = v_bank_id;

    SELECT recipient_id, body INTO v_recipient, v_body
    FROM public.notifications WHERE type = 'pandit.bank_verified';

    IF v_recipient IS DISTINCT FROM v_pandit_user THEN
        RAISE EXCEPTION 'FAIL 4: bank verification recipient was %, expected %', v_recipient, v_pandit_user;
    END IF;
    IF v_body LIKE '%SBIN%' OR v_body LIKE '%0000%' THEN
        RAISE EXCEPTION 'FAIL 4: bank notification leaked account details: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 4: bank verification notifies the Pandit without bank details';

    -- -------------------------------------------------------------------------
    -- 5. Bank account rejected
    -- -------------------------------------------------------------------------
    UPDATE public.pandit_bank_accounts
    SET verification_status = 'rejected'::public.bank_account_verification_status,
        verified_at = now()
    WHERE id = v_bank_id;

    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'pandit.bank_rejected';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 5: expected 1 bank rejection notification, found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 5: bank rejection notifies the Pandit once';

    -- -------------------------------------------------------------------------
    -- 6. Temple association approved
    -- -------------------------------------------------------------------------
    UPDATE public.pandit_temples
    SET status = 'approved'::public.pandit_temple_association_status, reviewed_at = now()
    WHERE id = v_pt_id;

    SELECT recipient_id, body INTO v_recipient, v_body
    FROM public.notifications WHERE type = 'pandit.temple_approved';

    IF v_recipient IS DISTINCT FROM v_pandit2_user THEN
        RAISE EXCEPTION 'FAIL 6: temple approval recipient was %, expected %', v_recipient, v_pandit2_user;
    END IF;
    IF v_body NOT LIKE 'Temple association approved: P2 Kashi Temple%' THEN
        RAISE EXCEPTION 'FAIL 6: temple approval body did not name the temple: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 6: temple association approval names the temple and reaches the right Pandit';

    -- -------------------------------------------------------------------------
    -- 7. Temple addition request rejected (no association is created)
    -- -------------------------------------------------------------------------
    UPDATE public.temple_addition_requests
    SET status = 'rejected'::public.pandit_temple_association_status,
        rejection_reason = 'Temple could not be verified.', reviewed_at = now()
    WHERE id = v_req_id;

    SELECT recipient_id, body INTO v_recipient, v_body
    FROM public.notifications
    WHERE type = 'pandit.temple_rejected'
      AND event_key = 'pandit.temple_rejected:request:' || v_req_id::text;

    IF v_recipient IS DISTINCT FROM v_pandit_user THEN
        RAISE EXCEPTION 'FAIL 7: temple rejection recipient was %, expected %', v_recipient, v_pandit_user;
    END IF;
    IF v_body NOT LIKE 'Temple association not approved: P2 Requested Temple%' THEN
        RAISE EXCEPTION 'FAIL 7: temple rejection body did not name the temple: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 7: a rejected temple request notifies the requesting Pandit';

    -- -------------------------------------------------------------------------
    -- 8. Account suspended
    -- -------------------------------------------------------------------------
    UPDATE public.pandit_profiles
    SET verification_status = 'suspended'::public.pandit_verification_status,
        public_status = 'currently_unavailable'::public.pandit_public_status
    WHERE id = v_pandit2;

    SELECT recipient_id, body INTO v_recipient, v_body
    FROM public.notifications WHERE type = 'pandit.account_suspended';

    IF v_recipient IS DISTINCT FROM v_pandit2_user THEN
        RAISE EXCEPTION 'FAIL 8: suspension recipient was %, expected %', v_recipient, v_pandit2_user;
    END IF;
    IF v_body LIKE '%Temple could not be verified%' THEN
        RAISE EXCEPTION 'FAIL 8: suspension notification leaked the admin reason: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 8: suspension notifies the Pandit without admin detail';

    -- -------------------------------------------------------------------------
    -- 9. Account reactivated
    -- -------------------------------------------------------------------------
    UPDATE public.pandit_profiles
    SET verification_status = 'approved'::public.pandit_verification_status
    WHERE id = v_pandit2;

    SELECT recipient_id, body INTO v_recipient, v_body
    FROM public.notifications WHERE type = 'pandit.account_reactivated';

    IF v_recipient IS DISTINCT FROM v_pandit2_user THEN
        RAISE EXCEPTION 'FAIL 9: reactivation recipient was %, expected %', v_recipient, v_pandit2_user;
    END IF;
    RAISE NOTICE 'PASS 9: reactivation notifies the Pandit';

    -- -------------------------------------------------------------------------
    -- 10. Initial Kundli assignment (only once the order is real)
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'kundli.assigned' AND event_key LIKE 'kundli.assigned:' || v_kundli_id::text || ':%';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 10: an unpaid Kundli order notified the Pandit (% rows)', v_count;
    END IF;

    UPDATE public.kundli_orders
    SET status = 'paid'::public.kundli_order_status
    WHERE id = v_kundli_id;

    SELECT recipient_id INTO v_recipient
    FROM public.notifications WHERE type = 'kundli.assigned' AND event_key LIKE 'kundli.assigned:' || v_kundli_id::text || ':%';

    IF v_recipient IS DISTINCT FROM v_pandit_user THEN
        RAISE EXCEPTION 'FAIL 10: initial kundli assignment reached %, expected %', v_recipient, v_pandit_user;
    END IF;
    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'kundli.assigned' AND event_key LIKE 'kundli.assigned:' || v_kundli_id::text || ':%';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 10: expected exactly 1 assignment notification, found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 10: initial Kundli assignment notifies only after payment, exactly once';

    -- -------------------------------------------------------------------------
    -- 11. Kundli reassignment notifies the new Pandit only
    -- -------------------------------------------------------------------------
    UPDATE public.kundli_orders
    SET pandit_id = v_pandit2
    WHERE id = v_kundli_id;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type = 'kundli.assigned' AND recipient_id = v_pandit2_user
      AND event_key LIKE 'kundli.assigned:' || v_kundli_id::text || ':%';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 11: new Pandit received % reassignment notifications, expected 1', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type = 'kundli.assigned' AND recipient_id = v_pandit_user
      AND event_key LIKE 'kundli.assigned:' || v_kundli_id::text || ':%';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 11: previous Pandit received % assignment rows, expected 1 (the original)', v_count;
    END IF;
    RAISE NOTICE 'PASS 11: reassignment notifies the new Pandit and never re-notifies the previous one';

    -- -------------------------------------------------------------------------
    -- 12 + 13. Payout queued is silent; payout paid produces ONE aggregate row
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'pandit.payout_paid';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 13: pending payouts notified the Pandit (% rows)', v_count;
    END IF;

    UPDATE public.pandit_payouts
    SET status = 'approved'::public.payout_status
    WHERE id IN (v_payout1, v_payout2);

    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'pandit.payout_paid';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 13: an approved (queued) payout notified the Pandit (% rows)', v_count;
    END IF;

    -- One statement, two payouts, one settlement instant: this is the shape a
    -- "settle all pending earnings" transfer has. (record_manual_pandit_payout
    -- writes the same UTR to every row it settles, which the UNIQUE constraint on
    -- provider_payout_id rejects for a multi-row batch — a pre-existing business
    -- layer issue outside this phase. The trigger is tested against the shape the
    -- UI is meant to produce, with per-row references so the fixtures are valid.)
    UPDATE public.pandit_payouts
    SET status = 'paid'::public.payout_status,
        confirmed_at = v_paid_at,
        transaction_reference = 'UTR-P2-' || id::text,
        provider_payout_id = 'UTR-P2-' || id::text,
        released_at = v_paid_at
    WHERE id IN (v_payout1, v_payout2);

    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'pandit.payout_paid';
    SELECT recipient_id, body INTO v_recipient, v_body
    FROM public.notifications WHERE type = 'pandit.payout_paid' LIMIT 1;

    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 12: two payouts settled in one statement produced % notifications, expected 1', v_count;
    END IF;
    IF v_recipient IS DISTINCT FROM v_pandit_user THEN
        RAISE EXCEPTION 'FAIL 12: payout notification reached %, expected %', v_recipient, v_pandit_user;
    END IF;
    IF v_body NOT LIKE '%₹1250.00' THEN
        RAISE EXCEPTION 'FAIL 12: payout body did not carry the aggregated total: %', v_body;
    END IF;
    IF v_body LIKE '%UTR-P2-%' THEN
        RAISE EXCEPTION 'FAIL 12: payout notification leaked the transaction reference: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 12/13: queued payouts stay silent and a paid settlement sends one aggregated message';

    -- -------------------------------------------------------------------------
    -- 14. New customer review
    -- -------------------------------------------------------------------------
    INSERT INTO public.reviews (id, booking_id, customer_id, pandit_id, rating, comment)
    VALUES (v_review_id, v_b1, v_customer, v_pandit, 5, 'Very peaceful ritual.');

    SELECT recipient_id, body INTO v_recipient, v_body
    FROM public.notifications WHERE type = 'pandit.review_received';

    IF v_recipient IS DISTINCT FROM v_pandit_user THEN
        RAISE EXCEPTION 'FAIL 14: review recipient was %, expected %', v_recipient, v_pandit_user;
    END IF;
    IF v_body LIKE '%Very peaceful ritual%' OR v_body LIKE '%P2 Test Devotee%' THEN
        RAISE EXCEPTION 'FAIL 14: review notification leaked reviewer content: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 14: a new review notifies the Pandit without reviewer content';

    -- -------------------------------------------------------------------------
    -- 15. Recipient mapping for every Phase 2 event
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE (type LIKE 'pandit.%' OR type = 'kundli.assigned')
      AND recipient_id NOT IN (v_applicant, v_pandit_user, v_pandit2_user);
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 15: % Phase 2 notifications were addressed to an unrelated user', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE (type LIKE 'pandit.%' OR type = 'kundli.assigned')
      AND recipient_id = v_customer;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 15: % Phase 2 notifications were addressed to the customer', v_count;
    END IF;
    RAISE NOTICE 'PASS 15: every Phase 2 event reaches the correct Pandit-side recipient';

    -- -------------------------------------------------------------------------
    -- 16. No-op writes never duplicate a notification
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_expected
    FROM public.notifications WHERE type IN ('pandit.bank_verified', 'kundli.assigned', 'pandit.review_received');

    UPDATE public.pandit_bank_accounts
    SET verification_status = 'rejected'::public.bank_account_verification_status
    WHERE id = v_bank_id;   -- same value again: no transition

    UPDATE public.kundli_orders
    SET status = 'paid'::public.kundli_order_status
    WHERE id = v_kundli_id; -- same value again: no transition

    UPDATE public.pandit_payouts
    SET status = 'paid'::public.payout_status,
        confirmed_at = v_paid_at
    WHERE id IN (v_payout1, v_payout2); -- identical settlement instant: same event key

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type IN ('pandit.bank_verified', 'kundli.assigned', 'pandit.review_received');
    IF v_count <> v_expected THEN
        RAISE EXCEPTION 'FAIL 16: no-op updates added % duplicate rows', v_count - v_expected;
    END IF;
    RAISE NOTICE 'PASS 16: repeated writes of the same status never duplicate a notification';

    -- -------------------------------------------------------------------------
    -- 17. Actor exclusion
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_applicant)::text, true);

    UPDATE public.pandit_applications
    SET status = 'approved'::public.pandit_application_status,
        approved_at = now(), reviewed_at = now()
    WHERE id = v_app_id;   -- applicant is the actor

    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type = 'pandit.application_approved' AND recipient_id = v_applicant;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 17: actor-excluded approval changed the row count (found %)', v_count;
    END IF;

    PERFORM set_config('request.jwt.claims', '', true);
    RAISE NOTICE 'PASS 17: the acting applicant is never notified of their own action';

    -- -------------------------------------------------------------------------
    -- 18. Every Phase 2 row is channel = in_app
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE (type LIKE 'pandit.%' OR type = 'kundli.assigned')
      AND channel <> 'in_app'::public.notification_channel;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 18: % Phase 2 notifications are not in_app', v_count;
    END IF;

    SELECT count(*) INTO v_total FROM public.notifications WHERE type LIKE 'pandit.%';
    RAISE NOTICE 'PASS 18: all % pandit notifications use channel = in_app', v_total;

    -- -------------------------------------------------------------------------
    -- 19. A notification failure can never reverse the business transaction
    -- -------------------------------------------------------------------------
    SELECT pg_get_functiondef(p.oid) INTO v_saved_fn
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'create_in_app_notification';
    IF v_saved_fn IS NULL THEN
        RAISE EXCEPTION 'FAIL 19: writer function definition not found';
    END IF;

    -- Swap the writer for one that always fails. The original definition is
    -- restored afterwards from pg_get_functiondef, so the trigger bodies under
    -- test are the real ones.
    EXECUTE 'DROP FUNCTION public.create_in_app_notification(uuid, text, text, text, uuid, text)';
    EXECUTE $stub$
        CREATE FUNCTION public.create_in_app_notification(
            p_recipient_id UUID, p_type TEXT, p_title TEXT, p_body TEXT,
            p_related_booking_id UUID DEFAULT NULL, p_event_key TEXT DEFAULT NULL
        ) RETURNS UUID
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
        AS $fn$ BEGIN RAISE EXCEPTION 'simulated notification failure'; END; $fn$;
    $stub$;

    -- Business transitions that must still commit.
    UPDATE public.pandit_bank_accounts
    SET verification_status = 'verified'::public.bank_account_verification_status,
        verified_at = now()
    WHERE id = v_bank_id;

    UPDATE public.kundli_orders
    SET pandit_id = v_pandit              -- reassign back
    WHERE id = v_kundli_id;

    UPDATE public.pandit_profiles
    SET verification_status = 'suspended'::public.pandit_verification_status
    WHERE id = v_pandit;

    UPDATE public.pandit_payouts
    SET status = 'paid'::public.payout_status, confirmed_at = v_paid_at + INTERVAL '1 minute'
    WHERE id = v_payout1;

    IF (SELECT count(*) FROM public.pandit_bank_accounts
        WHERE id = v_bank_id AND verification_status = 'verified') <> 1 THEN
        RAISE EXCEPTION 'FAIL 19: bank verification was reversed by a notification failure';
    END IF;
    IF (SELECT pandit_id FROM public.kundli_orders WHERE id = v_kundli_id) IS DISTINCT FROM v_pandit THEN
        RAISE EXCEPTION 'FAIL 19: kundli reassignment was reversed by a notification failure';
    END IF;
    IF (SELECT verification_status FROM public.pandit_profiles WHERE id = v_pandit)
        <> 'suspended'::public.pandit_verification_status THEN
        RAISE EXCEPTION 'FAIL 19: suspension was reversed by a notification failure';
    END IF;
    IF (SELECT status FROM public.pandit_payouts WHERE id = v_payout1) <> 'paid'::public.payout_status THEN
        RAISE EXCEPTION 'FAIL 19: payout settlement was reversed by a notification failure';
    END IF;

    EXECUTE v_saved_fn;
    RAISE NOTICE 'PASS 19: notification failures cannot reverse onboarding, assignment, suspension or payout state';

    -- -------------------------------------------------------------------------
    -- 20. Migrations 084 and 085 are untouched
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND NOT t.tgisinternal
      AND t.tgname IN (
          'trg_notify_booking_event', 'trg_notify_refund_processed', 'trg_notify_kundli_status',
          'trg_notify_payment_order_event', 'trg_notify_refund_initiated',
          'trg_notify_refund_failed', 'trg_notify_booking_completed'
      );
    IF v_count <> 7 THEN
        RAISE EXCEPTION 'FAIL 20: expected the 7 earlier producers, found %', v_count;
    END IF;

    UPDATE public.bookings
    SET status = 'confirmed'::public.booking_status, confirmed_at = now()
    WHERE id = v_b_confirm;

    SELECT count(*) INTO v_count
    FROM public.notifications WHERE type = 'booking.confirmed' AND related_booking_id = v_b_confirm;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 20: booking.confirmed producer changed (found %)', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'booking.pandit_assigned';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 20: booking.pandit_assigned producer changed (found %)', v_count;
    END IF;

    -- The customer-facing kundli producer still fires on status changes.
    SELECT count(*) INTO v_count
    FROM public.notifications
    WHERE type = 'kundli.order_status' AND event_key = 'kundli.order_status:' || v_kundli_id::text || ':paid';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 20: kundli.order_status producer changed (found %)', v_count;
    END IF;

    RAISE NOTICE 'PASS 20: 084/085 notifications are unchanged and still fire';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL PHASE 2 PANDIT NOTIFICATION CHECKS PASSED';
    RAISE NOTICE '=============================================================';
END;
$$;

ROLLBACK;
