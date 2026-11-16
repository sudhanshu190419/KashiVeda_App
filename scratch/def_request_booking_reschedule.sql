CREATE OR REPLACE FUNCTION public.request_booking_reschedule(p_booking_id uuid, p_requested_start_at timestamp with time zone, p_change_type reschedule_change_type DEFAULT NULL::reschedule_change_type)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_caller_id UUID;
    v_booking RECORD;
    v_policy RECORD;
    v_derived_change_type public.reschedule_change_type;
    v_duration INTERVAL;
    v_requested_end_at TIMESTAMPTZ;
    v_dow INTEGER;
    v_start_time TIME;
    v_end_time TIME;
    v_hours_notice NUMERIC;
    v_fee_amount NUMERIC(12,2) := 0.00;
    v_reschedule_id UUID;
    v_payment_order_id UUID := NULL;
    v_new_due_at TIMESTAMPTZ;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to reschedule a booking.';
    END IF;

    -- 1. Fetch & Lock Booking FOR UPDATE
    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking % not found.', p_booking_id;
    END IF;

    -- Ownership & Authorization Check
    IF v_booking.customer_id != v_caller_id AND NOT public.is_admin(v_caller_id) THEN
        RAISE EXCEPTION 'Access denied: You can only reschedule your own bookings.';
    END IF;

    -- 2. State & Policy Validation
    IF v_booking.status NOT IN ('confirmed', 'upcoming', 'rescheduled') THEN
        RAISE EXCEPTION 'Booking cannot be rescheduled in its current state (%).', v_booking.status;
    END IF;

    SELECT * INTO v_policy FROM public.booking_policy_settings WHERE id = 1;

    -- Reschedule Limit: Reject immediately if permitted limit reached
    IF v_booking.reschedule_count >= COALESCE(v_policy.max_reschedules, 1) THEN
        RAISE EXCEPTION 'Reschedule limit reached. Only % reschedule is permitted per booking.',
            COALESCE(v_policy.max_reschedules, 1);
    END IF;

    -- Guard: Reject if a pending reschedule request already exists for this booking
    IF EXISTS (
        SELECT 1 FROM public.booking_reschedule_requests
        WHERE booking_id = v_booking.id
          AND status = 'requested'::public.reschedule_request_status
    ) THEN
        RAISE EXCEPTION 'A reschedule request is already pending payment or approval for booking %.',
            v_booking.booking_number;
    END IF;

    IF p_requested_start_at IS NULL OR p_requested_start_at <= now() THEN
        RAISE EXCEPTION 'New scheduled time must be in the future.';
    END IF;

    -- 3. Derive Authoritative Change Type from Timestamp Comparison
    IF p_requested_start_at > v_booking.scheduled_start_at THEN
        v_derived_change_type := 'postpone'::public.reschedule_change_type;
    ELSIF p_requested_start_at < v_booking.scheduled_start_at THEN
        v_derived_change_type := 'prepone'::public.reschedule_change_type;
    ELSE
        RAISE EXCEPTION 'Requested time must be different from current scheduled time.';
    END IF;

    IF p_change_type IS NOT NULL AND p_change_type != v_derived_change_type THEN
        RAISE EXCEPTION 'Supplied change type (%) contradicts requested time direction (%).',
            p_change_type, v_derived_change_type;
    END IF;

    -- 4. Lock Pandit Row to Prevent Concurrent Double-Booking
    PERFORM 1
    FROM public.pandit_profiles
    WHERE id = v_booking.pandit_id
    FOR UPDATE;

    v_duration := v_booking.scheduled_end_at - v_booking.scheduled_start_at;
    v_requested_end_at := p_requested_start_at + v_duration;

    -- 5. Verify Reschedule Windows and Prepone Fee Policy
    v_hours_notice := EXTRACT(EPOCH FROM (v_booking.scheduled_start_at - now())) / 3600.0;

    IF v_derived_change_type = 'prepone' THEN
        IF v_policy.prepone_window_hours IS NOT NULL AND v_hours_notice < v_policy.prepone_window_hours THEN
            RAISE EXCEPTION 'Preponing requires at least % hours advance notice.', v_policy.prepone_window_hours;
        END IF;

        IF v_policy.prepone_fee_amount IS NOT NULL AND v_policy.prepone_fee_amount > 0 THEN
            v_fee_amount := v_policy.prepone_fee_amount;
        ELSE
            v_fee_amount := 0.00;
        END IF;
    ELSIF v_derived_change_type = 'postpone' THEN
        IF v_policy.postpone_window_hours IS NOT NULL AND v_hours_notice < v_policy.postpone_window_hours THEN
            RAISE EXCEPTION 'Postponing requires at least % hours advance notice.', v_policy.postpone_window_hours;
        END IF;

        v_fee_amount := 0.00;
    END IF;

    -- 6. Verify Pandit Availability for New Slot (Asia/Kolkata Timezone)
    v_dow := EXTRACT(DOW FROM (p_requested_start_at AT TIME ZONE 'Asia/Kolkata'))::INTEGER;
    v_start_time := (p_requested_start_at AT TIME ZONE 'Asia/Kolkata')::TIME;
    v_end_time := (v_requested_end_at AT TIME ZONE 'Asia/Kolkata')::TIME;

    IF NOT EXISTS (
        SELECT 1 
        FROM public.pandit_availability_rules
        WHERE pandit_id = v_booking.pandit_id
          AND day_of_week = v_dow
          AND is_active = true
          AND start_time <= v_start_time
          AND end_time >= v_end_time
    ) THEN
        RAISE EXCEPTION 'Requested new time slot is outside the Pandit''s working hours.';
    END IF;

    -- Check Unavailability blocks using canonical column names starts_at, ends_at
    IF EXISTS (
        SELECT 1 
        FROM public.pandit_unavailability_blocks
        WHERE pandit_id = v_booking.pandit_id
          AND p_requested_start_at < ends_at
          AND v_requested_end_at > starts_at
    ) THEN
        RAISE EXCEPTION 'Pandit is unavailable during the requested new time slot.';
    END IF;

    -- Conflict Check Against Other Bookings or Pending Reservations (Deadline-Aware)
    IF EXISTS (
        SELECT 1 
        FROM public.bookings b
        WHERE b.pandit_id = v_booking.pandit_id
          AND b.id != v_booking.id
          AND (
              b.status IN ('confirmed', 'upcoming', 'in_progress', 'rescheduled')
              OR (
                  b.status = 'payment_pending'
                  AND EXISTS (
                      SELECT 1 FROM public.payment_orders po
                      WHERE po.booking_id = b.id
                        AND po.purpose = 'booking_advance'::public.payment_order_purpose
                        AND po.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
                        AND COALESCE(po.due_at, po.created_at + interval '30 minutes') > now()
                  )
              )
          )
          AND b.scheduled_start_at < v_requested_end_at
          AND b.scheduled_end_at > p_requested_start_at
    ) THEN
        RAISE EXCEPTION 'The requested new time slot conflicts with an existing booking or pending reservation.';
    END IF;

    -- 7. Apply Transition: Deterministic Same-Transaction Association
    IF v_fee_amount > 0.00 THEN
        -- 7A. Fee > 0: Create payment order obligation first within the same transaction
        INSERT INTO public.payment_orders (
            booking_id,
            purpose,
            amount,
            currency,
            status,
            provider,
            due_at
        ) VALUES (
            v_booking.id,
            'prepone_fee'::public.payment_order_purpose,
            v_fee_amount,
            'INR',
            'created'::public.payment_order_status,
            'razorpay',
            now() + interval '30 minutes'
        ) RETURNING id INTO v_payment_order_id;

        -- Create reschedule request explicitly linked to v_payment_order_id in the exact same transaction
        INSERT INTO public.booking_reschedule_requests (
            booking_id,
            requested_by,
            change_type,
            old_start_at,
            old_end_at,
            requested_start_at,
            requested_end_at,
            fee_amount,
            status,
            approved_at,
            payment_order_id
        ) VALUES (
            v_booking.id,
            v_caller_id,
            v_derived_change_type,
            v_booking.scheduled_start_at,
            v_booking.scheduled_end_at,
            p_requested_start_at,
            v_requested_end_at,
            v_fee_amount,
            'requested'::public.reschedule_request_status,
            NULL,
            v_payment_order_id
        ) RETURNING id INTO v_reschedule_id;

        RETURN jsonb_build_object(
            'status', 'requested',
            'reschedule_request_id', v_reschedule_id,
            'booking_id', v_booking.id,
            'fee_amount', v_fee_amount,
            'payment_order_id', v_payment_order_id,
            'old_start_at', v_booking.scheduled_start_at,
            'new_start_at', p_requested_start_at,
            'new_end_at', v_requested_end_at,
            'message', 'Reschedule requested. Prepone fee payment required to confirm new time slot.'
        );
    ELSE
        -- 7B. Fee = 0: Auto-approve immediately and transition booking schedule slot
        INSERT INTO public.booking_reschedule_requests (
            booking_id,
            requested_by,
            change_type,
            old_start_at,
            old_end_at,
            requested_start_at,
            requested_end_at,
            fee_amount,
            status,
            approved_at,
            payment_order_id
        ) VALUES (
            v_booking.id,
            v_caller_id,
            v_derived_change_type,
            v_booking.scheduled_start_at,
            v_booking.scheduled_end_at,
            p_requested_start_at,
            v_requested_end_at,
            0.00,
            'approved'::public.reschedule_request_status,
            now(),
            NULL
        ) RETURNING id INTO v_reschedule_id;

        UPDATE public.bookings
        SET scheduled_start_at = p_requested_start_at,
            scheduled_end_at = v_requested_end_at,
            reschedule_count = v_booking.reschedule_count + 1,
            status = 'rescheduled'::public.booking_status,
            updated_at = now()
        WHERE id = v_booking.id;

        -- Shift due_at for open balance payment orders to maintain 24h cutoff
        IF p_requested_start_at - interval '24 hours' <= now() THEN
            v_new_due_at := now();
        ELSE
            v_new_due_at := p_requested_start_at - interval '24 hours';
        END IF;

        UPDATE public.payment_orders
        SET due_at = v_new_due_at,
            updated_at = now()
        WHERE booking_id = v_booking.id
          AND purpose = 'booking_balance'::public.payment_order_purpose
          AND status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status);

        RETURN jsonb_build_object(
            'status', 'rescheduled',
            'reschedule_request_id', v_reschedule_id,
            'booking_id', v_booking.id,
            'old_start_at', v_booking.scheduled_start_at,
            'new_start_at', p_requested_start_at,
            'new_end_at', v_requested_end_at,
            'fee_amount', 0.00,
            'reschedule_count', v_booking.reschedule_count + 1,
            'balance_due_at', v_new_due_at
        );
    END IF;
END;
$function$
