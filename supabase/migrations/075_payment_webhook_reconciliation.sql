-- ============================================================================
-- Migration: 075_payment_webhook_events_and_reconciliation_queue.sql
-- Description: Phase 1A Production Webhook & Reconciliation Infrastructure
--              Queue A: Durable Razorpay Webhook Ingestion & Deduplication
--              Queue B: Independent Payment Polling & State Reconciliation
--              Gateway Rate Limiter: Distributed Token-Bucket RPC
-- Authoritative Settlement: Delegated to Migration 072 confirm_booking_payment()
-- Target Environment: kashi-veda-dev (PostgreSQL 15+)
-- Owner: postgres
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Table: public.payment_webhook_events (Queue A)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
    id UUID PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
    provider TEXT NOT NULL DEFAULT 'razorpay',
    provider_event_id TEXT NOT NULL,
    event_id_source TEXT NOT NULL CHECK (event_id_source IN ('header_event_id', 'body_sha256')),
    event_type TEXT NOT NULL,
    provider_order_id TEXT,
    provider_payment_id TEXT,
    amount_paise BIGINT,
    currency TEXT,
    raw_payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'processed', 'ignored', 'failed', 'dead_letter')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
    max_retries INTEGER NOT NULL DEFAULT 5 CHECK (max_retries > 0),
    rate_limit_deferral_count INTEGER NOT NULL DEFAULT 0 CHECK (rate_limit_deferral_count >= 0),
    max_deferrals INTEGER NOT NULL DEFAULT 10 CHECK (max_deferrals > 0),
    next_retry_at TIMESTAMPTZ,
    last_attempt_at TIMESTAMPTZ,
    lease_expires_at TIMESTAMPTZ,
    lease_token UUID,
    last_error_category TEXT,
    last_error TEXT,
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT uq_payment_webhook_events_provider_event UNIQUE (provider, provider_event_id),
    CONSTRAINT chk_pwe_schedule_consistency CHECK (
        (status IN ('pending', 'failed') AND next_retry_at IS NOT NULL)
        OR (status = 'processing')
        OR (status IN ('processed', 'ignored', 'dead_letter') AND next_retry_at IS NULL)
    ),
    CONSTRAINT chk_pwe_lease_consistency CHECK (
        (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
        OR (status != 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
    ),
    CONSTRAINT chk_pwe_active_amount_integrity CHECK (
        status NOT IN ('pending', 'processing', 'processed')
        OR event_type NOT IN ('payment.captured', 'order.paid')
        OR (amount_paise IS NOT NULL AND amount_paise > 0 AND amount_paise <= 100000000000)
    ),
    CONSTRAINT chk_pwe_financial_capture_currency CHECK (
        status NOT IN ('pending', 'processing', 'processed')
        OR event_type NOT IN ('payment.captured', 'order.paid')
        OR (currency IS NOT NULL AND currency = 'INR')
    )
);

ALTER TABLE public.payment_webhook_events OWNER TO postgres;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_pwe_active_retry 
ON public.payment_webhook_events (next_retry_at, created_at)
WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_pwe_processing_lease 
ON public.payment_webhook_events (lease_expires_at)
WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS idx_pwe_provider_order_id 
ON public.payment_webhook_events (provider_order_id)
WHERE provider_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pwe_provider_payment_id 
ON public.payment_webhook_events (provider_payment_id)
WHERE provider_payment_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Table: public.payment_reconciliation_queue (Queue B)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.payment_reconciliation_queue (
    id UUID PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
    payment_order_id UUID NOT NULL REFERENCES public.payment_orders(id) ON DELETE RESTRICT,
    provider_order_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'reconciled', 'failed', 'manual_review', 'rejected')),
    poll_count INTEGER NOT NULL DEFAULT 0 CHECK (poll_count >= 0),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
    max_polls INTEGER NOT NULL DEFAULT 15 CHECK (max_polls > 0),
    max_retries INTEGER NOT NULL DEFAULT 5 CHECK (max_retries > 0),
    rate_limit_deferral_count INTEGER NOT NULL DEFAULT 0 CHECK (rate_limit_deferral_count >= 0),
    max_deferrals INTEGER NOT NULL DEFAULT 15 CHECK (max_deferrals > 0),
    next_poll_at TIMESTAMPTZ,
    last_polled_at TIMESTAMPTZ,
    lease_expires_at TIMESTAMPTZ,
    lease_token UUID,
    last_error_category TEXT,
    last_error TEXT,
    closure_evidence JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT uq_payment_reconciliation_queue_order UNIQUE (payment_order_id),
    CONSTRAINT chk_prq_schedule_consistency CHECK (
        (status IN ('pending', 'failed') AND next_poll_at IS NOT NULL)
        OR (status = 'processing')
        OR (status IN ('reconciled', 'manual_review', 'rejected') AND next_poll_at IS NULL)
    ),
    CONSTRAINT chk_prq_lease_consistency CHECK (
        (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
        OR (status != 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
    )
);

ALTER TABLE public.payment_reconciliation_queue OWNER TO postgres;
ALTER TABLE public.payment_reconciliation_queue ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_prq_active_poll 
ON public.payment_reconciliation_queue (next_poll_at, created_at)
WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_prq_processing_lease 
ON public.payment_reconciliation_queue (lease_expires_at)
WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS idx_prq_provider_order_id 
ON public.payment_reconciliation_queue (provider_order_id);

-- ----------------------------------------------------------------------------
-- 3. Table: public.gateway_rate_limits (Distributed Token-Bucket)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.gateway_rate_limits (
    bucket_name TEXT PRIMARY KEY,
    available_tokens NUMERIC(10, 4) NOT NULL CHECK (available_tokens >= 0),
    max_capacity NUMERIC(10, 4) NOT NULL CHECK (max_capacity > 0),
    refill_rate_per_second NUMERIC(10, 4) NOT NULL CHECK (refill_rate_per_second > 0),
    last_refilled_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_grl_capacity CHECK (available_tokens <= max_capacity)
);

ALTER TABLE public.gateway_rate_limits OWNER TO postgres;
ALTER TABLE public.gateway_rate_limits ENABLE ROW LEVEL SECURITY;

INSERT INTO public.gateway_rate_limits (
    bucket_name, available_tokens, max_capacity, refill_rate_per_second, last_refilled_at
) VALUES
    ('razorpay_orders_api', 50.0000, 50.0000, 10.0000, clock_timestamp()),
    ('razorpay_payments_api', 50.0000, 50.0000, 10.0000, clock_timestamp())
ON CONFLICT (bucket_name) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 4. Audit Triggers
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_payment_sync_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
BEGIN
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_payment_sync_updated_at() OWNER TO postgres;

DROP TRIGGER IF EXISTS trg_payment_webhook_events_updated_at ON public.payment_webhook_events;
CREATE TRIGGER trg_payment_webhook_events_updated_at
BEFORE UPDATE ON public.payment_webhook_events
FOR EACH ROW EXECUTE FUNCTION public.fn_payment_sync_updated_at();

DROP TRIGGER IF EXISTS trg_payment_reconciliation_queue_updated_at ON public.payment_reconciliation_queue;
CREATE TRIGGER trg_payment_reconciliation_queue_updated_at
BEFORE UPDATE ON public.payment_reconciliation_queue
FOR EACH ROW EXECUTE FUNCTION public.fn_payment_sync_updated_at();

DROP TRIGGER IF EXISTS trg_gateway_rate_limits_updated_at ON public.gateway_rate_limits;
CREATE TRIGGER trg_gateway_rate_limits_updated_at
BEFORE UPDATE ON public.gateway_rate_limits
FOR EACH ROW EXECUTE FUNCTION public.fn_payment_sync_updated_at();

-- Auto-enqueue & resolution trigger on public.payment_orders
CREATE OR REPLACE FUNCTION public.fn_enqueue_payment_order_reconciliation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
BEGIN
    -- 1. Enqueue for reconciliation when provider_order_id is set across all non-paid statuses
    IF NEW.provider_order_id IS NOT NULL AND NEW.status IN ('created', 'pending', 'failed', 'cancelled', 'expired') THEN
        INSERT INTO public.payment_reconciliation_queue (
            payment_order_id,
            provider_order_id,
            status,
            poll_count,
            attempt_count,
            retry_count,
            max_polls,
            max_retries,
            rate_limit_deferral_count,
            max_deferrals,
            next_poll_at
        ) VALUES (
            NEW.id,
            NEW.provider_order_id,
            'pending',
            0,
            0,
            0,
            15,
            5,
            0,
            15,
            clock_timestamp() + INTERVAL '30 seconds'
        )
        ON CONFLICT (payment_order_id) DO UPDATE
        SET provider_order_id = EXCLUDED.provider_order_id,
            updated_at = clock_timestamp()
        WHERE public.payment_reconciliation_queue.status NOT IN ('processing', 'reconciled', 'manual_review', 'rejected');
    END IF;

    -- 2. When an order transitions to paid, resolve the reconciliation job safely
    IF NEW.status = 'paid' THEN
        UPDATE public.payment_reconciliation_queue
        SET status = 'reconciled',
            next_poll_at = NULL,
            lease_token = NULL,
            lease_expires_at = NULL,
            last_error = CASE 
                WHEN status = 'manual_review' 
                THEN COALESCE(last_error, '') || ' [Resolved via payment confirmation at ' || clock_timestamp()::TEXT || ']'
                ELSE NULL 
            END,
            closure_evidence = CASE 
                WHEN status = 'manual_review'
                THEN COALESCE(closure_evidence, '{}'::JSONB) || jsonb_build_object('resolved_by_paid_order_at', clock_timestamp())
                ELSE closure_evidence
            END,
            updated_at = clock_timestamp()
        WHERE payment_order_id = NEW.id
          AND status != 'reconciled';
    END IF;

    RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_enqueue_payment_order_reconciliation() OWNER TO postgres;

DROP TRIGGER IF EXISTS trg_auto_enqueue_reconciliation ON public.payment_orders;
CREATE TRIGGER trg_auto_enqueue_reconciliation
AFTER INSERT OR UPDATE OF provider_order_id, status ON public.payment_orders
FOR EACH ROW EXECUTE FUNCTION public.fn_enqueue_payment_order_reconciliation();

-- ----------------------------------------------------------------------------
-- 5. Queue A RPCs: Webhook Ingestion & Worker Lifecycle
-- ----------------------------------------------------------------------------

-- 5.1 stage_payment_webhook_event
CREATE OR REPLACE FUNCTION public.stage_payment_webhook_event(
    p_provider TEXT,
    p_provider_event_id TEXT,
    p_event_id_source TEXT,
    p_event_type TEXT,
    p_provider_order_id TEXT,
    p_provider_payment_id TEXT,
    p_amount_paise BIGINT,
    p_currency TEXT,
    p_raw_payload JSONB
)
RETURNS TABLE (
    event_id UUID,
    is_duplicate BOOLEAN,
    current_status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_existing_id UUID;
    v_existing_status TEXT;
    v_inserted_id UUID;
    v_initial_status TEXT;
    v_clean_currency TEXT;
    v_next_retry TIMESTAMPTZ;
    v_last_error TEXT := NULL;
    v_last_error_category TEXT := NULL;
BEGIN
    IF p_provider_event_id IS NULL OR length(trim(p_provider_event_id)) = 0 THEN
        RAISE EXCEPTION 'p_provider_event_id cannot be null or empty';
    END IF;

    IF p_event_id_source NOT IN ('header_event_id', 'body_sha256') THEN
        RAISE EXCEPTION 'Invalid event_id_source: %', p_event_id_source;
    END IF;

    IF p_currency IS NOT NULL THEN
        v_clean_currency := upper(trim(p_currency));
        IF v_clean_currency NOT IN ('INR') THEN
            v_clean_currency := NULL;
        END IF;
    ELSE
        v_clean_currency := NULL;
    END IF;

    IF p_event_type IN ('payment.captured', 'order.paid') THEN
        IF v_clean_currency IS NULL 
           OR p_amount_paise IS NULL 
           OR p_amount_paise <= 0 
           OR p_amount_paise > 100000000000 THEN
            v_initial_status := 'dead_letter';
            v_next_retry := NULL;
            v_last_error_category := 'invalid_financial_payload';
            v_last_error := 'Missing, non-positive, or out-of-bounds currency/amount on capture event';
        ELSE
            v_initial_status := 'pending';
            v_next_retry := clock_timestamp();
        END IF;
    ELSIF p_event_type IN ('refund.processed', 'refund.failed') THEN
        v_initial_status := 'pending';
        v_next_retry := clock_timestamp();
    ELSIF p_event_type IN ('payment.authorized', 'payment.failed') THEN
        v_initial_status := 'ignored';
        v_next_retry := NULL;
    ELSE
        v_initial_status := 'ignored';
        v_next_retry := NULL;
    END IF;

    SELECT id, status INTO v_existing_id, v_existing_status
    FROM public.payment_webhook_events
    WHERE provider = COALESCE(p_provider, 'razorpay')
      AND provider_event_id = p_provider_event_id;

    IF FOUND THEN
        RETURN QUERY SELECT v_existing_id, TRUE, v_existing_status;
        RETURN;
    END IF;

    INSERT INTO public.payment_webhook_events (
        provider,
        provider_event_id,
        event_id_source,
        event_type,
        provider_order_id,
        provider_payment_id,
        amount_paise,
        currency,
        raw_payload,
        status,
        next_retry_at,
        last_error_category,
        last_error
    ) VALUES (
        COALESCE(p_provider, 'razorpay'),
        p_provider_event_id,
        p_event_id_source,
        p_event_type,
        p_provider_order_id,
        p_provider_payment_id,
        p_amount_paise,
        v_clean_currency,
        p_raw_payload,
        v_initial_status,
        v_next_retry,
        v_last_error_category,
        v_last_error
    )
    ON CONFLICT (provider, provider_event_id) DO NOTHING
    RETURNING id, status INTO v_inserted_id, v_existing_status;

    IF v_inserted_id IS NOT NULL THEN
        RETURN QUERY SELECT v_inserted_id, FALSE, v_initial_status;
    ELSE
        SELECT id, status INTO v_existing_id, v_existing_status
        FROM public.payment_webhook_events
        WHERE provider = COALESCE(p_provider, 'razorpay')
          AND provider_event_id = p_provider_event_id;
        RETURN QUERY SELECT v_existing_id, TRUE, v_existing_status;
    END IF;
END;
$$;

ALTER FUNCTION public.stage_payment_webhook_event(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT, JSONB) OWNER TO postgres;

-- 5.2 claim_payment_webhook_events
CREATE OR REPLACE FUNCTION public.claim_payment_webhook_events(
    p_batch_size INTEGER DEFAULT 10,
    p_lease_duration_seconds INTEGER DEFAULT 60
)
RETURNS TABLE (
    event_id UUID,
    provider TEXT,
    provider_event_id TEXT,
    event_type TEXT,
    provider_order_id TEXT,
    provider_payment_id TEXT,
    amount_paise BIGINT,
    currency TEXT,
    raw_payload JSONB,
    attempt_count INTEGER,
    retry_count INTEGER,
    lease_token UUID,
    lease_expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_token UUID := extensions.gen_random_uuid();
    v_lease_sec INTEGER;
    v_expires_at TIMESTAMPTZ;
    v_batch INTEGER;
BEGIN
    v_batch := LEAST(GREATEST(COALESCE(p_batch_size, 10), 1), 50);
    v_lease_sec := LEAST(GREATEST(COALESCE(p_lease_duration_seconds, 60), 5), 300);
    v_expires_at := clock_timestamp() + (v_lease_sec || ' seconds')::INTERVAL;

    UPDATE public.payment_webhook_events AS pwe
    SET status = 'dead_letter',
        next_retry_at = NULL,
        last_error_category = 'worker_crash_exhaustion',
        last_error = 'Worker attempt count exceeded safety ceiling without completion',
        lease_token = NULL,
        lease_expires_at = NULL,
        updated_at = clock_timestamp()
    WHERE pwe.status = 'processing'
      AND pwe.lease_expires_at < clock_timestamp()
      AND pwe.attempt_count >= (pwe.max_retries + pwe.max_deferrals + 2);

    RETURN QUERY
    WITH candidate_events AS (
        SELECT pwe_cand.id
        FROM public.payment_webhook_events AS pwe_cand
        WHERE (
            (pwe_cand.status IN ('pending', 'failed') AND pwe_cand.next_retry_at <= clock_timestamp())
            OR (pwe_cand.status = 'processing' AND pwe_cand.lease_expires_at < clock_timestamp())
        )
        ORDER BY pwe_cand.next_retry_at ASC NULLS LAST, pwe_cand.created_at ASC
        LIMIT v_batch
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.payment_webhook_events target
        SET status = 'processing',
            attempt_count = target.attempt_count + 1,
            lease_token = v_token,
            lease_expires_at = v_expires_at,
            last_attempt_at = clock_timestamp(),
            updated_at = clock_timestamp()
        FROM candidate_events
        WHERE target.id = candidate_events.id
        RETURNING 
            target.id,
            target.provider,
            target.provider_event_id,
            target.event_type,
            target.provider_order_id,
            target.provider_payment_id,
            target.amount_paise,
            target.currency,
            target.raw_payload,
            target.attempt_count,
            target.retry_count,
            target.lease_token,
            target.lease_expires_at
    )
    SELECT 
        claimed.id,
        claimed.provider,
        claimed.provider_event_id,
        claimed.event_type,
        claimed.provider_order_id,
        claimed.provider_payment_id,
        claimed.amount_paise,
        claimed.currency,
        claimed.raw_payload,
        claimed.attempt_count,
        claimed.retry_count,
        claimed.lease_token,
        claimed.lease_expires_at
    FROM claimed;
END;
$$;

ALTER FUNCTION public.claim_payment_webhook_events(INTEGER, INTEGER) OWNER TO postgres;

-- 5.3 complete_payment_webhook_event
CREATE OR REPLACE FUNCTION public.complete_payment_webhook_event(
    p_event_id UUID,
    p_lease_token UUID,
    p_final_status TEXT DEFAULT 'processed'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    IF p_lease_token IS NULL THEN
        RAISE EXCEPTION 'p_lease_token cannot be null';
    END IF;

    IF p_final_status NOT IN ('processed', 'ignored') THEN
        RAISE EXCEPTION 'Invalid final status: %. Must be processed or ignored.', p_final_status;
    END IF;

    UPDATE public.payment_webhook_events
    SET status = p_final_status,
        processed_at = clock_timestamp(),
        next_retry_at = NULL,
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error = NULL,
        last_error_category = NULL,
        updated_at = clock_timestamp()
    WHERE id = p_event_id
      AND status = 'processing'
      AND lease_token = p_lease_token
      AND lease_expires_at > clock_timestamp();

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;
    RETURN v_updated_count = 1;
END;
$$;

ALTER FUNCTION public.complete_payment_webhook_event(UUID, UUID, TEXT) OWNER TO postgres;

-- 5.4 fail_payment_webhook_event
CREATE OR REPLACE FUNCTION public.fail_payment_webhook_event(
    p_event_id UUID,
    p_lease_token UUID,
    p_error_category TEXT,
    p_error_message TEXT,
    p_retry_delay_seconds INTEGER DEFAULT NULL
)
RETURNS TABLE (
    event_id UUID,
    new_status TEXT,
    new_retry_count INTEGER,
    next_retry_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_curr_retry INTEGER;
    v_max_retries INTEGER;
    v_curr_deferrals INTEGER;
    v_max_deferrals INTEGER;
    v_new_status TEXT;
    v_next_retry TIMESTAMPTZ;
    v_delay_sec INTEGER;
    v_is_rate_limited BOOLEAN;
BEGIN
    IF p_lease_token IS NULL THEN
        RAISE EXCEPTION 'p_lease_token cannot be null';
    END IF;

    SELECT retry_count, max_retries, rate_limit_deferral_count, max_deferrals
    INTO v_curr_retry, v_max_retries, v_curr_deferrals, v_max_deferrals
    FROM public.payment_webhook_events
    WHERE id = p_event_id
      AND status = 'processing'
      AND lease_token = p_lease_token
      AND lease_expires_at > clock_timestamp()
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    v_is_rate_limited := (p_error_category IN ('rate_limited', 'gateway_429', 'provider_throttled'));

    IF v_is_rate_limited THEN
        v_curr_deferrals := v_curr_deferrals + 1;
        IF v_curr_deferrals >= v_max_deferrals THEN
            v_new_status := 'dead_letter';
            v_next_retry := NULL;
        ELSE
            v_new_status := 'failed';
            v_delay_sec := LEAST(GREATEST(COALESCE(p_retry_delay_seconds, 15), 5), 180);
            v_next_retry := clock_timestamp() + (v_delay_sec || ' seconds')::INTERVAL;
        END IF;
    ELSE
        v_curr_retry := v_curr_retry + 1;
        IF v_curr_retry >= v_max_retries THEN
            v_new_status := 'dead_letter';
            v_next_retry := NULL;
        ELSE
            v_new_status := 'failed';
            v_delay_sec := LEAST(GREATEST(COALESCE(p_retry_delay_seconds, LEAST(30 * POWER(2, v_curr_retry - 1), 600)::INTEGER), 5), 600);
            v_next_retry := clock_timestamp() + (v_delay_sec || ' seconds')::INTERVAL;
        END IF;
    END IF;

    UPDATE public.payment_webhook_events
    SET status = v_new_status,
        retry_count = v_curr_retry,
        rate_limit_deferral_count = v_curr_deferrals,
        next_retry_at = v_next_retry,
        last_error_category = p_error_category,
        last_error = p_error_message,
        lease_token = NULL,
        lease_expires_at = NULL,
        updated_at = clock_timestamp()
    WHERE id = p_event_id;

    RETURN QUERY
    SELECT p_event_id, v_new_status, v_curr_retry, v_next_retry;
END;
$$;

ALTER FUNCTION public.fail_payment_webhook_event(UUID, UUID, TEXT, TEXT, INTEGER) OWNER TO postgres;

-- ----------------------------------------------------------------------------
-- 6. Queue B RPCs: Polling, Escalation & Settlement
-- ----------------------------------------------------------------------------

-- 6.1 sync_payment_reconciliation_queue
CREATE OR REPLACE FUNCTION public.sync_payment_reconciliation_queue(
    p_batch_limit INTEGER DEFAULT 50
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_batch INTEGER;
    v_inserted_count INTEGER;
BEGIN
    v_batch := LEAST(GREATEST(COALESCE(p_batch_limit, 50), 1), 100);

    WITH candidate_orders AS (
        SELECT po.id AS payment_order_id, po.provider_order_id
        FROM public.payment_orders po
        LEFT JOIN public.payment_reconciliation_queue prq ON po.id = prq.payment_order_id
        WHERE po.provider_order_id IS NOT NULL
          AND po.status IN ('created', 'pending', 'failed', 'cancelled', 'expired')
          AND prq.id IS NULL
        ORDER BY po.created_at ASC
        LIMIT v_batch
    ),
    inserted AS (
        INSERT INTO public.payment_reconciliation_queue (
            payment_order_id,
            provider_order_id,
            status,
            poll_count,
            attempt_count,
            retry_count,
            max_polls,
            max_retries,
            rate_limit_deferral_count,
            max_deferrals,
            next_poll_at
        )
        SELECT 
            candidate_orders.payment_order_id,
            candidate_orders.provider_order_id,
            'pending',
            0,
            0,
            0,
            15,
            5,
            0,
            15,
            clock_timestamp()
        FROM candidate_orders
        ON CONFLICT (payment_order_id) DO NOTHING
        RETURNING id
    )
    SELECT count(*)::INTEGER INTO v_inserted_count FROM inserted;

    RETURN v_inserted_count;
END;
$$;

ALTER FUNCTION public.sync_payment_reconciliation_queue(INTEGER) OWNER TO postgres;

-- 6.2 claim_payment_reconciliation_jobs
CREATE OR REPLACE FUNCTION public.claim_payment_reconciliation_jobs(
    p_batch_size INTEGER DEFAULT 10,
    p_lease_duration_seconds INTEGER DEFAULT 60
)
RETURNS TABLE (
    job_id UUID,
    payment_order_id UUID,
    provider_order_id TEXT,
    poll_count INTEGER,
    attempt_count INTEGER,
    retry_count INTEGER,
    lease_token UUID,
    lease_expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_token UUID := extensions.gen_random_uuid();
    v_lease_sec INTEGER;
    v_expires_at TIMESTAMPTZ;
    v_batch INTEGER;
BEGIN
    v_batch := LEAST(GREATEST(COALESCE(p_batch_size, 10), 1), 50);
    v_lease_sec := LEAST(GREATEST(COALESCE(p_lease_duration_seconds, 60), 5), 300);
    v_expires_at := clock_timestamp() + (v_lease_sec || ' seconds')::INTERVAL;

    UPDATE public.payment_reconciliation_queue AS prq
    SET status = 'manual_review',
        next_poll_at = NULL,
        last_error_category = 'worker_crash_exhaustion',
        last_error = 'Reconciliation attempt count exceeded safety ceiling due to repeated worker aborts',
        lease_token = NULL,
        lease_expires_at = NULL,
        updated_at = clock_timestamp()
    WHERE prq.status = 'processing'
      AND prq.lease_expires_at < clock_timestamp()
      AND prq.attempt_count >= (prq.max_retries + prq.max_polls + prq.max_deferrals + 2);

    RETURN QUERY
    WITH candidate_jobs AS (
        SELECT prq_cand.id
        FROM public.payment_reconciliation_queue AS prq_cand
        WHERE (
            (prq_cand.status IN ('pending', 'failed') AND prq_cand.next_poll_at <= clock_timestamp())
            OR (prq_cand.status = 'processing' AND prq_cand.lease_expires_at < clock_timestamp())
        )
        ORDER BY prq_cand.next_poll_at ASC NULLS LAST, prq_cand.created_at ASC
        LIMIT v_batch
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.payment_reconciliation_queue target
        SET status = 'processing',
            attempt_count = target.attempt_count + 1,
            lease_token = v_token,
            lease_expires_at = v_expires_at,
            last_polled_at = clock_timestamp(),
            updated_at = clock_timestamp()
        FROM candidate_jobs
        WHERE target.id = candidate_jobs.id
        RETURNING 
            target.id,
            target.payment_order_id,
            target.provider_order_id,
            target.poll_count,
            target.attempt_count,
            target.retry_count,
            target.lease_token,
            target.lease_expires_at
    )
    SELECT 
        claimed.id,
        claimed.payment_order_id,
        claimed.provider_order_id,
        claimed.poll_count,
        claimed.attempt_count,
        claimed.retry_count,
        claimed.lease_token,
        claimed.lease_expires_at
    FROM claimed;
END;
$$;

ALTER FUNCTION public.claim_payment_reconciliation_jobs(INTEGER, INTEGER) OWNER TO postgres;

-- 6.3 reschedule_payment_reconciliation_poll
CREATE OR REPLACE FUNCTION public.reschedule_payment_reconciliation_poll(
    p_job_id UUID,
    p_lease_token UUID,
    p_next_poll_delay_seconds INTEGER DEFAULT NULL
)
RETURNS TABLE (
    job_id UUID,
    new_status TEXT,
    new_poll_count INTEGER,
    next_poll_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_curr_poll INTEGER;
    v_max_polls INTEGER;
    v_order_created_at TIMESTAMPTZ;
    v_new_status TEXT;
    v_next_poll TIMESTAMPTZ;
    v_delay_sec INTEGER;
BEGIN
    IF p_lease_token IS NULL THEN
        RAISE EXCEPTION 'p_lease_token cannot be null';
    END IF;

    SELECT prq.poll_count, prq.max_polls, po.created_at
    INTO v_curr_poll, v_max_polls, v_order_created_at
    FROM public.payment_reconciliation_queue prq
    JOIN public.payment_orders po ON prq.payment_order_id = po.id
    WHERE prq.id = p_job_id
      AND prq.status = 'processing'
      AND prq.lease_token = p_lease_token
      AND prq.lease_expires_at > clock_timestamp()
    FOR UPDATE OF prq;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    v_curr_poll := v_curr_poll + 1;

    IF v_curr_poll >= v_max_polls OR (clock_timestamp() - v_order_created_at) > INTERVAL '72 hours' THEN
        v_new_status := 'manual_review';
        v_next_poll := NULL;
    ELSE
        v_new_status := 'pending';
        v_delay_sec := LEAST(GREATEST(COALESCE(p_next_poll_delay_seconds, LEAST(30 * POWER(2, LEAST(v_curr_poll, 7)), 7200)::INTEGER), 10), 7200);
        v_next_poll := clock_timestamp() + (v_delay_sec || ' seconds')::INTERVAL;
    END IF;

    UPDATE public.payment_reconciliation_queue
    SET status = v_new_status,
        poll_count = v_curr_poll,
        next_poll_at = v_next_poll,
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error = CASE WHEN v_new_status = 'manual_review' THEN 'Exceeded maximum automated poll window without settlement' ELSE NULL END,
        last_error_category = CASE WHEN v_new_status = 'manual_review' THEN 'poll_window_exhaustion' ELSE NULL END,
        updated_at = clock_timestamp()
    WHERE id = p_job_id;

    RETURN QUERY
    SELECT p_job_id, v_new_status, v_curr_poll, v_next_poll;
END;
$$;

ALTER FUNCTION public.reschedule_payment_reconciliation_poll(UUID, UUID, INTEGER) OWNER TO postgres;

-- 6.4 fail_payment_reconciliation_job
CREATE OR REPLACE FUNCTION public.fail_payment_reconciliation_job(
    p_job_id UUID,
    p_lease_token UUID,
    p_error_category TEXT,
    p_error_message TEXT,
    p_retry_delay_seconds INTEGER DEFAULT NULL
)
RETURNS TABLE (
    job_id UUID,
    new_status TEXT,
    new_retry_count INTEGER,
    next_poll_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_curr_retry INTEGER;
    v_max_retries INTEGER;
    v_curr_deferrals INTEGER;
    v_max_deferrals INTEGER;
    v_new_status TEXT;
    v_next_poll TIMESTAMPTZ;
    v_delay_sec INTEGER;
    v_is_rate_limited BOOLEAN;
BEGIN
    IF p_lease_token IS NULL THEN
        RAISE EXCEPTION 'p_lease_token cannot be null';
    END IF;

    SELECT retry_count, max_retries, rate_limit_deferral_count, max_deferrals
    INTO v_curr_retry, v_max_retries, v_curr_deferrals, v_max_deferrals
    FROM public.payment_reconciliation_queue
    WHERE id = p_job_id
      AND status = 'processing'
      AND lease_token = p_lease_token
      AND lease_expires_at > clock_timestamp()
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    v_is_rate_limited := (p_error_category IN ('rate_limited', 'gateway_429', 'provider_throttled'));

    IF v_is_rate_limited THEN
        v_curr_deferrals := v_curr_deferrals + 1;
        IF v_curr_deferrals >= v_max_deferrals THEN
            v_new_status := 'manual_review';
            v_next_poll := NULL;
        ELSE
            v_new_status := 'failed';
            v_delay_sec := LEAST(GREATEST(COALESCE(p_retry_delay_seconds, 15), 5), 180);
            v_next_poll := clock_timestamp() + (v_delay_sec || ' seconds')::INTERVAL;
        END IF;
    ELSE
        v_curr_retry := v_curr_retry + 1;
        IF v_curr_retry >= v_max_retries THEN
            v_new_status := 'manual_review';
            v_next_poll := NULL;
        ELSE
            v_new_status := 'failed';
            v_delay_sec := LEAST(GREATEST(COALESCE(p_retry_delay_seconds, LEAST(30 * POWER(2, v_curr_retry - 1), 600)::INTEGER), 5), 600);
            v_next_poll := clock_timestamp() + (v_delay_sec || ' seconds')::INTERVAL;
        END IF;
    END IF;

    UPDATE public.payment_reconciliation_queue
    SET status = v_new_status,
        retry_count = v_curr_retry,
        rate_limit_deferral_count = v_curr_deferrals,
        next_poll_at = v_next_poll,
        last_error_category = p_error_category,
        last_error = p_error_message,
        lease_token = NULL,
        lease_expires_at = NULL,
        updated_at = clock_timestamp()
    WHERE id = p_job_id;

    RETURN QUERY
    SELECT p_job_id, v_new_status, v_curr_retry, v_next_poll;
END;
$$;

ALTER FUNCTION public.fail_payment_reconciliation_job(UUID, UUID, TEXT, TEXT, INTEGER) OWNER TO postgres;

-- 6.5 complete_payment_reconciliation_job
CREATE OR REPLACE FUNCTION public.complete_payment_reconciliation_job(
    p_job_id UUID,
    p_lease_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_job RECORD;
    v_order RECORD;
    v_has_matching_captured_tx BOOLEAN;
    v_updated_count INTEGER;
BEGIN
    -- Idempotent bypass if already reconciled by paid order trigger
    IF EXISTS (
        SELECT 1 FROM public.payment_reconciliation_queue
        WHERE id = p_job_id AND status = 'reconciled'
    ) THEN
        RETURN TRUE;
    END IF;

    IF p_lease_token IS NULL THEN
        RAISE EXCEPTION 'p_lease_token cannot be null';
    END IF;

    SELECT * INTO v_job
    FROM public.payment_reconciliation_queue
    WHERE id = p_job_id
      AND status = 'processing'
      AND lease_token = p_lease_token
      AND lease_expires_at > clock_timestamp()
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- Strict verification of financial confirmation reality
    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = v_job.payment_order_id;

    IF v_order.status != 'paid'::public.payment_order_status THEN
        RAISE EXCEPTION 'Cannot complete reconciliation: payment order % has status %, expected paid.', v_job.payment_order_id, v_order.status;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.payment_transactions pt
        WHERE pt.payment_order_id = v_job.payment_order_id
          AND pt.status = 'captured'::public.payment_transaction_status
          AND pt.amount = v_order.amount
          AND pt.provider_payment_id IS NOT NULL
          AND v_order.provider_order_id = v_job.provider_order_id
    ) INTO v_has_matching_captured_tx;

    IF NOT v_has_matching_captured_tx THEN
        RAISE EXCEPTION 'Cannot complete reconciliation: payment order % lacks verified captured transaction with matching amount % in payment_transactions.', v_job.payment_order_id, v_order.amount;
    END IF;

    UPDATE public.payment_reconciliation_queue
    SET status = 'reconciled',
        next_poll_at = NULL,
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error = NULL,
        last_error_category = NULL,
        updated_at = clock_timestamp()
    WHERE id = p_job_id
      AND status = 'processing'
      AND lease_token = p_lease_token
      AND lease_expires_at > clock_timestamp();

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;
    RETURN v_updated_count = 1;
END;
$$;

ALTER FUNCTION public.complete_payment_reconciliation_job(UUID, UUID) OWNER TO postgres;

-- ----------------------------------------------------------------------------
-- 6.6 escalate_reconciliation_to_manual_review (Normalized Evidence & Queue A Verification)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.escalate_reconciliation_to_manual_review(
    p_job_id UUID,
    p_lease_token UUID,
    p_reason TEXT,
    p_error_category TEXT,
    p_provider_payment_id TEXT DEFAULT NULL,
    p_amount_paise BIGINT DEFAULT NULL,
    p_currency TEXT DEFAULT NULL,
    p_raw_evidence JSONB DEFAULT NULL,
    p_webhook_event_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_job RECORD;
    v_order RECORD;
    v_payment_entity JSONB;
    v_clean_payment_id TEXT;
    v_expected_paise BIGINT;
    v_has_valid_capture_evidence BOOLEAN := false;
    v_is_capture_time_authoritative BOOLEAN := false;
    v_is_verified_queue_a BOOLEAN := false;
    v_is_webhook_structure BOOLEAN := false;
    v_raw_event_type TEXT;
    v_raw_event_created_at JSONB;
    v_timestamp_provenance TEXT := 'unverified';
    v_ev_amount_num NUMERIC;
    v_entity_created_num NUMERIC;
    v_event_created_num NUMERIC;
    v_entity_created_epoch BIGINT := NULL;
    v_event_created_epoch BIGINT := NULL;
    v_closure_payload JSONB;
BEGIN
    IF p_lease_token IS NULL THEN
        RAISE EXCEPTION 'p_lease_token cannot be null';
    END IF;

    IF p_reason IS NULL OR length(trim(p_reason)) = 0 THEN
        RAISE EXCEPTION 'p_reason cannot be null or empty';
    END IF;

    -- 1. Lock Queue B row exclusively (Zero locks on orders, bookings, or transactions)
    SELECT * INTO v_job
    FROM public.payment_reconciliation_queue
    WHERE id = p_job_id
      AND status = 'processing'
      AND lease_token = p_lease_token
      AND lease_expires_at > clock_timestamp()
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- 2. Fetch associated order for obligation verification (Read-only MVCC)
    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = v_job.payment_order_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Associated payment order % not found.', v_job.payment_order_id;
    END IF;

    v_expected_paise := ROUND(v_order.amount * 100)::BIGINT;

    -- 3. Normalized Evidence Extraction
    IF p_raw_evidence IS NOT NULL AND jsonb_typeof(p_raw_evidence) = 'object' THEN
        IF (p_raw_evidence ? 'payload') 
           AND (p_raw_evidence->'payload' ? 'payment') 
           AND (p_raw_evidence->'payload'->'payment' ? 'entity') THEN
            -- Structure A: Webhook Event Payload
            v_payment_entity := p_raw_evidence->'payload'->'payment'->'entity';
            v_is_webhook_structure := true;
            v_raw_event_type := p_raw_evidence->>'event';
            v_raw_event_created_at := p_raw_evidence->'created_at';
        ELSE
            -- Structure B: Polling Payment Entity Payload
            v_payment_entity := p_raw_evidence;
            v_is_webhook_structure := false;
            v_raw_event_type := NULL;
            v_raw_event_created_at := NULL;
        END IF;
    END IF;

    -- 4. Strict Entity Validation
    IF v_payment_entity IS NOT NULL AND p_provider_payment_id IS NOT NULL AND length(trim(p_provider_payment_id)) > 0 THEN
        v_clean_payment_id := trim(p_provider_payment_id);

        IF p_amount_paise IS NOT NULL 
           AND p_amount_paise > 0 
           AND p_amount_paise <= 100000000000
           AND p_amount_paise = v_expected_paise
           AND p_currency IS NOT NULL 
           AND upper(trim(p_currency)) = 'INR'
           AND (v_payment_entity ? 'id') AND (v_payment_entity->>'id' = v_clean_payment_id)
           AND (v_payment_entity ? 'order_id') AND (v_payment_entity->>'order_id' = v_job.provider_order_id)
           AND (v_payment_entity ? 'status') AND (lower(trim(v_payment_entity->>'status')) = 'captured')
           AND (v_payment_entity ? 'currency') AND (upper(trim(v_payment_entity->>'currency')) = 'INR')
           AND (v_payment_entity ? 'amount') AND (jsonb_typeof(v_payment_entity->'amount') = 'number') THEN

            -- Mathematical Integrality & Range Check
            v_ev_amount_num := (v_payment_entity->>'amount')::NUMERIC;
            IF v_ev_amount_num > 0 
               AND v_ev_amount_num <= 100000000000
               AND trunc(v_ev_amount_num) = v_ev_amount_num 
               AND trunc(v_ev_amount_num)::BIGINT = p_amount_paise THEN

                -- Extract Payment Entity Initiation Time (entity.created_at)
                IF (v_payment_entity ? 'created_at') AND (jsonb_typeof(v_payment_entity->'created_at') = 'number') THEN
                    v_entity_created_num := (v_payment_entity->>'created_at')::NUMERIC;
                    IF v_entity_created_num >= 1600000000 AND v_entity_created_num < 4102444800 AND trunc(v_entity_created_num) = v_entity_created_num THEN
                        v_entity_created_epoch := trunc(v_entity_created_num)::BIGINT;
                    END IF;
                END IF;

                -- Provenance Verification against Queue A (Cryptographic Trust Boundary)
                IF p_webhook_event_id IS NOT NULL THEN
                    SELECT EXISTS (
                        SELECT 1 FROM public.payment_webhook_events
                        WHERE id = p_webhook_event_id
                          AND provider_order_id = v_job.provider_order_id
                          AND provider_payment_id = v_clean_payment_id
                          AND event_type = 'payment.captured'
                          AND amount_paise = p_amount_paise
                          AND currency = 'INR'
                    ) INTO v_is_verified_queue_a;

                    IF v_is_verified_queue_a AND v_is_webhook_structure AND v_raw_event_type = 'payment.captured' 
                       AND v_raw_event_created_at IS NOT NULL AND jsonb_typeof(v_raw_event_created_at) = 'number' THEN
                        v_event_created_num := (v_raw_event_created_at#>>'{}')::NUMERIC;
                        IF v_event_created_num >= 1600000000 AND v_event_created_num < 4102444800 AND trunc(v_event_created_num) = v_event_created_num THEN
                            v_is_capture_time_authoritative := true;
                            v_timestamp_provenance := 'verified_webhook_queue_a';
                            v_event_created_epoch := trunc(v_event_created_num)::BIGINT;
                            v_has_valid_capture_evidence := true;
                        END IF;
                    END IF;
                END IF;

                -- Polling responses with indeterminate capture time
                IF NOT v_is_capture_time_authoritative THEN
                    v_is_capture_time_authoritative := false;
                    v_timestamp_provenance := 'polling_entity_created_at';
                    v_event_created_epoch := NULL;
                    v_has_valid_capture_evidence := (v_entity_created_epoch IS NOT NULL);
                END IF;
            END IF;
        END IF;
    END IF;

    -- 5. Construct Durable Closure Evidence Payload
    v_closure_payload := jsonb_build_object(
        'provider_payment_id', COALESCE(v_clean_payment_id, p_provider_payment_id),
        'provider_order_id', v_job.provider_order_id,
        'payment_order_id', v_job.payment_order_id,
        'status', 'captured',
        'amount_paise', p_amount_paise,
        'amount_rupees', CASE WHEN p_amount_paise IS NOT NULL THEN ROUND((p_amount_paise::NUMERIC / 100.0), 2) ELSE NULL END,
        'currency', p_currency,
        'entity_created_at', v_entity_created_epoch,
        'event_created_at', v_event_created_epoch,
        'timestamp_provenance', v_timestamp_provenance,
        'is_capture_time_authoritative', v_is_capture_time_authoritative,
        'evidence_validated', v_has_valid_capture_evidence,
        'webhook_event_id', CASE WHEN v_is_verified_queue_a THEN p_webhook_event_id ELSE NULL END,
        'raw_evidence', p_raw_evidence,
        'escalated_at', clock_timestamp(),
        'escalation_reason', p_reason,
        'error_category', p_error_category
    );

    -- 6. Transition Queue Job to Manual Review
    UPDATE public.payment_reconciliation_queue
    SET status = 'manual_review',
        next_poll_at = NULL,
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error = p_reason,
        last_error_category = p_error_category,
        closure_evidence = v_closure_payload,
        updated_at = clock_timestamp()
    WHERE id = p_job_id;

    RETURN TRUE;
END;
$$;

ALTER FUNCTION public.escalate_reconciliation_to_manual_review(UUID, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, JSONB, UUID) OWNER TO postgres;


-- ----------------------------------------------------------------------------
-- 6.7 resolve_manual_review_reconciliation (Attestation Contract & Reconciled Time Bounds)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_manual_review_reconciliation(
    p_job_id UUID,
    p_admin_id UUID,
    p_action TEXT,
    p_verified_capture_at TIMESTAMPTZ,
    p_admin_notes TEXT,
    p_evidence_ref_type TEXT DEFAULT NULL,
    p_evidence_ref_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_order_id UUID;
    v_booking_id UUID;
    v_booking RECORD;
    v_order RECORD;
    v_job RECORD;
    v_target_payment_id TEXT;
    v_status TEXT;
    v_currency TEXT;
    v_ev_order_id TEXT;
    v_tx RECORD;
    v_confirm_res JSONB;
    v_confirm_status TEXT;
    v_final_order_status public.payment_order_status;
    v_clean_action TEXT;
    v_raw_amount_elem JSONB;
    v_amount_num NUMERIC;
    v_capture_epoch BIGINT;
    v_timestamp_source TEXT;
    v_is_attestation BOOLEAN := false;
    v_is_prov_auth BOOLEAN := false;
BEGIN
    -- 1. Trust-Boundary & Role Authorization Enforcement
    IF session_user NOT IN ('postgres', 'service_role') 
       AND COALESCE(current_setting('request.jwt.claims', true)::jsonb->>'role', '') != 'service_role' THEN
        RAISE EXCEPTION 'Access denied: Manual reconciliation resolution is restricted to trusted administrative backend services.'
            USING ERRCODE = '42501';
    END IF;

    -- Verify administrator exists in authoritative application role store
    IF p_admin_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.user_roles 
        WHERE user_id = p_admin_id AND role IN ('admin', 'super_admin')
    ) THEN
        RAISE EXCEPTION 'Unauthorized: p_admin_id must identify an active administrator in public.user_roles.'
            USING ERRCODE = '42501';
    END IF;

    IF p_action IS NULL OR length(trim(p_action)) = 0 THEN
        RAISE EXCEPTION 'p_action cannot be null or empty. Must be confirm or reject.';
    END IF;
    v_clean_action := lower(trim(p_action));
    IF v_clean_action NOT IN ('confirm', 'reject') THEN
        RAISE EXCEPTION 'Invalid action: %. Must be confirm or reject.', p_action;
    END IF;

    -- 2. Read foreign key references without acquiring conflicting locks
    SELECT payment_order_id INTO v_order_id
    FROM public.payment_reconciliation_queue
    WHERE id = p_job_id AND status = 'manual_review';

    IF v_order_id IS NULL THEN
        RAISE EXCEPTION 'Manual review job % not found or not in manual_review status.', p_job_id;
    END IF;

    SELECT booking_id INTO v_booking_id
    FROM public.payment_orders
    WHERE id = v_order_id;

    -- 3. Acquire locks in strict Migration 072 canonical lock order:
    --    bookings row -> payment_orders row -> queue row
    IF v_booking_id IS NOT NULL THEN
        SELECT * INTO v_booking
        FROM public.bookings
        WHERE id = v_booking_id
        FOR UPDATE;
    END IF;

    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = v_order_id
    FOR UPDATE;

    SELECT * INTO v_job
    FROM public.payment_reconciliation_queue
    WHERE id = p_job_id AND status = 'manual_review'
    FOR UPDATE;

    IF v_job.id IS NULL THEN
        RAISE EXCEPTION 'Concurrent modification detected: Queue job % is no longer in manual_review.', p_job_id;
    END IF;

    -- 4. Branch by Action
    IF v_clean_action = 'confirm' THEN
        IF v_job.closure_evidence IS NULL OR jsonb_typeof(v_job.closure_evidence) != 'object' THEN
            RAISE EXCEPTION 'Cannot confirm: Queue record % has missing or malformed closure evidence.', p_job_id;
        END IF;

        -- Extract and validate provider payment identity
        v_target_payment_id := trim(COALESCE(
            v_job.closure_evidence->>'provider_payment_id',
            v_job.closure_evidence->>'id',
            ''
        ));

        IF v_target_payment_id = '' THEN
            RAISE EXCEPTION 'Cannot confirm: Provider payment ID is missing from evidence in job %.', p_job_id;
        END IF;

        -- Validate payment status is 'captured'
        v_status := lower(trim(COALESCE(v_job.closure_evidence->>'status', '')));
        IF v_status != 'captured' THEN
            RAISE EXCEPTION 'Cannot confirm: Evidence payment status is %, expected captured.', v_status;
        END IF;

        -- Validate currency is 'INR'
        v_currency := upper(trim(COALESCE(v_job.closure_evidence->>'currency', '')));
        IF v_currency != 'INR' THEN
            RAISE EXCEPTION 'Cannot confirm: Evidence currency is %, expected INR.', v_currency;
        END IF;

        -- Validate provider order ID alignment
        v_ev_order_id := trim(COALESCE(v_job.closure_evidence->>'provider_order_id', ''));
        IF v_ev_order_id = '' OR v_ev_order_id != v_job.provider_order_id THEN
            RAISE EXCEPTION 'Cannot confirm: Evidence provider order ID (%) contradicts queue order ID (%).',
                v_ev_order_id, v_job.provider_order_id;
        END IF;

        -- Safe Mathematical Validation of Evidence Amount
        v_raw_amount_elem := v_job.closure_evidence->'amount_paise';
        IF v_raw_amount_elem IS NULL OR jsonb_typeof(v_raw_amount_elem) != 'number' THEN
            RAISE EXCEPTION 'Cannot confirm: Valid numeric amount_paise is missing from gateway evidence for job %.', p_job_id
                USING ERRCODE = '22000';
        END IF;

        v_amount_num := (v_raw_amount_elem#>>'{}')::NUMERIC;
        IF v_amount_num <= 0 
           OR v_amount_num > 100000000000 
           OR trunc(v_amount_num) != v_amount_num THEN
            RAISE EXCEPTION 'Cannot confirm: Evidence amount is non-positive, out of business bounds, or fractional.'
                USING ERRCODE = '22000';
        END IF;

        IF trunc(v_amount_num)::BIGINT != ROUND(v_order.amount * 100)::BIGINT THEN
            RAISE EXCEPTION 'Cannot confirm: Evidence amount (% paise) contradicts payment order obligation (% paise).',
                trunc(v_amount_num)::BIGINT, ROUND(v_order.amount * 100)::BIGINT;
        END IF;

        -- Dual Path Evaluation: Provider-Authoritative vs Admin Attestation
        v_is_prov_auth := (
            COALESCE(v_job.closure_evidence->>'is_capture_time_authoritative', 'false') = 'true'
            AND COALESCE(v_job.closure_evidence->>'evidence_validated', 'false') = 'true'
            AND (v_job.closure_evidence ? 'event_created_at')
            AND (jsonb_typeof(v_job.closure_evidence->'event_created_at') = 'number')
            AND (v_job.closure_evidence->>'webhook_event_id') IS NOT NULL
        );

        IF v_is_prov_auth THEN
            -- Path A: Provider-Authoritative Webhook Event
            v_capture_epoch := trunc((v_job.closure_evidence->>'event_created_at')::NUMERIC)::BIGINT;
            v_timestamp_source := 'verified_webhook_queue_a';
            v_is_attestation := false;
        ELSE
            -- Path B: Manual Administrator Attestation (Audited Exception Flow)
            IF p_verified_capture_at IS NULL THEN
                RAISE EXCEPTION 'Cannot confirm: Provider capture timestamp cannot be authoritatively established from polling evidence. Manual administrator attestation (p_verified_capture_at) is required.'
                    USING ERRCODE = '22000';
            END IF;

            -- Reconciled Clock-Skew Lower Bound: Order creation minus 5 minutes NTP allowance
            IF p_verified_capture_at < (v_order.created_at - INTERVAL '5 minutes') THEN
                RAISE EXCEPTION 'Cannot confirm: Attested capture timestamp (%) cannot predate payment order creation (%) by more than 5 minutes (NTP skew limit).',
                    p_verified_capture_at, v_order.created_at
                    USING ERRCODE = '22000';
            END IF;

            -- Upper Bound: Current database time plus 1 minute forward skew
            IF p_verified_capture_at > (clock_timestamp() + INTERVAL '1 minute') THEN
                RAISE EXCEPTION 'Cannot confirm: Attested capture timestamp cannot be in the future.'
                    USING ERRCODE = '22000';
            END IF;

            -- Concrete Evidence Reference Mandatory Checks
            IF p_evidence_ref_type IS NULL OR p_evidence_ref_type NOT IN ('bank_utr', 'razorpay_arn', 'gateway_statement', 'merchant_dashboard') THEN
                RAISE EXCEPTION 'Cannot confirm via attestation: Valid p_evidence_ref_type is required (must be bank_utr, razorpay_arn, gateway_statement, or merchant_dashboard).'
                    USING ERRCODE = '22000';
            END IF;

            IF p_evidence_ref_id IS NULL OR length(trim(p_evidence_ref_id)) < 6 THEN
                RAISE EXCEPTION 'Cannot confirm via attestation: Concrete independent evidence reference ID (p_evidence_ref_id, minimum 6 characters) is strictly required.'
                    USING ERRCODE = '22000';
            END IF;

            IF p_admin_notes IS NULL OR length(trim(p_admin_notes)) < 10 THEN
                RAISE EXCEPTION 'Cannot confirm via attestation: Detailed administrator notes (minimum 10 characters) explaining verification are strictly required.'
                    USING ERRCODE = '22000';
            END IF;

            v_capture_epoch := EXTRACT(EPOCH FROM p_verified_capture_at)::BIGINT;
            v_timestamp_source := 'admin_attestation';
            v_is_attestation := true;
        END IF;

        -- Verify cross-order payment identity uniqueness
        SELECT * INTO v_tx
        FROM public.payment_transactions
        WHERE provider_payment_id = v_target_payment_id;

        IF v_tx.id IS NOT NULL AND v_tx.payment_order_id != v_order.id THEN
            RAISE EXCEPTION 'Provider payment ID % is already registered to different payment order %.',
                v_target_payment_id, v_tx.payment_order_id;
        END IF;

        -- Authoritative settlement via Migration 072
        v_confirm_res := public.confirm_booking_payment(
            p_payment_order_id := v_order.id,
            p_provider_payment_id := v_target_payment_id,
            p_verified_amount := v_order.amount,
            p_provider_signature := NULL,
            p_raw_response := jsonb_build_object(
                'id', v_target_payment_id,
                'order_id', v_job.provider_order_id,
                'created_at', v_capture_epoch,
                'capture_timestamp_source', v_timestamp_source,
                'is_provider_authoritative', (NOT v_is_attestation),
                'admin_resolution', jsonb_build_object(
                    'admin_id', p_admin_id,
                    'action', 'confirm',
                    'timestamp_source', v_timestamp_source,
                    'is_provider_authoritative', (NOT v_is_attestation),
                    'evidence_ref_type', p_evidence_ref_type,
                    'evidence_ref_id', p_evidence_ref_id,
                    'attested_capture_at', CASE WHEN v_is_attestation THEN p_verified_capture_at ELSE NULL END,
                    'admin_notes', p_admin_notes,
                    'resolved_at', clock_timestamp()
                ),
                'resolved_from_manual_review', true
            )
        );

        v_confirm_status := v_confirm_res->>'status';

        -- Verify legitimate recognition status
        IF v_confirm_status NOT IN ('confirmed', 'paid', 'prepone_confirmed', 'active', 'already_confirmed', 'refund_queued', 'refund_already_queued', 'already_refunded') THEN
            RAISE EXCEPTION 'confirm_booking_payment returned unexpected status: %. Details: %', v_confirm_status, v_confirm_res;
        END IF;

        -- Verify resulting financial reality in database
        SELECT status INTO v_final_order_status
        FROM public.payment_orders
        WHERE id = v_order.id;

        IF v_confirm_status IN ('confirmed', 'paid', 'prepone_confirmed', 'active', 'already_confirmed') AND v_final_order_status != 'paid'::public.payment_order_status THEN
            RAISE EXCEPTION 'Confirmation succeeded but payment order % final status is %, expected paid.', v_order.id, v_final_order_status;
        END IF;

        -- Resolve Queue B record
        UPDATE public.payment_reconciliation_queue
        SET status = 'reconciled',
            next_poll_at = NULL,
            lease_token = NULL,
            lease_expires_at = NULL,
            last_error = 'Resolved by admin confirmation (' || v_timestamp_source || '): ' || COALESCE(p_admin_notes, 'verified'),
            last_error_category = 'admin_confirmed',
            closure_evidence = COALESCE(closure_evidence, '{}'::JSONB) || jsonb_build_object(
                'admin_resolution', jsonb_build_object(
                    'admin_id', p_admin_id,
                    'resolved_at', clock_timestamp(),
                    'timestamp_source', v_timestamp_source,
                    'is_provider_authoritative', (NOT v_is_attestation),
                    'effective_capture_epoch', v_capture_epoch,
                    'evidence_ref_type', p_evidence_ref_type,
                    'evidence_ref_id', p_evidence_ref_id,
                    'attested_capture_at', CASE WHEN v_is_attestation THEN p_verified_capture_at ELSE NULL END,
                    'admin_notes', p_admin_notes,
                    'confirmation_result', v_confirm_res
                )
            ),
            updated_at = clock_timestamp()
        WHERE id = p_job_id;

        RETURN jsonb_build_object(
            'status', 'reconciled',
            'job_id', p_job_id,
            'payment_order_id', v_order.id,
            'timestamp_source', v_timestamp_source,
            'is_provider_authoritative', (NOT v_is_attestation),
            'confirmation_result', v_confirm_res
        );
    ELSE
        -- Admin Terminal Rejection
        UPDATE public.payment_reconciliation_queue
        SET status = 'rejected',
            next_poll_at = NULL,
            lease_token = NULL,
            lease_expires_at = NULL,
            last_error = 'Rejected by administrator: ' || COALESCE(p_admin_notes, 'unverified'),
            last_error_category = 'admin_rejected',
            closure_evidence = COALESCE(closure_evidence, '{}'::JSONB) || jsonb_build_object(
                'admin_resolution', jsonb_build_object(
                    'admin_id', p_admin_id,
                    'resolved_at', clock_timestamp(),
                    'rejection_notes', p_admin_notes,
                    'action', 'rejected'
                )
            ),
            updated_at = clock_timestamp()
        WHERE id = p_job_id;

        RETURN jsonb_build_object(
            'status', 'rejected',
            'job_id', p_job_id,
            'payment_order_id', v_order.id,
            'action', 'rejected'
        );
    END IF;
END;
$$;

ALTER FUNCTION public.resolve_manual_review_reconciliation(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT) OWNER TO postgres;


-- ----------------------------------------------------------------------------
-- 7. Gateway Rate Limiter RPC
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.acquire_gateway_tokens(
    p_bucket_name TEXT,
    p_tokens_requested NUMERIC(10, 4) DEFAULT 1.0,
    p_priority TEXT DEFAULT 'normal'
)
RETURNS TABLE (
    allowed BOOLEAN,
    available_tokens NUMERIC(10, 4),
    wait_time_ms INTEGER,
    error_message TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_bucket public.gateway_rate_limits%ROWTYPE;
    v_now TIMESTAMPTZ;
    v_elapsed_seconds NUMERIC(14, 6);
    v_refilled_tokens NUMERIC(10, 4);
    v_current_tokens NUMERIC(10, 4);
    v_min_threshold NUMERIC(10, 4) := 0.0;
    v_needed NUMERIC(10, 4);
    v_wait_seconds NUMERIC(14, 4);
    v_wait_ms INTEGER := 0;
BEGIN
    IF p_tokens_requested IS NULL OR p_tokens_requested <= 0 THEN
        RETURN QUERY SELECT FALSE, 0.0::NUMERIC(10, 4), 0, 'Requested tokens must be strictly positive';
        RETURN;
    END IF;

    IF p_priority = 'critical' THEN
        v_min_threshold := 0.0;
    ELSIF p_priority = 'normal' THEN
        v_min_threshold := 2.0;
    ELSIF p_priority = 'background' THEN
        v_min_threshold := 10.0;
    ELSE
        RETURN QUERY SELECT FALSE, 0.0::NUMERIC(10, 4), 0, 'Invalid priority level: ' || COALESCE(p_priority, 'NULL');
        RETURN;
    END IF;

    PERFORM set_config('lock_timeout', '1000ms', true);

    BEGIN
        SELECT * INTO v_bucket
        FROM public.gateway_rate_limits
        WHERE bucket_name = p_bucket_name
        FOR UPDATE;
    EXCEPTION WHEN lock_not_available THEN
        RETURN QUERY SELECT FALSE, 0.0::NUMERIC(10, 4), 1000, 'Database rate-limit bucket lock timeout';
        RETURN;
    END;

    IF NOT FOUND THEN
        RETURN QUERY SELECT FALSE, 0.0::NUMERIC(10, 4), 0, 'Rate limiter bucket not found: ' || COALESCE(p_bucket_name, 'NULL');
        RETURN;
    END IF;

    v_now := clock_timestamp();

    IF v_bucket.max_capacity <= 0 OR v_bucket.refill_rate_per_second <= 0 THEN
        RETURN QUERY SELECT FALSE, 0.0::NUMERIC(10, 4), 0, 'Invalid bucket configuration';
        RETURN;
    END IF;

    IF (p_tokens_requested + v_min_threshold) > v_bucket.max_capacity THEN
        RETURN QUERY SELECT FALSE, v_bucket.available_tokens, 0, 'Requested tokens plus reserve exceeds total bucket capacity';
        RETURN;
    END IF;

    v_elapsed_seconds := GREATEST(0.0, EXTRACT(EPOCH FROM (v_now - v_bucket.last_refilled_at)));
    v_refilled_tokens := LEAST(v_bucket.max_capacity, v_bucket.available_tokens + (v_elapsed_seconds * v_bucket.refill_rate_per_second));

    IF (v_refilled_tokens - p_tokens_requested) >= v_min_threshold THEN
        v_current_tokens := v_refilled_tokens - p_tokens_requested;
        
        UPDATE public.gateway_rate_limits
        SET available_tokens = v_current_tokens,
            last_refilled_at = v_now,
            updated_at = v_now
        WHERE bucket_name = p_bucket_name;

        RETURN QUERY SELECT TRUE, v_current_tokens, 0, NULL::TEXT;
        RETURN;
    ELSE
        v_needed := (p_tokens_requested + v_min_threshold) - v_refilled_tokens;
        v_wait_seconds := LEAST(v_needed / v_bucket.refill_rate_per_second, 3600.0);
        v_wait_ms := CEIL(v_wait_seconds * 1000.0)::INTEGER;

        UPDATE public.gateway_rate_limits
        SET available_tokens = v_refilled_tokens,
            last_refilled_at = v_now,
            updated_at = v_now
        WHERE bucket_name = p_bucket_name;

        RETURN QUERY SELECT FALSE, v_refilled_tokens, v_wait_ms, 'Rate limit exceeded: waiting for bucket refill';
        RETURN;
    END IF;
END;
$$;

ALTER FUNCTION public.acquire_gateway_tokens(TEXT, NUMERIC, TEXT) OWNER TO postgres;

-- ----------------------------------------------------------------------------
-- 8. Explicit Privileges & Security Fencing
-- ----------------------------------------------------------------------------

-- Explicitly revoke all table permissions from public, anon, and authenticated
REVOKE ALL ON TABLE public.payment_webhook_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_reconciliation_queue FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.gateway_rate_limits FROM PUBLIC, anon, authenticated;

-- Explicitly revoke direct mutations from service_role (preventing REST write bypass)
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.payment_webhook_events FROM service_role;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.payment_reconciliation_queue FROM service_role;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.gateway_rate_limits FROM service_role;

-- Grant SELECT only to service_role (for read-only queries and admin dashboards)
GRANT SELECT ON TABLE public.payment_webhook_events TO service_role;
GRANT SELECT ON TABLE public.payment_reconciliation_queue TO service_role;
GRANT SELECT ON TABLE public.gateway_rate_limits TO service_role;

-- Function Execution Permissions: Revoke from public, anon, authenticated
REVOKE ALL ON FUNCTION public.stage_payment_webhook_event(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_payment_webhook_events(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_payment_webhook_event(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_payment_webhook_event(UUID, UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.sync_payment_reconciliation_queue(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_payment_reconciliation_jobs(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reschedule_payment_reconciliation_poll(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.escalate_reconciliation_to_manual_review(UUID, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, JSONB, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_manual_review_reconciliation(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_payment_reconciliation_job(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_payment_reconciliation_job(UUID, UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.acquire_gateway_tokens(TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;

-- Grant execution strictly to service_role and postgres
GRANT EXECUTE ON FUNCTION public.stage_payment_webhook_event(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT, JSONB) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.claim_payment_webhook_events(INTEGER, INTEGER) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.complete_payment_webhook_event(UUID, UUID, TEXT) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.fail_payment_webhook_event(UUID, UUID, TEXT, TEXT, INTEGER) TO service_role, postgres;

GRANT EXECUTE ON FUNCTION public.sync_payment_reconciliation_queue(INTEGER) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.claim_payment_reconciliation_jobs(INTEGER, INTEGER) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.reschedule_payment_reconciliation_poll(UUID, UUID, INTEGER) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.escalate_reconciliation_to_manual_review(UUID, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, JSONB, UUID) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.resolve_manual_review_reconciliation(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.complete_payment_reconciliation_job(UUID, UUID) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.fail_payment_reconciliation_job(UUID, UUID, TEXT, TEXT, INTEGER) TO service_role, postgres;

GRANT EXECUTE ON FUNCTION public.acquire_gateway_tokens(TEXT, NUMERIC, TEXT) TO service_role, postgres;
