-- =============================================================================
-- Test Script: notification_phase3_scheduled_test.sql
-- Description: REAL PostgreSQL integration test for Coverage Phase 3 —
--              scheduled in-app reminders and notification preferences
--              (Migration 087).
--
-- What this proves that Jest cannot: the dispatcher ACTUALLY INSTALLED in the
-- database selects the right rows, respects the activation watermark, respects
-- preferences, writes through the real 084 writer and stays idempotent under
-- repeated runs — with real constraints, real enums and real RLS.
--
-- Prerequisites:
--   A DISPOSABLE database (or one transaction) at the schema produced by
--   migrations 001–087. NEVER run against production.
--
-- Safety:
--   Everything runs inside BEGIN … ROLLBACK. No state persists. Fixtures use
--   gen_random_uuid() ids and the reserved '@test.kashiveda.org' domain.
--
-- Execution (standalone, schema already at 087):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/notification_phase3_scheduled_test.sql
--
-- Execution without a migrated database (applies 077–087 inside the same
-- transaction and rolls all of it back): see the driver snippet in
-- KASHIVEDA_PHASE_3_SCHEDULED_NOTIFICATIONS_REPORT.md
--
-- Clock control: the dispatcher accepts p_now so every window can be simulated
-- without waiting. T below is the activation watermark.
-- =============================================================================

BEGIN;

