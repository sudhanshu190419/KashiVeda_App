-- =============================================================================
-- Migration: 076_payment_reconciliation_scheduling.sql
-- Description: Reliable scheduled execution infrastructure for Queue A 
--              (Webhook Ingestion Sweeper) and Queue B (Reconciliation Sweeper).
--              1. Defines public.cron_dispatch_webhook_worker()
--              2. Defines public.cron_dispatch_reconciliation_worker()
--              3. Resolves secure credentials from Supabase Vault (vault.decrypted_secrets)
--              4. Dispatches asynchronous worker pings via pg_net (net.http_post)
--              5. Registers recurring 1-minute execution schedules in pg_cron
-- Source of Truth:
--   - Frozen Migration 075 (public.payment_webhook_events, public.payment_reconciliation_queue)
--   - Migration 060 (pg_net + pg_cron + vault pattern)
-- =============================================================================

-- =============================================================================
-- 1. Queue A Sweeper Function: public.cron_dispatch_webhook_worker
-- =============================================================================

CREATE OR REPLACE FUNCTION public.cron_dispatch_webhook_worker()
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
    -- Check how many pending or expired-lease webhook events require processing
    SELECT COUNT(*) INTO v_count
    FROM public.payment_webhook_events
    WHERE (status IN ('pending', 'failed') AND next_retry_at <= clock_timestamp())
       OR (status = 'processing' AND lease_expires_at < clock_timestamp());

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
                    url := rtrim(v_supabase_url, '/') || '/functions/v1/process-webhook-events',
                    headers := jsonb_build_object(
                        'Content-Type', 'application/json',
                        'apikey', v_supabase_publishable_key,
                        'x-worker-secret', v_internal_worker_secret
                    ),
                    body := jsonb_build_object(
                        'batch_size', 10,
                        'lease_duration_seconds', 60
                    )
                );
            END IF;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'cron_dispatch_webhook_worker notice: pg_net dispatch error: %', SQLERRM;
        END;
    END IF;

    RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.cron_dispatch_webhook_worker() IS
'Scheduled cron worker: queries pending Queue A events and dispatches asynchronous batch processing to process-webhook-events via pg_net.';

REVOKE ALL ON FUNCTION public.cron_dispatch_webhook_worker() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cron_dispatch_webhook_worker() TO service_role, postgres;


-- =============================================================================
-- 2. Queue B Sweeper Function: public.cron_dispatch_reconciliation_worker
-- =============================================================================

CREATE OR REPLACE FUNCTION public.cron_dispatch_reconciliation_worker()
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
    -- 1. Sync any unqueued pending payment orders into Queue B
    BEGIN
        PERFORM public.sync_payment_reconciliation_queue(50);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'cron_dispatch_reconciliation_worker: sync_payment_reconciliation_queue notice: %', SQLERRM;
    END;

    -- 2. Check how many pending or expired-lease reconciliation jobs require execution
    SELECT COUNT(*) INTO v_count
    FROM public.payment_reconciliation_queue
    WHERE (status IN ('pending', 'failed') AND next_poll_at <= clock_timestamp())
       OR (status = 'processing' AND lease_expires_at < clock_timestamp());

    IF v_count > 0 AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
        BEGIN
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
                    url := rtrim(v_supabase_url, '/') || '/functions/v1/reconcile-payment-orders',
                    headers := jsonb_build_object(
                        'Content-Type', 'application/json',
                        'apikey', v_supabase_publishable_key,
                        'x-worker-secret', v_internal_worker_secret
                    ),
                    body := jsonb_build_object(
                        'batch_size', 10,
                        'lease_duration_seconds', 60
                    )
                );
            END IF;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'cron_dispatch_reconciliation_worker notice: pg_net dispatch error: %', SQLERRM;
        END;
    END IF;

    RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.cron_dispatch_reconciliation_worker() IS
'Scheduled cron worker: syncs Queue B and dispatches asynchronous batch processing to reconcile-payment-orders via pg_net.';

REVOKE ALL ON FUNCTION public.cron_dispatch_reconciliation_worker() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cron_dispatch_reconciliation_worker() TO service_role, postgres;


-- =============================================================================
-- 3. Register Sweepers in pg_cron
-- =============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        -- Schedule Queue A Sweeper (every 1 minute)
        IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'payment_webhook_events_sweeper') THEN
            PERFORM cron.unschedule('payment_webhook_events_sweeper');
        END IF;

        PERFORM cron.schedule(
            'payment_webhook_events_sweeper',
            '* * * * *',
            'SELECT public.cron_dispatch_webhook_worker();'
        );

        -- Schedule Queue B Sweeper (every 1 minute)
        IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'payment_reconciliation_queue_sweeper') THEN
            PERFORM cron.unschedule('payment_reconciliation_queue_sweeper');
        END IF;

        PERFORM cron.schedule(
            'payment_reconciliation_queue_sweeper',
            '* * * * *',
            'SELECT public.cron_dispatch_reconciliation_worker();'
        );
    END IF;
END $$;

