-- =============================================================================
-- Migration: 088_astrology_lifecycle_notifications.sql
-- Description: Phase 5 — astrology subscription lifecycle notifications and the
--              aggregated Daily Vedic Horoscope availability notification.
--
-- Extends the existing in-app notification infrastructure (084/085/086/087).
-- Nothing here creates a second notification system:
--   * every row is written by public.create_in_app_notification()
--   * every row uses the existing notifications.event_key unique index
--   * channel is always in_app; no FCM/APNs/WhatsApp path is touched
--
-- Events implemented:
--   E2  astrology.subscription_activated   payment succeeded, term is active
--   E4  astrology.subscription_expired     active -> expired (housekeeping cron)
--   E6  astrology.subscription_cancelled   -> cancelled (admin / reconciliation)
--   D1  astrology.daily_ready              ONE per entitled customer per IST date,
--                                          and only once that customer's own
--                                          content language set is complete
--
-- Events deliberately NOT re-implemented:
--   astrology.subscription_expiring (Phase 3, migration 087) — left untouched.
--
-- Audit findings that drive the design:
--   * Astrology subscription status has exactly three authoritative write points
--     in the deployed schema:
--       1. public.confirm_booking_payment (latest body: migration 083) sets
--          status = 'active' after a captured subscription payment.
--       2. public.cron_astrology_subscription_housekeeping (016) sets
--          status = 'expired' for active rows whose ends_at has passed.
--       3. public.admin_cancel_astrology_subscription (latest body: 048) sets
--          status = 'cancelled'; the cancelled-capture reconciliation inside
--          confirm_booking_payment keeps an already-cancelled row cancelled.
--     A status-transition trigger therefore covers every real path — including
--     future ones — without duplicating or editing any of that payment,
--     housekeeping or refund logic.
--   * public.astrology_deliveries has no worker that ever transitions a row to
--     'sent' (only admin_retry_astrology_delivery moves failed -> queued). There
--     is no authoritative "delivered" event, so the optional content-delivery
--     nudge in the scope is intentionally NOT implemented. A queued row is not
--     a delivery and is never announced as one.
--
-- Safety rules:
--   * every notification operation is inside an exception guard that only emits
--     a WARNING, so a notification defect can never roll back a payment, a
--     cancellation, or the daily housekeeping UPDATE.
--   * no historical notification is read, updated or backfilled.
--   * D1 is gated by a deployment watermark and by an IST date window, so
--     already-published content never produces retroactive notifications.
--   * SECURITY DEFINER + SET search_path = '' + fully qualified names, EXECUTE
--     revoked from PUBLIC, anon and authenticated.
--
-- Status: UNRELEASED. Applied manually by the user in the Supabase SQL Editor.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Pre-execution verification (read-only)
-- -----------------------------------------------------------------------------
-- Every row must read true on a schema at migration 087. If any row reads false,
-- STOP: the schema is not the one this migration was validated against.
SELECT 'table public.astrology_subscriptions exists' AS check_name,
       to_regclass('public.astrology_subscriptions') IS NOT NULL AS ok
UNION ALL
SELECT 'table public.astrology_subscription_plans exists',
       to_regclass('public.astrology_subscription_plans') IS NOT NULL
UNION ALL
SELECT 'table public.daily_rashi_insights exists',
       to_regclass('public.daily_rashi_insights') IS NOT NULL
UNION ALL
SELECT 'table public.notifications exists',
       to_regclass('public.notifications') IS NOT NULL
UNION ALL
SELECT 'table public.platform_settings exists',
       to_regclass('public.platform_settings') IS NOT NULL
UNION ALL
SELECT 'function create_in_app_notification(UUID,TEXT,TEXT,TEXT,UUID,TEXT) exists',
       to_regprocedure('public.create_in_app_notification(uuid,text,text,text,uuid,text)') IS NOT NULL
UNION ALL
SELECT 'function dispatch_scheduled_notifications(TIMESTAMPTZ) exists (Phase 3 preserved)',
       to_regprocedure('public.dispatch_scheduled_notifications(timestamptz)') IS NOT NULL
