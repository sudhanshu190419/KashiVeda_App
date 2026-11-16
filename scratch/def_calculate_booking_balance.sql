CREATE OR REPLACE FUNCTION public.calculate_booking_balance(p_booking_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_caller_id UUID;
    v_booking RECORD;
    v_total_amount NUMERIC(12,2) := 0;
    v_total_paid NUMERIC(12,2) := 0;
    v_total_refunded NUMERIC(12,2) := 0;
    v_net_paid NUMERIC(12,2) := 0;
    v_outstanding_balance NUMERIC(12,2) := 0;
BEGIN
    v_caller_id := auth.uid();

    -- Allow service_role and postgres callers even if auth.uid() is null
    IF v_caller_id IS NULL AND current_user NOT IN ('postgres', 'service_role') AND COALESCE(auth.jwt()->>'role', '') != 'service_role' THEN
        RAISE EXCEPTION 'Authentication required to calculate booking balance.';
    END IF;

    IF p_booking_id IS NULL THEN
        RAISE EXCEPTION 'Valid booking ID is strictly required.';
    END IF;

    SELECT b.*, pp.user_id AS pandit_user_id
    INTO v_booking
    FROM public.bookings b
    LEFT JOIN public.pandit_profiles pp ON pp.id = b.pandit_id
    WHERE b.id = p_booking_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking % not found.', p_booking_id;
    END IF;

    -- Ownership & Authorization Check
    IF v_caller_id IS NOT NULL 
       AND v_booking.customer_id != v_caller_id 
       AND v_booking.pandit_user_id != v_caller_id 
       AND NOT public.is_admin(v_caller_id) THEN
        RAISE EXCEPTION 'Access denied: You cannot view financial balance for this booking.';
    END IF;

    -- Compute Total from Line Items
    SELECT COALESCE(SUM(total_price), 0) INTO v_total_amount
    FROM public.booking_line_items
    WHERE booking_id = p_booking_id;

    -- Fallback to booking.total_amount if line items total is 0
    IF v_total_amount = 0 AND v_booking.total_amount > 0 THEN
        v_total_amount := v_booking.total_amount;
    END IF;

    -- Compute Captured Payments across ALL payment orders and transactions
    SELECT COALESCE(SUM(pt.amount), 0) INTO v_total_paid
    FROM public.payment_transactions pt
    JOIN public.payment_orders po ON po.id = pt.payment_order_id
    WHERE po.booking_id = p_booking_id
      AND pt.status IN ('captured', 'refunded', 'partially_refunded');

    -- Compute Processed Refunds across ALL transactions
    SELECT COALESCE(SUM(r.amount), 0) INTO v_total_refunded
    FROM public.refunds r
    JOIN public.payment_transactions pt ON pt.id = r.payment_transaction_id
    JOIN public.payment_orders po ON po.id = pt.payment_order_id
    WHERE po.booking_id = p_booking_id
      AND r.status = 'processed';

    v_net_paid := v_total_paid - v_total_refunded;
    v_outstanding_balance := GREATEST(v_total_amount - v_net_paid, 0);

    RETURN jsonb_build_object(
        'booking_id', p_booking_id,
        'total_amount', v_total_amount,
        'total_paid', v_total_paid,
        'total_refunded', v_total_refunded,
        'net_paid', v_net_paid,
        'outstanding_balance', v_outstanding_balance
    );
END;
$function$
