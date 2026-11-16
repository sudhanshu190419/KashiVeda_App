CREATE OR REPLACE FUNCTION public.create_astrology_subscription_order(p_plan_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_customer_id UUID;
    v_plan RECORD;
    v_existing_pending RECORD;
    v_active_sub RECORD;
    v_starts_at TIMESTAMPTZ;
    v_ends_at TIMESTAMPTZ;
    v_subscription_id UUID;
    v_payment_order_id UUID;
BEGIN
    -- 1. Authenticate caller
    v_customer_id := auth.uid();
    IF v_customer_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to subscribe to an astrology plan.';
    END IF;

    -- 2. Validate input
    IF p_plan_id IS NULL THEN
        RAISE EXCEPTION 'Plan ID is required.';
    END IF;

    -- 3. Lock & Validate selected plan
    SELECT * INTO v_plan
    FROM public.astrology_subscription_plans
    WHERE id = p_plan_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected astrology plan not found.';
    END IF;

    IF NOT v_plan.is_active THEN
        RAISE EXCEPTION 'Selected astrology plan is not currently active.';
    END IF;

    IF v_plan.price IS NULL OR v_plan.price <= 0 THEN
        RAISE EXCEPTION 'Selected astrology plan does not have a valid price.';
    END IF;

    IF v_plan.duration_days IS NULL OR v_plan.duration_days <= 0 THEN
        RAISE EXCEPTION 'Selected astrology plan has an invalid duration.';
    END IF;

    -- 4. AST-07 Per-Customer Serialization Lock
    -- Acquire transaction-scoped advisory lock keyed to canonical customer UUID.
    PERFORM pg_advisory_xact_lock(
        ('x' || substr(md5('astrology_subscription_customer:' || v_customer_id::text), 1, 16))::bit(64)::bigint
    );

    -- 5. Idempotency Check (under customer serialization lock):
    -- Reuse existing unexpired payment_pending order for same plan within 30-minute window.
    SELECT s.id AS subscription_id, po.id AS payment_order_id, po.amount, po.currency, po.duration_days, s.starts_at, s.ends_at
    INTO v_existing_pending
    FROM public.astrology_subscriptions s
    JOIN public.payment_orders po ON po.id = s.payment_order_id
    WHERE s.customer_id = v_customer_id
      AND s.plan_id = v_plan.id
      AND s.status = 'payment_pending'::public.astrology_subscription_status
      AND po.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
      AND po.created_at > (now() - INTERVAL '30 minutes')
    ORDER BY s.created_at DESC
    LIMIT 1;

    IF v_existing_pending.subscription_id IS NOT NULL THEN
        -- Contract A: Never fall back to mutable catalog plan duration for an existing pending order.
        -- If the pending order's snapshot is missing or invalid, fail closed rather than substituting catalog terms
        -- or creating a duplicate order while an unresolved pending order exists.
        IF v_existing_pending.duration_days IS NULL OR v_existing_pending.duration_days <= 0 THEN
            RAISE EXCEPTION 'Pending subscription order % has missing or invalid duration snapshot (value: %). Cannot reuse order without authoritative terms.',
                v_existing_pending.payment_order_id, v_existing_pending.duration_days;
        END IF;

        RETURN jsonb_build_object(
            'subscription_id', v_existing_pending.subscription_id,
            'payment_order_id', v_existing_pending.payment_order_id,
            'amount', v_existing_pending.amount,
            'currency', v_existing_pending.currency,
            'duration_days', v_existing_pending.duration_days,
            'status', 'payment_pending',
            'starts_at', v_existing_pending.starts_at,
            'ends_at', v_existing_pending.ends_at,
            'is_reused', true
        );
    END IF;

    -- 6. Calculate Subscription Validity Window (under customer serialization lock)
    -- If customer already has an active subscription, new term starts when active term ends.
    SELECT * INTO v_active_sub
    FROM public.astrology_subscriptions
    WHERE customer_id = v_customer_id
      AND status = 'active'::public.astrology_subscription_status
      AND ends_at > now()
    ORDER BY ends_at DESC
    LIMIT 1;

    IF v_active_sub.id IS NOT NULL THEN
        v_starts_at := v_active_sub.ends_at;
        v_ends_at := v_starts_at + (v_plan.duration_days || ' days')::INTERVAL;
    ELSE
        v_starts_at := now();
        v_ends_at := now() + (v_plan.duration_days || ' days')::INTERVAL;
    END IF;

    -- 7. Insert new astrology_subscriptions record in payment_pending state
    INSERT INTO public.astrology_subscriptions (
        customer_id,
        plan_id,
        starts_at,
        ends_at,
        status
    ) VALUES (
        v_customer_id,
        v_plan.id,
        v_starts_at,
        v_ends_at,
        'payment_pending'::public.astrology_subscription_status
    ) RETURNING id INTO v_subscription_id;

    -- 8. Insert authoritative payment_order obligation with duration_days snapshot
    INSERT INTO public.payment_orders (
        subscription_id,
        purpose,
        amount,
        currency,
        duration_days,
        status,
        provider
    ) VALUES (
        v_subscription_id,
        'subscription'::public.payment_order_purpose,
        v_plan.price,
        v_plan.currency,
        v_plan.duration_days,
        'created'::public.payment_order_status,
        'razorpay'
    ) RETURNING id INTO v_payment_order_id;

    -- 9. Complete backlink from subscription to payment_order
    UPDATE public.astrology_subscriptions
    SET payment_order_id = v_payment_order_id
    WHERE id = v_subscription_id;

    -- 10. Return authoritative order details including duration_days snapshot
    RETURN jsonb_build_object(
        'subscription_id', v_subscription_id,
        'payment_order_id', v_payment_order_id,
        'amount', v_plan.price,
        'currency', v_plan.currency,
        'duration_days', v_plan.duration_days,
        'status', 'payment_pending',
        'starts_at', v_starts_at,
        'ends_at', v_ends_at,
        'is_reused', false
    );
END;
$function$