UNION ALL
SELECT 'notifications.event_key column exists',
       EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'notifications'
             AND column_name = 'event_key'
       )
UNION ALL
SELECT 'unique index uq_notifications_event_key exists',
       EXISTS (
           SELECT 1 FROM pg_indexes
           WHERE schemaname = 'public' AND tablename = 'notifications'
             AND indexname = 'uq_notifications_event_key'
       )
UNION ALL
SELECT 'enum astrology_subscription_status has active/expired/cancelled',
       (
           SELECT count(*) = 3 FROM pg_enum e
           JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = 'astrology_subscription_status'
             AND e.enumlabel IN ('active', 'expired', 'cancelled')
       )
UNION ALL
SELECT 'enum astrology_content_status has published',
       EXISTS (
           SELECT 1 FROM pg_enum e
           JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = 'astrology_content_status' AND e.enumlabel = 'published'
       )
UNION ALL
SELECT 'RLS enabled on public.notifications',
       COALESCE((
           SELECT c.relrowsecurity FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relname = 'notifications'
       ), false)
UNION ALL
SELECT 'astrology lifecycle trigger not yet attached (expected true)',
       NOT EXISTS (
           SELECT 1 FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relname = 'astrology_subscriptions'
             AND t.tgname = 'trg_notify_astrology_subscription_event'
       );

-- -----------------------------------------------------------------------------
-- 1. E2 / E4 / E6 — subscription lifecycle producer
-- -----------------------------------------------------------------------------
-- One row-level trigger on the authoritative status column. It fires only when
-- the status actually changes, so:
--   * a failed/expired payment order never reaches it (no status change),
--   * a retried webhook returns early inside confirm_booking_payment and never
--     re-runs the UPDATE, and even if it did, the event_key is per subscription,
--   * running the expiry housekeeping cron repeatedly notifies nothing, because
--     only the active -> expired rows are touched,
--   * an unrelated status change (e.g. payment_pending -> payment_pending) is
--     filtered by the trigger's WHEN clause.
-- Body copy deliberately carries no amount, plan, payment id or reason.
CREATE OR REPLACE FUNCTION public.trg_notify_astrology_subscription_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_type  TEXT;
    v_title TEXT;
    v_body  TEXT;
