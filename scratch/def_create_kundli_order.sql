CREATE OR REPLACE FUNCTION public.create_kundli_order(p_pandit_id uuid, p_date_of_birth date, p_time_of_birth time without time zone, p_place_of_birth text, p_birth_latitude numeric DEFAULT NULL::numeric, p_birth_longitude numeric DEFAULT NULL::numeric, p_additional_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_customer_id UUID;
    v_pandit RECORD;
    v_price NUMERIC(12,2);
    v_order_id UUID;
    v_order_number TEXT;
    v_payment_order_id UUID;
BEGIN
    v_customer_id := auth.uid();
    IF v_customer_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to create a Kundli order.';
    END IF;

    IF p_date_of_birth IS NULL OR p_time_of_birth IS NULL OR p_place_of_birth IS NULL OR trim(p_place_of_birth) = '' THEN
        RAISE EXCEPTION 'Date of birth, time of birth, and place of birth are required for Kundli order.';
    END IF;

    -- 1. Validate Pandit and Authoritative Kundli Capability & Pricing
    SELECT * INTO v_pandit
    FROM public.pandit_profiles
    WHERE id = p_pandit_id AND verification_status = 'approved';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected Pandit is not verified or does not exist.';
    END IF;

    IF NOT v_pandit.kundli_enabled THEN
        RAISE EXCEPTION 'Selected Pandit is not currently offering Kundli services.';
    END IF;

    IF v_pandit.kundli_price IS NULL OR v_pandit.kundli_price <= 0 THEN
        RAISE EXCEPTION 'Selected Pandit has not configured a valid commercial Kundli price.';
    END IF;

    v_price := v_pandit.kundli_price;

    -- 2. Create Kundli Order Record
    v_order_number := 'KV-KN-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(gen_random_uuid()::text, 1, 6));

    INSERT INTO public.kundli_orders (
        order_number,
        customer_id,
        pandit_id,
        price,
        currency,
        date_of_birth,
        time_of_birth,
        place_of_birth,
        birth_latitude,
        birth_longitude,
        additional_notes,
        status
    ) VALUES (
        v_order_number,
        v_customer_id,
        p_pandit_id,
        v_price,
        'INR',
        p_date_of_birth,
        p_time_of_birth,
        p_place_of_birth,
        p_birth_latitude,
        p_birth_longitude,
        p_additional_notes,
        'payment_pending'::public.kundli_order_status
    ) RETURNING id INTO v_order_id;

    -- 3. Create 100% Upfront Server-Side Payment Order Obligation
    INSERT INTO public.payment_orders (
        kundli_order_id,
        purpose,
        amount,
        currency,
        status,
        provider
    ) VALUES (
        v_order_id,
        'kundli'::public.payment_order_purpose,
        v_price,
        'INR',
        'created'::public.payment_order_status,
        'razorpay'
    ) RETURNING id INTO v_payment_order_id;

    RETURN jsonb_build_object(
        'kundli_order_id', v_order_id,
        'order_number', v_order_number,
        'status', 'payment_pending',
        'price', v_price,
        'payment_order_id', v_payment_order_id
    );
END;
$function$
