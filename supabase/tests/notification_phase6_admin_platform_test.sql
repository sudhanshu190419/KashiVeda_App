-- =============================================================================
-- Test Script: notification_phase6_admin_platform_test.sql
-- Description: REAL PostgreSQL integration test for Phase 6 — admin operational
--              alerts, admin inbox RLS/read state, and announcement fan-out
--              (Migration 089).
--
-- What this proves that Jest cannot: the triggers actually installed in the
-- database fire on real status transitions, route to real admin roles, suppress
-- repeats, resolve on recovery, write through the real 084 writer with
-- deterministic keys, and enforce RLS for customers, Pandits and admins — with
-- real constraints and real enums.
--
-- Prerequisites:
--   A DISPOSABLE database (or one transaction) at the schema produced by
--   migrations 001–089. NEVER run against production.
--
-- Safety:
--   Everything runs inside BEGIN … ROLLBACK. No state persists. Fixtures use
--   gen_random_uuid() ids and the reserved '@test.kashiveda.org' domain.
--
-- Execution without a migrated database: apply 077–089 inside the same
-- transaction and roll it all back (driver in the Phase 6 report).
-- =============================================================================

BEGIN;

DO $$
DECLARE
    -- Actors
    v_admin         UUID := gen_random_uuid();
    v_super         UUID := gen_random_uuid();
    v_admin_off     UUID := gen_random_uuid();
    v_customer      UUID := gen_random_uuid();
    v_pandit_user   UUID := gen_random_uuid();
    v_dual          UUID := gen_random_uuid();
    v_pandit        UUID := gen_random_uuid();

    -- Catalog / business entities
    v_cat_id        UUID := gen_random_uuid();
    v_puja_id       UUID := gen_random_uuid();
    v_app_id        UUID := gen_random_uuid();
    v_kundli_id     UUID := gen_random_uuid();
    v_booking_id    UUID := gen_random_uuid();
    v_session_id    UUID := gen_random_uuid();
    v_order_id      UUID := gen_random_uuid();
    v_txn_id        UUID := gen_random_uuid();
    v_refund_id     UUID := gen_random_uuid();
    v_recon_id      UUID := gen_random_uuid();
    v_webhook_id    UUID := gen_random_uuid();
    v_ann_cust      UUID := gen_random_uuid();
    v_ann_pandit    UUID := gen_random_uuid();
    v_ann_all       UUID := gen_random_uuid();
    v_ann_batch     UUID := gen_random_uuid();
    v_ann_draft     UUID := gen_random_uuid();

    -- Scratch
    v_t             TIMESTAMPTZ := now();
    v_today         DATE := (now() AT TIME ZONE 'Asia/Kolkata')::DATE;
    v_count         INT;
    v_expected      INT;
    v_admins        INT;
    v_key           TEXT;
    v_body          TEXT;
    v_json          JSONB;
    v_bool          BOOLEAN;
    v_sev           TEXT;
    v_cat           TEXT;
    v_path          TEXT;
    v_roles         public.user_role[];
    v_id            UUID;
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'P6: Admin operational alerts + inbox + announcements (089)';
    RAISE NOTICE '=============================================================';

    -- -------------------------------------------------------------------------
    -- 0. Fixtures
    -- -------------------------------------------------------------------------
    INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
    VALUES
        (v_admin,       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p6.admin@test.kashiveda.org', now(), now(), now()),
        (v_super,       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p6.super@test.kashiveda.org', now(), now(), now()),
        (v_admin_off,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p6.suspended@test.kashiveda.org', now(), now(), now()),
        (v_customer,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p6.devotee@test.kashiveda.org', now(), now(), now()),
        (v_pandit_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p6.acharya@test.kashiveda.org', now(), now(), now()),
        (v_dual,        '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p6.dual@test.kashiveda.org', now(), now(), now());

    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES
        (v_admin,       'P6 Admin',        'p6.admin@test.kashiveda.org', 'active'),
        (v_super,       'P6 Super Admin',  'p6.super@test.kashiveda.org', 'active'),
        (v_admin_off,   'P6 Suspended',    'p6.suspended@test.kashiveda.org', 'suspended'),
        (v_customer,    'P6 Devotee',      'p6.devotee@test.kashiveda.org', 'active'),
        (v_pandit_user, 'P6 Acharya',      'p6.acharya@test.kashiveda.org', 'active'),
        (v_dual,        'P6 Dual Role',    'p6.dual@test.kashiveda.org', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = EXCLUDED.status;

    INSERT INTO public.user_roles (user_id, role)
    VALUES
        (v_admin, 'admin'),
        (v_super, 'super_admin'),
        (v_admin_off, 'admin'),
        (v_customer, 'customer'),
        (v_pandit_user, 'pandit'),
        (v_dual, 'customer'),
        (v_dual, 'pandit')
    ON CONFLICT DO NOTHING;

    INSERT INTO public.puja_categories (id, name)
    VALUES (v_cat_id, 'P6 Category ' || substr(gen_random_uuid()::text, 1, 8));

    INSERT INTO public.puja_services (
        id, category_id, name, description, default_duration_minutes, allowed_modes, is_active
    ) VALUES (
        v_puja_id, v_cat_id, 'P6 Ritual', 'Phase 6 verification', 60,
        ARRAY['home', 'temple', 'remote']::public.service_mode[], true
    );

    INSERT INTO public.pandit_profiles (
        id, user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km
    ) VALUES (v_pandit, v_pandit_user, 'approved', 'available', 25.3176, 82.9739, 25);

    INSERT INTO public.pandit_applications (
        id, user_id, full_name, primary_city, status, submitted_at
    ) VALUES (
        v_app_id, v_dual, 'P6 Applicant', 'Varanasi', 'draft', NULL
    );

    INSERT INTO public.kundli_orders (
        id, order_number, customer_id, pandit_id, date_of_birth, time_of_birth,
        place_of_birth, status
    ) VALUES (
        v_kundli_id, 'KV-P6-KUNDLI', v_customer, v_pandit, '1990-01-01', '06:30',
        'Varanasi', 'document_uploaded'
    );

    INSERT INTO public.bookings (
        id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    ) VALUES (
        v_booking_id, 'KV-P6-BOOKING', v_customer, v_pandit, v_puja_id, 'remote',
        'completed', v_t - INTERVAL '2 hours', v_t - INTERVAL '1 hour',
        2100.00, 'INR', 100.00, 2100.00, 0.00, 2100.00, v_t - INTERVAL '1 day'
    );

    INSERT INTO public.live_sessions (id, booking_id, status, scheduled_start_at, cleanup_status)
    VALUES (v_session_id, v_booking_id, 'ended', v_t - INTERVAL '2 hours', 'pending');

    INSERT INTO public.payment_orders (id, booking_id, purpose, amount, status)
    VALUES (v_order_id, v_booking_id, 'booking_advance', 2100.00, 'paid');

    INSERT INTO public.payment_transactions (id, payment_order_id, provider_payment_id, amount, status)
    VALUES (v_txn_id, v_order_id, 'pay_P6_TEST', 2100.00, 'captured');

    INSERT INTO public.refunds (id, payment_transaction_id, amount, reason, status)
    VALUES (v_refund_id, v_txn_id, 2100.00, 'Phase 6 verification', 'processing');

    INSERT INTO public.payment_reconciliation_queue (
        id, payment_order_id, provider_order_id, status, next_poll_at
    ) VALUES (v_recon_id, v_order_id, 'order_P6_TEST', 'pending', now() + INTERVAL '1 minute');

    INSERT INTO public.payment_webhook_events (
        id, provider_event_id, event_id_source, event_type, provider_order_id, status,
        amount_paise, currency, raw_payload, next_retry_at
    ) VALUES (
        v_webhook_id, 'evt_P6_TEST', 'header_event_id', 'payment.captured', 'order_P6_TEST', 'pending',
        210000, 'INR',
        '{"secret": "must-never-appear", "card": "4111111111111111"}'::jsonb,
        now() + INTERVAL '1 minute'
    );

    INSERT INTO public.gateway_rate_limits (
        bucket_name, available_tokens, max_capacity, refill_rate_per_second
    ) VALUES ('p6-test-bucket', 100, 100, 1)
    ON CONFLICT (bucket_name) DO UPDATE
        SET available_tokens = 100, max_capacity = 100, refill_rate_per_second = 1;

    -- Service-role context by default.
    PERFORM set_config('request.jwt.claims', '', true);

    -- The audience is a property of the database (fixtures plus any pre-existing
    -- administrators), so expectations are computed, never hardcoded.
    SELECT count(DISTINCT p.id) INTO v_admins
    FROM public.profiles p
    JOIN public.user_roles r ON r.user_id = p.id
    WHERE p.status = 'active' AND r.role IN ('admin', 'super_admin');
    IF v_admins < 2 THEN
        RAISE EXCEPTION 'FAIL 0: fixture administrators are missing (% active)', v_admins;
    END IF;

    -- Earlier phases' producers may fire from the fixture rows themselves; only
    -- admin rows matter here.
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE category IS NOT NULL AND category <> 'announcement';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 0: fixtures produced % admin notifications before any event', v_count;
    END IF;

    -- -------------------------------------------------------------------------
    -- 1. Inbox support columns + constraints
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications'
      AND column_name IN ('severity', 'category', 'action_path')
      AND is_nullable = 'YES';
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 1: notifications is missing nullable admin inbox columns (% of 3)', v_count;
    END IF;
    RAISE NOTICE 'PASS 1: notifications has nullable severity / category / action_path';

    SELECT count(*) INTO v_count
    FROM pg_constraint
    WHERE conrelid = 'public.notifications'::regclass
      AND conname IN ('notifications_severity_check',
                      'notifications_category_check',
                      'notifications_action_path_check');
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 2: admin inbox CHECK constraints are missing (% of 3)', v_count;
    END IF;
    RAISE NOTICE 'PASS 2: severity/category/action_path are constrained';

    -- -------------------------------------------------------------------------
    -- 3. Incident state and routing defaults
    -- -------------------------------------------------------------------------
    SELECT c.relrowsecurity INTO v_bool
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'admin_alert_incidents';
    IF NOT COALESCE(v_bool, false) THEN
        RAISE EXCEPTION 'FAIL 3: RLS is disabled on admin_alert_incidents';
    END IF;

    IF has_table_privilege('anon', 'public.admin_alert_incidents', 'SELECT')
       OR has_table_privilege('authenticated', 'public.admin_alert_incidents', 'SELECT') THEN
        RAISE EXCEPTION 'FAIL 3: a client role can read admin_alert_incidents';
    END IF;
    RAISE NOTICE 'PASS 3: incident state is RLS-protected and invisible to clients';

    v_roles := public.admin_alert_roles('finance');
    IF NOT (v_roles @> ARRAY['admin', 'super_admin']::public.user_role[]) THEN
        RAISE EXCEPTION 'FAIL 4: default finance routing is %, expected both admin roles', v_roles;
    END IF;
    RAISE NOTICE 'PASS 4: alert routing defaults to the only two admin roles';

    -- Category narrowing is data-driven, not a new role.
    UPDATE public.platform_settings
    SET value_json = jsonb_set(value_json, '{categories,finance}', '["super_admin"]'::jsonb)
    WHERE key = 'notification_admin_alert_routing';
    v_roles := public.admin_alert_roles('finance');
    IF v_roles <> ARRAY['super_admin']::public.user_role[] THEN
        RAISE EXCEPTION 'FAIL 5: narrowed finance routing returned %', v_roles;
    END IF;
    UPDATE public.platform_settings
    SET value_json = jsonb_set(value_json, '{categories,finance}', '["admin","super_admin"]'::jsonb)
    WHERE key = 'notification_admin_alert_routing';
    RAISE NOTICE 'PASS 5: routing can be narrowed per category without inventing a role';

    -- -------------------------------------------------------------------------
    -- 6. Pandit application submitted → onboarding alert
    -- -------------------------------------------------------------------------
    UPDATE public.pandit_applications SET status = 'submitted' WHERE id = v_app_id;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.pandit_application_submitted';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 6: submitted application produced % alerts, expected %', v_count, v_admins;
    END IF;

    SELECT severity, category, action_path INTO v_sev, v_cat, v_path
    FROM public.notifications
    WHERE type = 'admin.pandit_application_submitted' AND recipient_id = v_admin;

    IF v_sev <> 'info' OR v_cat <> 'onboarding'
       OR v_path <> '/pandit-applications/' || v_app_id::TEXT THEN
        RAISE EXCEPTION 'FAIL 7: alert metadata is severity=% category=% path=%', v_sev, v_cat, v_path;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.pandit_application_submitted' AND recipient_id = v_admin_off;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 7: a suspended admin received % onboarding alerts', v_count;
    END IF;
    RAISE NOTICE 'PASS 6: submitted application alerts both active admins only';
    RAISE NOTICE 'PASS 7: alert carries severity=info, category=onboarding and the real admin route';

    -- Deterministic key, one per recipient.
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.pandit_application_submitted'
      AND event_key LIKE 'admin.alert:pandit.application:' || v_app_id::TEXT || ':1:%';
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 8: expected 2 generation-1 keys, found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 8: idempotency key is admin.alert:<alert_key>:<generation>:<recipient>';

    -- Repeat status write does not alert again.
    UPDATE public.pandit_applications SET status = 'submitted' WHERE id = v_app_id;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.pandit_application_submitted';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 9: repeating status=submitted produced % alerts, expected %', v_count, v_admins;
    END IF;
    RAISE NOTICE 'PASS 9: repeating the same transition does not duplicate the alert';

    -- Review begins → incident resolved, no new notification.
    UPDATE public.pandit_applications SET status = 'under_review' WHERE id = v_app_id;
    SELECT status INTO v_key FROM public.admin_alert_incidents
    WHERE alert_key = 'pandit.application:' || v_app_id::TEXT;
    IF v_key <> 'resolved' THEN
        RAISE EXCEPTION 'FAIL 10: incident status after review is %', v_key;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.pandit_application_submitted';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 10: % alert row(s) survived resolution', v_count;
    END IF;
    RAISE NOTICE 'PASS 10: starting review resolves the alert, removes it from the inbox and notifies nobody';

    -- Re-occurrence after resolution is a new generation.
    UPDATE public.pandit_applications SET status = 'submitted' WHERE id = v_app_id;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.pandit_application_submitted';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 11: re-submission produced % live alerts, expected %', v_count, v_admins;
    END IF;
    SELECT generation INTO v_count FROM public.admin_alert_incidents
    WHERE alert_key = 'pandit.application:' || v_app_id::TEXT;
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 11: incident generation is %, expected 2', v_count;
    END IF;
    RAISE NOTICE 'PASS 11: a re-occurrence after resolution is a new generation, not a duplicate';

    -- -------------------------------------------------------------------------
    -- 12. Kundli document awaiting review
    -- -------------------------------------------------------------------------
    INSERT INTO public.kundli_documents (kundli_order_id, storage_path, file_name, uploaded_by)
    VALUES (v_kundli_id, 'kundli/p6/test.pdf', 'test.pdf', v_pandit_user);

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.kundli_document_pending';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 12: kundli upload produced % alerts, expected %', v_count, v_admins;
    END IF;
    SELECT action_path INTO v_path FROM public.notifications
    WHERE type = 'admin.kundli_document_pending' AND recipient_id = v_super;
    IF v_path <> '/kundli/' || v_kundli_id::TEXT THEN
        RAISE EXCEPTION 'FAIL 12: kundli alert path is %', v_path;
    END IF;
    RAISE NOTICE 'PASS 12: uploaded Kundli document alerts admins with the real order route';

    UPDATE public.kundli_orders SET status = 'completed' WHERE id = v_kundli_id;
    SELECT status INTO v_key FROM public.admin_alert_incidents
    WHERE alert_key = 'kundli.review:' || v_kundli_id::TEXT;
    IF v_key <> 'resolved' THEN
        RAISE EXCEPTION 'FAIL 13: kundli incident status after completion is %', v_key;
    END IF;
    RAISE NOTICE 'PASS 13: completing the order resolves the kundli alert';

    -- -------------------------------------------------------------------------
    -- 14. Refund failed
    -- -------------------------------------------------------------------------
    UPDATE public.refunds SET status = 'failed' WHERE id = v_refund_id;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.refund_failed';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 14: failed refund produced % alerts, expected %', v_count, v_admins;
    END IF;
    SELECT severity INTO v_sev FROM public.notifications
    WHERE type = 'admin.refund_failed' AND recipient_id = v_super;
    IF v_sev <> 'critical' THEN
        RAISE EXCEPTION 'FAIL 14: failed refund severity is %, expected critical', v_sev;
    END IF;
    RAISE NOTICE 'PASS 14: failed refund raises one critical finance alert per active admin';

    UPDATE public.refunds SET status = 'processed' WHERE id = v_refund_id;
    SELECT status INTO v_key FROM public.admin_alert_incidents
    WHERE alert_key = 'refund.failed:' || v_refund_id::TEXT;
    IF v_key <> 'resolved' THEN
        RAISE EXCEPTION 'FAIL 15: refund incident status after processing is %', v_key;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.refund_failed';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 15: % resolved refund alert(s) remain in the inbox', v_count;
    END IF;
    RAISE NOTICE 'PASS 15: processing the refund resolves the incident, clears the inbox rows and sends no recovery notification';

    -- -------------------------------------------------------------------------
    -- 16. Reconciliation escalated
    -- -------------------------------------------------------------------------
    UPDATE public.payment_reconciliation_queue
    SET status = 'manual_review', next_poll_at = NULL
    WHERE id = v_recon_id;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.reconciliation_manual_review';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 16: manual review produced % alerts, expected %', v_count, v_admins;
    END IF;
    SELECT action_path INTO v_path FROM public.notifications
    WHERE type = 'admin.reconciliation_manual_review' AND recipient_id = v_admin;
    IF v_path <> '/payments?tab=action_required' THEN
        RAISE EXCEPTION 'FAIL 16: reconciliation path is %', v_path;
    END IF;
    RAISE NOTICE 'PASS 16: escalation alerts admins and links to the action-required queue';

    UPDATE public.payment_reconciliation_queue SET status = 'reconciled' WHERE id = v_recon_id;
    SELECT status INTO v_key FROM public.admin_alert_incidents
    WHERE alert_key = 'reconciliation.manual_review:' || v_recon_id::TEXT;
    IF v_key <> 'resolved' THEN
        RAISE EXCEPTION 'FAIL 17: reconciliation incident status is %', v_key;
    END IF;
    RAISE NOTICE 'PASS 17: reconciling resolves the escalation';

    -- -------------------------------------------------------------------------
    -- 18. Webhook permanently failed
    -- -------------------------------------------------------------------------
    UPDATE public.payment_webhook_events
    SET status = 'dead_letter', next_retry_at = NULL
    WHERE id = v_webhook_id;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.webhook_dead_letter';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 18: dead letter produced % alerts, expected %', v_count, v_admins;
    END IF;

    -- No payload, card data or secret may reach the notification text.
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.webhook_dead_letter'
      AND (body ~* '4111|secret|raw_payload|evt_P6_TEST|order_P6_TEST'
           OR title ~* '4111|secret');
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 18: % webhook alerts leaked payload detail', v_count;
    END IF;
    RAISE NOTICE 'PASS 18: dead-letter webhook alerts admins without any payload or payment secret';

    UPDATE public.payment_webhook_events
    SET status = 'processed', next_retry_at = NULL
    WHERE id = v_webhook_id;
    SELECT status INTO v_key FROM public.admin_alert_incidents
    WHERE alert_key = 'webhook.dead_letter:' || v_webhook_id::TEXT;
    IF v_key <> 'resolved' THEN
        RAISE EXCEPTION 'FAIL 19: webhook incident status is %', v_key;
    END IF;
    RAISE NOTICE 'PASS 19: reprocessing resolves the webhook alert';

    -- -------------------------------------------------------------------------
    -- 20. Gateway rate-limit threshold + recovery
    -- -------------------------------------------------------------------------
    UPDATE public.gateway_rate_limits SET available_tokens = 5 WHERE bucket_name = 'p6-test-bucket';
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.gateway_rate_limit';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 20: rate-limit threshold produced % alerts, expected %', v_count, v_admins;
    END IF;
    RAISE NOTICE 'PASS 20: bucket at 5%% of capacity raises the gateway rate-limit alert';

    UPDATE public.gateway_rate_limits SET available_tokens = 4 WHERE bucket_name = 'p6-test-bucket';
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.gateway_rate_limit';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 21: a still-low bucket produced % alerts, expected no repeat', v_count;
    END IF;
    SELECT repeat_count INTO v_count FROM public.admin_alert_incidents
    WHERE alert_key = 'gateway.rate_limit:p6-test-bucket';
    IF v_count < 1 THEN
        RAISE EXCEPTION 'FAIL 21: repeat_count is %, expected at least 1', v_count;
    END IF;
    RAISE NOTICE 'PASS 21: repeated threshold breaches are counted, not re-notified';

    UPDATE public.gateway_rate_limits SET available_tokens = 60 WHERE bucket_name = 'p6-test-bucket';
    SELECT status INTO v_key FROM public.admin_alert_incidents
    WHERE alert_key = 'gateway.rate_limit:p6-test-bucket';
    IF v_key <> 'resolved' THEN
        RAISE EXCEPTION 'FAIL 22: rate-limit incident status after refill is %', v_key;
    END IF;
    RAISE NOTICE 'PASS 22: refilling the bucket auto-resolves the rate-limit alert';

    -- -------------------------------------------------------------------------
    -- 23. LiveKit cleanup failure
    -- -------------------------------------------------------------------------
    UPDATE public.live_sessions SET cleanup_status = 'failed' WHERE id = v_session_id;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.livekit_cleanup_failed';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 23: cleanup failure produced % alerts, expected %', v_count, v_admins;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.livekit_cleanup_failed' AND related_booking_id = v_booking_id;
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 23: % cleanup alerts carry the booking link, expected %', v_count, v_admins;
    END IF;
    RAISE NOTICE 'PASS 23: cleanup failure alerts admins and links to the affected booking';

    UPDATE public.live_sessions SET cleanup_status = 'completed' WHERE id = v_session_id;
    SELECT status INTO v_key FROM public.admin_alert_incidents
    WHERE alert_key = 'livekit.cleanup:' || v_session_id::TEXT;
    IF v_key <> 'resolved' THEN
        RAISE EXCEPTION 'FAIL 24: cleanup incident status is %', v_key;
    END IF;
    RAISE NOTICE 'PASS 24: a completed cleanup resolves the alert';

    -- -------------------------------------------------------------------------
    -- 25. Daily horoscope readiness
    -- -------------------------------------------------------------------------
    -- Previous day left open on purpose, to prove stale content alerts close.
    INSERT INTO public.admin_alert_incidents (
        alert_key, type, category, severity, status, generation, title
    ) VALUES ('horoscope.incomplete:' || (v_today - 1)::TEXT,
              'admin.horoscope_incomplete', 'content', 'warning', 'open', 1,
              'Daily horoscope content incomplete')
    ON CONFLICT (alert_key) DO NOTHING;

    INSERT INTO public.daily_rashi_insights (insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at)
    SELECT v_today, g, 'Rashi-' || g, 'en', 'Guidance ' || g, 'published', v_t
    FROM generate_series(1, 3) AS g;

    v_json := public.check_horoscope_content_readiness(v_t);
    IF (v_json ->> 'complete')::BOOLEAN OR (v_json ->> 'published')::INT <> 3 THEN
        RAISE EXCEPTION 'FAIL 25: readiness returned %', v_json;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.horoscope_incomplete';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 25: incomplete content produced % alerts, expected %', v_count, v_admins;
    END IF;
    RAISE NOTICE 'PASS 25: incomplete English horoscope raises the content alert';

    v_json := public.check_horoscope_content_readiness(v_t + INTERVAL '15 minutes');
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.horoscope_incomplete';
    IF v_count <> v_admins THEN
        RAISE EXCEPTION 'FAIL 26: re-running readiness produced % alerts, expected no repeat', v_count;
    END IF;
    RAISE NOTICE 'PASS 26: re-running the readiness check does not duplicate the alert';

    INSERT INTO public.daily_rashi_insights (insight_date, rashi_id, rashi_name, language, general_outlook, status, published_at)
    SELECT v_today, g, 'Rashi-' || g, 'en', 'Guidance ' || g, 'published', v_t + INTERVAL '30 minutes'
    FROM generate_series(4, 12) AS g;

    v_json := public.check_horoscope_content_readiness(v_t + INTERVAL '1 hour');
    IF NOT (v_json ->> 'complete')::BOOLEAN THEN
        RAISE EXCEPTION 'FAIL 27: readiness after full publication returned %', v_json;
    END IF;
    SELECT status INTO v_key FROM public.admin_alert_incidents
    WHERE alert_key = 'horoscope.incomplete:' || v_today::TEXT;
    IF v_key <> 'resolved' THEN
        RAISE EXCEPTION 'FAIL 27: today''s incident status is %', v_key;
    END IF;
    SELECT status INTO v_key FROM public.admin_alert_incidents
    WHERE alert_key = 'horoscope.incomplete:' || (v_today - 1)::TEXT;
    IF v_key <> 'resolved' THEN
        RAISE EXCEPTION 'FAIL 27: stale incident status is %, expected resolved', v_key;
    END IF;
    RAISE NOTICE 'PASS 27: complete publication resolves today''s alert and closes stale ones';

    -- Hindi-only content must not count as ready for the English default.
    UPDATE public.daily_rashi_insights SET language = 'hi' WHERE insight_date = v_today;
    v_json := public.check_horoscope_content_readiness(v_t + INTERVAL '2 hours');
    IF (v_json ->> 'published')::INT <> 0 THEN
        RAISE EXCEPTION 'FAIL 28: Hindi-only content counted as % English rows', v_json;
    END IF;
    UPDATE public.daily_rashi_insights SET language = 'en' WHERE insight_date = v_today;
    PERFORM public.check_horoscope_content_readiness(v_t + INTERVAL '3 hours');
    RAISE NOTICE 'PASS 28: readiness counts only the app-default English set';

    -- -------------------------------------------------------------------------
    -- 29. Announcements: draft never notifies
    -- -------------------------------------------------------------------------
    INSERT INTO public.admin_announcements (id, title, body, audience, status, created_by)
    VALUES (v_ann_draft, 'P6 Draft', 'Draft body', 'all', 'draft', v_admin);

    SELECT count(*) INTO v_count FROM public.notifications WHERE type = 'admin.announcement';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 29: a draft announcement produced % notifications', v_count;
    END IF;
    RAISE NOTICE 'PASS 29: draft announcements notify nobody';

    -- -------------------------------------------------------------------------
    -- 30. Customers-only publication, then retry
    -- -------------------------------------------------------------------------
    INSERT INTO public.admin_announcements (id, title, body, audience, status, created_by)
    VALUES (v_ann_cust, 'P6 Customers', 'Customers body', 'customers', 'draft', v_admin);

    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    v_json := public.publish_admin_announcement(v_ann_cust);
    PERFORM set_config('request.jwt.claims', '', true);

    IF (v_json ->> 'status') <> 'published' THEN
        RAISE EXCEPTION 'FAIL 30: publish returned %', v_json;
    END IF;

    -- Audience size is a property of the database, not of this test: assert the
    -- audience invariant and the specific fixture recipients instead of a count.
    SELECT count(*) INTO v_expected FROM public.notifications
    WHERE type = 'admin.announcement'
      AND event_key LIKE 'admin.announcement:' || v_ann_cust::TEXT || ':%';
    IF v_expected < 2 THEN
        RAISE EXCEPTION 'FAIL 30: customers announcement produced % rows, expected at least the 2 fixtures', v_expected;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications n
    WHERE n.type = 'admin.announcement'
      AND n.event_key LIKE 'admin.announcement:' || v_ann_cust::TEXT || ':%'
      AND NOT EXISTS (
          SELECT 1 FROM public.user_roles r
          WHERE r.user_id = n.recipient_id AND r.role = 'customer'
      );
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 30: % recipients without the customer role received the customers announcement', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement'
      AND event_key LIKE 'admin.announcement:' || v_ann_cust::TEXT || ':%'
      AND recipient_id IN (v_customer, v_dual);
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 30: % of the 2 customer fixtures were reached', v_count;
    END IF;

    -- Administrators hold the baseline customer role (migration 002), so the
    -- fan-out must exclude admin/super_admin accounts explicitly.
    SELECT count(*) INTO v_count FROM public.notifications n
    WHERE n.type = 'admin.announcement'
      AND EXISTS (
          SELECT 1 FROM public.user_roles r
          WHERE r.user_id = n.recipient_id AND r.role IN ('admin', 'super_admin')
      );
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 30: % announcement rows were delivered to an administrator', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement'
      AND (category IS DISTINCT FROM 'announcement' OR severity IS DISTINCT FROM 'info');
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 31: % announcement rows are missing inbox metadata', v_count;
    END IF;
    RAISE NOTICE 'PASS 30: customers-only announcement reaches only accounts with the customer role';
    RAISE NOTICE 'PASS 31: announcement rows carry category=announcement and severity=info';

    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    v_json := public.publish_admin_announcement(v_ann_cust);
    PERFORM set_config('request.jwt.claims', '', true);

    IF NOT (v_json ->> 'already_published')::BOOLEAN THEN
        RAISE EXCEPTION 'FAIL 32: retry did not report already_published (%s)', v_json;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement'
      AND event_key LIKE 'admin.announcement:' || v_ann_cust::TEXT || ':%';
    IF v_count <> v_expected THEN
        RAISE EXCEPTION 'FAIL 32: retry changed the row count from % to %', v_expected, v_count;
    END IF;
    RAISE NOTICE 'PASS 32: retrying publication duplicates nothing';

    -- -------------------------------------------------------------------------
    -- 33. Pandits-only and all-audience publications
    -- -------------------------------------------------------------------------
    INSERT INTO public.admin_announcements (id, title, body, audience, status, created_by)
    VALUES (v_ann_pandit, 'P6 Pandits', 'Pandits body', 'pandits', 'draft', v_admin);

    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
    PERFORM public.publish_admin_announcement(v_ann_pandit);
    PERFORM set_config('request.jwt.claims', '', true);

    SELECT count(*) INTO v_count FROM public.notifications n
    WHERE n.type = 'admin.announcement'
      AND n.event_key LIKE 'admin.announcement:' || v_ann_pandit::TEXT || ':%'
      AND NOT EXISTS (
          SELECT 1 FROM public.user_roles r
          WHERE r.user_id = n.recipient_id AND r.role = 'pandit'
      );
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 33: % recipients without the pandit role received the Pandits announcement', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement'
      AND event_key LIKE 'admin.announcement:' || v_ann_pandit::TEXT || ':%'
      AND recipient_id IN (v_pandit_user, v_dual);
    IF v_count <> 2 THEN
        RAISE EXCEPTION 'FAIL 33: % of the 2 Pandit fixtures were reached', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement' AND event_key LIKE 'admin.announcement:' || v_ann_pandit::TEXT || ':%'
      AND recipient_id = v_customer;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 33: a customer received % Pandit announcements', v_count;
    END IF;
    RAISE NOTICE 'PASS 33: Pandits-only announcement reaches only accounts with the pandit role';

    INSERT INTO public.admin_announcements (id, title, body, audience, status, created_by)
    VALUES (v_ann_all, 'P6 All', 'All body', 'all', 'draft', v_admin);

    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM public.publish_admin_announcement(v_ann_all);
    PERFORM set_config('request.jwt.claims', '', true);

    SELECT count(*) INTO v_count FROM public.notifications n
    WHERE n.type = 'admin.announcement'
      AND n.event_key LIKE 'admin.announcement:' || v_ann_all::TEXT || ':%'
      AND NOT EXISTS (
          SELECT 1 FROM public.user_roles r
          WHERE r.user_id = n.recipient_id AND r.role IN ('customer', 'pandit')
      );
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 34: % accounts with neither user role received the broadcast', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement'
      AND event_key LIKE 'admin.announcement:' || v_ann_all::TEXT || ':%'
      AND recipient_id IN (v_customer, v_pandit_user, v_dual);
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 34: % of the 3 awarded fixtures were reached', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement'
      AND event_key LIKE 'admin.announcement:' || v_ann_all::TEXT || ':%'
      AND recipient_id IN (v_admin, v_super, v_admin_off);
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 34: % admin-only accounts received a customer/Pandit broadcast', v_count;
    END IF;
    RAISE NOTICE 'PASS 34: all-audience publication reaches customers + Pandits, never admin-only accounts';

    -- -------------------------------------------------------------------------
    -- 35. Bounded fan-out across multiple calls
    -- -------------------------------------------------------------------------
    INSERT INTO public.admin_announcements (
        id, title, body, audience, status, created_by, published_at
    ) VALUES (
        v_ann_batch, 'P6 Batched', 'Batched body', 'customers', 'published', v_admin, now()
    );

    v_count := public.process_admin_announcement_fanout(1);
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 35: first batch delivered % rows, expected 1', v_count;
    END IF;
    SELECT fanout_completed_at INTO v_key FROM public.admin_announcements WHERE id = v_ann_batch;
    IF v_key IS NOT NULL THEN
        RAISE EXCEPTION 'FAIL 35: fan-out finished after one row';
    END IF;

    v_count := public.process_admin_announcement_fanout(1);
    v_count := public.process_admin_announcement_fanout(1);
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement' AND title = 'P6 Batched';
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 35: three 1-row batches delivered % rows, expected 3', v_count;
    END IF;
    SELECT fanout_completed_at INTO v_key FROM public.admin_announcements WHERE id = v_ann_batch;
    IF v_key IS NOT NULL THEN
        RAISE EXCEPTION 'FAIL 35: fan-out completed before the audience was drained';
    END IF;

    -- A large batch finishes the remainder and marks completion exactly once.
    PERFORM public.process_admin_announcement_fanout(1000);
    SELECT fanout_completed_at INTO v_key FROM public.admin_announcements WHERE id = v_ann_batch;
    IF v_key IS NULL THEN
        RAISE EXCEPTION 'FAIL 35: fan-out did not complete after the final batch';
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement' AND title = 'P6 Batched';
    SELECT count(*) INTO v_expected FROM public.profiles p
    WHERE p.status = 'active'
      AND EXISTS (SELECT 1 FROM public.user_roles r
                  WHERE r.user_id = p.id AND r.role = 'customer')
      AND NOT EXISTS (SELECT 1 FROM public.user_roles a
                      WHERE a.user_id = p.id AND a.role IN ('admin', 'super_admin'));
    IF v_count <> v_expected THEN
        RAISE EXCEPTION 'FAIL 35: delivered % of % customer recipients', v_count, v_expected;
    END IF;
    RAISE NOTICE 'PASS 35: fan-out is keyset-batched, bounded per call and completes exactly once';

    -- -------------------------------------------------------------------------
    -- 36. Archive semantics
    -- -------------------------------------------------------------------------
    UPDATE public.admin_announcements
    SET status = 'archived', archived_at = now()
    WHERE id = v_ann_cust;

    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    BEGIN
        PERFORM public.publish_admin_announcement(v_ann_cust);
        PERFORM set_config('request.jwt.claims', '', true);
        RAISE EXCEPTION 'FAIL 36: publishing an archived announcement succeeded';
    EXCEPTION
        WHEN check_violation THEN
            PERFORM set_config('request.jwt.claims', '', true);
            RAISE NOTICE 'PASS 36: archived announcements cannot be re-published';
    END;

    -- -------------------------------------------------------------------------
    -- 37. Admin authorization and audit
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.admin_audit_logs
    WHERE action = 'announcement.published' AND entity_id = v_ann_cust::TEXT;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 37: expected 1 audit row for publication, found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 37: publication writes exactly one admin audit entry';

    INSERT INTO public.admin_announcements (id, title, body, audience, status, created_by)
    VALUES (gen_random_uuid(), 'P6 Forbidden', 'Body', 'all', 'draft', v_customer);

    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_customer, 'role', 'authenticated')::text, true);
    BEGIN
        PERFORM public.publish_admin_announcement(v_ann_draft);
        PERFORM set_config('request.jwt.claims', '', true);
        RAISE EXCEPTION 'FAIL 38: a customer published an announcement';
    EXCEPTION
        WHEN insufficient_privilege THEN
            PERFORM set_config('request.jwt.claims', '', true);
            RAISE NOTICE 'PASS 38: a non-admin cannot publish an announcement';
    END;

    -- -------------------------------------------------------------------------
    -- 39–44. RLS as a real customer session
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_customer, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE category IS NOT NULL AND category <> 'announcement'
      AND recipient_id <> v_customer;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 39: a customer can read % admin notification rows', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE recipient_id <> v_customer;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 39: a customer can read % notifications of other users', v_count;
    END IF;
    RAISE NOTICE 'PASS 39: customers cannot read admin alerts or other recipients'' rows';

    SELECT count(*) INTO v_count FROM public.admin_announcements;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 40: a customer can read % announcement records', v_count;
    END IF;
    RAISE NOTICE 'PASS 40: customers cannot read the announcement source table';

    BEGIN
        INSERT INTO public.notifications (recipient_id, type, body, event_key)
        VALUES (v_customer, 'admin.announcement', 'forged', 'forged-p6');
        RAISE EXCEPTION 'FAIL 41: a customer inserted a notification directly';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;
    RAISE NOTICE 'PASS 41: clients cannot insert notifications directly';

    SELECT count(*) INTO v_expected FROM public.notifications WHERE recipient_id = v_customer;
    IF v_expected < 3 THEN
        RAISE EXCEPTION 'FAIL 42: the customer fixture owns % rows, expected announcements + booking events', v_expected;
    END IF;

    UPDATE public.notifications SET read_at = now() WHERE recipient_id = v_customer;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> v_expected THEN
        RAISE EXCEPTION 'FAIL 42: customer marked % own rows read, expected %', v_count, v_expected;
    END IF;
    RAISE NOTICE 'PASS 42: a customer can mark only its own notifications read';

    EXECUTE 'RESET ROLE';

    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_pandit_user, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE category IS NOT NULL AND category <> 'announcement';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 43: a Pandit can read % admin notification rows', v_count;
    END IF;
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', '', true);
    RAISE NOTICE 'PASS 43: Pandits cannot read admin-only notifications';

    -- -------------------------------------------------------------------------
    -- 44–45. Admin inbox as a real admin session
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE category IS NOT NULL AND category <> 'announcement'
      AND recipient_id = v_admin AND read_at IS NULL;
    IF v_count = 0 THEN
        RAISE EXCEPTION 'FAIL 44: admin unread inbox is empty although one incident is open';
    END IF;

    -- The inbox query always filters recipient_id = the signed-in admin; the
    -- pre-existing admin SELECT policy (migration 012) is what makes an admin
    -- able to see the admin-owned rows it is not the recipient of, and that
    -- policy is intentionally preserved.
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE category IS NOT NULL AND category <> 'announcement'
      AND recipient_id = v_admin;
    IF v_count = 0 THEN
        RAISE EXCEPTION 'FAIL 44: own-admin inbox has no rows for the signed-in admin';
    END IF;
    RAISE NOTICE 'PASS 44: an admin inbox query is scoped by recipient_id to the signed-in admin';

    UPDATE public.notifications SET read_at = now()
    WHERE category IS NOT NULL AND category <> 'announcement'
      AND recipient_id = v_admin AND read_at IS NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN
        RAISE EXCEPTION 'FAIL 45: mark-all-read updated no rows';
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE category IS NOT NULL AND category <> 'announcement'
      AND recipient_id = v_admin AND read_at IS NULL;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 45: % admin rows remain unread', v_count;
    END IF;
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', '', true);
    RAISE NOTICE 'PASS 45: read state updates work for the admin inbox';

    -- -------------------------------------------------------------------------
    -- 46. Existing customer/Pandit notification behaviour untouched
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type LIKE 'admin.%' AND (
        action_path IS NOT NULL AND action_path NOT LIKE '/%'
    );
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 46: % admin rows has a non-absolute action path', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type NOT LIKE 'admin.%' AND (severity IS NOT NULL OR category IS NOT NULL);
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 46: % customer/Pandit rows gained admin metadata', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications';
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'FAIL 46: notifications policy count is %, expected 3 unchanged', v_count;
    END IF;
    RAISE NOTICE 'PASS 46: customer/Pandit notification rows and policies are unchanged';

    -- -------------------------------------------------------------------------
    -- 47. No backfill / no historical fan-out
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE type = 'admin.announcement' AND created_at < v_t;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 47: % announcement notifications predate this test', v_count;
    END IF;
    -- The inbox only holds live incidents: no row may reference a resolved one.
    SELECT count(*) INTO v_count
    FROM public.notifications n
    JOIN public.admin_alert_incidents i
      ON starts_with(n.event_key, 'admin.alert:' || i.alert_key || ':' || i.generation::TEXT || ':')
    WHERE i.status = 'resolved';
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 47: % inbox row(s) belong to resolved incidents', v_count;
    END IF;

    SELECT count(*) INTO v_count FROM public.notifications
    WHERE category IS NOT NULL AND category <> 'announcement';
    IF v_count = 0 THEN
        RAISE EXCEPTION 'FAIL 47: no open incident left an inbox row';
    END IF;
    RAISE NOTICE 'PASS 47: only live incidents have inbox rows (no backfill, no resolved history)';

    -- -------------------------------------------------------------------------
    -- 48–51. Draft/archive RPCs write their own audit and stay bounded
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

    v_id := public.save_admin_announcement(NULL, 'P6 RPC Draft', 'RPC body', 'customers');
    SELECT status INTO v_key FROM public.admin_announcements WHERE id = v_id;
    IF v_key <> 'draft' THEN
        RAISE EXCEPTION 'FAIL 48: saved announcement status is %', v_key;
    END IF;
    SELECT count(*) INTO v_count FROM public.admin_audit_logs
    WHERE action = 'announcement.created' AND entity_id = v_id::TEXT;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 48: expected 1 create audit row, found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 48: saving a draft records exactly one create audit entry';

    PERFORM public.save_admin_announcement(v_id, 'P6 RPC Draft v2', 'RPC body 2', 'pandits');
    SELECT title || '|' || audience INTO v_body FROM public.admin_announcements WHERE id = v_id;
    IF v_body <> 'P6 RPC Draft v2|pandits' THEN
        RAISE EXCEPTION 'FAIL 49: draft edit produced %', v_body;
    END IF;
    SELECT count(*) INTO v_count FROM public.admin_audit_logs
    WHERE action = 'announcement.updated' AND entity_id = v_id::TEXT;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 49: expected 1 update audit row, found %', v_count;
    END IF;
    RAISE NOTICE 'PASS 49: editing a draft is audited and limited to drafts';

    PERFORM public.publish_admin_announcement(v_id);
    BEGIN
        PERFORM public.save_admin_announcement(v_id, 'Too late', 'Body', 'all');
        RAISE EXCEPTION 'FAIL 50: a published announcement was edited';
    EXCEPTION
        WHEN check_violation THEN
            NULL;
    END;
    RAISE NOTICE 'PASS 50: published announcements are immutable';

    v_json := public.archive_admin_announcement(v_id);
    IF (v_json ->> 'already_archived')::BOOLEAN THEN
        RAISE EXCEPTION 'FAIL 51: first archive reported already_archived';
    END IF;
    v_json := public.archive_admin_announcement(v_id);
    IF NOT (v_json ->> 'already_archived')::BOOLEAN THEN
        RAISE EXCEPTION 'FAIL 51: second archive was not idempotent (%s)', v_json;
    END IF;
    SELECT count(*) INTO v_count FROM public.admin_audit_logs
    WHERE action = 'announcement.archived' AND entity_id = v_id::TEXT;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 51: expected 1 archive audit row, found %', v_count;
    END IF;
    PERFORM set_config('request.jwt.claims', '', true);
    RAISE NOTICE 'PASS 51: archiving is idempotent, audited once, and never deletes';

    -- -------------------------------------------------------------------------
    -- 52–53. Announcement writes cannot bypass the audited RPCs
    -- -------------------------------------------------------------------------
    IF has_table_privilege('authenticated', 'public.admin_announcements', 'INSERT')
       OR has_any_column_privilege('authenticated', 'public.admin_announcements', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.admin_announcements', 'DELETE') THEN
        RAISE EXCEPTION 'FAIL 52: authenticated still holds a direct write privilege';
    END IF;
    IF NOT has_table_privilege('authenticated', 'public.admin_announcements', 'SELECT') THEN
        RAISE EXCEPTION 'FAIL 52: authenticated lost the admin read privilege';
    END IF;
    SELECT count(*) INTO v_count FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admin_announcements';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAIL 52: admin_announcements has % policies, expected only SELECT', v_count;
    END IF;
    RAISE NOTICE 'PASS 52: authenticated can read announcements but holds no direct write privilege';

    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';

    BEGIN
        INSERT INTO public.admin_announcements (title, body, audience, status, created_by)
        VALUES ('Bypass attempt', 'Bypass body', 'all', 'published', v_admin);
        RAISE EXCEPTION 'FAIL 53: an admin inserted an announcement without the RPC';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    BEGIN
        UPDATE public.admin_announcements
        SET status = 'published', published_at = now()
        WHERE id = v_ann_draft;
        RAISE EXCEPTION 'FAIL 53: an admin published an announcement with a direct UPDATE';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', '', true);

    SELECT status INTO v_key FROM public.admin_announcements WHERE id = v_ann_draft;
    IF v_key <> 'draft' THEN
        RAISE EXCEPTION 'FAIL 53: direct update changed the draft status to %', v_key;
    END IF;
    SELECT count(*) INTO v_count FROM public.admin_audit_logs
    WHERE action = 'announcement.published' AND entity_id = v_ann_draft::TEXT;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 53: an unaudited publication left an audit trail';
    END IF;
    RAISE NOTICE 'PASS 53: direct admin writes are denied and the RPCs remain the only write path';

    -- -------------------------------------------------------------------------
    -- 54. Phase 6 columns stay invisible to customer/Pandit deliveries
    -- -------------------------------------------------------------------------
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE category IS NULL
      AND (severity IS NOT NULL OR action_path IS NOT NULL);
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 54: % customer/Pandit row(s) carry admin inbox columns', v_count;
    END IF;
    SELECT count(*) INTO v_count FROM public.notifications
    WHERE category = 'announcement' AND action_path IS NOT NULL;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAIL 54: announcement rows carry an action path';
    END IF;
    RAISE NOTICE 'PASS 54: customer/Pandit rows are untouched by the inbox columns';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL PHASE 6 POSTGRESQL CHECKS PASSED';
    RAISE NOTICE '=============================================================';
END;
$$;

ROLLBACK;
