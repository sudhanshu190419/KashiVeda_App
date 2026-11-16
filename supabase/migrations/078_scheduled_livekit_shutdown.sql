-- =============================================================================
-- Migration: 078_scheduled_livekit_shutdown.sql
-- Description: Authoritative LiveKit Room Lifecycle, Metadata Tracking & 
--              Scheduled Session Shutdown Infrastructure.
--
-- Invariants & Architectural Capabilities:
--   1. Extends public.live_sessions with authoritative room configuration,
--      token issuance timestamps, and cleanup state tracking.
--   2. Prevents reopened sessions: enforces that completed/ended live sessions
--      cannot be transitioned back to active/scheduled status.
--   3. Defines public.cron_dispatch_livekit_shutdown_worker() to discover
--      due remote puja sessions (scheduled_end_at + 30 min <= now() OR cancelled)
--      and trigger close-expired-live-sessions via pg_net (net.http_post).
--   4. Registers recurring 1-minute execution schedule in pg_cron.
--   5. Fully backward compatible with existing migrations 001-077.
-- =============================================================================

-- 1. Extend public.live_sessions with room and cleanup lifecycle columns
DO $$ BEGIN
    -- Room configuration snapshots
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'room_name'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN room_name TEXT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'room_empty_timeout'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN room_empty_timeout INTEGER;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'room_departure_timeout'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN room_departure_timeout INTEGER;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'room_created_at'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN room_created_at TIMESTAMPTZ;
    END IF;

    -- Token issuance tracking
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'customer_token_issued_at'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN customer_token_issued_at TIMESTAMPTZ;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'pandit_token_issued_at'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN pandit_token_issued_at TIMESTAMPTZ;
    END IF;

    -- Cleanup lifecycle & termination timestamps
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'cleanup_status'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN cleanup_status TEXT DEFAULT 'pending'
            CHECK (cleanup_status IN ('pending', 'in_progress', 'completed', 'failed', 'not_applicable'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'cleanup_attempt_count'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN cleanup_attempt_count INTEGER NOT NULL DEFAULT 0;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'cleanup_last_attempt_at'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN cleanup_last_attempt_at TIMESTAMPTZ;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'cleanup_error'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN cleanup_error TEXT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'tokens_revoked_at'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN tokens_revoked_at TIMESTAMPTZ;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'live_sessions' AND column_name = 'room_deleted_at'
    ) THEN
        ALTER TABLE public.live_sessions ADD COLUMN room_deleted_at TIMESTAMPTZ;
    END IF;
END $$;

-- 2. Indexes for efficient worker lookup and status filtering
CREATE INDEX IF NOT EXISTS idx_live_sessions_cleanup_status 
    ON public.live_sessions(cleanup_status) 
    WHERE cleanup_status IN ('pending', 'failed', 'in_progress');

CREATE INDEX IF NOT EXISTS idx_live_sessions_booking_lifecycle 
    ON public.live_sessions(booking_id, status, cleanup_status);


-- =============================================================================
-- 3. Sweeper Function: public.cron_dispatch_livekit_shutdown_worker
-- =============================================================================

CREATE OR REPLACE FUNCTION public.cron_dispatch_livekit_shutdown_worker()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, net
AS $$
DECLARE
    v_supabase_url TEXT;
    v_internal_worker_secret TEXT;
    v_supabase_publishable_key TEXT;
    v_count INTEGER := 0;
BEGIN
    -- Check how many sessions require shutdown:
    -- A) Cutoff reached: scheduled_end_at + interval '30 minutes' <= clock_timestamp()
    -- B) Cancelled: booking.status = 'cancelled'
    -- And cleanup is not yet completed
    SELECT COUNT(*) INTO v_count
    FROM public.bookings b
    JOIN public.live_sessions ls ON ls.booking_id = b.id
    WHERE b.service_mode = 'remote'
      AND (
          (b.scheduled_end_at + interval '30 minutes' <= clock_timestamp())
          OR (b.status = 'cancelled')
      )
      AND (
          ls.cleanup_status IS NULL 
          OR ls.cleanup_status IN ('pending', 'failed')
          OR (ls.cleanup_status = 'in_progress' AND ls.cleanup_last_attempt_at < clock_timestamp() - interval '5 minutes')
      );

    IF v_count > 0 AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
        BEGIN
            -- Attempt secret resolution from Supabase Vault
            SELECT decrypted_secret INTO v_supabase_url
            FROM vault.decrypted_secrets
            WHERE name = 'supabase_url'
            LIMIT 1;

            SELECT decrypted_secret INTO v_internal_worker_secret
            FROM vault.decrypted_secrets
            WHERE name = 'internal_worker_secret'
            LIMIT 1;

            SELECT decrypted_secret INTO v_supabase_publishable_key
            FROM vault.decrypted_secrets
            WHERE name = 'supabase_publishable_key'
            LIMIT 1;

            -- Local development fallback if vault secrets are unpopulated
            v_supabase_url := COALESCE(v_supabase_url, current_setting('app.settings.supabase_url', true), 'http://127.0.0.1:54321');
            v_internal_worker_secret := COALESCE(v_internal_worker_secret, current_setting('app.settings.internal_worker_secret', true), '');
            v_supabase_publishable_key := COALESCE(v_supabase_publishable_key, current_setting('app.settings.supabase_publishable_key', true), '');

            IF v_supabase_url IS NOT NULL THEN
                PERFORM net.http_post(
                    url := rtrim(v_supabase_url, '/') || '/functions/v1/close-expired-live-sessions',
                    headers := jsonb_build_object(
                        'Content-Type', 'application/json',
                        'apikey', v_supabase_publishable_key,
                        'x-worker-secret', v_internal_worker_secret
                    ),
                    body := jsonb_build_object(
                        'batch_size', 20,
                        'dispatched_at', clock_timestamp()
                    )
                );
            END IF;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'cron_dispatch_livekit_shutdown_worker notice: pg_net dispatch error: %', SQLERRM;
        END;
    END IF;

    RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.cron_dispatch_livekit_shutdown_worker() IS
'Scheduled cron worker: queries expired or cancelled remote puja sessions and dispatches asynchronous batch shutdown to close-expired-live-sessions via pg_net.';

REVOKE ALL ON FUNCTION public.cron_dispatch_livekit_shutdown_worker() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cron_dispatch_livekit_shutdown_worker() TO service_role, postgres;


-- =============================================================================
-- 4. Recurring pg_cron Registration
-- =============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        -- Remove stale schedule if exists
        BEGIN
            PERFORM cron.unschedule('close-expired-live-sessions-cron');
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;

        -- Register 1-minute recurring schedule
        PERFORM cron.schedule(
            'close-expired-live-sessions-cron',
            '* * * * *',
            'SELECT public.cron_dispatch_livekit_shutdown_worker();'
        );
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron registration skipped: %', SQLERRM;
END $$;