DO $$
DECLARE
    -- Actors
    v_customer      UUID := gen_random_uuid();
    v_customer2     UUID := gen_random_uuid();
    v_pandit_user   UUID := gen_random_uuid();
    v_pandit        UUID := gen_random_uuid();

    -- Catalog
    v_cat_id        UUID := gen_random_uuid();
    v_puja_id       UUID := gen_random_uuid();
    v_plan_id       UUID := gen_random_uuid();

    -- Bookings
    v_b24           UUID := gen_random_uuid();
    v_b24r          UUID := gen_random_uuid();
    v_b1h           UUID := gen_random_uuid();
    v_b_late        UUID := gen_random_uuid();
    v_b_past        UUID := gen_random_uuid();
    v_b_cancel      UUID := gen_random_uuid();
    v_b_completed   UUID := gen_random_uuid();
    v_b_draft       UUID := gen_random_uuid();
    v_b_pending     UUID := gen_random_uuid();
    v_b_remote      UUID := gen_random_uuid();
    v_b_home_soon   UUID := gen_random_uuid();
    v_b_live_cancel UUID := gen_random_uuid();
    v_b_cancel_live UUID := gen_random_uuid();
    v_b_live_far    UUID := gen_random_uuid();
    v_b_guard       UUID := gen_random_uuid();
    v_b_optin       UUID := gen_random_uuid();

    -- Live sessions
    v_ls_remote     UUID := gen_random_uuid();
    v_ls_cancel     UUID := gen_random_uuid();
    v_ls_cancelled_booking UUID := gen_random_uuid();
    v_ls_far        UUID := gen_random_uuid();
    v_ls_optin      UUID := gen_random_uuid();

    -- Subscriptions
    v_s1            UUID := gen_random_uuid();
    v_s2            UUID := gen_random_uuid();
    v_s3            UUID := gen_random_uuid();
    v_s4            UUID := gen_random_uuid();

    -- Scratch
    v_t             TIMESTAMPTZ := now();
    v_now           TIMESTAMPTZ;
    v_count         INT;
    v_expected      INT;
    v_key           TEXT;
    v_body          TEXT;
    v_channel       public.notification_channel;
    v_recipient     UUID;
    v_start         TIMESTAMPTZ;
    v_epoch         BIGINT;
    v_json          JSONB;
    v_expected_body TEXT;
    v_prev          BOOLEAN;
    v_bool          BOOLEAN;
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'P3: Scheduled reminders + preferences (Migration 087)';
    RAISE NOTICE '=============================================================';

    -- -------------------------------------------------------------------------
    -- 0. Fixtures
    -- -------------------------------------------------------------------------
    INSERT INTO public.puja_categories (id, name)
    VALUES (v_cat_id, 'P3 Reminder Category ' || substr(gen_random_uuid()::text, 1, 8));

    INSERT INTO public.puja_services (
        id, category_id, name, description, default_duration_minutes, allowed_modes, is_active
    ) VALUES (
        v_puja_id, v_cat_id, 'P3 Reminder Ritual', 'Phase 3 reminder verification', 60,
        ARRAY['home', 'temple', 'remote']::public.service_mode[], true
    );

    INSERT INTO public.astrology_subscription_plans (id, name, duration_days, price)
    VALUES (v_plan_id, 'P3 Test Plan ' || substr(gen_random_uuid()::text, 1, 8), 30, 499.00);

    INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
    VALUES
        (v_customer, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p3.devotee@test.kashiveda.org', now(), now(), now()),
        (v_customer2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p3.optedout@test.kashiveda.org', now(), now(), now()),
        (v_pandit_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p3.acharya@test.kashiveda.org', now(), now(), now());

    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES
        (v_customer, 'P3 Test Devotee', 'p3.devotee@test.kashiveda.org', 'active'),
        (v_customer2, 'P3 Opted Out Devotee', 'p3.optedout@test.kashiveda.org', 'active'),
        (v_pandit_user, 'P3 Test Acharya', 'p3.acharya@test.kashiveda.org', 'active')
    ON CONFLICT (id) DO UPDATE
        SET display_name = EXCLUDED.display_name, status = EXCLUDED.status;

    INSERT INTO public.pandit_profiles (
        id, user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km
    ) VALUES (v_pandit, v_pandit_user, 'approved', 'available', 25.3176, 82.9739, 25);

    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES
        -- 24 h window (start T+30h, due T+6h)
        (v_b24, 'KV-P3-24H', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', v_t + INTERVAL '30 hours', v_t + INTERVAL '31 hours',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, v_t - INTERVAL '1 day'),
        (v_b24r, 'KV-P3-24H-RESCHED', v_customer, v_pandit, v_puja_id, 'temple',
         'rescheduled', v_t + INTERVAL '30 hours', v_t + INTERVAL '31 hours',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, v_t - INTERVAL '2 days'),
        -- 1 h window (start T+2h, 24 h due T-22h ⇒ suppressed by activation)
        (v_b1h, 'KV-P3-1H', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', v_t + INTERVAL '2 hours', v_t + INTERVAL '3 hours',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, v_t - INTERVAL '1 day'),
        -- due 24 h before activation ⇒ must never be produced late
        (v_b_late, 'KV-P3-LATE', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', v_t + INTERVAL '90 minutes', v_t + INTERVAL '150 minutes',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, v_t - INTERVAL '1 day'),
        -- already started
        (v_b_past, 'KV-P3-PAST', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', v_t - INTERVAL '1 hour', v_t - INTERVAL '10 minutes',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, v_t - INTERVAL '2 days'),
        -- excluded statuses
        (v_b_cancel, 'KV-P3-CANCEL', v_customer, v_pandit, v_puja_id, 'home',
         'cancelled', v_t + INTERVAL '30 hours', v_t + INTERVAL '31 hours',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, v_t - INTERVAL '2 days'),
        (v_b_completed, 'KV-P3-COMPLETE', v_customer, v_pandit, v_puja_id, 'home',
         'completed', v_t + INTERVAL '30 hours', v_t + INTERVAL '31 hours',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, v_t - INTERVAL '2 days'),
        (v_b_draft, 'KV-P3-DRAFT', v_customer, v_pandit, v_puja_id, 'home',
         'draft', v_t + INTERVAL '30 hours', v_t + INTERVAL '31 hours',
         5100.00, 'INR', 0.00, 0.00, 5100.00, 5100.00, NULL),
        (v_b_pending, 'KV-P3-PENDING', v_customer, v_pandit, v_puja_id, 'home',
         'payment_pending', v_t + INTERVAL '30 hours', v_t + INTERVAL '31 hours',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, NULL),
        -- 30 min windows: online vs in-person
        (v_b_remote, 'KV-P3-REMOTE', v_customer, v_pandit, v_puja_id, 'remote',
         'confirmed', v_t + INTERVAL '50 minutes', v_t + INTERVAL '110 minutes',
         5100.00, 'INR', 50.00, 2550.00, 2550.00, 5100.00, v_t - INTERVAL '1 day'),
        (v_b_home_soon, 'KV-P3-HOME30', v_customer, v_pandit, v_puja_id, 'home',
         'confirmed', v_t + INTERVAL '50 minutes', v_t + INTERVAL '110 minutes',
         5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, v_t - INTERVAL '1 day'),
        (v_b_live_cancel, 'KV-P3-LIVECANCEL', v_customer, v_pandit, v_puja_id, 'remote',
         'confirmed', v_t + INTERVAL '50 minutes', v_t + INTERVAL '110 minutes',
         5100.00, 'INR', 50.00, 2550.00, 2550.00, 5100.00, v_t - INTERVAL '1 day'),
        (v_b_cancel_live, 'KV-P3-CANCELLEDLIVE', v_customer, v_pandit, v_puja_id, 'remote',
         'cancelled', v_t + INTERVAL '50 minutes', v_t + INTERVAL '110 minutes',
         5100.00, 'INR', 50.00, 2550.00, 2550.00, 5100.00, v_t - INTERVAL '2 days'),
        (v_b_live_far, 'KV-P3-LIVEFAR', v_customer, v_pandit, v_puja_id, 'remote',
         'confirmed', v_t + INTERVAL '2 hours', v_t + INTERVAL '3 hours',
         5100.00, 'INR', 50.00, 2550.00, 2550.00, 5100.00, v_t - INTERVAL '1 day');

    INSERT INTO public.live_sessions (id, booking_id, status, scheduled_start_at)
    VALUES
        (v_ls_remote, v_b_remote, 'scheduled', v_t + INTERVAL '50 minutes'),
        (v_ls_cancel, v_b_live_cancel, 'cancelled', v_t + INTERVAL '50 minutes'),
        (v_ls_cancelled_booking, v_b_cancel_live, 'scheduled', v_t + INTERVAL '50 minutes'),
        (v_ls_far, v_b_live_far, 'scheduled', v_t + INTERVAL '2 hours');

    INSERT INTO public.astrology_subscriptions (id, customer_id, plan_id, starts_at, ends_at, status)
    VALUES
        -- in the 3-day window at T+2d+1m
        (v_s1, v_customer, v_plan_id, v_t - INTERVAL '27 days', v_t + INTERVAL '5 days', 'active'),
        -- window already open before activation ⇒ never backfilled
        (v_s2, v_customer, v_plan_id, v_t - INTERVAL '29 days', v_t + INTERVAL '1 day', 'active'),
        -- not active ⇒ excluded
        (v_s3, v_customer, v_plan_id, v_t - INTERVAL '30 days', v_t + INTERVAL '5 days', 'expired'),
        -- opted-out customer
        (v_s4, v_customer2, v_plan_id, v_t - INTERVAL '27 days', v_t + INTERVAL '5 days', 'active');

    -- Deterministic activation watermark for this transaction.
    UPDATE public.platform_settings
    SET value_json = jsonb_build_object('activated_at', v_t, 'migration', '087')
    WHERE key = 'notification_reminders';

    -- Service-role path by default (auth.uid() IS NULL).
    PERFORM set_config('request.jwt.claims', '', true);

    SELECT count(*) INTO v_count FROM public.notifications;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 0: fixtures produced % notifications before any dispatch', v_count;
    END IF;

    -- -------------------------------------------------------------------------
    -- 1. Preference table shape
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_notification_preferences'
      AND (
            (column_name = 'user_id' AND is_nullable = 'NO')
         OR (column_name IN ('booking_reminders_enabled',
                             'live_session_reminders_enabled',
                             'astrology_expiry_reminders_enabled')
             AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'true')
      );
    IF v_count <> 4 THEN
        RAISE EXCEPTION 'FAIL 1: preference table shape is wrong (matched % of 4 expected columns)', v_count;
    END IF;
    RAISE NOTICE 'PASS 1: preference table has user_id + 3 boolean NOT NULL DEFAULT TRUE switches';

    -- -------------------------------------------------------------------------
    -- 2. RLS
    -- -------------------------------------------------------------------------
    SELECT c.relrowsecurity INTO v_bool
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'user_notification_preferences';
    IF NOT COALESCE(v_bool, false) THEN
        RAISE EXCEPTION 'FAIL 2: RLS is disabled on user_notification_preferences';
    END IF;
    RAISE NOTICE 'PASS 2: RLS enabled on user_notification_preferences';

    SELECT count(*) INTO v_count
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'user_notification_preferences'
      AND cmd IN ('SELECT', 'INSERT', 'UPDATE')
      AND roles = ARRAY['authenticated']::name[]
      AND qual IS NOT DISTINCT FROM CASE cmd
            WHEN 'INSERT' THEN NULL ELSE '(user_id = auth.uid())'::text END
      AND with_check IS NOT DISTINCT FROM CASE cmd
            WHEN 'SELECT' THEN NULL ELSE '(user_id = auth.uid())'::text END;
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 3: expected 3 own-row policies bound to auth.uid(), found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 3: three own-row policies (select/insert/update) bound to auth.uid()';

    IF has_table_privilege('anon', 'public.user_notification_preferences', 'SELECT')
       OR has_table_privilege('authenticated', 'public.user_notification_preferences', 'DELETE')
       OR NOT has_table_privilege('authenticated', 'public.user_notification_preferences', 'INSERT')
       OR NOT has_table_privilege('authenticated', 'public.user_notification_preferences', 'UPDATE') THEN
        RAISE EXCEPTION 'FAIL 4: preference table privileges are not least-privilege';
    END IF;
    RAISE NOTICE 'PASS 4: anon cannot read; authenticated can read/write own; no DELETE grant';

    -- -------------------------------------------------------------------------
    -- 5. Missing row means enabled
    -- -------------------------------------------------------------------------
    IF NOT public.notification_preference_enabled(v_customer, 'booking_reminders')
       OR NOT public.notification_preference_enabled(v_customer, 'live_session_reminders')
       OR NOT public.notification_preference_enabled(v_customer, 'astrology_expiry_reminders') THEN
        RAISE EXCEPTION 'FAIL 5: a user without a preference row is not treated as fully enabled';
    END IF;
    RAISE NOTICE 'PASS 5: no preference row ⇒ all reminder categories enabled';

    -- -------------------------------------------------------------------------
    -- 6. Explicit opt-out disables one category only
    -- -------------------------------------------------------------------------
    INSERT INTO public.user_notification_preferences (
        user_id, booking_reminders_enabled, live_session_reminders_enabled,
        astrology_expiry_reminders_enabled
    ) VALUES (v_customer2, false, true, false);

    IF public.notification_preference_enabled(v_customer2, 'booking_reminders')
       OR NOT public.notification_preference_enabled(v_customer2, 'live_session_reminders')
       OR public.notification_preference_enabled(v_customer2, 'astrology_expiry_reminders') THEN
        RAISE EXCEPTION 'FAIL 6: per-category opt-out is not applied independently';
    END IF;
    RAISE NOTICE 'PASS 6: opt-out applies per category without disturbing the others';

    -- -------------------------------------------------------------------------
    -- 7–11. RLS behaviour for a real authenticated customer
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_customer, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';

    SELECT count(*) INTO v_count FROM public.user_notification_preferences;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 7: customer sees % preference rows, expected only its own (0)', v_count;
    END IF;

    INSERT INTO public.user_notification_preferences (user_id, booking_reminders_enabled)
    VALUES (v_customer, true);

    SELECT count(*) INTO v_count FROM public.user_notification_preferences;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 7: customer sees % rows after its own insert, expected 1', v_count;
    END IF;

    BEGIN
        INSERT INTO public.user_notification_preferences (user_id, booking_reminders_enabled)
        VALUES (v_customer2, true);
        RESET ROLE;
        RAISE EXCEPTION 'FAIL 9: customer inserted a preference row for another user';
    EXCEPTION
        WHEN insufficient_privilege THEN
            RESET ROLE;
            RAISE NOTICE 'PASS 9: customer cannot insert a preference row for another user';
        WHEN unique_violation THEN
            RESET ROLE;
            RAISE EXCEPTION 'FAIL 9: unexpected duplicate instead of an RLS rejection';
    END;

    EXECUTE 'SET LOCAL ROLE authenticated';
    UPDATE public.user_notification_preferences
    SET live_session_reminders_enabled = false
    WHERE user_id = v_customer2;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RESET ROLE;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 10: customer updated another user''s row (% rows)', v_count;
    END IF;

    PERFORM set_config('request.jwt.claims', '', true);
    SELECT live_session_reminders_enabled INTO v_prev
    FROM public.user_notification_preferences WHERE user_id = v_customer2;
    IF v_prev IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'FAIL 10: another user''s row changed to %', v_prev;
    END IF;
    RAISE NOTICE 'PASS 10: customer cannot update another user''s preference row';

    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_customer, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    UPDATE public.user_notification_preferences
    SET booking_reminders_enabled = false
    WHERE user_id = v_customer;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RESET ROLE;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 11: customer could not update its own row (% rows)', v_count;
    END IF;
    PERFORM set_config('request.jwt.claims', '', true);
    RAISE NOTICE 'PASS 7/8/11: customer reads, inserts and updates only its own preference row';

    -- Restore the customer's reminders for the dispatcher checks below.
    UPDATE public.user_notification_preferences
    SET booking_reminders_enabled = true,
        live_session_reminders_enabled = true,
        astrology_expiry_reminders_enabled = true
    WHERE user_id = v_customer;

    -- -------------------------------------------------------------------------
    -- 12–15. Dispatcher security and registration
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'dispatch_scheduled_notifications'
      AND p.prosecdef
      AND array_to_string(p.proconfig, ',') = 'search_path=""';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 12: dispatcher is not SECURITY DEFINER with search_path='''' (% matches)', v_count;
    END IF;
    RAISE NOTICE 'PASS 12: dispatcher is SECURITY DEFINER with an empty search_path';

    IF has_function_privilege('anon', 'public.dispatch_scheduled_notifications(timestamptz)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.dispatch_scheduled_notifications(timestamptz)', 'EXECUTE')
       OR NOT has_function_privilege('service_role', 'public.dispatch_scheduled_notifications(timestamptz)', 'EXECUTE') THEN
        RAISE EXCEPTION 'FAIL 13: dispatcher execute privileges are wrong';
    END IF;
    RAISE NOTICE 'PASS 13: dispatcher is callable by service_role only';

    SELECT count(*) INTO v_count FROM cron.job
    WHERE jobname = 'notification-reminder-dispatch' AND schedule = '*/5 * * * *';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 14: expected exactly one 5-minute reminder cron job, found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 14: exactly one notification dispatch cron job, every 5 minutes';

    SELECT (value_json ->> 'activated_at')::timestamptz INTO v_start
    FROM public.platform_settings WHERE key = 'notification_reminders';
    IF v_start IS DISTINCT FROM v_t THEN
        RAISE EXCEPTION 'FAIL 15: activation watermark is %, expected %', v_start, v_t;
    END IF;
    RAISE NOTICE 'PASS 15: activation watermark present and readable by the dispatcher';

    -- -------------------------------------------------------------------------
    -- 16. No backfill on the activation run
    -- -------------------------------------------------------------------------
    v_json := public.dispatch_scheduled_notifications(v_t);
    SELECT count(*) INTO v_count FROM public.notifications;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 16: activation run produced % reminders; nothing was due yet', v_count;
    END IF;
    RAISE NOTICE 'PASS 16: run at activation time produces no reminders (no historical backfill)';

    -- -------------------------------------------------------------------------
    -- 17–22. 24-hour booking reminders
    -- -------------------------------------------------------------------------
    v_now := v_t + INTERVAL '6 hours 1 minute';
    v_json := public.dispatch_scheduled_notifications(v_now);

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'booking.upcoming_reminder'
      AND event_key LIKE 'booking.upcoming_reminder:' || v_b24::text || ':%:24h:%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 17: confirmed booking produced % 24h reminders, expected 2 (customer + Pandit)', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b24::text || ':%:24h:%'
      AND recipient_id IN (v_customer, v_pandit_user);
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 17: 24h recipients are not exactly the customer and the assigned Pandit';
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b24r::text || ':%:24h:%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 18: rescheduled booking produced % 24h reminders, expected 2', v_count;
    END IF;
    RAISE NOTICE 'PASS 17: 24h reminders created for the customer and the assigned Pandit';
    RAISE NOTICE 'PASS 18: rescheduled bookings participate in the 24h window';

    SELECT channel, body, event_key INTO v_channel, v_body, v_key
    FROM public.notifications
    WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b24::text || ':customer:24h:%';

    IF v_channel <> 'in_app'::public.notification_channel THEN
        RAISE EXCEPTION 'FAIL 19: 24h reminder channel is %, expected in_app', v_channel;
    END IF;
    RAISE NOTICE 'PASS 19: reminder written through the existing writer as channel=in_app';

    v_body := NULL;
    v_body := (SELECT body FROM public.notifications
               WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b24::text || ':customer:24h:%');
    v_expected_body := 'Reminder: your Puja is scheduled for '
        || to_char((v_t + INTERVAL '30 hours') AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM')
        || '.';
    IF v_body IS DISTINCT FROM v_expected_body THEN
        RAISE EXCEPTION 'FAIL 20: 24h body is "%", expected "%"', v_body, v_expected_body;
    END IF;
    RAISE NOTICE 'PASS 20: 24h body carries the scheduled Puja time derived from scheduled_start_at';

    v_epoch := EXTRACT(EPOCH FROM (v_t + INTERVAL '30 hours'))::bigint;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key = 'booking.upcoming_reminder:' || v_b24::text || ':customer:24h:' || v_epoch::text;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 21: event key does not encode booking + role + window + schedule instant';
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key = 'booking.upcoming_reminder:' || v_b24::text || ':pandit:24h:' || v_epoch::text;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 21: Pandit event key does not encode role + window + schedule instant';
    END IF;
    RAISE NOTICE 'PASS 21: event keys encode booking, recipient role, window and schedule instant';

    SELECT count(*) INTO v_expected FROM public.notifications;
    v_json := public.dispatch_scheduled_notifications(v_now);
    SELECT count(*) INTO v_count FROM public.notifications;
    IF v_count <> v_expected THEN
        RAISE EXCEPTION 'FAIL 22: repeated run added % duplicate reminders', v_count - v_expected;
    END IF;
    IF COALESCE((v_json ->> 'booking_24h')::int, -1) <> 0 THEN
        RAISE EXCEPTION 'FAIL 22: repeated run reported % 24h inserts, expected 0', v_json ->> 'booking_24h';
    END IF;
    RAISE NOTICE 'PASS 22: a repeated run is idempotent (no duplicates, zero inserts)';

    -- -------------------------------------------------------------------------
    -- 23. No 24h reminder once inside the 1h window
    -- -------------------------------------------------------------------------
    -- v_b_guard is confirmed only now, so its 24h instant (T+6h) has passed with
    -- no reminder ever written. At T+29h30m it sits inside its last hour: the
    -- 24h window must be skipped, while the 1h reminder is still delivered.
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES (
        v_b_guard, 'KV-P3-GUARD', v_customer, v_pandit, v_puja_id, 'home',
        'confirmed', v_t + INTERVAL '30 hours', v_t + INTERVAL '31 hours',
        5100.00, 'INR', 100.00, 5100.00, 0.00, 5100.00, v_t
    );

    v_now := v_t + INTERVAL '29 hours 30 minutes';
    PERFORM public.dispatch_scheduled_notifications(v_now);
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b_guard::text || ':%:24h:%';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 23: a 24h reminder was created inside the final hour (% rows)', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b_guard::text || ':%:1h:%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 23: the final-hour run produced % 1h reminders, expected 2', v_count;
    END IF;
    RAISE NOTICE 'PASS 23: a late 24h window is skipped inside the last hour; the 1h reminder still fires';

    -- -------------------------------------------------------------------------
    -- 24. 1-hour reminders
    -- -------------------------------------------------------------------------
    v_now := v_t + INTERVAL '61 minutes';
    PERFORM public.dispatch_scheduled_notifications(v_now);

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b1h::text || ':%:1h:%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 24: 1h reminders for the booking are %, expected 2', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b1h::text || ':customer:1h:%'
      AND body = 'Reminder: your Puja starts in one hour: '
                 || to_char((v_t + INTERVAL '2 hours') AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM') || '.';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 24: customer 1h reminder copy/time is wrong';
    END IF;
    RAISE NOTICE 'PASS 24: 1h reminders created for the customer and the Pandit with the start time';

    -- -------------------------------------------------------------------------
    -- 25. Nothing after the start
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_expected FROM public.notifications
    WHERE event_key LIKE 'booking.%:' || v_b1h::text || ':%';
    PERFORM public.dispatch_scheduled_notifications(v_t + INTERVAL '2 hours 1 minute');
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.%:' || v_b1h::text || ':%';
    IF v_count <> v_expected THEN
        RAISE EXCEPTION 'FAIL 25: % reminder(s) created after the booking start', v_count - v_expected;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.%:' || v_b_past::text || ':%';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 25: a booking that had already started received % reminders', v_count;
    END IF;
    RAISE NOTICE 'PASS 25: nothing is produced for a booking at or after its start time';

    -- -------------------------------------------------------------------------
    -- 26. Excluded statuses
    -- -------------------------------------------------------------------------
    v_now := v_t + INTERVAL '6 hours 30 minutes';
    PERFORM public.dispatch_scheduled_notifications(v_now);
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.%:' || v_b_cancel::text || ':%'
       OR event_key LIKE 'booking.%:' || v_b_completed::text || ':%'
       OR event_key LIKE 'booking.%:' || v_b_draft::text || ':%'
       OR event_key LIKE 'booking.%:' || v_b_pending::text || ':%';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 26: excluded booking states received % reminders', v_count;
    END IF;
    RAISE NOTICE 'PASS 26: draft, payment_pending, cancelled and completed bookings get no reminders';

    -- -------------------------------------------------------------------------
    -- 27. Reschedule produces one new reminder and preserves history
    -- -------------------------------------------------------------------------
    UPDATE public.bookings SET scheduled_start_at = v_t + INTERVAL '31 hours',
                               scheduled_end_at   = v_t + INTERVAL '32 hours'
    WHERE id = v_b24;

    SELECT count(*) INTO v_expected FROM public.notifications
    WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b24::text || ':%:24h:%';

    v_now := v_t + INTERVAL '8 hours';
    PERFORM public.dispatch_scheduled_notifications(v_now);

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.upcoming_reminder:' || v_b24::text || ':%:24h:%';
    IF v_count <> v_expected + 2 THEN
        RAISE EXCEPTION 'FAIL 27: reschedule added % reminders, expected 2 (one per recipient)', v_count - v_expected;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key = 'booking.upcoming_reminder:' || v_b24::text || ':customer:24h:'
                      || EXTRACT(EPOCH FROM (v_t + INTERVAL '31 hours'))::bigint::text;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 27: new schedule key for the customer is missing';
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key = 'booking.upcoming_reminder:' || v_b24::text || ':customer:24h:'
                      || EXTRACT(EPOCH FROM (v_t + INTERVAL '30 hours'))::bigint::text;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 27: history for the previous schedule was removed or duplicated';
    END IF;
    RAISE NOTICE 'PASS 27: a reschedule yields one reminder per new schedule and keeps prior records';

    -- -------------------------------------------------------------------------
    -- 28–30. LiveKit session reminders
    -- -------------------------------------------------------------------------
    v_now := v_t + INTERVAL '25 minutes';
    PERFORM public.dispatch_scheduled_notifications(v_now);

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'live.session_reminder:' || v_ls_remote::text || ':%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 28: live session reminders are %, expected 2', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'live.session_reminder:' || v_ls_remote::text || ':%'
      AND recipient_id IN (v_customer, v_pandit_user)
      AND type = 'live.session_reminder'
      AND related_booking_id = v_b_remote;
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 28: live recipients/type/booking link are wrong';
    END IF;
    RAISE NOTICE 'PASS 28: live reminders reach the customer and the assigned Pandit, linked to the booking';

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key = 'live.session_reminder:' || v_ls_remote::text || ':customer:30m:'
                      || EXTRACT(EPOCH FROM (v_t + INTERVAL '50 minutes'))::bigint::text;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 29: live event key does not encode session + role + schedule';
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'live.session_reminder:' || v_ls_remote::text || ':%'
      AND body = 'Your online Puja session begins in 30 minutes: '
                 || to_char((v_t + INTERVAL '50 minutes') AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM') || '.'
      AND channel = 'in_app'::public.notification_channel;
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 29: live reminder copy/channel is wrong';
    END IF;
    RAISE NOTICE 'PASS 29: live keys are stable per session/role/schedule and copy carries the start time';

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'live.session_reminder:' || v_ls_cancel::text || ':%'
       OR event_key LIKE 'live.session_reminder:' || v_ls_cancelled_booking::text || ':%';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 30: cancelled session or cancelled booking produced % live reminders', v_count;
    END IF;

    PERFORM public.dispatch_scheduled_notifications(v_t + INTERVAL '90 minutes');
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'live.session_reminder:' || v_ls_far::text || ':%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 30: session due later produced % reminders, expected 2 only after its window', v_count;
    END IF;
    PERFORM public.dispatch_scheduled_notifications(v_t + INTERVAL '5 minutes');
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'live.session_reminder:' || v_ls_far::text || ':%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 30: repeated dispatch duplicated live reminders (% rows)', v_count;
    END IF;
    RAISE NOTICE 'PASS 30: cancelled sessions/bookings are ignored and the 30-minute window is respected';

    -- -------------------------------------------------------------------------
    -- 31. In-person ritual reminder vs online session
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.ritual_reminder:' || v_b_home_soon::text || ':%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 31: in-person 30m reminders are %, expected 2', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'booking.ritual_reminder:' || v_b_remote::text || ':%';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 31: online booking also received % ritual reminders', v_count;
    END IF;
    RAISE NOTICE 'PASS 31: 30-minute ritual reminder only for in-person bookings, never alongside a live reminder';

    -- -------------------------------------------------------------------------
    -- 32. Subscription expiry reminders
    -- -------------------------------------------------------------------------
    v_now := v_t + INTERVAL '2 days 1 minute';
    PERFORM public.dispatch_scheduled_notifications(v_now);

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key = 'astrology.subscription_expiring:' || v_s1::text || ':'
                      || EXTRACT(EPOCH FROM (v_t + INTERVAL '5 days'))::bigint::text;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 32: expected exactly one expiry reminder for the active subscription, found %', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'astrology.subscription_expiring:' || v_s1::text || ':%'
      AND recipient_id = v_customer
      AND related_booking_id IS NULL
      AND body = 'Your astrology subscription expires on '
                 || to_char((v_t + INTERVAL '5 days') AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY') || '.';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 32: expiry reminder copy, recipient or booking link is wrong';
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE event_key LIKE 'astrology.subscription_expiring:%'
      AND (event_key LIKE '%' || v_s2::text || '%' OR event_key LIKE '%' || v_s3::text || '%');
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 32: an expired-at-deploy or inactive subscription produced % reminders', v_count;
    END IF;
    RAISE NOTICE 'PASS 32: one expiry reminder 3 days before ends_at, no backfill, inactive periods ignored';

    -- -------------------------------------------------------------------------
    -- 33. Preferences are honoured end to end
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE recipient_id = v_customer2;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 33: opted-out customer received % reminders', v_count;
    END IF;

    -- The booking and astrology categories are off for v_customer2 (row created in
    -- check 6), while the live category is on: prove the three are independent.
    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES (
        v_b_optin, 'KV-P3-OPTEDIN', v_customer2, v_pandit, v_puja_id, 'remote',
        'confirmed', v_t + INTERVAL '4 hours', v_t + INTERVAL '5 hours',
        5100.00, 'INR', 50.00, 2550.00, 2550.00, 5100.00, v_t - INTERVAL '1 day'
    );
    INSERT INTO public.live_sessions (id, booking_id, status, scheduled_start_at)
    VALUES (v_ls_optin, v_b_optin, 'scheduled', v_t + INTERVAL '4 hours');

    PERFORM public.dispatch_scheduled_notifications(v_t + INTERVAL '3 hours 31 minutes');
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE recipient_id = v_customer2
      AND event_key LIKE 'live.session_reminder:' || v_ls_optin::text || ':%';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 33: opted-in category produced % live reminders, expected 1', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE recipient_id = v_customer2 AND type = 'booking.upcoming_reminder';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 33: booking opt-out leaked % booking reminders', v_count;
    END IF;

    UPDATE public.user_notification_preferences
    SET live_session_reminders_enabled = false
    WHERE user_id = v_customer2;
    UPDATE public.live_sessions SET scheduled_start_at = v_t + INTERVAL '6 hours' WHERE id = v_ls_optin;
    UPDATE public.bookings SET scheduled_start_at = v_t + INTERVAL '6 hours',
                               scheduled_end_at   = v_t + INTERVAL '7 hours'
    WHERE id = v_b_optin;
    PERFORM public.dispatch_scheduled_notifications(v_t + INTERVAL '5 hours 31 minutes');
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE recipient_id = v_customer2;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 33: disabled live category still produced a reminder (% total rows)', v_count;
    END IF;
    RAISE NOTICE 'PASS 33: opt-out suppresses only its own category; enabled categories still deliver';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL 33 PHASE 3 REMINDER CHECKS PASSED';
    RAISE NOTICE '=============================================================';
END $$;

ROLLBACK;
