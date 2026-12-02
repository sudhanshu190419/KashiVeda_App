-- =============================================================================
-- Test Script: notification_phase5_astrology_test.sql
-- Description: REAL PostgreSQL integration test for Coverage Phase 5 —
--              astrology subscription lifecycle notifications and the
--              aggregated Daily Vedic Horoscope notification (Migration 088).
--
-- What this proves that Jest cannot: the producers ACTUALLY INSTALLED in the
-- database fire on the real subscription status transitions, the real
-- housekeeping cron and the real admin cancellation RPC, and the aggregated
-- daily job fans out exactly one row per entitled customer per IST date with
-- real enums, real constraints and real entitlement rules.
--
-- Prerequisites:
--   A DISPOSABLE database (or one transaction) at the schema produced by
--   migrations 001–088. NEVER run against production.
--
-- Safety:
--   Everything runs inside BEGIN … ROLLBACK. No state persists. Fixtures use
--   gen_random_uuid() ids and the reserved '@test.kashiveda.org' domain.
--
-- Execution (standalone, schema already at 088):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/notification_phase5_astrology_test.sql
--
-- Execution without a migrated database (applies 077–088 inside the same
-- transaction and rolls all of it back): see the driver snippet in
-- KASHIVEDA_PHASE_5_ASTROLOGY_LIFECYCLE_NOTIFICATION_REPORT.md
--
-- Clock control: the daily dispatcher accepts p_now and p_insight_date so IST
-- date boundaries and the activation watermark can be simulated exactly.
-- =============================================================================

BEGIN;

