-- =============================================================================
-- Migration: 072_fix_balance_payment_order_amount_immutability.sql
--
-- Purpose:
--   Fix B-2 — Razorpay balance payment order amount desynchronisation.
--
-- Problem (migration 062 definition still deployed):
--   create_booking_balance_payment_order() reused an open booking_balance order by
--   executing:
--       UPDATE payment_orders SET amount = v_outstanding_balance, due_at = v_due_at
--   even when that row already carried a non-null provider_order_id. The stored
--   amount then no longer matched the Razorpay order it pointed at. A customer
--   already inside Checkout paid the OLD gateway amount, the webhook's exact-paise
--   comparison (against the mutated local amount) rejected the event with HTTP 400,
--   confirm_booking_payment() raised on the p_verified_amount != v_order.amount
--   guard BEFORE inserting any payment_transactions row, and no refund was queued.
--   Captured customer funds could therefore be recorded nowhere.
--
-- Fix (this migration):
--   1. create_booking_balance_payment_order()
--        - provider_order_id IS NULL  -> amount/due_at may be refreshed (no gateway
--          instrument exists yet, so nothing can desynchronise).
--        - provider_order_id NOT NULL -> the row is a frozen financial instrument:
--          amount is NEVER mutated and provider_order_id is NEVER cleared. Only the
--          advisory due_at window may be extended (it does not change the gateway order).
--          * same obligation amount  -> reuse as-is.
--          * changed obligation      -> locally expire the row (it remains payable at
--            the gateway, which is why reconciliation below is required) and insert a
--            brand-new order row. The old row keeps its original amount and provider
--            id so a late capture still matches the webhook and the confirmation RPC.
--          * pending row with no provider id -> an in-flight gateway creation. It is never
--            expired, superseded or mutated while the attempt can still be running; the
--            caller gets a retryable 40001 instead (see H-2 below).
--        - the response now reports the amount read back from the row it selected, so a
--          refreshed unlinked order returns its NEW amount and a provider-linked order
--          keeps returning its immutable gateway amount (see H-1 below).
--   3. expire_stale_payment_orders()
--        - H-2 companion: the stale-order sweeper must not expire a pending order that is
--          still inside its gateway-creation window, otherwise it defeats the guard above.
--   2. confirm_booking_payment()
--        - H-3: acquires its locks in the canonical order booking -> payment_order (the order's
--          booking_id is read without a lock first and revalidated after both locks are held)
--          instead of payment_order -> booking. This removes the 40P01 deadlock against
--          create_booking_balance_payment_order() and cancel_booking_and_calculate_refund(),
--          which both lock the booking row first. That covers every purpose that carries a
--          booking_id: booking_advance, booking_balance and prepone_fee.
--        - booking_balance branch now computes the pre-capture outstanding obligation,
--          records the full captured amount in payment_transactions (money that was
--          really received is never rejected), and queues an automatic refund for any
--          EXCESS over the current outstanding balance using the existing refunds
--          lifecycle. This makes a late capture against a superseded / immutable order
--          safe: it is either applied to a genuine obligation or refunded in full or
--          in part, and it is always auditable.
--
-- Unchanged on purpose:
--   - confirm_booking_payment purposes with no booking relationship (kundli,
--     subscription) are byte-for-byte the 070 implementation, and the advance and
--     prepone branches keep their 070 body — only the shared pre-lock step changed.
--   - Advance percentages, pricing, completion rules, Remote LiveKit access rules,
--     RLS, ownership checks and function grants are untouched.
--   - No historical booking, payment_transaction, refund or Razorpay order is modified.
--
-- NOTE: FORWARD-ONLY MIGRATION. DO NOT APPLY AUTOMATICALLY.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.create_booking_balance_payment_order(
    p_booking_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.create_booking_balance_payment_order(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_booking_balance_payment_order(UUID) TO authenticated, service_role, postgres;


CREATE OR REPLACE FUNCTION public.confirm_booking_payment(
    p_payment_order_id UUID,
    p_provider_payment_id TEXT,
    p_verified_amount NUMERIC,
    p_provider_signature TEXT DEFAULT NULL,
    p_raw_response JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_order RECORD;
    v_booking RECORD;
    v_lock_hint RECORD;
    v_pandit RECORD;
    v_policy RECORD;
    v_kundli RECORD;
    v_subscription RECORD;
    v_active_sub RECORD;
    v_reschedule RECORD;
    v_existing_tx RECORD;
    v_existing_refund RECORD;
    v_transaction_id UUID;
    v_refund_id UUID;
    v_result JSONB;
    v_dow INTEGER;
    v_start_time TIME;
    v_end_time TIME;
    v_starts_at TIMESTAMPTZ;
    v_ends_at TIMESTAMPTZ;
    v_gateway_event_at TIMESTAMPTZ := NULL;
    v_effective_paid_at TIMESTAMPTZ;
    v_effective_due_at TIMESTAMPTZ;
    v_is_overdue BOOLEAN := false;
    v_can_confirm BOOLEAN := false;
    v_can_approve BOOLEAN := false;
    v_is_timeout_recovery BOOLEAN := false;
    v_is_subscription_cancelled BOOLEAN := false;
    -- B-2 reconciliation state (booking_balance only)
    v_balance_line_items_total NUMERIC(12,2) := 0;
    v_balance_total_amount NUMERIC(12,2) := 0;
    v_paid_before_capture NUMERIC(12,2) := 0;
    v_refunded_before_capture NUMERIC(12,2) := 0;
    v_outstanding_before_capture NUMERIC(12,2) := 0;
    v_excess_amount NUMERIC(12,2) := 0;
BEGIN
    -- 1. Input Validation: Verified captured amount is strictly required and positive
    IF p_payment_order_id IS NULL OR p_provider_payment_id IS NULL OR p_verified_amount IS NULL THEN
        RAISE EXCEPTION 'Payment order ID, provider payment ID, and verified captured amount are strictly required.';
    END IF;

    IF p_verified_amount <= 0 THEN
        RAISE EXCEPTION 'Verified payment amount must be strictly greater than zero.';
    END IF;

    -- 2. Canonical lock order for booking_balance payment operations:
    --        booking row -> payment order row -> payment/refund rows
    --
    --    H-3: this function used to lock the payment order first and the booking row second,
    --    which is the exact inverse of create_booking_balance_payment_order() and of
    --    cancel_booking_and_calculate_refund() (both lock the booking row first). A concurrent
    --    balance-order creation and captured-payment confirmation on the same booking therefore
    --    deadlocked with 40P01 and rolled one of them back. The booking id is only known from the
    --    order row, so it is read WITHOUT a lock first, the booking row is locked, and only then
    --    is the order row locked and the hint revalidated against it. No lock is removed.
    --
    --    Covers booking_advanced AND booking_balance. booking_advance used to keep the 070
    --    order-first sequence, but that is the exact inverse of cancel_booking_and_calculate_refund()
    --    (booking row first, then UPDATE payment_orders) and it deadlocked for real: a customer
    --    cancelling a payment_pending booking while the advance capture is being confirmed produced
    --    40P01 "while locking tuple ... in relation bookings" inside the CASE branch below.
    --
    --    expire_stale_payment_orders() was the only other order-first path, so it was changed in the
    --    same migration to lock the owning booking before the payment order (see the comment there).
    --    With both changed, every function that touches a booking + payment order pair takes the
    --    booking row first.
    --
    --    prepone_fee belongs to the same class and is covered here too: the prepone branch used to
    --    reach its booking row (first statement after this step) only after 2b had locked the order,
    --    which is the inverse of cancel_booking_and_calculate_refund() — that function locks the
    --    booking and then runs UPDATE payment_orders WHERE booking_id, which includes created and
    --    pending prepone fee orders. Reproduced as 40P01 in the prepone branch before this hint was
    --    extended (see supabase/tests/prepone_fee_lock_order_test.sh). kundli and subscription orders
    --    have no booking_id, so this branch never locks a booking for them.
    SELECT po.booking_id, po.purpose INTO v_lock_hint
    FROM public.payment_orders po
    WHERE po.id = p_payment_order_id;

    IF FOUND
       AND v_lock_hint.booking_id IS NOT NULL
       AND v_lock_hint.purpose IN ('booking_advance'::public.payment_order_purpose,
                                   'booking_balance'::public.payment_order_purpose,
                                   'prepone_fee'::public.payment_order_purpose) THEN
        SELECT * INTO v_booking
        FROM public.bookings
        WHERE id = v_lock_hint.booking_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Booking % not found.', v_lock_hint.booking_id;
        END IF;
    END IF;

    -- 2b. Fetch & Lock Payment Order FOR UPDATE (Level 2 in the hierarchy, after the booking row;
    --     purposes without a booking_id such as kundli/subscription keep their previous behaviour)
    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = p_payment_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment order % not found.', p_payment_order_id;
    END IF;

    -- 2c. Revalidate the unlocked hint now that both rows are locked. booking_id and purpose are
    --     immutable on payment_orders, so this can only trip if that ever changes; a retryable
    --     error is used instead of silently falling back to locking the booking after the order.
    IF v_order.booking_id IS DISTINCT FROM v_lock_hint.booking_id
       OR v_order.purpose IS DISTINCT FROM v_lock_hint.purpose THEN
        RAISE EXCEPTION 'Payment order % changed while it was being confirmed. Please retry.',
            p_payment_order_id
            USING ERRCODE = '40001';
    END IF;

    -- Strict Exact Amount Validation: Prevents both underpayments and overpayments
    IF p_verified_amount != v_order.amount THEN
        RAISE EXCEPTION 'Verified captured amount (%) does not match payment order obligation amount (%).',
            p_verified_amount, v_order.amount;
    END IF;

    IF p_raw_response IS NOT NULL AND (p_raw_response->>'created_at') IS NOT NULL THEN
        BEGIN
            v_gateway_event_at := to_timestamp((p_raw_response->>'created_at')::double precision);
        EXCEPTION WHEN OTHERS THEN
            v_gateway_event_at := NULL;
        END;
    ELSE
        v_gateway_event_at := NULL;
    END IF;

    -- Evaluate effective payment event time and authoritative deadline
    v_effective_paid_at := COALESCE(v_gateway_event_at, now());
    v_effective_due_at := COALESCE(v_order.due_at, v_order.created_at + interval '30 minutes');
    v_is_overdue := (v_effective_paid_at > v_effective_due_at);

    -- 3. AST-07 Lock Hierarchy: For subscription orders, acquire per-customer advisory lock
    IF v_order.purpose = 'subscription' THEN
        SELECT * INTO v_subscription
        FROM public.astrology_subscriptions
        WHERE id = v_order.subscription_id
        FOR UPDATE;

        IF FOUND THEN
            IF v_subscription.status = 'cancelled' THEN
                v_is_subscription_cancelled := true;
            END IF;

            IF v_subscription.customer_id IS NOT NULL THEN
                PERFORM pg_advisory_xact_lock(
                    hashtext('astrology_subscription_customer:' || v_subscription.customer_id::text)
                );
            END IF;
        END IF;
    END IF;

    -- 4. Check for Existing Captured Transaction by Provider Payment ID
    SELECT * INTO v_existing_tx
    FROM public.payment_transactions
    WHERE provider_payment_id = p_provider_payment_id;

    -- Reject cross-order payment ID collision
    IF v_existing_tx.id IS NOT NULL AND v_existing_tx.payment_order_id != p_payment_order_id THEN
        RAISE EXCEPTION 'Provider payment ID % is already registered to a different payment order (%).',
            p_provider_payment_id, v_existing_tx.payment_order_id;
    END IF;

    -- 5. Strict Idempotency Check: Already Paid Order
    IF v_order.status = 'paid'::public.payment_order_status THEN
        IF v_existing_tx.id IS NULL THEN
            RAISE EXCEPTION 'Payment order is marked paid but no corresponding transaction exists for provider payment ID %.',
                p_provider_payment_id;
        END IF;

        IF v_order.purpose IN ('booking_advance', 'booking_balance') AND v_order.booking_id IS NOT NULL THEN
            SELECT * INTO v_booking FROM public.bookings WHERE id = v_order.booking_id;
            RETURN jsonb_build_object(
                'status', 'already_confirmed',
                'purpose', v_order.purpose,
                'payment_order_id', v_order.id,
                'booking_id', v_booking.id,
                'booking_number', v_booking.booking_number,
                'payment_transaction_id', v_existing_tx.id,
                'confirmed_at', COALESCE(v_booking.confirmed_at, v_existing_tx.paid_at)
            );
        ELSIF v_order.purpose = 'prepone_fee' AND v_order.booking_id IS NOT NULL THEN
            SELECT * INTO v_booking FROM public.bookings WHERE id = v_order.booking_id;
            SELECT * INTO v_reschedule 
            FROM public.booking_reschedule_requests 
            WHERE (payment_order_id = v_order.id
                   OR (payment_order_id IS NULL AND booking_id = v_booking.id AND change_type = 'prepone' AND fee_amount = v_order.amount))
            ORDER BY (payment_order_id = v_order.id) DESC, created_at DESC 
            LIMIT 1;

            RETURN jsonb_build_object(
                'status', 'already_confirmed',
                'purpose', 'prepone_fee',
                'payment_order_id', v_order.id,
                'booking_id', v_booking.id,
                'booking_number', v_booking.booking_number,
                'reschedule_request_id', v_reschedule.id,
                'reschedule_status', COALESCE(v_reschedule.status::text, 'unknown'),
                'payment_transaction_id', v_existing_tx.id,
                'paid_at', v_existing_tx.paid_at
            );
        ELSIF v_order.purpose = 'kundli' AND v_order.kundli_order_id IS NOT NULL THEN
            SELECT * INTO v_kundli FROM public.kundli_orders WHERE id = v_order.kundli_order_id;
            RETURN jsonb_build_object(
                'status', 'already_confirmed',
                'purpose', v_order.purpose,
                'payment_order_id', v_order.id,
                'kundli_order_id', v_kundli.id,
                'order_number', v_kundli.order_number,
                'payment_transaction_id', v_existing_tx.id,
                'paid_at', v_existing_tx.paid_at
            );
        ELSIF v_order.purpose = 'subscription' AND v_order.subscription_id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'status', 'already_confirmed',
                'purpose', 'subscription',
                'payment_order_id', v_order.id,
                'subscription_id', v_subscription.id,
                'subscription_status', v_subscription.status,
                'duration_days', v_order.duration_days,
                'starts_at', v_subscription.starts_at,
                'ends_at', v_subscription.ends_at,
                'payment_transaction_id', v_existing_tx.id,
                'paid_at', v_existing_tx.paid_at
            );
        ELSE
            RAISE EXCEPTION 'Unsupported or unhandled payment order purpose for idempotent resolution: %', v_order.purpose;
        END IF;
    END IF;

    -- 6. AST-P02 Idempotency Check: Cancelled or Expired order with already-recorded transaction
    IF v_existing_tx.id IS NOT NULL AND
       (v_order.status IN ('cancelled', 'expired') OR v_is_subscription_cancelled) THEN
        SELECT * INTO v_existing_refund
        FROM public.refunds
        WHERE payment_transaction_id = v_existing_tx.id
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_existing_refund.id IS NOT NULL THEN
            IF v_existing_refund.status IN ('requested'::public.refund_status, 'processing'::public.refund_status) THEN
                RETURN jsonb_build_object(
                    'status', 'refund_already_queued',
                    'purpose', v_order.purpose,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_existing_tx.id,
                    'refund_id', v_existing_refund.id,
                    'refund_status', v_existing_refund.status,
                    'amount_refunded', v_existing_refund.amount,
                    'message', 'Refund is already queued or processing for captured payment on expired or cancelled order.'
                );
            ELSIF v_existing_refund.status = 'processed'::public.refund_status THEN
                RETURN jsonb_build_object(
                    'status', 'already_refunded',
                    'purpose', v_order.purpose,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_existing_tx.id,
                    'refund_id', v_existing_refund.id,
                    'refund_status', v_existing_refund.status,
                    'amount_refunded', v_existing_refund.amount,
                    'message', 'Payment was previously captured and refund has already been processed for expired or cancelled order.'
                );
            ELSIF v_existing_refund.status = 'failed'::public.refund_status THEN
                UPDATE public.refunds
                SET status = 'requested'::public.refund_status,
                    reason = 'Retry refund for previously failed refund obligation on expired or cancelled order.',
                    updated_at = now()
                WHERE id = v_existing_refund.id;

                v_refund_id := v_existing_refund.id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', v_order.purpose,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_existing_tx.id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', v_existing_refund.amount,
                    'is_retry', true,
                    'message', 'Re-queued existing refund record for retry on expired or cancelled order.'
                );
            END IF;
        ELSE
            IF v_is_overdue OR v_order.status = 'cancelled'::public.payment_order_status OR v_order.purpose NOT IN ('booking_advance', 'prepone_fee') THEN
                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_existing_tx.id,
                    NULL,
                    v_existing_tx.amount,
                    'Automatic recovery refund: captured payment missing refund obligation for expired or cancelled order.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', v_order.purpose,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_existing_tx.id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', v_existing_tx.amount,
                    'is_recovered', true,
                    'message', 'Recovered missing refund obligation for previously captured payment on expired or cancelled order.'
                );
            END IF;
        END IF;
    END IF;

    -- 7. Validate Order Status is Transitionable
    IF v_order.status NOT IN ('created', 'pending', 'expired', 'cancelled') THEN
        RAISE EXCEPTION 'Payment order % is in % status and cannot be confirmed.',
            p_payment_order_id, v_order.status;
    END IF;

    -- 8. Record Gateway Charge / Capture in payment_transactions
    IF v_existing_tx.id IS NOT NULL THEN
        UPDATE public.payment_transactions
        SET status = 'captured'::public.payment_transaction_status,
            amount = p_verified_amount,
            paid_at = COALESCE(v_gateway_event_at, paid_at, now()),
            provider_signature = COALESCE(p_provider_signature, provider_signature),
            raw_response = COALESCE(p_raw_response, raw_response)
        WHERE id = v_existing_tx.id
        RETURNING id INTO v_transaction_id;
    ELSE
        INSERT INTO public.payment_transactions (
            payment_order_id,
            provider_payment_id,
            provider_signature,
            amount,
            status,
            paid_at,
            raw_response
        ) VALUES (
            p_payment_order_id,
            p_provider_payment_id,
            p_provider_signature,
            p_verified_amount,
            'captured'::public.payment_transaction_status,
            COALESCE(v_gateway_event_at, now()),
            p_raw_response
        ) RETURNING id INTO v_transaction_id;
    END IF;

    -- 9. Execute Business State Transitions Branched by Purpose
    CASE v_order.purpose
        -- ------------------------------------------------------------
        -- A. booking_advance: Confirms initial booking
        -- ------------------------------------------------------------
        WHEN 'booking_advance' THEN
            IF v_order.booking_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose booking_advance must have an associated booking_id.';
            END IF;

            SELECT * INTO v_booking
            FROM public.bookings
            WHERE id = v_order.booking_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Booking % not found.', v_order.booking_id;
            END IF;

            v_can_confirm := false;
            v_is_timeout_recovery := false;

            IF (NOT v_is_overdue)
               AND (v_order.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status, 'expired'::public.payment_order_status))
               AND (v_booking.status = 'payment_pending'::public.booking_status
                    OR (v_booking.status = 'cancelled'::public.booking_status
                        AND v_booking.cancellation_reason = 'payment_timeout'))
               AND (v_booking.confirmed_at IS NULL)
               AND (NOT EXISTS (SELECT 1 FROM public.booking_cancellations WHERE booking_id = v_booking.id))
               AND (v_booking.scheduled_start_at > now()) THEN

                SELECT * INTO v_pandit
                FROM public.pandit_profiles
                WHERE id = v_booking.pandit_id
                FOR UPDATE;

                v_dow := EXTRACT(DOW FROM (v_booking.scheduled_start_at AT TIME ZONE 'Asia/Kolkata'))::INTEGER;
                v_start_time := (v_booking.scheduled_start_at AT TIME ZONE 'Asia/Kolkata')::TIME;
                v_end_time := (v_booking.scheduled_end_at AT TIME ZONE 'Asia/Kolkata')::TIME;

                IF EXISTS (
                    SELECT 1 FROM public.pandit_availability_rules
                    WHERE pandit_id = v_booking.pandit_id
                      AND day_of_week = v_dow
                      AND is_active = true
                      AND start_time <= v_start_time
                      AND end_time >= v_end_time
                ) AND NOT EXISTS (
                    SELECT 1 FROM public.pandit_unavailability_blocks
                    WHERE pandit_id = v_booking.pandit_id
                      AND v_booking.scheduled_start_at < ends_at
                      AND v_booking.scheduled_end_at > starts_at
                ) AND NOT EXISTS (
                    SELECT 1 FROM public.bookings b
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
                      AND b.scheduled_start_at < v_booking.scheduled_end_at
                      AND b.scheduled_end_at > v_booking.scheduled_start_at
                ) THEN
                    v_can_confirm := true;
                    IF v_booking.status = 'cancelled'::public.booking_status THEN
                        v_is_timeout_recovery := true;
                    END IF;
                END IF;
            END IF;

            IF v_can_confirm THEN
                UPDATE public.payment_orders
                SET status = 'paid'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.bookings
                SET status = 'confirmed'::public.booking_status,
                    confirmed_at = now(),
                    cancellation_reason = NULL,
                    cancelled_at = NULL,
                    updated_at = now()
                WHERE id = v_booking.id;

                v_result := jsonb_build_object(
                    'status', 'confirmed',
                    'purpose', 'booking_advance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'amount_paid', p_verified_amount,
                    'payment_transaction_id', v_transaction_id,
                    'is_timeout_recovery', v_is_timeout_recovery,
                    'confirmed_at', now()
                );
            ELSE
                IF v_order.status != 'cancelled'::public.payment_order_status THEN
                    UPDATE public.payment_orders
                    SET status = 'expired'::public.payment_order_status,
                        updated_at = now()
                    WHERE id = v_order.id;
                END IF;

                IF v_booking.status = 'payment_pending'::public.booking_status THEN
                    UPDATE public.bookings
                    SET status = 'cancelled'::public.booking_status,
                        cancellation_reason = CASE
                            WHEN v_is_overdue THEN 'payment_timeout'
                            ELSE 'booking_conflict'
                        END,
                        cancelled_at = now(),
                        updated_at = now()
                    WHERE id = v_booking.id;
                END IF;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    CASE 
                        WHEN v_is_overdue THEN 'Payment captured after booking advance deadline expired: automatic full refund queued.'
                        WHEN v_booking.scheduled_start_at <= now() THEN 'Ritual scheduled start time has already passed: automatic full refund queued.'
                        WHEN v_order.status = 'cancelled'::public.payment_order_status
                             OR EXISTS (SELECT 1 FROM public.booking_cancellations WHERE booking_id = v_booking.id)
                             OR (v_booking.status = 'cancelled'::public.booking_status AND (v_booking.cancellation_reason IS NULL OR v_booking.cancellation_reason != 'payment_timeout'))
                             THEN 'Booking was explicitly cancelled: automatic full refund queued.'
                        ELSE 'Time slot was reserved by another booking: automatic full refund queued.'
                    END,
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'booking_advance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', CASE 
                        WHEN v_is_overdue THEN 'Payment captured after checkout deadline expired. Full refund has been queued automatically.'
                        WHEN v_booking.scheduled_start_at <= now() THEN 'Ritual scheduled start time has already passed. Full refund has been queued automatically.'
                        WHEN v_order.status = 'cancelled'::public.payment_order_status
                             OR EXISTS (SELECT 1 FROM public.booking_cancellations WHERE booking_id = v_booking.id)
                             OR (v_booking.status = 'cancelled'::public.booking_status AND (v_booking.cancellation_reason IS NULL OR v_booking.cancellation_reason != 'payment_timeout'))
                             THEN 'Booking was cancelled. Full refund has been queued automatically.'
                        ELSE 'Time slot was no longer available when payment arrived. Full refund has been queued automatically.'
                    END
                );
            END IF;

        -- ------------------------------------------------------------
        -- B. booking_balance: Settles remaining dakshina balance
        -- ------------------------------------------------------------
        WHEN 'booking_balance' THEN
            IF v_order.booking_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose booking_balance must have an associated booking_id.';
            END IF;

            SELECT * INTO v_booking
            FROM public.bookings
            WHERE id = v_order.booking_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Booking % not found.', v_order.booking_id;
            END IF;

            -- If the booking was cancelled before this balance payment was confirmed,
            -- queue an automatic full refund so customer funds are never orphaned.
            IF v_booking.status = 'cancelled'::public.booking_status THEN
                UPDATE public.payment_orders
                SET status = 'cancelled'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Booking was already cancelled when balance payment arrived: automatic full refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'booking_balance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Booking was cancelled. Balance payment has been queued for automatic refund.'
                );
            END IF;

            -- If the booking was already completed by the pandit,
            -- queue an automatic full refund because balance had already been cleared.
            IF v_booking.status = 'completed'::public.booking_status THEN
                UPDATE public.payment_orders
                SET status = 'cancelled'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Booking was already completed when balance payment arrived: automatic full refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'booking_balance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Booking is already completed. Balance payment has been queued for automatic refund.'
                );
            END IF;

            IF v_booking.status NOT IN ('confirmed', 'upcoming', 'in_progress', 'rescheduled') THEN
                RAISE EXCEPTION 'Booking must be in confirmed/active state to pay balance (current state: %).', v_booking.status;
            END IF;

            -- -----------------------------------------------------------------
            -- B-2 excess-capture reconciliation.
            --
            -- A balance order that already had a Razorpay order id can never have its
            -- amount changed again (see create_booking_balance_payment_order), but it may
            -- still be superseded locally while the gateway order remains payable. A late
            -- capture therefore always matches its own immutable order amount and reaches
            -- this branch, where we must decide how much of it the booking actually owed.
            --
            -- The captured money is ALWAYS recorded in payment_transactions (step 8); any
            -- portion exceeding the pre-capture obligation is queued for refund through the
            -- existing refunds lifecycle. Nothing is silently retained and nothing is
            -- rejected into the void.
            --
            -- calculate_booking_balance() would already include the transaction inserted in
            -- step 8, so mirror its arithmetic while excluding this capture.
            SELECT COALESCE(SUM(total_price), 0) INTO v_balance_line_items_total
            FROM public.booking_line_items
            WHERE booking_id = v_booking.id;

            v_balance_total_amount := v_balance_line_items_total;
            IF v_balance_total_amount = 0 AND v_booking.total_amount > 0 THEN
                v_balance_total_amount := v_booking.total_amount;
            END IF;

            SELECT COALESCE(SUM(pt.amount), 0) INTO v_paid_before_capture
            FROM public.payment_transactions pt
            JOIN public.payment_orders po ON po.id = pt.payment_order_id
            WHERE po.booking_id = v_booking.id
              AND pt.status IN ('captured'::public.payment_transaction_status,
                                'refunded'::public.payment_transaction_status,
                                'partially_refunded'::public.payment_transaction_status)
              AND pt.id <> v_transaction_id;

            SELECT COALESCE(SUM(r.amount), 0) INTO v_refunded_before_capture
            FROM public.refunds r
            JOIN public.payment_transactions pt ON pt.id = r.payment_transaction_id
            JOIN public.payment_orders po ON po.id = pt.payment_order_id
            WHERE po.booking_id = v_booking.id
              AND r.status = 'processed'::public.refund_status;

            v_outstanding_before_capture := GREATEST(
                v_balance_total_amount - (v_paid_before_capture - v_refunded_before_capture),
                0
            );
            v_excess_amount := GREATEST(p_verified_amount - v_outstanding_before_capture, 0);

            -- Nothing was owed at capture time (e.g. the balance was settled through another
            -- order while this superseded gateway order stayed payable). Record the capture and
            -- refund it in full rather than absorbing it.
            IF v_outstanding_before_capture <= 0 THEN
                UPDATE public.payment_orders
                SET status = 'cancelled'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Balance capture exceeded the outstanding balance (no obligation remained at capture time, superseded or already settled order ' || COALESCE(v_order.provider_order_id, 'n/a') || '): automatic full refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'booking_balance',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_paid', p_verified_amount,
                    'amount_applied', 0.00,
                    'excess_amount', p_verified_amount,
                    'amount_refunded', p_verified_amount,
                    'message', 'No outstanding balance remained when this balance payment was captured. Full refund has been queued automatically.'
                );
            END IF;

            -- Mark payment order paid without mutating original booking allocation
            UPDATE public.payment_orders
            SET status = 'paid'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_order.id;

            -- balance_amount is the original booking allocation.
            -- Do not modify it after a balance payment to preserve chk_bookings_amount_arithmetic.
            UPDATE public.bookings
            SET updated_at = now()
            WHERE id = v_booking.id;

            -- Partially excess capture: the obligation is settled by the portion owed, and the
            -- remainder is queued for refund. Both amounts stay explicit and auditable.
            IF v_excess_amount > 0 THEN
                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    v_excess_amount,
                    'Excess balance capture over the outstanding balance at capture time (superseded or immutable order ' || COALESCE(v_order.provider_order_id, 'n/a') || '): automatic partial refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;
            END IF;

            v_result := jsonb_build_object(
                'status',
                    CASE
                        WHEN v_excess_amount > 0 THEN 'balance_paid_excess_refund_queued'
                        ELSE 'balance_paid'
                    END,
                'purpose', 'booking_balance',
                'booking_id', v_booking.id,
                'booking_number', v_booking.booking_number,
                'amount_paid', p_verified_amount,
                'amount_applied', p_verified_amount - v_excess_amount,
                'outstanding_before_capture', v_outstanding_before_capture,
                'excess_amount', v_excess_amount,
                'refund_id', v_refund_id,
                'refund_status',
                    CASE WHEN v_excess_amount > 0 THEN 'requested' ELSE NULL END,
                'payment_transaction_id', v_transaction_id,
                'paid_at', now()
            );

        -- ------------------------------------------------------------
        -- C. prepone_fee: Confirms administrative reschedule fee
        -- ------------------------------------------------------------
        WHEN 'prepone_fee' THEN
            IF v_order.booking_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose prepone_fee must have an associated booking_id.';
            END IF;

            SELECT * INTO v_booking
            FROM public.bookings
            WHERE id = v_order.booking_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Booking % not found.', v_order.booking_id;
            END IF;

            SELECT * INTO v_reschedule
            FROM public.booking_reschedule_requests
            WHERE (payment_order_id = v_order.id
                   OR (payment_order_id IS NULL AND booking_id = v_booking.id AND change_type = 'prepone' AND fee_amount = p_verified_amount))
            ORDER BY (payment_order_id = v_order.id) DESC, created_at DESC
            LIMIT 1
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'No matching prepone reschedule request found for payment order %.', v_order.id;
            END IF;

            IF v_reschedule.status != 'requested'::public.reschedule_request_status THEN
                RAISE EXCEPTION 'Reschedule request is not in requested status (current status: %).', v_reschedule.status;
            END IF;

            IF v_booking.status NOT IN ('confirmed', 'upcoming', 'rescheduled') THEN
                RAISE EXCEPTION 'Associated booking is not in an active, confirmable state (current status: %).', v_booking.status;
            END IF;

            IF v_is_overdue OR v_reschedule.requested_start_at <= now() THEN
                UPDATE public.payment_orders
                SET status = 'expired'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.booking_reschedule_requests
                SET status = 'expired'::public.reschedule_request_status,
                    updated_at = now()
                WHERE id = v_reschedule.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    CASE 
                        WHEN v_is_overdue THEN 'Prepone fee payment captured after checkout window expired: automatic fee refund queued.'
                        ELSE 'Requested reschedule start time has already passed: automatic fee refund queued.'
                    END,
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'prepone_fee',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'reschedule_request_id', v_reschedule.id,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Requested reschedule start time has already passed. Reschedule fee refund has been queued automatically.'
                );
            END IF;

            IF v_reschedule.requested_end_at <= v_reschedule.requested_start_at THEN
                RAISE EXCEPTION 'Requested reschedule end time must be strictly after start time.';
            END IF;

            IF v_reschedule.payment_order_id IS NULL THEN
                IF (SELECT count(*) FROM public.booking_reschedule_requests WHERE booking_id = v_booking.id AND status = 'requested'::public.reschedule_request_status) > 1 THEN
                    RAISE EXCEPTION 'Multiple ambiguous pending reschedule requests exist for booking %. Cannot associate payment order % safely.',
                        v_booking.id, v_order.id;
                END IF;
            END IF;

            SELECT * INTO v_pandit
            FROM public.pandit_profiles
            WHERE id = v_booking.pandit_id
            FOR UPDATE;

            v_dow := EXTRACT(DOW FROM (v_reschedule.requested_start_at AT TIME ZONE 'Asia/Kolkata'))::INTEGER;
            v_start_time := (v_reschedule.requested_start_at AT TIME ZONE 'Asia/Kolkata')::TIME;
            v_end_time := (v_reschedule.requested_end_at AT TIME ZONE 'Asia/Kolkata')::TIME;

            IF NOT EXISTS (
                SELECT 1 FROM public.pandit_availability_rules
                WHERE pandit_id = v_booking.pandit_id
                  AND day_of_week = v_dow
                  AND is_active = true
                  AND start_time <= v_start_time
                  AND end_time >= v_end_time
            ) OR EXISTS (
                SELECT 1 FROM public.pandit_unavailability_blocks
                WHERE pandit_id = v_booking.pandit_id
                  AND v_reschedule.requested_start_at < ends_at
                  AND v_reschedule.requested_end_at > starts_at
            ) THEN
                UPDATE public.payment_orders
                SET status = 'expired'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.booking_reschedule_requests
                SET status = 'rejected'::public.reschedule_request_status,
                    updated_at = now()
                WHERE id = v_reschedule.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Pandit is not available during requested reschedule time window: automatic fee refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'prepone_fee',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'reschedule_request_id', v_reschedule.id,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Pandit is not available at requested reschedule slot. Reschedule fee refund has been queued automatically.'
                );
            END IF;

            IF EXISTS (
                SELECT 1 FROM public.bookings b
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
                  AND b.scheduled_start_at < v_reschedule.requested_end_at
                  AND b.scheduled_end_at > v_reschedule.requested_start_at
            ) THEN
                UPDATE public.payment_orders
                SET status = 'expired'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.booking_reschedule_requests
                SET status = 'rejected'::public.reschedule_request_status,
                    updated_at = now()
                WHERE id = v_reschedule.id;

                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Requested reschedule window conflicts with an existing booking: automatic fee refund queued.',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                RETURN jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'prepone_fee',
                    'booking_id', v_booking.id,
                    'booking_number', v_booking.booking_number,
                    'reschedule_request_id', v_reschedule.id,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Requested reschedule slot was no longer available when fee payment arrived. Fee refund has been queued automatically.'
                );
            END IF;

            UPDATE public.payment_orders
            SET status = 'paid'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_order.id;

            UPDATE public.bookings
            SET scheduled_start_at = v_reschedule.requested_start_at,
                scheduled_end_at = v_reschedule.requested_end_at,
                reschedule_count = v_booking.reschedule_count + 1,
                status = 'rescheduled'::public.booking_status,
                updated_at = now()
            WHERE id = v_booking.id;

            UPDATE public.booking_reschedule_requests
            SET status = 'approved'::public.reschedule_request_status,
                approved_at = now(),
                payment_order_id = COALESCE(payment_order_id, v_order.id),
                updated_at = now()
            WHERE id = v_reschedule.id;

            -- Refresh due_at for open balance order
            UPDATE public.payment_orders
            SET due_at = CASE 
                    WHEN v_reschedule.requested_start_at - interval '24 hours' <= now() THEN
                        now() + interval '30 minutes'
                    ELSE GREATEST(now() + interval '30 minutes', v_reschedule.requested_start_at - interval '24 hours')
                END,
                updated_at = now()
            WHERE booking_id = v_booking.id
              AND purpose = 'booking_balance'::public.payment_order_purpose
              AND status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status);

            v_result := jsonb_build_object(
                'status', 'prepone_confirmed',
                'purpose', 'prepone_fee',
                'booking_id', v_booking.id,
                'booking_number', v_booking.booking_number,
                'reschedule_request_id', v_reschedule.id,
                'new_scheduled_start_at', v_reschedule.requested_start_at,
                'new_scheduled_end_at', v_reschedule.requested_end_at,
                'fee_paid', p_verified_amount,
                'reschedule_count', v_booking.reschedule_count + 1,
                'payment_transaction_id', v_transaction_id,
                'confirmed_at', now()
            );

        -- ------------------------------------------------------------
        -- D. kundli: Confirms Kundli order payment
        -- ------------------------------------------------------------
        WHEN 'kundli' THEN
            IF v_order.kundli_order_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose kundli must have an associated kundli_order_id.';
            END IF;

            SELECT * INTO v_kundli
            FROM public.kundli_orders
            WHERE id = v_order.kundli_order_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Kundli order % not found.', v_order.kundli_order_id;
            END IF;

            IF v_kundli.status != 'payment_pending' THEN
                RAISE EXCEPTION 'Kundli order is not in payment_pending state (current state: %).', v_kundli.status;
            END IF;

            UPDATE public.payment_orders
            SET status = 'paid'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_order.id;

            UPDATE public.kundli_orders
            SET status = 'paid'::public.kundli_order_status,
                updated_at = now()
            WHERE id = v_kundli.id;

            v_result := jsonb_build_object(
                'status', 'paid',
                'purpose', 'kundli',
                'kundli_order_id', v_kundli.id,
                'order_number', v_kundli.order_number,
                'amount_paid', p_verified_amount,
                'payment_transaction_id', v_transaction_id,
                'paid_at', now()
            );

        -- ------------------------------------------------------------
        -- E. subscription: Confirms astrology subscription
        -- ------------------------------------------------------------
        WHEN 'subscription' THEN
            IF v_order.subscription_id IS NULL THEN
                RAISE EXCEPTION 'Payment order with purpose subscription must have an associated subscription_id.';
            END IF;

            IF v_order.status = 'cancelled' OR v_is_subscription_cancelled THEN
                INSERT INTO public.refunds (
                    payment_transaction_id,
                    booking_cancellation_id,
                    amount,
                    reason,
                    status
                ) VALUES (
                    v_transaction_id,
                    NULL,
                    p_verified_amount,
                    'Payment captured after subscription cancellation',
                    'requested'::public.refund_status
                ) RETURNING id INTO v_refund_id;

                v_result := jsonb_build_object(
                    'status', 'refund_queued',
                    'purpose', 'subscription',
                    'subscription_id', v_subscription.id,
                    'subscription_status', v_subscription.status,
                    'payment_order_id', v_order.id,
                    'payment_transaction_id', v_transaction_id,
                    'refund_id', v_refund_id,
                    'refund_status', 'requested',
                    'amount_refunded', p_verified_amount,
                    'message', 'Payment captured after subscription was cancelled. Refund has been queued automatically.'
                );
            ELSE
                IF v_subscription.status != 'pending_payment' THEN
                    RAISE EXCEPTION 'Subscription is not in pending_payment state (current state: %).', v_subscription.status;
                END IF;

                IF v_order.duration_days IS NULL OR v_order.duration_days <= 0 THEN
                    RAISE EXCEPTION 'Payment order % is missing authoritative duration_days snapshot.', v_order.id;
                END IF;

                SELECT * INTO v_active_sub
                FROM public.astrology_subscriptions
                WHERE customer_id = v_subscription.customer_id
                  AND id != v_subscription.id
                  AND status = 'active'
                  AND ends_at > now()
                ORDER BY ends_at DESC
                LIMIT 1;

                IF FOUND THEN
                    v_starts_at := v_active_sub.ends_at;
                ELSE
                    v_starts_at := now();
                END IF;

                v_ends_at := v_starts_at + (v_order.duration_days || ' days')::interval;

                UPDATE public.payment_orders
                SET status = 'paid'::public.payment_order_status,
                    updated_at = now()
                WHERE id = v_order.id;

                UPDATE public.astrology_subscriptions
                SET status = 'active',
                    starts_at = v_starts_at,
                    ends_at = v_ends_at,
                    updated_at = now()
                WHERE id = v_subscription.id;

                v_result := jsonb_build_object(
                    'status', 'active',
                    'purpose', 'subscription',
                    'subscription_id', v_subscription.id,
                    'customer_id', v_subscription.customer_id,
                    'amount_paid', p_verified_amount,
                    'duration_days', v_order.duration_days,
                    'starts_at', v_starts_at,
                    'ends_at', v_ends_at,
                    'payment_transaction_id', v_transaction_id,
                    'paid_at', now()
                );
            END IF;

        ELSE
            RAISE EXCEPTION 'Unsupported or unhandled payment order purpose: "%". This purpose is not routed for automated fulfillment via confirm_booking_payment.', v_order.purpose
                USING ERRCODE = '22000';
    END CASE;

    RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.confirm_booking_payment(UUID, TEXT, NUMERIC, TEXT, JSONB) IS
    'Confirms gateway payment capture across booking_advance, booking_balance, prepone_fee, kundli, and subscription obligations. Preserves static booking financial allocations (total_amount = advance_amount + balance_amount) and relies on calculate_booking_balance() for live balance reconciliation.';

