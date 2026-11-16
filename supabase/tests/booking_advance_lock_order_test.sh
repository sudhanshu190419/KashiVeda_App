#!/usr/bin/env bash
# =============================================================================
# Test Script: booking_advance_lock_order_test.sh
# Description: REAL concurrent-session regression test for booking_advance
#              lock ordering between confirm_booking_payment(),
#              expire_stale_payment_orders() and cancel_booking_and_calculate_refund().
#
# A deadlock needs two sessions holding locks at the same time, so this is a
# shell harness, not a .sql file. It calls the ACTUAL deployed functions; no row
# locks are simulated by hand.
#
# Scenarios:
#   advance_vs_sweeper : payment confirmation vs the 10-minute stale-order cron
#   advance_vs_cancel  : payment confirmation vs customer cancellation
#
# Schedule (identical shape for both):
#   C  holds the booking row for 3s
#   B  (sweeper / cancellation) queues behind C
#   A  confirm_booking_payment() queues behind C, after B
# Whichever function takes the payment_orders lock first while waiting for the
# booking row produces the 40P01 cycle.
#
# Usage:
#   DATABASE_URL=postgresql://... ./supabase/tests/booking_advance_lock_order_test.sh [scenario]
#   Scenario defaults to "all" (runs both). Do NOT run this against production.
# =============================================================================
set -uo pipefail

: "${DATABASE_URL:?DATABASE_URL must point at a disposable database}"
SCENARIO="${1:-all}"
PSQL=(psql "$DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1)
RUN="_b2_adv_$$"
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
# Fixtures: a payment_pending booking whose advance order is already overdue,
# i.e. exactly the row set both the sweeper and a late webhook act on.
# ---------------------------------------------------------------------------
make_fixture() {
  local tag="$1"
  local out
  out=$("${PSQL[@]}" <<SQL
WITH cat AS (
    INSERT INTO public.puja_categories (name)
    VALUES ('B2 Advance Lock Category ${tag}')
    RETURNING id
), puja AS (
    INSERT INTO public.puja_services (category_id, name, description, default_duration_minutes, allowed_modes, is_active)
    SELECT id, 'B2 Advance Lock Ritual ${tag}', 'lock-order test', 60,
           ARRAY['home']::public.service_mode[], true FROM cat
    RETURNING id
), profiles AS (
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (gen_random_uuid(), 'B2 Advance Devotee ${tag}', 'b2.adv.devotee.${tag}@test.kashiveda.org', 'active'),
           (gen_random_uuid(), 'B2 Advance Acharya ${tag}', 'b2.adv.acharya.${tag}@test.kashiveda.org', 'active')
    RETURNING id, display_name
), pandit AS (
    INSERT INTO public.pandit_profiles (user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km)
    SELECT id, 'approved', 'available', 25.3176, 82.9739, 25 FROM profiles
    WHERE display_name LIKE 'B2 Advance Acharya%'
    RETURNING id
), svc AS (
    INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, home_price, is_active)
    SELECT pandit.id, puja.id, 10000.00, 10000.00, true FROM pandit, puja
    RETURNING pandit_id, puja_service_id
), booking AS (
    INSERT INTO public.bookings (
        booking_number, customer_id, pandit_id, puja_service_id, service_mode,
        status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
        advance_percent, advance_amount, balance_amount, total_amount
    )
    SELECT '${tag}-BK', (SELECT id FROM profiles WHERE display_name LIKE 'B2 Advance Devotee%'),
           svc.pandit_id, svc.puja_service_id, 'home', 'payment_pending',
           now() + INTERVAL '2 days', now() + INTERVAL '2 days 2 hours',
           10000.00, 'INR', 20.00, 2000.00, 8000.00, 10000.00
    FROM svc
    RETURNING id, customer_id
), line AS (
    INSERT INTO public.booking_line_items (booking_id, item_type, name_snapshot, unit_price, quantity, total_price)
    SELECT id, 'puja', 'B2 Advance Lock Ritual', 10000.00, 1, 10000.00 FROM booking
), adv AS (
    INSERT INTO public.payment_orders (
        booking_id, purpose, amount, currency, status, provider, due_at, created_at
    )
    SELECT b.id, 'booking_advance', 2000.00, 'INR', 'created', 'razorpay',
           now() - INTERVAL '2 minutes', now() - INTERVAL '32 minutes'
    FROM booking b
    RETURNING id, booking_id
)
SELECT adv.booking_id, adv.id, b.customer_id
FROM adv
JOIN booking b ON b.id = adv.booking_id;
SQL
)
  echo "$out"
}

# A session output is acceptable when it did not fail at all, or when it failed
# with a deterministic business-state message produced by one of the functions.
is_controlled_outcome() {
  local f="$1"
  if ! grep -qiE "ERROR" "$f"; then
    return 0
  fi
  grep -qiE "deadlock detected" "$f" && return 1
  grep -qiE "cannot be cancelled in its current state|already confirmed|already_confirmed|does not match payment order|no outstanding balance due|currently being created|payment order .* changed|Booking .* not found|not in payment_pending state" "$f"
}

