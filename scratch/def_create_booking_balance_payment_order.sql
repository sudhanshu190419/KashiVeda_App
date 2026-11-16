CREATE OR REPLACE FUNCTION public.create_booking_balance_payment_order(p_booking_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_caller_id UUID;
    v_booking RECORD;
    v_balance_json JSONB;
    v_outstanding_balance NUMERIC(12,2);
    v_due_at TIMESTAMPTZ;
    v_existing_order RECORD;
    v_payment_order_id UUID;
    v_selected_amount NUMERIC(12,2);
BEGIN
    -- 1. Verify authenticated user
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL AND current_user NOT IN ('postgres', 'service_role') AND COALESCE(auth.jwt()->>'role', '') != 'service_role' THEN
        RAISE EXCEPTION 'Authentication required to create a balance payment order.';
    END IF;

    IF p_booking_id IS NULL THEN
        RAISE EXCEPTION 'Valid booking ID is strictly required.';
    END IF;

    -- 2. Fetch & lock booking row
    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking % not found.', p_booking_id;
    END IF;

    -- 3. Ownership & Authorization Check
    IF v_caller_id IS NOT NULL AND v_booking.customer_id != v_caller_id AND NOT public.is_admin(v_caller_id) THEN
        RAISE EXCEPTION 'Access denied: You can only pay the balance for your own bookings.';
    END IF;

    -- 4. State validation: Reject completed and cancelled bookings
    IF v_booking.status IN ('completed'::public.booking_status, 'cancelled'::public.booking_status) THEN
        RAISE EXCEPTION 'Cannot create balance payment order for booking in terminal status ''%''.', v_booking.status;
    END IF;

    IF v_booking.status NOT IN ('confirmed', 'upcoming', 'in_progress', 'rescheduled') THEN
        RAISE EXCEPTION 'Cannot create balance payment order for booking in status ''%''.', v_booking.status;
    END IF;

    -- 5. Calculate outstanding balance using authoritative business function
    v_balance_json := public.calculate_booking_balance(p_booking_id);
    v_outstanding_balance := (v_balance_json->>'outstanding_balance')::NUMERIC(12,2);

    IF v_outstanding_balance IS NULL OR v_outstanding_balance <= 0 THEN
        RAISE EXCEPTION 'No outstanding balance due for booking % (balance: 0.00).', p_booking_id;
    END IF;

    -- 6. Compute due_at timestamp based on client-approved business rules:
    -- Standard cutoff: scheduled_start_at - 24 hours (when > 24 hours remain).
    -- If requested <= 24 hours before start, after start time, or while in progress:
    -- Grant an active 30-minute checkout window WITHOUT capping at scheduled_start_at.
    -- Balance checkout remains open until the pandit confirms ritual completion.
    IF v_booking.scheduled_start_at - interval '24 hours' <= now() THEN
        v_due_at := now() + interval '30 minutes';
    ELSE
        v_due_at := GREATEST(now() + interval '30 minutes', v_booking.scheduled_start_at - interval '24 hours');
    END IF;

    -- 7. Check for existing open payment order for booking_balance
    SELECT * INTO v_existing_order
    FROM public.payment_orders
    WHERE booking_id = p_booking_id
      AND purpose = 'booking_balance'::public.payment_order_purpose
      AND status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    -- Expire any older duplicate open orders for this booking
    IF v_existing_order.id IS NOT NULL THEN
        UPDATE public.payment_orders
        SET status = 'expired'::public.payment_order_status,
            updated_at = now()
        WHERE booking_id = p_booking_id
          AND purpose = 'booking_balance'::public.payment_order_purpose
          AND status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
          AND id != v_existing_order.id;
    END IF;

    -- If existing order has already passed its due date, mark it expired and generate a fresh order.
    -- Expired orders are NEVER reused as payable orders.
    --
    -- AMOUNT IMMUTABILITY (B-2): once provider_order_id is populated the row is a frozen
    -- financial instrument. Its amount and due_at MUST keep matching the Razorpay order it
    -- points at for as long as that gateway order can still be paid. Mutating them is what
    -- produced a 400-rejected capture with no payment_transactions row and no refund.
    -- We therefore never mutate such a row and never clear provider_order_id.
    IF v_existing_order.id IS NOT NULL THEN
        IF v_existing_order.provider_order_id IS NOT NULL THEN
            IF v_existing_order.amount = v_outstanding_balance THEN
                -- Rule C: same obligation amount -> reuse without touching the amount.
                -- Only the checkout validity window is extended. due_at is purely advisory
                -- for booking_balance orders: it never changes the Razorpay order and is not
                -- used for the overdue-refund logic (that applies to booking_advance and
                -- prepone_fee only). Extending it avoids the stale-order sweeper expiring a
                -- perfectly good gateway order every 30 minutes, which would otherwise churn
                -- additional payable Razorpay orders.
                UPDATE public.payment_orders
                SET due_at = v_due_at,
                    updated_at = now()
                WHERE id = v_existing_order.id
                  AND provider_order_id IS NOT NULL;

                v_payment_order_id := v_existing_order.id;
            ELSE
                -- Rule D: the obligation changed while a gateway-linked order is still open.
                -- Freeze the old row (local expiry only; the Razorpay order may still be
                -- payable) and supersede it with a brand-new row. A late capture on the old
                -- order keeps its original amount, so the webhook and confirmation RPC still
                -- accept it, and confirm_booking_payment() refunds any excess over the
                -- current outstanding balance.
                UPDATE public.payment_orders
                SET status = 'expired'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_existing_order.id;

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
                    'booking_balance'::public.payment_order_purpose,
                    v_outstanding_balance,
                    v_booking.currency,
                    'created'::public.payment_order_status,
                    'razorpay',
                    v_due_at
                ) RETURNING id INTO v_payment_order_id;
            END IF;
        ELSIF v_existing_order.status = 'pending'::public.payment_order_status
              AND COALESCE(v_existing_order.updated_at, v_existing_order.created_at) > now() - interval '10 minutes' THEN
            -- H-2: IN-FLIGHT GUARD, evaluated BEFORE the due_at rotation on purpose.
            --
            -- create-razorpay-order claims the row with a CAS (created -> pending, with
            -- provider_order_id still NULL), then calls the gateway, and only afterwards persists
            -- provider_order_id. While that attempt is in flight this row is indistinguishable
            -- from a stale unlinked order whose due_at has already passed. Expiring, superseding
            -- or rewriting it here is fatal: the final persist requires
            -- "status = 'pending' AND provider_order_id IS NULL", so it updates zero rows, the
            -- edge function returns 500 without the gateway order id, and nobody can ever
            -- associate that Razorpay order with a database row again.
            --
            -- updated_at is bumped both by the CAS and by every error revert, so it marks the
            -- start of the current attempt. Until the attempt can no longer be running, the row is
            -- left completely untouched and the caller is told to retry — the same contract as the
            -- 409 "Payment order creation is currently in progress" the edge function already
            -- returns. No row mutation happens here, so there is nothing to roll back.
            RAISE EXCEPTION 'A balance payment order for booking % is currently being created. Please retry in a moment.',
                p_booking_id
                USING ERRCODE = '40001';
        ELSIF v_existing_order.status = 'pending'::public.payment_order_status THEN
            -- H-2: ABANDONED-ATTEMPT RECOVERY (outside the in-flight window).
            --
            -- A pending row without a provider_order_id older than the in-flight window can only
            -- mean the edge function died between claiming the row and persisting the gateway
            -- order id. This is safe to retire locally because every failure path in
            -- create-razorpay-order reverts the row to 'created', and its only remaining failure
            -- (failed persist) answers 500 WITHOUT the gateway order id — no client ever received
            -- an id for a gateway order that was created but never persisted, so such an order can
            -- never be paid. A new attempt gets a new row, so a hung worker can never attach its
            -- late gateway id to a different attempt.
            UPDATE public.payment_orders
            SET status = 'expired'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_existing_order.id;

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
                'booking_balance'::public.payment_order_purpose,
                v_outstanding_balance,
                v_booking.currency,
                'created'::public.payment_order_status,
                'razorpay',
                v_due_at
            ) RETURNING id INTO v_payment_order_id;
        ELSIF v_existing_order.due_at <= now() THEN
            UPDATE public.payment_orders
            SET status = 'expired'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_existing_order.id;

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
                'booking_balance'::public.payment_order_purpose,
                v_outstanding_balance,
                v_booking.currency,
                'created'::public.payment_order_status,
                'razorpay',
                v_due_at
            ) RETURNING id INTO v_payment_order_id;
        ELSE
            -- No gateway instrument exists yet -> refreshing amount and due_at cannot desynchronise
            -- anything, and prevents duplicate payable orders.
            UPDATE public.payment_orders
            SET amount = v_outstanding_balance,
                due_at = v_due_at,
                updated_at = now()
            WHERE id = v_existing_order.id
              AND provider_order_id IS NULL;

            v_payment_order_id := v_existing_order.id;
        END IF;
    ELSE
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
            'booking_balance'::public.payment_order_purpose,
            v_outstanding_balance,
            v_booking.currency,
            'created'::public.payment_order_status,
            'razorpay',
            v_due_at
        ) RETURNING id INTO v_payment_order_id;
    END IF;

    -- H-1: report the amount of the order that actually exists after the writes above, read back
    -- by id. Only this is correct for every branch: the unlinked refresh path has just rewritten
    -- the amount, a new/superseded order carries the current outstanding balance, and a
    -- provider-linked order must keep reporting its immutable gateway amount (the stale
    -- v_existing_order snapshot reported the pre-UPDATE amount on the refresh path).
    SELECT po.amount INTO v_selected_amount
    FROM public.payment_orders po
    WHERE po.id = v_payment_order_id;

    RETURN jsonb_build_object(
        'payment_order_id', v_payment_order_id,
        'booking_id', v_booking.id,
        'booking_number', v_booking.booking_number,
        'purpose', 'booking_balance',
        'amount', v_selected_amount,
        'currency', v_booking.currency,
        'due_at', v_due_at,
        'status', 'created'
    );
END;
$function$
