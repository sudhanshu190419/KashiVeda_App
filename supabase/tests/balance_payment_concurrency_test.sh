#!/usr/bin/env bash
# =============================================================================
# Test Script: balance_payment_concurrency_test.sh
# Description: REAL concurrent-session regression test for H-3
#              (booking -> payment_order lock order in confirm_booking_payment).
#
# Why this is not a .sql file: a deadlock needs two sessions holding locks at
# the same time, which a single psql script cannot produce. This harness uses
# the ACTUAL deployed functions in three concurrent sessions — it does not lock
# rows by hand to fake the cycle.
#
# Schedule (mirrors the deadlock reproduced during validation):
#   C  holds the booking row for 3s (stands in for a cancellation/recalculation)
#   A  create_booking_balance_payment_order()  -> queue behind C
#   B  confirm_booking_payment()               -> queue behind C, after A
#
# Before the fix B took the payment_orders lock first and then waited for the
# booking row, while A held the booking row and waited for the payment order:
# 40P01. After the fix both take booking -> payment order and the cycle is gone.
#
# Prerequisites: a DISPOSABLE database with migrations applied through 072.
#   DATABASE_URL=postgresql://... ./supabase/tests/balance_payment_concurrency_test.sh
#   Do NOT run this against production.
# =============================================================================
set -uo pipefail