REVOKE ALL ON FUNCTION public.confirm_booking_payment(
    UUID, TEXT, NUMERIC, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.confirm_booking_payment(
    UUID, TEXT, NUMERIC, TEXT, JSONB
) TO service_role, postgres;



-- =============================================================================
-- 3. H-2 companion: stay out of in-flight gateway creation windows
--
--    The 10-minute stale-order sweeper expired any order whose due_at had passed,
--    including a row that create-razorpay-order had just claimed (status = 'pending',
--    provider_order_id still NULL). The final persist then updated zero rows and the
--    Razorpay order id was lost. The sweep condition now skips pending, unlinked rows
--    that are still inside the same in-flight window the RPC guard uses.
--
--    Only the due_at clause is guarded. The cancelled/completed-booking clause is left
--    untouched: a terminal booking must never leave a payable order behind, and an
--    attempt racing with it simply fails to persist (and its gateway order, whose id was
--    never returned to the client, is unreachable).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.expire_stale_payment_orders(
    p_batch_limit INTEGER DEFAULT 100
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_candidate RECORD;
    v_order RECORD;
    v_booking_status public.booking_status;
    v_still_expirable BOOLEAN;
    v_expired_count INTEGER := 0;
    v_cancelled_bookings INTEGER := 0;
    v_expired_reschedules INTEGER := 0;
BEGIN
    -- Lock order: booking row -> payment order row.
    --
    -- This function used to lock ONLY the payment order (the FOR UPDATE OF po below) and
    -- then update its booking, which is the inverse of every other writer
    -- (confirm_booking_payment, create_booking_balance_payment_order,
    -- cancel_booking_and_calculate_refund, mark_booking_completed all take the booking row
    -- first). That inverse is a real ABBA cycle as soon as booking confirmation also takes
    -- the booking row first, so the loop is now: pick candidates WITHOUT locking, lock the
    -- owning booking, lock the order with SKIP LOCKED, revalidate, then write.
    --
    -- SKIP LOCKED is preserved on the order row, so two overlapping sweeps still never work
    -- on the same order; a candidate whose order another session owns is simply left for the
    -- next run. Expiry and booking-cancellation behaviour is unchanged.
    FOR v_candidate IN
        SELECT po.id, po.booking_id
        FROM public.payment_orders po
        LEFT JOIN public.bookings b ON b.id = po.booking_id
        WHERE po.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
          AND (
              (
                  COALESCE(po.due_at, po.created_at + interval '30 minutes') < now()
                  -- H-2: never expire an order whose gateway creation may still be running
                  AND NOT (
                      po.status = 'pending'::public.payment_order_status
                      AND po.provider_order_id IS NULL
                      AND COALESCE(po.updated_at, po.created_at) > now() - interval '10 minutes'
                  )
              )
              OR (po.booking_id IS NOT NULL AND b.status IN ('cancelled'::public.booking_status, 'completed'::public.booking_status))
          )
        ORDER BY COALESCE(po.due_at, po.created_at + interval '30 minutes') ASC
        LIMIT COALESCE(p_batch_limit, 100)
    LOOP
        v_booking_status := NULL;

        -- 1. Owning booking first (canonical order).
        IF v_candidate.booking_id IS NOT NULL THEN
            SELECT b.status INTO v_booking_status
            FROM public.bookings b
            WHERE b.id = v_candidate.booking_id
            FOR UPDATE;

            IF NOT FOUND THEN
                -- Defensive: the FK makes this unreachable.
                CONTINUE;
            END IF;
        END IF;

        -- 2. Then the payment order, skipping rows another session already owns.
        SELECT po.id, po.booking_id, po.purpose, po.status, po.due_at,
               po.created_at, po.updated_at, po.provider_order_id
        INTO v_order
        FROM public.payment_orders po
        WHERE po.id = v_candidate.id
        FOR UPDATE SKIP LOCKED;

        IF NOT FOUND THEN
            CONTINUE;
        END IF;

        -- 3. Revalidate under both locks: the row may have changed while this session waited
        --    for the booking lock, or been confirmed/paid in the meantime.
        v_still_expirable :=
            v_order.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
            AND (
                (
                    COALESCE(v_order.due_at, v_order.created_at + interval '30 minutes') < now()
                    AND NOT (
                        v_order.status = 'pending'::public.payment_order_status
                        AND v_order.provider_order_id IS NULL
                        AND COALESCE(v_order.updated_at, v_order.created_at) > now() - interval '10 minutes'
                    )
                )
                OR (v_order.booking_id IS NOT NULL
                    AND v_booking_status IN ('cancelled'::public.booking_status, 'completed'::public.booking_status))
            );

        IF NOT v_still_expirable THEN
            CONTINUE;
        END IF;

        -- If associated booking was already cancelled or completed, transition order to 'cancelled'
        IF v_order.booking_id IS NOT NULL AND v_booking_status IN ('cancelled'::public.booking_status, 'completed'::public.booking_status) THEN
            UPDATE public.payment_orders
            SET status = 'cancelled'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_order.id;
        ELSE
            -- Transition payment order to expired
            UPDATE public.payment_orders
            SET status = 'expired'::public.payment_order_status,
                updated_at = now()
            WHERE id = v_order.id;
        END IF;

        v_expired_count := v_expired_count + 1;

        -- If booking advance order, cancel associated payment_pending booking
        IF v_order.purpose = 'booking_advance'::public.payment_order_purpose AND v_order.booking_id IS NOT NULL THEN
            UPDATE public.bookings
            SET status = 'cancelled'::public.booking_status,
                cancellation_reason = 'payment_timeout',
                cancelled_at = COALESCE(cancelled_at, now()),
                updated_at = now()
            WHERE id = v_order.booking_id
              AND status = 'payment_pending'::public.booking_status;

            IF FOUND THEN
                v_cancelled_bookings := v_cancelled_bookings + 1;
            END IF;

        -- If prepone fee order, expire associated requested reschedule request
        ELSIF v_order.purpose = 'prepone_fee'::public.payment_order_purpose THEN
            UPDATE public.booking_reschedule_requests
            SET status = 'expired'::public.reschedule_request_status,
                updated_at = now()
            WHERE payment_order_id = v_order.id
              AND status = 'requested'::public.reschedule_request_status;

            IF FOUND THEN
                v_expired_reschedules := v_expired_reschedules + 1;
            END IF;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'expired_orders', v_expired_count,
        'cancelled_bookings', v_cancelled_bookings,
        'expired_reschedules', v_expired_reschedules,
        'executed_at', now()
    );
END;
$$;

REVOKE ALL ON FUNCTION public.expire_stale_payment_orders(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_payment_orders(INTEGER) TO service_role, postgres;
