-- =============================================================================
-- Migration: 087_scheduled_notification_reminders.sql
-- Description: Coverage Phase 3 — scheduled in-app reminders and notification
--              preferences.
--
-- What this migration adds:
--   1. public.user_notification_preferences — per-profile reminder switches,
--      RLS-scoped to the owning user, defaulting to ENABLED when no row exists.
--   2. public.notification_preference_enabled() — read helper used by the
--      dispatcher (never by clients).
--   3. public.reminder_local_text() — display-only timestamp formatter.
--   4. public.dispatch_scheduled_notifications() — the single dispatcher that
--      creates booking, LiveKit-session and subscription-expiry reminders.
--   5. A safe, idempotent pg_cron registration (every 5 minutes).
--   6. An activation watermark in public.platform_settings so reminders that
--      were already due before deployment are never backfilled.
--
-- Deliberate constraints:
--   * No table, column, policy, grant, index or producer from 001–086 is
--     modified. 084/085/086 keep writing exactly as before.
--   * Reminders are written through the existing 084 writer only. No second
--     notification-writing function exists.
--   * No pgmq consumer, no Edge Function call, no FCM/APNs.
--   * No business (booking/payment/refund/LiveKit/subscription) logic changes.
--   * Time comparisons are pure TIMESTAMPTZ arithmetic against now(); only the
--     displayed text is rendered in Asia/Kolkata and never compared.
--   * IN-APP ONLY: a reminder appears in the in-app notification centre the next
--     time the app opens. Nothing is delivered to the Android/iOS notification
--     panel while the app is closed.
--
-- Status: UNRELEASED. Apply manually through the Supabase SQL Editor after 086.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Pre-execution verification (read-only)
-- -----------------------------------------------------------------------------
SELECT 'table public.notifications exists' AS check_name,
       to_regclass('public.notifications') IS NOT NULL AS ok
UNION ALL
SELECT 'notifications.event_key exists (084 applied)',
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'notifications'
                 AND column_name = 'event_key')
UNION ALL
SELECT 'writer public.create_in_app_notification exists (084 applied)',
       to_regprocedure('public.create_in_app_notification(uuid,text,text,text,uuid,text)') IS NOT NULL
UNION ALL
SELECT '085 trigger trg_notify_payment_order_event exists',
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_notify_payment_order_event' AND NOT tgisinternal)
UNION ALL
SELECT '086 trigger trg_notify_pandit_application_reviewed exists',
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_notify_pandit_application_reviewed' AND NOT tgisinternal)
UNION ALL
SELECT 'table public.bookings exists',
       to_regclass('public.bookings') IS NOT NULL
UNION ALL
SELECT 'table public.live_sessions exists',
       to_regclass('public.live_sessions') IS NOT NULL
UNION ALL
SELECT 'table public.astrology_subscriptions exists',
       to_regclass('public.astrology_subscriptions') IS NOT NULL
UNION ALL
SELECT 'table public.platform_settings exists',
       to_regclass('public.platform_settings') IS NOT NULL
UNION ALL
SELECT 'table public.user_notification_preferences does not exist yet (expected true)',
       to_regclass('public.user_notification_preferences') IS NULL
UNION ALL
SELECT 'enum live_session_status has scheduled',
       EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
               WHERE t.typname = 'live_session_status' AND e.enumlabel = 'scheduled')
UNION ALL
SELECT 'enum astrology_subscription_status has active',
       EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
               WHERE t.typname = 'astrology_subscription_status' AND e.enumlabel = 'active')
UNION ALL
SELECT 'enum booking_status has rescheduled',
       EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
               WHERE t.typname = 'booking_status' AND e.enumlabel = 'rescheduled')
UNION ALL
SELECT 'enum service_mode has remote',
       EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
               WHERE t.typname = 'service_mode' AND e.enumlabel = 'remote')
UNION ALL
SELECT 'RLS enabled on public.notifications',
       COALESCE((SELECT c.relrowsecurity FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'public' AND c.relname = 'notifications'), false)