DO $$
DECLARE
    -- Actors
    v_c1        UUID := gen_random_uuid();  -- entitled (active, daily plan)
    v_c2        UUID := gen_random_uuid();  -- plan without daily in-app insights
    v_c3        UUID := gen_random_uuid();  -- no subscription at all
    v_c4        UUID := gen_random_uuid();  -- subscription expires during the test
    v_c5        UUID := gen_random_uuid();  -- deactivated plan, still entitled
    v_c6        UUID := gen_random_uuid();  -- subscription starts in the future
    v_admin     UUID := gen_random_uuid();

    -- Catalog
    v_plan_daily   UUID := gen_random_uuid();
    v_plan_nodaily UUID := gen_random_uuid();
    v_plan_retired UUID := gen_random_uuid();

    -- Subscriptions
    v_s_c1      UUID := gen_random_uuid();
    v_s_c2      UUID := gen_random_uuid();
    v_s_c4      UUID := gen_random_uuid();
    v_s_c5      UUID := gen_random_uuid();
    v_s_c6      UUID := gen_random_uuid();
    v_s_act     UUID := gen_random_uuid();  -- payment_pending -> active via RPC
    v_s_cancel  UUID := gen_random_uuid();  -- active -> cancelled via admin RPC

    -- Payment order for the activation path
    v_po_act    UUID := gen_random_uuid();

    -- Scratch
    v_t          TIMESTAMPTZ := now();
    v_now        TIMESTAMPTZ;
    v_today      DATE;
    v_count      INT;
    v_json       JSONB;
    v_body       TEXT;
    v_title      TEXT;
    v_channel    public.notification_channel;
    v_recipient  UUID;
    v_key        TEXT;
    v_rashi      SMALLINT;
    v_bool       BOOLEAN;
    v_i          INT;
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'P5: Astrology lifecycle + daily horoscope (Migration 088)';
    RAISE NOTICE '=============================================================';

    -- -------------------------------------------------------------------------
    -- 0. Fixtures
    -- -------------------------------------------------------------------------
    INSERT INTO public.astrology_subscription_plans (id, name, duration_days, price, daily_in_app_enabled, is_active)
    VALUES
        (v_plan_daily,   'P5 Daily Plan '  || substr(gen_random_uuid()::text, 1, 8), 30, 499.00, true,  true),
        (v_plan_nodaily, 'P5 NoDaily Plan ' || substr(gen_random_uuid()::text, 1, 8), 30, 499.00, false, true),
        (v_plan_retired, 'P5 Retired Plan ' || substr(gen_random_uuid()::text, 1, 8), 30, 499.00, true,  false);

    INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
    VALUES
        (v_c1,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p5.c1@test.kashiveda.org', now(), now(), now()),
        (v_c2,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p5.c2@test.kashiveda.org', now(), now(), now()),
        (v_c3,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p5.c3@test.kashiveda.org', now(), now(), now()),
        (v_c4,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p5.c4@test.kashiveda.org', now(), now(), now()),
        (v_c5,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p5.c5@test.kashiveda.org', now(), now(), now()),
        (v_c6,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p5.c6@test.kashiveda.org', now(), now(), now()),
        (v_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p5.admin@test.kashiveda.org', now(), now(), now());

    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES
        (v_c1,    'P5 Entitled Devotee',  'p5.c1@test.kashiveda.org',    'active'),
        (v_c2,    'P5 No Daily Devotee',  'p5.c2@test.kashiveda.org',    'active'),
        (v_c3,    'P5 No Sub Devotee',    'p5.c3@test.kashiveda.org',    'active'),
        (v_c4,    'P5 Expiring Devotee',  'p5.c4@test.kashiveda.org',    'active'),
        (v_c5,    'P5 Retired Plan Devotee', 'p5.c5@test.kashiveda.org', 'active'),
        (v_c6,    'P5 Future Devotee',    'p5.c6@test.kashiveda.org',    'active'),
        (v_admin, 'P5 Super Admin',       'p5.admin@test.kashiveda.org', 'active')
    ON CONFLICT (id) DO UPDATE
        SET display_name = EXCLUDED.display_name, status = EXCLUDED.status;

    INSERT INTO public.user_roles (user_id, role)
    VALUES (v_admin, 'super_admin'::public.user_role)
    ON CONFLICT DO NOTHING;

    INSERT INTO public.astrology_subscriptions (id, customer_id, plan_id, starts_at, ends_at, status)
    VALUES
        -- Entitled: active, started, unexpired, plan allows daily in-app
        (v_s_c1,     v_c1, v_plan_daily,   v_t - INTERVAL '10 days', v_t + INTERVAL '20 days', 'active'),
        -- Active but the plan does not include daily in-app insights
        (v_s_c2,     v_c2, v_plan_nodaily, v_t - INTERVAL '10 days', v_t + INTERVAL '20 days', 'active'),
        -- Expires during the test (ends_at already passed, status still active)
        (v_s_c4,     v_c4, v_plan_daily,   v_t - INTERVAL '31 days', v_t - INTERVAL '1 minute', 'active'),
        -- Plan deactivated for new sales, subscriber keeps entitlement (AST-Q02)
        (v_s_c5,     v_c5, v_plan_retired, v_t - INTERVAL '10 days', v_t + INTERVAL '20 days', 'active'),
        -- Starts in the future => not entitled yet
        (v_s_c6,     v_c6, v_plan_daily,   v_t + INTERVAL '2 days',  v_t + INTERVAL '32 days', 'active'),
        -- Checkout started, payment not captured: must never notify
        (v_s_act,    v_c1, v_plan_daily,   v_t,                       v_t + INTERVAL '30 days', 'payment_pending'),
        -- Will be cancelled through the real admin RPC
        (v_s_cancel, v_c1, v_plan_daily,   v_t - INTERVAL '5 days',  v_t + INTERVAL '25 days', 'active');

    INSERT INTO public.payment_orders (
        id, subscription_id, purpose, amount, status, provider_order_id, due_at, duration_days
    ) VALUES (
        v_po_act, v_s_act, 'subscription', 499.00, 'created',
        'order_p5_' || substr(gen_random_uuid()::text, 1, 12), v_t + INTERVAL '20 minutes', 30
    );

    -- Deterministic watermark for this transaction.
    UPDATE public.platform_settings
    SET value_json = jsonb_build_object('activated_at', v_t, 'migration', '088')
    WHERE key = 'notification_daily_horoscope';

    PERFORM set_config('request.jwt.claims', '', true);

    SELECT count(*) INTO v_count FROM public.notifications;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 0: fixtures produced % notifications before any event', v_count;
    END IF;
    RAISE NOTICE 'PASS 0: fixtures created and no notification exists yet';

    -- -------------------------------------------------------------------------
    -- 1. Producer installation and security
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'astrology_subscriptions'
      AND t.tgname = 'trg_notify_astrology_subscription_event'
      AND NOT t.tgisinternal;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 1: lifecycle trigger is not attached exactly once (found %)', v_count;
    END IF;
    RAISE NOTICE 'PASS 1: lifecycle trigger attached to public.astrology_subscriptions';

    SELECT count(*) INTO v_count
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('trg_notify_astrology_subscription_event', 'dispatch_daily_horoscope_notifications')
      AND p.prosecdef
      AND 'search_path=""' = ANY (COALESCE(p.proconfig, ARRAY[]::TEXT[]));
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 2: expected 2 SECURITY DEFINER functions with search_path='''' , found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 2: both new functions are SECURITY DEFINER with an empty search_path';

    SELECT count(*) INTO v_count
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('trg_notify_astrology_subscription_event', 'dispatch_daily_horoscope_notifications')
      AND (has_function_privilege('anon', p.oid, 'EXECUTE')
           OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 3: % producer function(s) are executable by anon/authenticated', v_count;
    END IF;
    RAISE NOTICE 'PASS 3: anon and authenticated cannot execute the new producers';

    -- -------------------------------------------------------------------------
    -- 2. E2 — subscription activated
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.subscription_activated';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 4: % activation notifications exist before any payment', v_count;
    END IF;
    RAISE NOTICE 'PASS 4: checkout initiation and pre-existing active subscriptions produce no activation notification';

    PERFORM public.confirm_booking_payment(
        v_po_act,
        'pay_p5_activation_1',
        499.00,
        NULL,
        NULL
    );

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.subscription_activated' AND recipient_id = v_c1;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 5: subscription activation produced % notifications, expected 1', v_count;
    END IF;
    RAISE NOTICE 'PASS 5: successful subscription payment produces exactly one activation notification';

    SELECT title, body, channel, event_key INTO v_title, v_body, v_channel, v_key
    FROM public.notifications
    WHERE type = 'astrology.subscription_activated' AND recipient_id = v_c1;

    IF v_channel <> 'in_app'::public.notification_channel THEN
        RAISE EXCEPTION 'FAIL 6: activation notification channel is %, expected in_app', v_channel;
    END IF;
    IF v_title <> 'Astrology Subscription Active' THEN
        RAISE EXCEPTION 'FAIL 7: unexpected activation title %', v_title;
    END IF;
    IF v_key <> 'astrology.subscription_activated:' || v_s_act::text || ':' || v_c1::text THEN
        RAISE EXCEPTION 'FAIL 8: activation event key is %, expected subscription+customer key', v_key;
    END IF;
    RAISE NOTICE 'PASS 6: activation row is channel=in_app with the canonical title and event key';

    IF v_body ILIKE '%₹%' OR v_body ILIKE '%499%' OR v_body ILIKE '%order%' THEN
        RAISE EXCEPTION 'FAIL 9: activation body leaks payment detail: %', v_body;
    END IF;
    RAISE NOTICE 'PASS 7: activation body exposes no amount, order or payment identifier';

    -- Webhook retry: confirm_booking_payment returns already_confirmed and the
    -- trigger cannot fire again because no status change happens.
    PERFORM public.confirm_booking_payment(
        v_po_act,
        'pay_p5_activation_1',
        499.00,
        NULL,
        NULL
    );

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.subscription_activated';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 10: retried payment webhook produced % activation notifications, expected 1', v_count;
    END IF;
    RAISE NOTICE 'PASS 8: a retried payment webhook does not duplicate the activation notification';

    -- -------------------------------------------------------------------------
    -- 3. E4 — subscription expired (real housekeeping cron)
    -- -------------------------------------------------------------------------
    SELECT public.cron_astrology_subscription_housekeeping() INTO v_count;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 11: housekeeping expired % subscriptions, expected 1', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.subscription_expired';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 12: expiry produced % notifications, expected 1', v_count;
    END IF;

    SELECT recipient_id, channel, event_key INTO v_recipient, v_channel, v_key
    FROM public.notifications WHERE type = 'astrology.subscription_expired';
    IF v_recipient <> v_c4 THEN
        RAISE EXCEPTION 'FAIL 13: expiry notification went to %, expected %', v_recipient, v_c4;
    END IF;
    IF v_key <> 'astrology.subscription_expired:' || v_s_c4::text || ':' || v_c4::text THEN
        RAISE EXCEPTION 'FAIL 14: expiry event key is %', v_key;
    END IF;
    RAISE NOTICE 'PASS 9: active -> expired notifies only the affected customer, once';

    -- Repeated cron run: nothing left to expire, nothing may be notified.
    PERFORM public.cron_astrology_subscription_housekeeping();
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.subscription_expired';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 15: repeated expiry cron produced % expiry notifications, expected 1', v_count;
    END IF;
    RAISE NOTICE 'PASS 10: repeated housekeeping cron does not duplicate the expiry notification';

    -- Unrelated status changes are silent.
    UPDATE public.astrology_subscriptions SET status = 'payment_pending'
    WHERE id = v_s_c6 AND status = 'active';

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type IN ('astrology.subscription_activated',
                   'astrology.subscription_expired',
                   'astrology.subscription_cancelled');
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 16: an unrelated status change produced a notification (total=% , expected 2)', v_count;
    END IF;
    RAISE NOTICE 'PASS 11: an unrelated status change (active -> payment_pending) notifies nobody';

    -- -------------------------------------------------------------------------
    -- 4. E6 — subscription cancelled (real admin cancellation RPC)
    -- -------------------------------------------------------------------------
    PERFORM set_config(
        'request.jwt.claims',
        json_build_object('sub', v_admin, 'role', 'authenticated')::text,
        true
    );

    SELECT public.admin_cancel_astrology_subscription(v_s_cancel, 'Phase 5 integration test', false)
    INTO v_json;

    IF (v_json ->> 'status') <> 'cancelled' THEN
        RAISE EXCEPTION 'FAIL 17: cancellation RPC returned %', v_json;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.subscription_cancelled';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 18: cancellation produced % notifications, expected 1', v_count;
    END IF;

    SELECT recipient_id, event_key INTO v_recipient, v_key
    FROM public.notifications WHERE type = 'astrology.subscription_cancelled';
    IF v_recipient <> v_c1 OR v_key <> 'astrology.subscription_cancelled:' || v_s_cancel::text || ':' || v_c1::text THEN
        RAISE EXCEPTION 'FAIL 19: cancellation notification recipient/key wrong (% / %)', v_recipient, v_key;
    END IF;
    RAISE NOTICE 'PASS 12: admin cancellation notifies the customer once with the subscription+customer key';

    -- Repeated cancellation is an idempotent no-op at the RPC level.
    SELECT public.admin_cancel_astrology_subscription(v_s_cancel, 'Phase 5 integration test again', false)
    INTO v_json;
    IF (v_json ->> 'status') <> 'already_cancelled' THEN
        RAISE EXCEPTION 'FAIL 20: repeated cancellation returned %', v_json;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.subscription_cancelled';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 21: repeated cancellation produced % notifications, expected 1', v_count;
    END IF;
    RAISE NOTICE 'PASS 13: repeated cancellation does not duplicate the notification';

    PERFORM set_config('request.jwt.claims', '', true);

    -- -------------------------------------------------------------------------
    -- 5. D1 — aggregated daily horoscope
    -- -------------------------------------------------------------------------
    v_today := (v_t AT TIME ZONE 'Asia/Kolkata')::DATE;
    v_now   := v_t + INTERVAL '2 minutes';

    -- Publishing ONE Rashi (in another language) must not notify anybody.
    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    ) VALUES (
        v_today, 1, 'Mesha', 'hi', 'एक राशि का मार्गदर्शन', 'published', v_t + INTERVAL '1 minute'
    );

    SELECT public.dispatch_daily_horoscope_notifications(v_today, v_now) INTO v_json;
    IF (v_json ->> 'notified')::INT <> 0 OR (v_json ->> 'status') <> 'incomplete' THEN
        RAISE EXCEPTION 'FAIL 22: single-Rashi publication produced %', v_json;
    END IF;
    IF EXISTS (SELECT 1 FROM public.notifications WHERE type = 'astrology.daily_ready') THEN
        RAISE EXCEPTION 'FAIL 23: a partial publication created a daily_ready notification';
    END IF;
    RAISE NOTICE 'PASS 14: publishing one Rashi notifies nobody';

    -- Eleven of twelve English Rashis: still incomplete.
    FOR v_rashi IN 1..11 LOOP
        INSERT INTO public.daily_rashi_insights (
            insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
        ) VALUES (
            v_today, v_rashi, 'Rashi-' || v_rashi, 'en', 'Daily guidance for Rashi ' || v_rashi,
            'published', v_t + INTERVAL '1 minute'
        );
    END LOOP;

    SELECT public.dispatch_daily_horoscope_notifications(v_today, v_now) INTO v_json;
    IF (v_json ->> 'notified')::INT <> 0 THEN
        RAISE EXCEPTION 'FAIL 24: 11 of 12 Rashis produced % notifications', v_json;
    END IF;
    RAISE NOTICE 'PASS 15: a missing Rashi blocks the notification';

    -- Complete the set.
    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    ) VALUES (
        v_today, 12, 'Rashi-12', 'en', 'Daily guidance for Rashi 12', 'published', v_t + INTERVAL '1 minute'
    );

    SELECT public.dispatch_daily_horoscope_notifications(v_today, v_now) INTO v_json;
    IF (v_json ->> 'status') <> 'complete' THEN
        RAISE EXCEPTION 'FAIL 25: complete day returned %', v_json;
    END IF;
    IF (v_json ->> 'notified')::INT <> 2 THEN
        RAISE EXCEPTION 'FAIL 26: complete day notified % customers, expected 2 (c1, c5)', v_json;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'astrology.daily_ready';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 27: % daily_ready rows exist, expected exactly 2 (never 12 per customer)', v_count;
    END IF;
    RAISE NOTICE 'PASS 16: a complete day produces exactly one notification per entitled customer (2), not one per Rashi';

    -- Entitlement matrix.
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.daily_ready' AND recipient_id IN (v_c2, v_c3, v_c4, v_c6);
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 28: % ineligible customers received a daily_ready notification', v_count;
    END IF;
    RAISE NOTICE 'PASS 17: no notification for a plan without daily in-app, no subscription, an expired term or a future start';

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.daily_ready' AND recipient_id = v_c5;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 29: a subscriber on a deactivated plan was excluded (count=%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 18: a subscriber whose plan was deactivated for new sales stays entitled (AST-Q02)';

    -- Event key + copy.
    SELECT title, body, channel, event_key INTO v_title, v_body, v_channel, v_key
    FROM public.notifications
    WHERE type = 'astrology.daily_ready' AND recipient_id = v_c1;

    IF v_channel <> 'in_app'::public.notification_channel THEN
        RAISE EXCEPTION 'FAIL 30: daily_ready channel is %, expected in_app', v_channel;
    END IF;
    IF v_key <> 'astrology.daily_ready:' || v_today::text || ':' || v_c1::text THEN
        RAISE EXCEPTION 'FAIL 31: daily_ready event key is %', v_key;
    END IF;
    IF v_title <> 'Daily Horoscope Ready' THEN
        RAISE EXCEPTION 'FAIL 32: unexpected daily_ready title %', v_title;
    END IF;
    RAISE NOTICE 'PASS 19: daily_ready row has channel=in_app, canonical title and a deterministic date+customer key';

    -- Re-running the job is a no-op.
    SELECT public.dispatch_daily_horoscope_notifications(v_today, v_now) INTO v_json;
    IF (v_json ->> 'notified')::INT <> 0 OR (v_json ->> 'duplicates')::INT <> 2 THEN
        RAISE EXCEPTION 'FAIL 33: repeated daily run returned %', v_json;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'astrology.daily_ready';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 34: repeated daily run left % daily_ready rows, expected 2', v_count;
    END IF;
    RAISE NOTICE 'PASS 20: re-running the daily job creates no duplicates';

    -- Republishing an already-published Rashi must not create another row.
    UPDATE public.daily_rashi_insights
    SET general_outlook = 'Republished daily guidance for Rashi 1',
        published_at = v_t + INTERVAL '5 minutes'
    WHERE insight_date = v_today AND rashi_id = 1 AND language = 'en';

    SELECT public.dispatch_daily_horoscope_notifications(v_today, v_t + INTERVAL '6 minutes') INTO v_json;
    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'astrology.daily_ready';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 35: republishing created a duplicate (rows=%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 21: republishing or editing published content creates no duplicate';

    -- -------------------------------------------------------------------------
    -- 5b. Language eligibility
    -- -------------------------------------------------------------------------
    -- The dispatcher notifies a customer only when the 12-Rashi set for THAT
    -- customer's content language is complete. The mobile app persists no
    -- per-account language (LanguageProvider is in-memory, seeded 'en' in
    -- src/app/AppProviders.tsx), so every account resolves to the application
    -- default English via public.customer_horoscope_language().
    --
    -- Rewind the deployment watermark so several IST dates inside the activation
    -- window are addressable; without it only today is reachable.
    UPDATE public.platform_settings
    SET value_json = jsonb_set(
            value_json, '{activated_at}', to_jsonb(v_t - INTERVAL '7 days'))
    WHERE key = 'notification_daily_horoscope';

    -- Day A: complete set in Hindi only. This is the reported defect: it must
    -- never reach an English-default customer.
    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    )
    SELECT v_today - 3, g, 'Rashi-' || g, 'hi', 'हिन्दी मार्गदर्शन ' || g, 'published', v_t + INTERVAL '1 minute'
    FROM generate_series(1, 12) AS g;

    SELECT public.dispatch_daily_horoscope_notifications(v_today - 3, v_now) INTO v_json;
    IF (v_json ->> 'notified')::INT <> 0 THEN
        RAISE EXCEPTION 'FAIL 45: a Hindi-only day notified English-default customers: %', v_json;
    END IF;
    IF (v_json ->> 'skipped_language')::INT <> 2 THEN
        RAISE EXCEPTION 'FAIL 46: expected 2 language-skipped customers, got %', v_json;
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.notifications
        WHERE type = 'astrology.daily_ready'
          AND event_key = 'astrology.daily_ready:' || (v_today - 3)::text || ':' || v_c1::text
    ) THEN
        RAISE EXCEPTION 'FAIL 47: Hindi-only content produced an English notification';
    END IF;
    RAISE NOTICE 'PASS 22: a Hindi-only day notifies no English-default customer';

    -- Day B: complete set in English only -> both entitled customers, once each.
    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    )
    SELECT v_today - 4, g, 'Rashi-' || g, 'en', 'English guidance ' || g, 'published', v_t + INTERVAL '1 minute'
    FROM generate_series(1, 12) AS g;

    SELECT public.dispatch_daily_horoscope_notifications(v_today - 4, v_now) INTO v_json;
    IF (v_json ->> 'notified')::INT <> 2 THEN
        RAISE EXCEPTION 'FAIL 48: an English-only day notified % customers, expected 2', v_json;
    END IF;
    RAISE NOTICE 'PASS 23: an English-only day notifies both entitled customers exactly once';

    -- Day C: Hindi complete, English one Rashi short -> nobody, because the only
    -- resolvable language is English and that set is incomplete.
    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    )
    SELECT v_today - 5, g, 'Rashi-' || g, 'hi', 'हिन्दी मार्गदर्शन ' || g, 'published', v_t + INTERVAL '1 minute'
    FROM generate_series(1, 12) AS g;

    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    )
    SELECT v_today - 5, g, 'Rashi-' || g, 'en', 'English guidance ' || g, 'published', v_t + INTERVAL '1 minute'
    FROM generate_series(1, 11) AS g;

    SELECT public.dispatch_daily_horoscope_notifications(v_today - 5, v_now) INTO v_json;
    IF (v_json ->> 'notified')::INT <> 0 OR (v_json ->> 'skipped_language')::INT <> 2 THEN
        RAISE EXCEPTION 'FAIL 49: complete Hindi + incomplete English returned %', v_json;
    END IF;
    RAISE NOTICE 'PASS 24: a complete Hindi set with an incomplete English set notifies nobody';

    -- Day D: both languages complete -> still one row per customer, never one per
    -- language and never one per Rashi.
    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    )
    SELECT v_today - 6, g, 'Rashi-' || g, 'en', 'English guidance ' || g, 'published', v_t + INTERVAL '1 minute'
    FROM generate_series(1, 12) AS g;

    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    )
    SELECT v_today - 6, g, 'Rashi-' || g, 'hi', 'हिन्दी मार्गदर्शन ' || g, 'published', v_t + INTERVAL '1 minute'
    FROM generate_series(1, 12) AS g;

    SELECT public.dispatch_daily_horoscope_notifications(v_today - 6, v_now) INTO v_json;
    IF (v_json ->> 'notified')::INT <> 2 THEN
        RAISE EXCEPTION 'FAIL 50: a fully published day notified % customers, expected 2', v_json;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.daily_ready'
      AND event_key LIKE 'astrology.daily_ready:' || (v_today - 6)::text || ':%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 51: fully published day produced % rows, expected 2', v_count;
    END IF;
    RAISE NOTICE 'PASS 25: a day complete in both languages still yields one notification per customer';

    -- Resolver fallback matrix: missing, blank and unsupported preferences use the
    -- application default; a supported preference survives normalisation.
    IF public.normalize_horoscope_language(NULL) <> 'en'
       OR public.normalize_horoscope_language('') <> 'en'
       OR public.normalize_horoscope_language('   ') <> 'en'
       OR public.normalize_horoscope_language('fr') <> 'en'
       OR public.normalize_horoscope_language('en') <> 'en'
       OR public.normalize_horoscope_language(' HI ') <> 'hi'
       OR public.customer_horoscope_language(v_c1) <> 'en'
       OR public.customer_horoscope_language(NULL) <> 'en' THEN
        RAISE EXCEPTION 'FAIL 52: content-language fallback resolution is incorrect';
    END IF;
    RAISE NOTICE 'PASS 26: missing or unsupported language preferences fall back to the app default (en)';

    -- Historical date, even when edited after activation.
    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    )
    SELECT v_today - 8, g, 'Rashi-' || g, 'en', 'Old guidance ' || g, 'published', v_t + INTERVAL '1 minute'
    FROM generate_series(1, 12) AS g;

    SELECT public.dispatch_daily_horoscope_notifications(v_today - 8, v_now) INTO v_json;
    IF (v_json ->> 'status') <> 'outside_activation_window' THEN
        RAISE EXCEPTION 'FAIL 36: historical date returned %', v_json;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'astrology.daily_ready';
    IF v_count <> 6 THEN
        RAISE EXCEPTION 'FAIL 37: historical publication produced % daily_ready rows, expected 6', v_count;
    END IF;
    RAISE NOTICE 'PASS 27: a historical date produces no notification even when the content is edited after activation';

    -- Future date.
    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    )
    SELECT v_today + 1, g, 'Rashi-' || g, 'en', 'Tomorrow guidance ' || g, 'published', v_t + INTERVAL '1 minute'
    FROM generate_series(1, 12) AS g;

    SELECT public.dispatch_daily_horoscope_notifications(v_today + 1, v_now) INTO v_json;
    IF (v_json ->> 'status') <> 'outside_activation_window' THEN
        RAISE EXCEPTION 'FAIL 38: future date returned %', v_json;
    END IF;
    RAISE NOTICE 'PASS 28: a future-dated publication is not announced';

    -- A day that completed before the deployment watermark is never announced.
    INSERT INTO public.daily_rashi_insights (
        insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at
    )
    SELECT v_today - 2, g, 'Rashi-' || g, 'en', 'Pre-activation guidance ' || g, 'published', v_t - INTERVAL '8 days'
    FROM generate_series(1, 12) AS g;

    SELECT public.dispatch_daily_horoscope_notifications(v_today - 2, v_now) INTO v_json;
    IF (v_json ->> 'notified')::INT <> 0 OR (v_json ->> 'skipped_language')::INT <> 2 THEN
        RAISE EXCEPTION 'FAIL 39: pre-activation content returned %', v_json;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'astrology.daily_ready';
    IF v_count <> 6 THEN
        RAISE EXCEPTION 'FAIL 40: pre-activation content produced % daily_ready rows, expected 6', v_count;
    END IF;
    RAISE NOTICE 'PASS 29: content completed before the activation watermark is never announced';

    -- -------------------------------------------------------------------------
    -- 6. Regression: Phase 3 intact, notification RLS untouched
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'astrology.subscription_expiring';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 41: Phase 5 created % Phase 3 expiry-reminder rows', v_count;
    END IF;

    SELECT count(*) INTO v_count
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'dispatch_scheduled_notifications';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 42: Phase 3 dispatcher is missing or duplicated (count=%)', v_count;
    END IF;
    RAISE NOTICE 'PASS 30: Phase 3 expiry reminder/dispatcher preserved and not duplicated by Phase 5';

    SELECT c.relrowsecurity INTO v_bool
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'notifications';
    IF NOT COALESCE(v_bool, false) THEN
        RAISE EXCEPTION 'FAIL 43: RLS is disabled or public.notifications is missing';
    END IF;

    SELECT count(*) INTO v_count FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications' AND cmd = 'INSERT';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 44: notifications gained % INSERT policies', v_count;
    END IF;
    RAISE NOTICE 'PASS 31: notification RLS is unchanged (no INSERT policy, producers remain definer-only)';

    -- Nothing historical was touched: only the rows this test created exist.
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type LIKE 'astrology.%';
    IF v_count <> 9 THEN
        RAISE EXCEPTION 'FAIL 53: expected 9 astrology notifications (1 activated, 1 expired, 1 cancelled, 6 daily), found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 32: exactly 9 astrology notifications exist (activated 1, expired 1, cancelled 1, daily_ready 6)';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL PHASE 5 POSTGRESQL CHECKS PASSED';
    RAISE NOTICE '=============================================================';
END;
$$;

ROLLBACK;
