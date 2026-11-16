#!/usr/bin/env bash
# =============================================================================
# Test Script: prepone_fee_lock_order_test.sh
# Description: REAL concurrent-session regression test for the prepone_fee
#              lock order shared by confirm_booking_payment(),
#              cancel_booking_and_calculate_refund() and
#              expire_stale_payment_orders().
#
# prepone_fee orders carry a booking_id, so the same ABBA argument that forced
# the booking_advance/booking_balance fix applies to them:
#   confirm_booking_payment()     locks the payment order (2b) and only then the
#                                 booking row (prepone_fee branch)
#   cancel_booking_and_calculate_refund() locks the booking row, then runs
#                                 UPDATE payment_orders ... WHERE booking_id
#                                 (which includes created/pending prepone orders)
# Without the booking-first hint these two invert and produce 40P01. The
# sweeper is included because it takes the booking row first and the order row
# with SKIP LOCKED, i.e. it never waits while holding an order lock.
#
# Scenarios:
#   prepone_vs_cancel  : fee payment confirmation vs customer cancellation
#   prepone_vs_sweeper : fee payment confirmation vs the stale-order cron
#
# Usage:
#   DATABASE_URL=postgresql://... ./supabase/tests/prepone_fee_lock_order_test.sh [scenario]
#   Scenario defaults to "all" (runs both). Do NOT run this against production.
# =============================================================================
set -uo pipefail