: "${DATABASE_URL:?DATABASE_URL must point at a disposable database}"
PSQL=(psql "$DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1)
RUN="_b2_conc_$$"
fail=0

cleanup() {
  "${PSQL[@]}" -q <<SQL >/dev/null 2>&1
BEGIN;
DELETE FROM public.refunds WHERE payment_transaction_id IN (
    SELECT pt.id FROM public.payment_transactions pt
    JOIN public.payment_orders po ON po.id = pt.payment_order_id
    JOIN public.bookings b ON b.id = po.booking_id
    WHERE b.booking_number LIKE '${RUN}%');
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

echo "== fixtures =="
IFS='|' read -r BOOKING_ID ORDER_ID < <("${PSQL[@]}" <<SQL
WITH cat AS (
    INSERT INTO public.puja_categories (name)
    VALUES ('B2 Concurrency Category ${RUN}')
    RETURNING id
), puja AS (
    INSERT INTO public.puja_services (category_id, name, description, default_duration_minutes, allowed_modes, is_active)
    SELECT id, 'B2 Concurrency Ritual ${RUN}', 'H-3 lock-order test', 60,
           ARRAY['home']::public.service_mode[], true FROM cat
    RETURNING id
), profiles AS (
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (gen_random_uuid(), 'B2 Conc Devotee ${RUN}', 'b2.concat.devotee.${RUN}@test.kashiveda.org', 'active'),
           (gen_random_uuid(), 'B2 Conc Acharya ${RUN}', 'b2.concat.acharya.${RUN}@test.kashiveda.org', 'active')
    RETURNING id, display_name
), pandit AS (
    INSERT INTO public.pandit_profiles (user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km)
    SELECT id, 'approved', 'available', 25.3176, 82.9739, 25 FROM profiles
    WHERE display_name LIKE 'B2 Conc Acharya%'
    RETURNING id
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
    SELECT '${RUN}-BK', (SELECT id FROM profiles WHERE display_name LIKE 'B2 Conc Devotee%'),
           svc.pandit_id, svc.puja_service_id, 'home', 'confirmed',
           now() + INTERVAL '2 days', now() + INTERVAL '2 days 2 hours',
           10000.00, 'INR', 20.00, 2000.00, 8000.00, 10000.00, now()
    FROM svc
    RETURNING id
), line AS (
    INSERT INTO public.booking_line_items (booking_id, item_type, name_snapshot, unit_price, quantity, total_price)
    SELECT id, 'puja', 'B2 Concurrency Ritual', 10000.00, 1, 10000.00 FROM booking
), adv AS (
    INSERT INTO public.payment_orders (booking_id, purpose, amount, currency, status, provider, provider_order_id)
    SELECT id, 'booking_advance', 2000.00, 'INR', 'paid', 'razorpay', '${RUN}-adv' FROM booking
    RETURNING id
), adv_tx AS (
    INSERT INTO public.payment_transactions (payment_order_id, provider_payment_id, amount, status, paid_at)
    SELECT id, '${RUN}-pay-adv', 2000.00, 'captured', now() FROM adv
), bal AS (
    INSERT INTO public.payment_orders (booking_id, purpose, amount, currency, status, provider, due_at)
    SELECT id, 'booking_balance', 8000.00, 'INR', 'created', 'razorpay', now() + INTERVAL '30 minutes' FROM booking
    RETURNING id, booking_id
)
SELECT bal.booking_id, bal.id FROM bal;
SQL
)

# psql on Windows terminates lines with CRLF; strip the carriage return.
BOOKING_ID="${BOOKING_ID%$'\r'}"
ORDER_ID="${ORDER_ID%$'\r'}"

if [[ -z "${BOOKING_ID:-}" || -z "${ORDER_ID:-}" ]]; then
  echo "FAIL: fixture setup did not return booking/order ids"
  exit 1
fi
echo "booking=${BOOKING_ID} order=${ORDER_ID}"

echo "== concurrent sessions =="
# C: hold the booking row for 3s
"${PSQL[@]}" -c "BEGIN; SELECT id FROM public.bookings WHERE id = '${BOOKING_ID}' FOR UPDATE; SELECT pg_sleep(3); COMMIT;" \
  >"${RUN}.c.out" 2>&1 &
C_PID=$!

sleep 0.4
# A: balance-order creation (must queue on the booking row)
"${PSQL[@]}" -c "BEGIN; SELECT public.create_booking_balance_payment_order('${BOOKING_ID}'); COMMIT;" \
  >"${RUN}.a.out" 2>&1 &
A_PID=$!

sleep 0.5
# B: confirmation of the captured balance payment (must queue on the booking row too)
"${PSQL[@]}" -c "BEGIN; SELECT public.confirm_booking_payment('${ORDER_ID}', '${RUN}-pay-bal', 8000.00, '${RUN}-sig', '{\"order_id\": \"${RUN}-adv\", \"status\": \"captured\"}'::jsonb); COMMIT;" \
  >"${RUN}.b.out" 2>&1 &
B_PID=$!

wait $C_PID $A_PID $B_PID

echo "-- session A --"; cat "${RUN}.a.out"
echo "-- session B --"; cat "${RUN}.b.out"

for f in "${RUN}.a.out" "${RUN}.b.out"; do
  if grep -qi "deadlock detected" "$f"; then
    echo "FAIL: 40P01 deadlock detected in $f"
    fail=1
  fi
done

# A must either succeed or fail in a controlled, retryable way.
if ! grep -q '"payment_order_id"' "${RUN}.a.out"; then
  if grep -qE "No outstanding balance due|currently being created|40001" "${RUN}.a.out"; then
    echo "NOTE: A returned a controlled outcome instead of an order (acceptable)"
  else
    echo "FAIL: A produced an uncontrolled error"
    fail=1
  fi
fi

# B must confirm or return a controlled retry.
if ! grep -qE "balance_paid|already_confirmed" "${RUN}.b.out"; then
  if grep -qE "currently being created|40001|does not match payment order" "${RUN}.b.out"; then
    echo "NOTE: B returned a controlled retry (acceptable)"
  else
    echo "FAIL: B produced an uncontrolled error"
    fail=1
  fi
fi

echo "== state assertions =="
STATE=$("${PSQL[@]}" -c "
SELECT
    (SELECT COUNT(*) FROM public.payment_transactions WHERE provider_payment_id = '${RUN}-pay-bal'),
    (SELECT status FROM public.payment_orders WHERE id = '${ORDER_ID}'),
    (SELECT COUNT(*) FROM public.payment_orders WHERE booking_id = '${BOOKING_ID}'
        AND purpose = 'booking_balance' AND status IN ('created','pending')),
    (SELECT COUNT(*) FROM public.refunds r
        JOIN public.payment_transactions pt ON pt.id = r.payment_transaction_id
        WHERE pt.provider_payment_id = '${RUN}-pay-bal');
")
echo "tx_for_payment|order_status|open_balance_orders|refunds = ${STATE}"

IFS='|' read -r TX_COUNT ORDER_STATUS OPEN_ORDERS REFUNDS <<<"${STATE}"

if grep -qE "balance_paid|already_confirmed" "${RUN}.b.out"; then
  if [[ "${TX_COUNT}" != "1" ]]; then
    echo "FAIL: expected exactly 1 transaction for the capture, found ${TX_COUNT}"
    fail=1
  fi
  if [[ "${ORDER_STATUS}" != "paid" ]]; then
    echo "FAIL: confirmed order should be paid, is ${ORDER_STATUS}"
    fail=1
  fi
fi

if [[ "${OPEN_ORDERS}" -gt 2 ]]; then
  echo "FAIL: ${OPEN_ORDERS} open balance orders — duplicate payable orders were created"
  fail=1
fi

if [[ "${fail}" -ne 0 ]]; then
  echo "RESULT: FAIL"
  exit 1
fi

echo "RESULT: PASS — no deadlock; creation and confirmation both reached a controlled outcome"