run_scenario() {
  local name="$1"        # advance_vs_sweeper | advance_vs_cancel
  local other_fn="$2"    # SQL statement used for session B
  local tag="${RUN}_${name}"
  local booking_id order_id customer_id

  echo
  echo "== scenario: ${name} =="
  IFS='|' read -r booking_id order_id customer_id < <(make_fixture "$tag")
  booking_id="${booking_id%$'\r'}"; order_id="${order_id%$'\r'}"; customer_id="${customer_id%$'\r'}"

  if [[ -z "${booking_id:-}" || -z "${order_id:-}" ]]; then
    echo "FAIL: fixture setup did not return booking/order ids"
    fail=1
    return
  fi
  echo "booking=${booking_id} order=${order_id}"

  # C: hold the booking row for 8s. The gaps are deliberately wide: psql session
  # startup on Windows jitters by a few hundred ms, and the interleaving only
  # reproduces when the queue order (B before A) is certain.
  "${PSQL[@]}" -c "BEGIN; SELECT id FROM public.bookings WHERE id = '${booking_id}' FOR UPDATE; SELECT pg_sleep(8); COMMIT;" \
    >"${tag}.c.out" 2>&1 &
  local C_PID=$!

  sleep 1.5
  # A first: it queues for the booking row, so it wins the row when C releases.
  # Confirmation of the captured advance payment.
  "${PSQL[@]}" -c "BEGIN; SELECT public.confirm_booking_payment('${order_id}', '${tag}-pay', 2000.00, '${tag}-sig', '{\"order_id\": \"${tag}-ord\", \"status\": \"captured\"}'::jsonb); COMMIT;" \
    >"${tag}.a.out" 2>&1 &
  local A_PID=$!

  sleep 2
  # B: the competing writer (sweeper or cancellation), queued behind A.
  if [[ "${name}" == "advance_vs_cancel" ]]; then
    "${PSQL[@]}" -c "BEGIN; SET LOCAL test.uid = '${customer_id}'; SELECT public.cancel_booking_and_calculate_refund('${booking_id}', 'customer_request'); COMMIT;" \
      >"${tag}.b.out" 2>&1 &
  else
    "${PSQL[@]}" -c "BEGIN; SELECT public.expire_stale_payment_orders(100); COMMIT;" \
      >"${tag}.b.out" 2>&1 &
  fi
  local B_PID=$!

  wait $C_PID $A_PID $B_PID

  echo "-- session A (confirm) --"; cat "${tag}.a.out"
  echo "-- session B (${name#advance_vs_}) --"; cat "${tag}.b.out"

  local scenario_fail=0
  for f in "${tag}.a.out" "${tag}.b.out"; do
    if grep -qi "deadlock detected" "$f"; then
      echo "FAIL: 40P01 deadlock detected in $f"
      scenario_fail=1
      fail=1
    fi
  done

  # Neither session may die with an uncontrolled error. A business-state rejection
  # ("booking already cancelled", "already confirmed", ...) is a valid serialized
  # outcome; only deadlocks and unexpected failures are failures.
  if ! is_controlled_outcome "${tag}.a.out"; then
    echo "FAIL: session A produced an uncontrolled error"
    scenario_fail=1
    fail=1
  fi
  if ! is_controlled_outcome "${tag}.b.out"; then
    echo "FAIL: session B produced an uncontrolled error"
    scenario_fail=1
    fail=1
  fi

  # Exactly one captured transaction, never two, never a dangling open advance order.
  local state
  state=$("${PSQL[@]}" -c "
SELECT
    (SELECT COUNT(*) FROM public.payment_transactions WHERE provider_payment_id = '${tag}-pay'),
    (SELECT status FROM public.payment_orders WHERE id = '${order_id}'),
    (SELECT status FROM public.bookings WHERE id = '${booking_id}'),
    (SELECT COUNT(*) FROM public.payment_orders WHERE booking_id = '${booking_id}'
        AND purpose = 'booking_advance' AND status IN ('created','pending'));
")
  state="${state%$'\r'}"
  echo "tx|order_status|booking_status|open_advance_orders = ${state}"
  IFS='|' read -r TX ORDER_STATUS BOOKING_STATUS OPEN_ORDERS <<<"${state}"

  if [[ "${TX}" -gt 1 ]]; then
    echo "FAIL: ${TX} captured transactions for one payment id"
    scenario_fail=1; fail=1
  fi
  if [[ "${OPEN_ORDERS}" -gt 0 ]]; then
    echo "FAIL: ${OPEN_ORDERS} advance order(s) still payable after the sweep/cancel/confirm race"
    scenario_fail=1; fail=1
  fi

  if [[ "${scenario_fail}" -eq 0 ]]; then
    echo "SCENARIO ${name}: PASS (no deadlock, controlled outcome)"
  else
    echo "SCENARIO ${name}: FAIL"
  fi
}

if [[ "${SCENARIO}" == "all" || "${SCENARIO}" == "advance_vs_sweeper" ]]; then
  run_scenario "advance_vs_sweeper" "sweeper"
fi
if [[ "${SCENARIO}" == "all" || "${SCENARIO}" == "advance_vs_cancel" ]]; then
  run_scenario "advance_vs_cancel" "cancel"
fi

if [[ "${fail}" -ne 0 ]]; then
  echo
  echo "RESULT: FAIL"
  exit 1
fi
echo
echo "RESULT: PASS — no booking_advance lock-order deadlock"