UNION ALL
SELECT 'pg_cron extension installed (registration skipped if false)',
       EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron');

-- -----------------------------------------------------------------------------
-- 1. Notification preferences
-- -----------------------------------------------------------------------------
-- One row per profile, shared by customer and Pandit mode (both are the same
-- profiles.id). No row means "enabled" — the dispatcher treats absence as TRUE,
-- so a brand-new user or a user who never opened the screen still gets
-- reminders until they explicitly opt out.
--
-- Deliberately NOT covered: transactional notifications (payments, refunds,
-- cancellations, application decisions, assignment, payouts). Those are
-- account-critical and can never be switched off.
CREATE TABLE IF NOT EXISTS public.user_notification_preferences (
    user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
    booking_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    live_session_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    astrology_expiry_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.user_notification_preferences IS
'Per-profile reminder preferences. Absence of a row means every reminder is enabled.';

DROP TRIGGER IF EXISTS trg_user_notification_preferences_updated_at ON public.user_notification_preferences;
CREATE TRIGGER trg_user_notification_preferences_updated_at
    BEFORE UPDATE ON public.user_notification_preferences
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.user_notification_preferences ENABLE ROW LEVEL SECURITY;

-- Read and write only the caller's own row. The policies use auth.uid(), never
-- a client-supplied id, so a user cannot read or write another user's row.
DROP POLICY IF EXISTS "user_notification_preferences_select_own" ON public.user_notification_preferences;
CREATE POLICY "user_notification_preferences_select_own"
    ON public.user_notification_preferences FOR SELECT
    TO authenticated
    USING (user_id = auth.uid());

DROP POLICY IF EXISTS "user_notification_preferences_insert_own" ON public.user_notification_preferences;
CREATE POLICY "user_notification_preferences_insert_own"
    ON public.user_notification_preferences FOR INSERT
    TO authenticated
    WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "user_notification_preferences_update_own" ON public.user_notification_preferences;
CREATE POLICY "user_notification_preferences_update_own"
    ON public.user_notification_preferences FOR UPDATE
    TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE ON TABLE public.user_notification_preferences TO authenticated;
REVOKE ALL ON TABLE public.user_notification_preferences FROM PUBLIC, anon;
-- No DELETE grant and no DELETE policy: a preference row is never destroyed,
-- users switch individual categories off instead.

-- -----------------------------------------------------------------------------
-- 2. Preference read helper
-- -----------------------------------------------------------------------------
-- SECURITY DEFINER so the dispatcher can read preferences for recipients other
-- than itself. Never granted to clients: a client reads its own row through RLS.
CREATE OR REPLACE FUNCTION public.notification_preference_enabled(
    p_user_id UUID,
    p_kind TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT CASE
        WHEN p_user_id IS NULL THEN false
        ELSE COALESCE(
            (
                SELECT CASE p_kind
                    WHEN 'booking_reminders' THEN p.booking_reminders_enabled
                    WHEN 'live_session_reminders' THEN p.live_session_reminders_enabled
                    WHEN 'astrology_expiry_reminders' THEN p.astrology_expiry_reminders_enabled
                    ELSE true
                END
                FROM public.user_notification_preferences p
                WHERE p.user_id = p_user_id
            ),
            true   -- no row => reminders enabled by default
        )
    END;
$$;

COMMENT ON FUNCTION public.notification_preference_enabled(UUID, TEXT) IS
'True when the user has not opted out of the given reminder category. Missing row means enabled.';

REVOKE ALL ON FUNCTION public.notification_preference_enabled(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Display-only timestamp formatter
-- -----------------------------------------------------------------------------
-- Reminder copy carries a human-readable time. This renders it in IST for
-- display only; every eligibility comparison uses TIMESTAMPTZ directly, so no
-- timezone is ever baked into scheduling logic.
CREATE OR REPLACE FUNCTION public.reminder_local_text(
    p_ts TIMESTAMPTZ,
    p_format TEXT DEFAULT 'DD Mon YYYY, HH12:MI AM'
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT CASE
        WHEN p_ts IS NULL THEN NULL
        ELSE to_char(p_ts AT TIME ZONE 'Asia/Kolkata', p_format)
    END;
$$;

REVOKE ALL ON FUNCTION public.reminder_local_text(TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. The dispatcher
-- -----------------------------------------------------------------------------
-- One function, called every five minutes by pg_cron. It reads the activation
-- watermark once, then walks three independent sources:
--
--   A. booking reminders  — confirmed/rescheduled bookings only
--   B. LiveKit reminders  — genuinely scheduled sessions of live bookings
--   C. subscription expiry — active subscriptions only
--
-- Reliability rules implemented here:
--   * every due check is `due_at >= activated_at` — reminders that were already
--     due before this migration was deployed are never produced retroactively;
--   * late catch-up is allowed while the event is still in the future:
--       - 24 h reminder: only while more than 1 h remain
--       - 1 h / 30 min reminder: only while the start is still in the future
--   * each recipient and window has its own event key containing the schedule
--     instant, so a reschedule produces exactly one reminder per new schedule
--     and a repeated cron run inserts nothing;
--   * every single insert is wrapped in its own exception block — one failure
--     cannot abort unrelated reminders, and it is logged as a WARNING with the
--     entity id;
--   * p_now exists purely so the tests can simulate the clock. Cron calls it
--     with no arguments.
CREATE OR REPLACE FUNCTION public.dispatch_scheduled_notifications(
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_now          TIMESTAMPTZ := COALESCE(p_now, now());
    v_activated_at TIMESTAMPTZ;
    v_counts       JSONB := jsonb_build_object(
        'booking_24h', 0, 'booking_1h', 0, 'booking_30m', 0,
        'live_30m', 0, 'subscription_3d', 0, 'errors', 0);
    v_r            RECORD;
    v_rcpt         RECORD;
    v_time         TEXT;
    v_title        TEXT;
    v_body         TEXT;
    v_type         TEXT;
    v_kind         TEXT;
    v_window       TEXT;
    v_key          TEXT;
    v_new_id       UUID;
BEGIN
    -- Activation watermark, written by this migration. If it is somehow absent
    -- (fresh clone, manual wipe) the safest behaviour is "activate now": nothing
    -- that was already due is allowed through.
    BEGIN
        SELECT (value_json ->> 'activated_at')::timestamptz INTO v_activated_at
        FROM public.platform_settings
        WHERE key = 'notification_reminders';
    EXCEPTION WHEN OTHERS THEN
        v_activated_at := NULL;
    END;
    v_activated_at := COALESCE(v_activated_at, v_now);

    -- =========================================================================
    -- A. Booking reminders (customer + assigned Pandit)
    -- =========================================================================
    FOR v_r IN
        SELECT b.id,
               b.customer_id,
               b.service_mode,
               b.scheduled_start_at,
               pp.user_id AS pandit_user
        FROM public.bookings b
        LEFT JOIN public.pandit_profiles pp ON pp.id = b.pandit_id
        WHERE b.status IN ('confirmed'::public.booking_status,
                           'rescheduled'::public.booking_status)
          AND b.scheduled_start_at IS NOT NULL
          AND b.scheduled_start_at > v_now
    LOOP
        v_time := public.reminder_local_text(v_r.scheduled_start_at);
        v_kind := 'booking_reminders';

        FOR v_rcpt IN
            SELECT v_r.customer_id AS rid, 'customer'::text AS rrole
            UNION ALL
            SELECT v_r.pandit_user AS rid, 'pandit'::text AS rrole
        LOOP
            CONTINUE WHEN v_rcpt.rid IS NULL;

            -- 24 hours before: only while more than one hour remains.
            IF (v_r.scheduled_start_at - INTERVAL '24 hours') >= v_activated_at
               AND v_now >= (v_r.scheduled_start_at - INTERVAL '24 hours')
               AND v_now < (v_r.scheduled_start_at - INTERVAL '1 hour') THEN

                v_type   := 'booking.upcoming_reminder';
                v_window := '24h';
                v_title  := 'Upcoming Puja Reminder';
                v_body   := CASE v_rcpt.rrole
                    WHEN 'customer' THEN 'Reminder: your Puja is scheduled for ' || v_time || '.'
                    ELSE 'Reminder: you have a Puja booked for ' || v_time || '.'
                END;
                v_key    := 'booking.upcoming_reminder:' || v_r.id::text || ':' || v_rcpt.rrole
                            || ':' || v_window || ':' || EXTRACT(EPOCH FROM v_r.scheduled_start_at)::bigint::text;

                BEGIN
                    IF public.notification_preference_enabled(v_rcpt.rid, v_kind) THEN
                        v_new_id := public.create_in_app_notification(
                            v_rcpt.rid, v_type, v_title, v_body, v_r.id, v_key);
                        IF v_new_id IS NOT NULL THEN
                            v_counts := jsonb_set(v_counts, '{booking_24h}',
                                to_jsonb((v_counts ->> 'booking_24h')::int + 1));
                        END IF;
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    v_counts := jsonb_set(v_counts, '{errors}',
                        to_jsonb((v_counts ->> 'errors')::int + 1));
                    RAISE WARNING 'reminder skipped (booking % 24h %): %', v_r.id, v_rcpt.rrole, SQLERRM;
                END;
            END IF;

            -- 1 hour before: only while the start is still in the future.
            IF (v_r.scheduled_start_at - INTERVAL '1 hour') >= v_activated_at
               AND v_now >= (v_r.scheduled_start_at - INTERVAL '1 hour') THEN

                v_type   := 'booking.upcoming_reminder';
                v_window := '1h';
                v_title  := 'Upcoming Puja Reminder';
                v_body   := CASE v_rcpt.rrole
                    WHEN 'customer' THEN 'Reminder: your Puja starts in one hour: ' || v_time || '.'
                    ELSE 'Reminder: your Puja assignment starts in one hour: ' || v_time || '.'
                END;
                v_key    := 'booking.upcoming_reminder:' || v_r.id::text || ':' || v_rcpt.rrole
                            || ':' || v_window || ':' || EXTRACT(EPOCH FROM v_r.scheduled_start_at)::bigint::text;

                BEGIN
                    IF public.notification_preference_enabled(v_rcpt.rid, v_kind) THEN
                        v_new_id := public.create_in_app_notification(
                            v_rcpt.rid, v_type, v_title, v_body, v_r.id, v_key);
                        IF v_new_id IS NOT NULL THEN
                            v_counts := jsonb_set(v_counts, '{booking_1h}',
                                to_jsonb((v_counts ->> 'booking_1h')::int + 1));
                        END IF;
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    v_counts := jsonb_set(v_counts, '{errors}',
                        to_jsonb((v_counts ->> 'errors')::int + 1));
                    RAISE WARNING 'reminder skipped (booking % 1h %): %', v_r.id, v_rcpt.rrole, SQLERRM;
                END;
            END IF;

            -- 30 minutes before, IN-PERSON ONLY. service_mode reliably separates
            -- online ('remote') from in-person ('home'/'temple'), so an online
            -- session can never receive both a ritual and a LiveKit reminder.
            IF v_r.service_mode <> 'remote'::public.service_mode
               AND (v_r.scheduled_start_at - INTERVAL '30 minutes') >= v_activated_at
               AND v_now >= (v_r.scheduled_start_at - INTERVAL '30 minutes') THEN

                v_type   := 'booking.ritual_reminder';
                v_window := '30m';
                v_title  := 'Puja Starting Soon';
                v_body   := CASE v_rcpt.rrole
                    WHEN 'customer' THEN 'Reminder: your Puja begins in 30 minutes: ' || v_time || '.'
                    ELSE 'Reminder: your Puja assignment begins in 30 minutes: ' || v_time || '.'
                END;
                v_key    := 'booking.ritual_reminder:' || v_r.id::text || ':' || v_rcpt.rrole
                            || ':' || v_window || ':' || EXTRACT(EPOCH FROM v_r.scheduled_start_at)::bigint::text;

                BEGIN
                    IF public.notification_preference_enabled(v_rcpt.rid, v_kind) THEN
                        v_new_id := public.create_in_app_notification(
                            v_rcpt.rid, v_type, v_title, v_body, v_r.id, v_key);
                        IF v_new_id IS NOT NULL THEN
                            v_counts := jsonb_set(v_counts, '{booking_30m}',
                                to_jsonb((v_counts ->> 'booking_30m')::int + 1));
                        END IF;
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    v_counts := jsonb_set(v_counts, '{errors}',
                        to_jsonb((v_counts ->> 'errors')::int + 1));
                    RAISE WARNING 'reminder skipped (booking % 30m %): %', v_r.id, v_rcpt.rrole, SQLERRM;
                END;
            END IF;
        END LOOP;
    END LOOP;

    -- =========================================================================
    -- B. LiveKit session reminders (30 minutes before)
    -- =========================================================================
    -- Only sessions that are genuinely upcoming ('created'/'scheduled') on a
    -- still-live booking. 'live', 'ended', 'failed' and 'cancelled' sessions are
    -- excluded, as are cancelled/completed bookings.
    FOR v_r IN
        SELECT ls.id,
               ls.booking_id,
               ls.scheduled_start_at,
               b.customer_id,
               pp.user_id AS pandit_user
        FROM public.live_sessions ls
        JOIN public.bookings b ON b.id = ls.booking_id
        LEFT JOIN public.pandit_profiles pp ON pp.id = b.pandit_id
        WHERE ls.status IN ('created'::public.live_session_status,
                            'scheduled'::public.live_session_status)
          AND ls.scheduled_start_at IS NOT NULL
          AND ls.scheduled_start_at > v_now
          AND b.status IN ('confirmed'::public.booking_status,
                           'rescheduled'::public.booking_status)
          AND (ls.scheduled_start_at - INTERVAL '30 minutes') >= v_activated_at
          AND v_now >= (ls.scheduled_start_at - INTERVAL '30 minutes')
    LOOP
        v_time := public.reminder_local_text(v_r.scheduled_start_at);
        v_kind := 'live_session_reminders';

        FOR v_rcpt IN
            SELECT v_r.customer_id AS rid, 'customer'::text AS rrole
            UNION ALL
            SELECT v_r.pandit_user AS rid, 'pandit'::text AS rrole
        LOOP
            CONTINUE WHEN v_rcpt.rid IS NULL;

            v_type   := 'live.session_reminder';
            v_window := '30m';
            v_title  := 'Online Puja Starting Soon';
            v_body   := 'Your online Puja session begins in 30 minutes: ' || v_time || '.';
            v_key    := 'live.session_reminder:' || v_r.id::text || ':' || v_rcpt.rrole
                        || ':' || v_window || ':' || EXTRACT(EPOCH FROM v_r.scheduled_start_at)::bigint::text;

            BEGIN
                IF public.notification_preference_enabled(v_rcpt.rid, v_kind) THEN
                    v_new_id := public.create_in_app_notification(
                        v_rcpt.rid, v_type, v_title, v_body, v_r.booking_id, v_key);
                    IF v_new_id IS NOT NULL THEN
                        v_counts := jsonb_set(v_counts, '{live_30m}',
                            to_jsonb((v_counts ->> 'live_30m')::int + 1));
                    END IF;
                END IF;
            EXCEPTION WHEN OTHERS THEN
                v_counts := jsonb_set(v_counts, '{errors}',
                    to_jsonb((v_counts ->> 'errors')::int + 1));
                RAISE WARNING 'reminder skipped (live session % %): %', v_r.id, v_rcpt.rrole, SQLERRM;
            END;
        END LOOP;
    END LOOP;

    -- =========================================================================
    -- C. Astrology subscription expiry (3 days before ends_at)
    -- =========================================================================
    -- Active subscriptions only, while still in the future. The key carries
    -- ends_at, so changing the period produces exactly one reminder for the new
    -- expiry and never repeats the old one.
    FOR v_r IN
        SELECT s.id, s.customer_id, s.ends_at
        FROM public.astrology_subscriptions s
        WHERE s.status = 'active'::public.astrology_subscription_status
          AND s.ends_at > v_now
          AND (s.ends_at - INTERVAL '3 days') >= v_activated_at
          AND v_now >= (s.ends_at - INTERVAL '3 days')
    LOOP
        v_type  := 'astrology.subscription_expiring';
        v_title := 'Subscription Expiring Soon';
        v_body  := 'Your astrology subscription expires on '
                   || public.reminder_local_text(v_r.ends_at, 'DD Mon YYYY') || '.';
        v_key   := 'astrology.subscription_expiring:' || v_r.id::text
                   || ':' || EXTRACT(EPOCH FROM v_r.ends_at)::bigint::text;

        BEGIN
            IF public.notification_preference_enabled(v_r.customer_id, 'astrology_expiry_reminders') THEN
                v_new_id := public.create_in_app_notification(
                    v_r.customer_id, v_type, v_title, v_body, NULL, v_key);
                IF v_new_id IS NOT NULL THEN
                    v_counts := jsonb_set(v_counts, '{subscription_3d}',
                        to_jsonb((v_counts ->> 'subscription_3d')::int + 1));
                END IF;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            v_counts := jsonb_set(v_counts, '{errors}',
                to_jsonb((v_counts ->> 'errors')::int + 1));
            RAISE WARNING 'reminder skipped (subscription %): %', v_r.id, SQLERRM;
        END;
    END LOOP;

    RETURN v_counts;
END;
$$;

COMMENT ON FUNCTION public.dispatch_scheduled_notifications(TIMESTAMPTZ) IS
'Scheduled dispatcher for in-app booking, LiveKit and subscription-expiry reminders. Idempotent per (entity, recipient, window, schedule).';

REVOKE ALL ON FUNCTION public.dispatch_scheduled_notifications(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_scheduled_notifications(TIMESTAMPTZ) TO service_role, postgres;

-- -----------------------------------------------------------------------------
-- 5. Activation watermark
-- -----------------------------------------------------------------------------
-- Written once, at deployment. ON CONFLICT DO NOTHING is essential: re-running
-- this migration must not move the watermark forward or backward, so it can
-- never re-enable a backfill of reminders that were already due.
INSERT INTO public.platform_settings (key, value_json, updated_at)
VALUES (
    'notification_reminders',
    jsonb_build_object('activated_at', now(), 'migration', '087'),
    now()
)
ON CONFLICT (key) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 6. pg_cron registration (idempotent)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        BEGIN
            PERFORM cron.unschedule('notification-reminder-dispatch');
        EXCEPTION WHEN OTHERS THEN
            NULL;  -- no previous schedule, or not the schedule owner
        END;

        PERFORM cron.schedule(
            'notification-reminder-dispatch',
            '*/5 * * * *',
            'SELECT public.dispatch_scheduled_notifications();'
        );
        RAISE NOTICE 'OK   cron job notification-reminder-dispatch scheduled every 5 minutes';
    ELSE
        RAISE NOTICE 'INFO pg_cron not installed: register notification-reminder-dispatch manually';
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron registration skipped: %', SQLERRM;
END $$;

-- -----------------------------------------------------------------------------
-- 7. Post-execution verification (read-only, cannot fail the migration)
-- -----------------------------------------------------------------------------
DO $verify$
DECLARE
    v_n   INTEGER;
    v_ok  BOOLEAN;
    v_ts  TIMESTAMPTZ;
    v_msg TEXT;
    v_names TEXT[] := ARRAY[
        'notification_preference_enabled',
        'reminder_local_text',
        'dispatch_scheduled_notifications'
    ];
    v_fn TEXT;
BEGIN
    SELECT COALESCE(c.relrowsecurity, false) INTO v_ok
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'user_notification_preferences';
    IF COALESCE(v_ok, false) THEN RAISE NOTICE 'OK   RLS enabled on user_notification_preferences';
    ELSE RAISE WARNING 'FAIL RLS is disabled on user_notification_preferences'; END IF;

    SELECT count(*) INTO v_n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'user_notification_preferences';
    IF v_n = 3 THEN RAISE NOTICE 'OK   preference table has the 3 own-row policies';
    ELSE RAISE WARNING 'FAIL preference table policy count is %, expected 3', v_n; END IF;

    BEGIN
        IF has_table_privilege('anon', 'public.user_notification_preferences', 'SELECT') THEN
            RAISE WARNING 'FAIL anon can read user_notification_preferences';
        ELSE
            RAISE NOTICE 'OK   anon cannot read user_notification_preferences';
        END IF;
        IF has_table_privilege('authenticated', 'public.user_notification_preferences', 'DELETE') THEN
            RAISE WARNING 'FAIL authenticated can DELETE preference rows';
        ELSE
            RAISE NOTICE 'OK   authenticated cannot DELETE preference rows';
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'FAIL privilege verification errored: %', SQLERRM;
    END;

    FOREACH v_fn IN ARRAY v_names LOOP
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

    SELECT (value_json ->> 'activated_at')::timestamptz INTO v_ts
    FROM public.platform_settings WHERE key = 'notification_reminders';
    IF v_ts IS NOT NULL THEN
        RAISE NOTICE 'OK   reminder activation watermark set to %', v_ts;
    ELSE
        RAISE WARNING 'FAIL reminder activation watermark is missing';
    END IF;

    BEGIN
        SELECT count(*) INTO v_n FROM cron.job WHERE jobname = 'notification-reminder-dispatch';
        IF v_n = 1 THEN RAISE NOTICE 'OK   exactly one notification-reminder-dispatch cron job';
        ELSE RAISE NOTICE 'INFO cron job count for notification-reminder-dispatch: %', v_n; END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'INFO pg_cron not queryable: %', SQLERRM;
    END;

    SELECT count(*) INTO v_n FROM public.notifications;
    RAISE NOTICE 'INFO notification row count after migration: % (unchanged by 087)', v_n;
END;
$verify$;

-- -----------------------------------------------------------------------------
-- 8. Recovery plan
-- -----------------------------------------------------------------------------
-- Additive and re-runnable: CREATE TABLE IF NOT EXISTS, CREATE OR REPLACE
-- FUNCTION, drop-then-create trigger, unschedule-then-schedule cron. The SQL
-- Editor runs the script in one transaction, so a mid-script error leaves the
-- schema at 086.
--
-- If the script errors: start a NEW query tab (the aborted session rejects
-- further statements), re-paste the corrected file, run again. Nothing must be
-- undone by hand.
--
-- To disable the scheduler immediately, without touching any data:
--   SELECT cron.unschedule('notification-reminder-dispatch');
-- (or DELETE FROM cron.job WHERE jobname = 'notification-reminder-dispatch';)
-- Existing notification rows are never deleted by any step above.
--
-- To remove Phase 3 entirely (after unscheduling):
--   DROP FUNCTION IF EXISTS public.dispatch_scheduled_notifications(TIMESTAMPTZ);
--   DROP FUNCTION IF EXISTS public.reminder_local_text(TIMESTAMPTZ, TEXT);
--   DROP FUNCTION IF EXISTS public.notification_preference_enabled(UUID, TEXT);
--   DROP TABLE IF EXISTS public.user_notification_preferences;
--   DELETE FROM public.platform_settings WHERE key = 'notification_reminders';
-- Dropping the watermark makes any later re-install treat its own deployment as
-- the new activation point, so no old reminders are generated retroactively.
-- -----------------------------------------------------------------------------