: "${DATABASE_URL:?DATABASE_URL must point at a disposable database}"
SCENARIO="${1:-all}"
PSQL=(psql "$DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1)
RUN="_b2_pre_$$"
fail=0

cleanup() {
  "${PSQL[@]}" -q <<SQL >/dev/null 2>&1
BEGIN;
DELETE FROM public.refunds WHERE payment_transaction_id IN (
    SELECT pt.id FROM public.payment_transactions pt
    JOIN public.payment_orders po ON po.id = pt.payment_order_id
    JOIN public.bookings b ON b.id = po.booking_id
    WHERE b.booking_number LIKE '${RUN}%');
DELETE FROM public.booking_cancellations WHERE booking_id IN (
    SELECT id FROM public.bookings WHERE booking_number LIKE '${RUN}%');
DELETE FROM public.booking_reschedule_requests WHERE booking_id IN (
    SELECT id FROM public.bookings WHERE booking_number LIKE '${RUN}%');
DELETE FROM public.payment_transactions WHERE payment_order_id IN (
    SELECT po.id FROM public.payment_orders po
    JOIN public.bookings b ON b.id = po.booking_id
    WHERE b.booking_number LIKE '${RUN}%');
DELETE FROM public.payment_orders WHERE booking_id IN (
    SELECT id FROM public.bookings WHERE booking_number LIKE '${RUN}%');
DELETE FROM public.booking_line_items WHERE booking_id IN (
    SELECT id FROM public.bookings WHERE booking_number LIKE '${RUN}%');
DELETE FROM public.bookings WHERE booking_number LIKE '${RUN}%';
COMMIT;
SQL
  rm -f "${RUN}".*.out
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Fixtures: a confirmed booking plus a requested prepone reschedule whose fee
# order is open ('created'). The stale variant backdates the fee order so the
# sweeper also acts on it; the fresh variant keeps it inside the window so the
# confirmation can complete.
# ---------------------------------------------------------------------------
make_fixture() {
  local tag="$1" stale="$2"
  local ids
  ids=$("${PSQL[@]}" <<SQL
WITH cat AS (
    INSERT INTO public.puja_categories (name)
    VALUES ('B2 Prepone Lock Category ${tag}')
    RETURNING id
), puja AS (
    INSERT INTO public.puja_services (category_id, name, description, default_duration_minutes, allowed_modes, is_active)
    SELECT id, 'B2 Prepone Lock Ritual ${tag}', 'lock-order test', 60,
           ARRAY['home']::public.service_mode[], true FROM cat
    RETURNING id
), profiles AS (
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (gen_random_uuid(), 'B2 Prepone Devotee ${tag}', 'b2.pre.devotee.${tag}@test.kashiveda.org', 'active'),
           (gen_random_uuid(), 'B2 Prepone Acharya ${tag}', 'b2.pre.acharya.${tag}@test.kashiveda.org', 'active')
    RETURNING id, display_name
), pandit AS (
    INSERT INTO public.pandit_profiles (user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km)
    SELECT id, 'approved', 'available', 25.3176, 82.9739, 25 FROM profiles
    WHERE display_name LIKE 'B2 Prepone Acharya%'
    RETURNING id
), rules AS (
    -- Every weekday, full day: the prepone branch rejects requests outside the
    -- pandit's availability, which would short-circuit the lock race.
    INSERT INTO public.pandit_availability_rules (pandit_id, day_of_week, start_time, end_time, is_active)
    SELECT pandit.id, d, '00:00'::time, '23:59'::time, true
    FROM pandit, generate_series(0, 6) AS d
    RETURNING pandit_id
), svc AS (
    INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, home_price, is_active)
    SELECT pandit.id, puja.id, 10000.00, 10000.00, true FROM pandit, puja
    RETURNING pandit_id, puja_service_id
), booking AS (
    INSERT INTO public.bookings (
        booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount, confirmed_at
    )
    SELECT '${tag}-BK', (SELECT id FROM profiles WHERE display_name LIKE 'B2 Prepone Devotee%'),
           svc.pandit_id, svc.puja_service_id, 'home', 'confirmed',
           now() + INTERVAL '2 days', now() + INTERVAL '2 days 2 hours',
           10000.00, 'INR', 20.00, 2000.00, 8000.00, 10000.00, now()
    FROM svc
    RETURNING id, customer_id, scheduled_start_at, scheduled_end_at
), fee AS (
    INSERT INTO public.payment_orders (
        booking_id, purpose, amount, currency, status, provider, due_at, created_at
    )
    SELECT b.id, 'prepone_fee', 500.00, 'INR', 'created', 'razorpay',
           CASE WHEN ${stale} THEN now() - INTERVAL '2 minutes' ELSE now() + INTERVAL '10 minutes' END,
           CASE WHEN ${stale} THEN now() - INTERVAL '32 minutes' ELSE now() END
    FROM booking b
    RETURNING id, booking_id
), rs AS (
    INSERT INTO public.booking_reschedule_requests (
        booking_id, requested_by, change_type, old_start_at, old_end_at,
        requested_start_at, requested_end_at, status, payment_order_id, fee_amount
    )
    SELECT b.id, b.customer_id, 'prepone', b.scheduled_start_at, b.scheduled_end_at,
           b.scheduled_start_at + INTERVAL '1 day', b.scheduled_end_at + INTERVAL '1 day',
           'requested', fee.id, 500.00
    FROM booking b JOIN fee ON fee.booking_id = b.id
    RETURNING id
)
SELECT b.id, fee.id, b.customer_id
FROM booking b JOIN fee ON fee.booking_id = b.id;
SQL
)
  echo "$ids"
}

# A session output is acceptable when it did not fail at all, or when it failed
# with a deterministic business-state message produced by one of the functions.
is_controlled_outcome() {
  local f="$1"
  if ! grep -qiE "ERROR" "$f"; then
    return 0
  fi
  grep -qiE "deadlock detected" "$f" && return 1
  grep -qiE "cannot be cancelled in its current state|already confirmed|already_confirmed|does not match payment order|No matching prepone reschedule request|Reschedule request is not in requested status|not in an active, confirmable state|currently being created|payment order .* changed|Booking .* not found|not in payment_pending state" "$f"
}

run_scenario() {
  local name="$1"        # prepone_vs_cancel | prepone_vs_sweeper
  local stale="$2"
  local tag="${RUN}_${name}"
  local booking_id order_id customer_id

  echo
  echo "== scenario: ${name} =="
  IFS='|' read -r booking_id order_id customer_id < <(make_fixture "$tag" "$stale")
  booking_id="${booking_id%$'\r'}"; order_id="${order_id%$'\r'}"; customer_id="${customer_id%$'\r'}"

  if [[ -z "${booking_id:-}" || -z "${order_id:-}" ]]; then
    echo "FAIL: fixture setup did not return booking/order ids"
    fail=1
    return
  fi
  echo "booking=${booking_id} order=${order_id}"

  # C: hold the booking row for 8s.
  "${PSQL[@]}" -c "BEGIN; SELECT id FROM public.bookings WHERE id = '${booking_id}' FOR UPDATE; SELECT pg_sleep(8); COMMIT;" \
    >"${tag}.c.out" 2>&1 &
  local C_PID=$!

  sleep 1.5
  # B first: it queues for the booking row ahead of the confirmation, so it is
  # granted the row when C releases. This is the interleaving that exposes the
  # inversion: B holds the booking row and asks for the payment order while A
  # holds the payment order and asks for the booking row.
  if [[ "${name}" == "prepone_vs_cancel" ]]; then
    "${PSQL[@]}" -c "BEGIN; SET LOCAL test.uid = '${customer_id}'; SELECT public.cancel_booking_and_calculate_refund('${booking_id}', 'customer_request'); COMMIT;" \
      >"${tag}.b.out" 2>&1 &
  else
    "${PSQL[@]}" -c "BEGIN; SELECT public.expire_stale_payment_orders(100); COMMIT;" \
      >"${tag}.b.out" 2>&1 &
  fi
  local B_PID=$!

  sleep 2
  # A: prepone fee confirmation, queued behind B for the booking row.
  "${PSQL[@]}" -c "BEGIN; SELECT public.confirm_booking_payment('${order_id}', '${tag}-pay', 500.00, '${tag}-sig', '{\"order_id\": \"${tag}-ord\", \"status\": \"captured\"}'::jsonb); COMMIT;" \
    >"${tag}.a.out" 2>&1 &
  local A_PID=$!

  wait $C_PID $A_PID $B_PID

  echo "-- session A (prepone confirm) --"; cat "${tag}.a.out"
  echo "-- session B (${name#prepone_vs_}) --"; cat "${tag}.b.out"

  local scenario_fail=0
  for f in "${tag}.a.out" "${tag}.b.out"; do
    if grep -qi "deadlock detected" "$f"; then
      echo "FAIL: 40P01 deadlock detected in $f"
      scenario_fail=1
      fail=1
    fi
    if ! is_controlled_outcome "$f"; then
      echo "FAIL: uncontrolled error in $f"
      scenario_fail=1
      fail=1
    fi
  done

  # At most one captured transaction, and never a second payable fee order for
  # the same reschedule request.
  local state
  state=$("${PSQL[@]}" -c "
SELECT
    (SELECT COUNT(*) FROM public.payment_transactions WHERE provider_payment_id = '${tag}-pay'),
    (SELECT status FROM public.payment_orders WHERE id = '${order_id}'),
    (SELECT status FROM public.bookings WHERE id = '${booking_id}'),
    (SELECT COUNT(*) FROM public.payment_orders WHERE booking_id = '${booking_id}'
        AND purpose = 'prepone_fee' AND status IN ('created','pending'));
")
  state="${state%$'\r'}"
  echo "tx|order_status|booking_status|open_fee_orders = ${state}"
  IFS='|' read -r TX ORDER_STATUS BOOKING_STATUS OPEN_ORDERS <<<"${state}"

  if [[ "${TX}" -gt 1 ]]; then
    echo "FAIL: ${TX} captured transactions for one payment id"
    scenario_fail=1; fail=1
  fi
  if [[ "${OPEN_ORDERS}" -gt 0 ]]; then
    echo "FAIL: ${OPEN_ORDERS} prepone fee order(s) still payable after the confirm/cancel/sweep race"
    scenario_fail=1; fail=1
  fi

  if [[ "${scenario_fail}" -eq 0 ]]; then
    echo "SCENARIO ${name}: PASS (no deadlock, controlled outcome)"
  else
    echo "SCENARIO ${name}: FAIL"
  fi
}

if [[ "${SCENARIO}" == "all" || "${SCENARIO}" == "prepone_vs_cancel" ]]; then
  run_scenario "prepone_vs_cancel" "false"
fi
if [[ "${SCENARIO}" == "all" || "${SCENARIO}" == "prepone_vs_sweeper" ]]; then
  run_scenario "prepone_vs_sweeper" "true"
fi

if [[ "${fail}" -ne 0 ]]; then
  echo
  echo "RESULT: FAIL"
  exit 1
fi
echo
echo "RESULT: PASS — no prepone_fee lock-order deadlock"