BEGIN
    -- The guard opens before any notification-only work, so no notification
    -- defect can abort subscription activation, cancellation or housekeeping.
    BEGIN
        IF NEW.customer_id IS NULL THEN
            RETURN NEW;
        END IF;

        IF NEW.status = 'active'::public.astrology_subscription_status
           AND OLD.status IS DISTINCT FROM 'active'::public.astrology_subscription_status THEN
            v_type  := 'astrology.subscription_activated';
            v_title := 'Astrology Subscription Active';
            v_body  := 'Your astrology subscription is now active.';
        ELSIF NEW.status = 'expired'::public.astrology_subscription_status
              AND OLD.status IS DISTINCT FROM 'expired'::public.astrology_subscription_status THEN
            v_type  := 'astrology.subscription_expired';
            v_title := 'Astrology Subscription Expired';
            v_body  := 'Your astrology subscription has expired.';
        ELSIF NEW.status = 'cancelled'::public.astrology_subscription_status
              AND OLD.status IS DISTINCT FROM 'cancelled'::public.astrology_subscription_status THEN
            v_type  := 'astrology.subscription_cancelled';
            v_title := 'Astrology Subscription Cancelled';
            v_body  := 'Your astrology subscription has been cancelled.';
        ELSE
            -- Unrelated status change: notify nobody.
            RETURN NEW;
        END IF;

        PERFORM public.create_in_app_notification(
            NEW.customer_id,
            v_type,
            v_title,
            v_body,
            NULL,  -- related_booking_id references bookings, not subscriptions
            v_type || ':' || NEW.id::text || ':' || NEW.customer_id::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for astrology subscription %: %',
            NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.trg_notify_astrology_subscription_event() IS
'Phase 5 producer: emits exactly one in-app notification per subscription for the activated, expired and cancelled status transitions.';

REVOKE ALL ON FUNCTION public.trg_notify_astrology_subscription_event()
    FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_astrology_subscription_event ON public.astrology_subscriptions;
CREATE TRIGGER trg_notify_astrology_subscription_event
    AFTER UPDATE OF status ON public.astrology_subscriptions
    FOR EACH ROW
    WHEN (NEW.status IS DISTINCT FROM OLD.status)
    EXECUTE FUNCTION public.trg_notify_astrology_subscription_event();

-- -----------------------------------------------------------------------------
-- 2. D1 — aggregated Daily Vedic Horoscope availability notification
-- -----------------------------------------------------------------------------
-- One notification per entitled customer per IST calendar date — never one per
-- Rashi. The job is a scheduled aggregation rather than a per-publication
-- trigger precisely because a normal day is 12 (or 12 x languages) separate
-- admin_save_daily_rashi_insight calls.
--
-- "Complete" is defined from the admin publishing workflow
-- (publishDailyRashiInsightsSet / validateDailySetReadiness in the admin app):
-- a (insight_date, language) set is complete when all 12 rashi_ids are
-- published with a non-empty general_outlook. A complete set is necessary but
-- not sufficient: each customer is notified only when the set for THEIR own
-- content language is complete, because the app renders horoscope text in the
-- active app language. Publishing the same date in a second language later
-- still adds nothing, because the event key is date + customer.
--
-- Language source (inspected, not invented): the mobile app keeps the active
-- language in React state only — LanguageProvider useState(initialLanguage),
-- mounted with initialLanguage="en" in src/app/AppProviders.tsx and defaultLocale
-- "en-IN" in src/app/config.ts — and public.profiles has no language column
-- (045 added only preferred_rashi_id; no table in public stores a customer
-- language or locale). There is therefore no persisted per-account preference,
-- so every account resolves to the application default English through
-- public.customer_horoscope_language(), the single seam where a future persisted
-- preference plugs in. No new preference column or setting is introduced here.
--
-- Parameters exist only so the tests (and a manual backfill decision) can drive
-- the clock and the date. Cron calls the function with no arguments.

-- -----------------------------------------------------------------------------
-- 2a. Content-language resolution (no new preference column, no new setting)
-- -----------------------------------------------------------------------------
-- The app ships exactly two languages (src/shared/i18n/strings.ts:
-- Language = 'hi' | 'en') and starts in English (src/app/AppProviders.tsx:
-- initialLanguage="en"; src/app/config.ts: defaultLocale "en-IN"). Anything
-- else — NULL, an empty string, an unsupported value — falls back to English,
-- exactly as the application itself does.
CREATE OR REPLACE FUNCTION public.normalize_horoscope_language(p_language TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT CASE
        WHEN lower(btrim(COALESCE(p_language, ''))) IN ('en', 'hi')
            THEN lower(btrim(p_language))
        ELSE 'en'
    END;
$$;

COMMENT ON FUNCTION public.normalize_horoscope_language(TEXT) IS
'Normalises a horoscope content language to one the app supports (en, hi); missing or unsupported values fall back to the application default English.';

-- Single resolution seam for a customer's content language. The mobile app has
-- no persisted per-account language today (see the file header above), so this
-- returns the application default for every account. When the app starts
-- persisting a preference, only this body changes, e.g.:
--   SELECT public.normalize_horoscope_language(p.preferred_language)
--   FROM public.profiles p WHERE p.id = p_customer_id;
-- The parameter exists so that call site and signature are already correct.
CREATE OR REPLACE FUNCTION public.customer_horoscope_language(p_customer_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT public.normalize_horoscope_language(NULL);
$$;

COMMENT ON FUNCTION public.customer_horoscope_language(UUID) IS
'Resolves the content language a customer reads Daily Horoscope in. Returns the application default (en) because the mobile app persists no per-account language; this is the single seam for a future persisted preference.';

REVOKE ALL ON FUNCTION public.normalize_horoscope_language(TEXT)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.customer_horoscope_language(UUID)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.normalize_horoscope_language(TEXT)
    TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.customer_horoscope_language(UUID)
    TO service_role, postgres;
CREATE OR REPLACE FUNCTION public.dispatch_daily_horoscope_notifications(
    p_insight_date DATE DEFAULT NULL,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_now          TIMESTAMPTZ := COALESCE(p_now, now());
    v_today_ist    DATE := (COALESCE(p_now, now()) AT TIME ZONE 'Asia/Kolkata')::DATE;
    v_date         DATE := COALESCE(p_insight_date, (COALESCE(p_now, now()) AT TIME ZONE 'Asia/Kolkata')::DATE);
    v_activated_at TIMESTAMPTZ;
    v_activated_on DATE;
    v_completed_langs  JSONB := '{}'::JSONB;
    v_language         TEXT;
    v_completed_at     TIMESTAMPTZ;
    v_r                RECORD;
    v_new_id           UUID;
    v_notified         INT := 0;
    v_duplicates       INT := 0;
    v_skipped_language INT := 0;
    v_errors           INT := 0;
BEGIN
    -- Deployment watermark. If it is somehow absent the safest behaviour is
    -- "activate now": nothing published before this instant is announced.
    BEGIN
        SELECT (value_json ->> 'activated_at')::TIMESTAMPTZ INTO v_activated_at
        FROM public.platform_settings
        WHERE key = 'notification_daily_horoscope';
    EXCEPTION WHEN OTHERS THEN
        v_activated_at := NULL;
    END;
    v_activated_at := COALESCE(v_activated_at, v_now);
    v_activated_on := (v_activated_at AT TIME ZONE 'Asia/Kolkata')::DATE;

    -- No future dates, and no historical dates. The lower bound is what stops a
    -- late edit of an old day (which refreshes published_at) from producing a
    -- notification for content that already existed before Phase 5.
    IF v_date > v_today_ist OR v_date < v_activated_on THEN
        RETURN jsonb_build_object(
            'insight_date', v_date,
            'status', 'outside_activation_window',
            'notified', 0,
            'duplicates', 0,
            'errors', 0
        );
    END IF;

    -- Which language sets are complete for this date, and when did each become
    -- complete? MAX(published_at) is the moment the last missing Rashi of that
    -- language set was published. Keys are normalised (trimmed, lower-cased) so
    -- 'EN' and 'en' can never split one set in two.
    SELECT COALESCE(jsonb_object_agg(t.language, to_jsonb(t.completed_at)), '{}'::JSONB)
    INTO v_completed_langs
    FROM (
        SELECT lower(btrim(d.language)) AS language, MAX(d.published_at) AS completed_at
        FROM public.daily_rashi_insights d
        WHERE d.insight_date = v_date
          AND d.status = 'published'::public.astrology_content_status
          AND btrim(COALESCE(d.general_outlook, '')) <> ''
        GROUP BY lower(btrim(d.language))
        HAVING count(DISTINCT d.rashi_id) = 12
    ) t;

    -- Nothing is complete in any language: notify nobody. A later run of the job
    -- picks the day up once a set genuinely completes, so delayed publication is
    -- never lost.
    IF v_completed_langs = '{}'::JSONB THEN
        RETURN jsonb_build_object(
            'insight_date', v_date,
            'status', 'incomplete',
            'notified', 0,
            'duplicates', 0,
            'skipped_language', 0,
            'errors', 0
        );
    END IF;

    -- Entitlement is exactly the authoritative predicate used by
    -- public.get_daily_rashi_insight() (latest body: migration 055):
    --   active status, started, not ended, plan allows daily in-app insights.
    -- p.is_active is deliberately NOT required: AST-Q02 Option A keeps existing
    -- subscribers entitled after a plan is deactivated for new sales.
    FOR v_r IN
        SELECT DISTINCT s.customer_id
        FROM public.astrology_subscriptions s
        JOIN public.astrology_subscription_plans p ON p.id = s.plan_id
        WHERE s.status = 'active'::public.astrology_subscription_status
          AND s.starts_at <= v_now
          AND s.ends_at > v_now
          AND p.daily_in_app_enabled = true
    LOOP
        BEGIN
            -- Notify only when the set for THIS customer's content language is
            -- complete. A Hindi-only day must never reach an English-default
            -- customer (and vice versa). Customers skipped here are picked up by
            -- a later run of the job once their own language set completes.
            v_language     := public.customer_horoscope_language(v_r.customer_id);
            v_completed_at := NULLIF(v_completed_langs ->> v_language, '')::TIMESTAMPTZ;

            IF v_completed_at IS NULL OR v_completed_at < v_activated_at THEN
                -- Missing language set, or this language completed before the
                -- deployment watermark: never announce either case.
                v_skipped_language := v_skipped_language + 1;
                CONTINUE;
            END IF;

            v_new_id := public.create_in_app_notification(
                v_r.customer_id,
                'astrology.daily_ready',
                'Daily Horoscope Ready',
                'Your daily Vedic horoscope is now available. Open Daily Horoscope to read it.',
                NULL,
                'astrology.daily_ready:' || v_date::text || ':' || v_r.customer_id::text
            );

            IF v_new_id IS NULL THEN
                v_duplicates := v_duplicates + 1;
            ELSE
                v_notified := v_notified + 1;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            -- One customer's failure must not stop the rest of the fan-out.
            v_errors := v_errors + 1;
            RAISE WARNING 'daily horoscope notification skipped for % / %: %',
                v_date, v_r.customer_id, SQLERRM;
        END;
    END LOOP;

    RETURN jsonb_build_object(
        'insight_date', v_date,
        'status', 'complete',
        'languages_complete', (
            SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(v_completed_langs) AS k
        ),
        'notified', v_notified,
        'duplicates', v_duplicates,
        'skipped_language', v_skipped_language,
        'errors', v_errors
    );
END;
$$;

COMMENT ON FUNCTION public.dispatch_daily_horoscope_notifications(DATE, TIMESTAMPTZ) IS
'Aggregated Daily Vedic Horoscope notification fan-out: one in-app notification per entitled customer per IST date, only after the full 12-Rashi set in that customer''s content language is published and only for dates at/after Phase 5 activation.';

REVOKE ALL ON FUNCTION public.dispatch_daily_horoscope_notifications(DATE, TIMESTAMPTZ)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_daily_horoscope_notifications(DATE, TIMESTAMPTZ)
    TO service_role, postgres;

-- -----------------------------------------------------------------------------
-- 3. Activation watermark
-- -----------------------------------------------------------------------------
-- ON CONFLICT DO NOTHING: re-running the migration must never move the
-- watermark, because moving it forward would permanently drop an unpublished
-- day and moving it backward would enable a historical backfill.
INSERT INTO public.platform_settings (key, value_json, updated_at)
VALUES (
    'notification_daily_horoscope',
    jsonb_build_object('activated_at', now(), 'migration', '088'),
    now()
)
ON CONFLICT (key) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 4. pg_cron registration (idempotent)
-- -----------------------------------------------------------------------------
-- Every 15 minutes: publishing happens at an arbitrary admin-chosen time, so a
-- single daily run could miss a late publication entirely. The job is cheap —
-- one indexed EXISTS-style aggregate on a single date — and the event key makes
-- repeat runs no-ops.
--
-- Existing jobs are untouched:
--   daily_astrology_subscription_housekeeping ('5 0 * * *')
--   daily_astrology_delivery_dispatch         ('30 0 * * *')
--   notification-reminder-dispatch            ('*/5 * * * *', Phase 3)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        BEGIN
            PERFORM cron.unschedule('daily-horoscope-notification-dispatch');
        EXCEPTION WHEN OTHERS THEN
            NULL;  -- no previous schedule, or not the schedule owner
        END;

        PERFORM cron.schedule(
            'daily-horoscope-notification-dispatch',
            '*/15 * * * *',
            'SELECT public.dispatch_daily_horoscope_notifications();'
        );
        RAISE NOTICE 'OK   cron job daily-horoscope-notification-dispatch scheduled every 15 minutes';
    ELSE
        RAISE NOTICE 'INFO pg_cron not installed: register daily-horoscope-notification-dispatch manually';
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron registration skipped: %', SQLERRM;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Post-execution verification (read-only, cannot fail the migration)
-- -----------------------------------------------------------------------------
DO $verify$
DECLARE
    v_n    INTEGER;
    v_ok   BOOLEAN;
    v_ts   TIMESTAMPTZ;
    v_msg  TEXT;
    v_fns  TEXT[] := ARRAY[
        'trg_notify_astrology_subscription_event',
        'dispatch_daily_horoscope_notifications'
    ];
    v_fn   TEXT;
BEGIN
    SELECT count(*) INTO v_n
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'astrology_subscriptions'
      AND t.tgname = 'trg_notify_astrology_subscription_event'
      AND NOT t.tgisinternal;
    IF v_n = 1 THEN RAISE NOTICE 'OK   astrology subscription lifecycle trigger attached';
    ELSE RAISE WARNING 'FAIL lifecycle trigger count is %, expected 1', v_n; END IF;

    FOREACH v_fn IN ARRAY v_fns LOOP
        SELECT count(*) INTO v_n
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = v_fn
          AND p.prosecdef
          AND 'search_path=""' = ANY (COALESCE(p.proconfig, ARRAY[]::TEXT[]));
        v_msg := format('function public.%s is SECURITY DEFINER with search_path=''''', v_fn);
        IF v_n = 1 THEN RAISE NOTICE 'OK   %', v_msg;
        ELSE RAISE WARNING 'FAIL % (matches=%)', v_msg, v_n; END IF;

        SELECT count(*) INTO v_n
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = v_fn
          AND (has_function_privilege('anon', p.oid, 'EXECUTE')
               OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
        v_msg := format('public.%s is not executable by anon/authenticated', v_fn);
        IF v_n = 0 THEN RAISE NOTICE 'OK   %', v_msg;
        ELSE RAISE WARNING 'FAIL % (granted=%)', v_msg, v_n; END IF;
    END LOOP;

    -- Language resolution: present, pinned search_path, not client-executable.
    FOREACH v_fn IN ARRAY ARRAY[
        'normalize_horoscope_language',
        'customer_horoscope_language'
    ] LOOP
        SELECT count(*) INTO v_n
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = v_fn
          AND 'search_path=""' = ANY (COALESCE(p.proconfig, ARRAY[]::TEXT[]));
        v_msg := format('public.%s resolves with an empty search_path', v_fn);
        IF v_n = 1 THEN RAISE NOTICE 'OK   %', v_msg;
        ELSE RAISE WARNING 'FAIL % (matches=%)', v_msg, v_n; END IF;

        SELECT count(*) INTO v_n
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = v_fn
          AND (has_function_privilege('anon', p.oid, 'EXECUTE')
               OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
        v_msg := format('public.%s is not executable by anon/authenticated', v_fn);
        IF v_n = 0 THEN RAISE NOTICE 'OK   %', v_msg;
        ELSE RAISE WARNING 'FAIL % (granted=%)', v_msg, v_n; END IF;
    END LOOP;

    -- Fallback matrix: missing and unsupported preferences must resolve to the
    -- application default English, and 'hi' must survive normalisation.
    IF public.normalize_horoscope_language(NULL) = 'en'
       AND public.normalize_horoscope_language('') = 'en'
       AND public.normalize_horoscope_language('   ') = 'en'
       AND public.normalize_horoscope_language('fr') = 'en'
       AND public.normalize_horoscope_language('en') = 'en'
       AND public.normalize_horoscope_language(' HI ') = 'hi'
    THEN
        RAISE NOTICE 'OK   content-language normalisation falls back to English';
    ELSE
        RAISE WARNING 'FAIL content-language normalisation is incorrect';
    END IF;

    SELECT (value_json ->> 'activated_at')::TIMESTAMPTZ INTO v_ts
    FROM public.platform_settings WHERE key = 'notification_daily_horoscope';
    IF v_ts IS NOT NULL THEN
        RAISE NOTICE 'OK   daily horoscope activation watermark set to %', v_ts;
    ELSE
        RAISE WARNING 'FAIL daily horoscope activation watermark is missing';
    END IF;

    -- Phase 3 must be untouched.
    SELECT count(*) INTO v_n
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'dispatch_scheduled_notifications';
    IF v_n = 1 THEN RAISE NOTICE 'OK   Phase 3 dispatcher preserved';
    ELSE RAISE WARNING 'FAIL Phase 3 dispatcher count is %, expected 1', v_n; END IF;

    -- Notification RLS is untouched: still enabled, still 3 policies, no INSERT
    -- policy (producers are SECURITY DEFINER and bypass RLS by design).
    SELECT COALESCE(c.relrowsecurity, false) INTO v_ok
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'notifications';
    IF COALESCE(v_ok, false) THEN RAISE NOTICE 'OK   RLS still enabled on public.notifications';
    ELSE RAISE WARNING 'FAIL RLS is disabled on public.notifications'; END IF;

    SELECT count(*) INTO v_n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications';
    IF v_n = 3 THEN RAISE NOTICE 'OK   notifications still has 3 RLS policies';
    ELSE RAISE WARNING 'FAIL notifications policy count is %, expected 3', v_n; END IF;

    SELECT count(*) INTO v_n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications' AND cmd = 'INSERT';
    IF v_n = 0 THEN RAISE NOTICE 'OK   notifications still has no INSERT policy';
    ELSE RAISE WARNING 'FAIL notifications now has % INSERT policy(ies)', v_n; END IF;

    BEGIN
        SELECT count(*) INTO v_n FROM cron.job
        WHERE jobname = 'daily-horoscope-notification-dispatch';
        IF v_n = 1 THEN RAISE NOTICE 'OK   exactly one daily-horoscope-notification-dispatch cron job';
        ELSE RAISE NOTICE 'INFO cron job count for daily-horoscope-notification-dispatch: %', v_n; END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'INFO pg_cron not queryable: %', SQLERRM;
    END;

    SELECT count(*) INTO v_n FROM public.notifications;
    RAISE NOTICE 'INFO notification row count after migration: % (unchanged by 088)', v_n;
END;
$verify$;

-- -----------------------------------------------------------------------------
-- 6. Recovery plan
-- -----------------------------------------------------------------------------
-- Additive and re-runnable: CREATE OR REPLACE FUNCTION, DROP TRIGGER IF EXISTS +
-- CREATE TRIGGER, INSERT ... ON CONFLICT DO NOTHING, unschedule-then-schedule.
-- The SQL Editor runs the file in one transaction, so a mid-script error leaves
-- the schema exactly at migration 087. If the editor reports an aborted
-- transaction, open a NEW query tab and re-run the corrected file.
--
-- To stop only the daily horoscope job (no data touched):
--   SELECT cron.unschedule('daily-horoscope-notification-dispatch');
--
-- To stop the lifecycle trigger (no data touched, notifications already written
-- stay readable):
--   DROP TRIGGER IF EXISTS trg_notify_astrology_subscription_event
--       ON public.astrology_subscriptions;
-- Re-running this migration re-creates it.
--
-- Full removal of Phase 5:
--   DROP TRIGGER IF EXISTS trg_notify_astrology_subscription_event
--       ON public.astrology_subscriptions;
--   DROP FUNCTION IF EXISTS public.trg_notify_astrology_subscription_event();
--   DROP FUNCTION IF EXISTS public.dispatch_daily_horoscope_notifications(DATE, TIMESTAMPTZ);
--   DROP FUNCTION IF EXISTS public.customer_horoscope_language(UUID);
--   DROP FUNCTION IF EXISTS public.normalize_horoscope_language(TEXT);
--   DELETE FROM public.platform_settings WHERE key = 'notification_daily_horoscope';
-- Existing notification rows are never deleted by any step above. Deleting the
-- watermark makes a later re-install treat its own deployment as the new
-- activation point, so no old horoscope date is ever announced retroactively.
--
-- Phase 3 (087) is not affected by any step in this file.
-- -----------------------------------------------------------------------------
