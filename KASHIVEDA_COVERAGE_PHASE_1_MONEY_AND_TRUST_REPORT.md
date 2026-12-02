# KASHIVEDA — Coverage Phase 1: Money and Trust Notifications

**Scope:** five missing customer-facing in-app notification events, built on the 084 infrastructure without rebuilding it.

**Status:** **READY FOR MANUAL PRODUCTION EXECUTION** — new migration `supabase/migrations/085_notification_money_and_trust_producers.sql` is complete, verified on real PostgreSQL 17, and has **not** been applied anywhere. It must be run by hand through the Supabase SQL Editor after 084 is confirmed applied.

**Migration 084 was not modified, not re-applied, and no existing migration file was edited.**

---

## 1. Client changes (Phase A, shipped before the producers)

| File | Change |
| --- | --- |
| `src/features/notifications/types.ts` | Added `booking.completed`, `payment.refund_initiated`, `payment.refund_failed` to the `NotificationType` union and `NOTIFICATION_NAV_MAP` (`BookingDetail`). `booking.payment_failed` / `booking.payment_succeeded` were already declared but had never been produced. |
| `src/features/notifications/screens/NotificationsScreen.tsx` | Icon, label and booking-navigation entries for the five types: `checkmark-done-circle` (completed), `cash-outline` amber (refund initiated), `alert-circle` red (refund failed), plus `Payment Failed` / `Payment Successful` reuse. All five added to `BOOKING_NOTIFICATION_TYPES` so they open `BookingDetail` with `related_booking_id`. |
| `src/features/notifications/notificationCopy.ts` | Bilingual copy for all five types, including four body variants for `booking.payment_failed` (expired advance, expired balance, failed advance, failed balance). |
| `src/features/notifications/__tests__/notification_phase1_money_types.test.tsx` | New: 10 tests written before the SQL producers. |

Phase 0 behaviour is preserved: the unknown-type guard, generic icon and localized `सूचना` / `Notification` fallback are untouched, and `BOOKING_NOTIFICATION_TYPES` remains `ReadonlySet<string>` so an undeclared stored type still cannot throw.

Type safety was not weakened: the union is still the closed client vocabulary, and the nav map still satisfies `Record<NotificationType, …>` exhaustively.

## 2. New notification types

| Type | Recipient | Trigger |
| --- | --- | --- |
| `booking.payment_failed` | Booking customer | payment order → `failed` / `expired`, no captured charge |
| `booking.payment_succeeded` | Booking customer | `booking_balance` payment order → `paid` |
| `payment.refund_initiated` | Booking customer | refund row created with `status='requested'` |
| `payment.refund_failed` | Booking customer | refund → `failed` |
| `booking.completed` | Booking customer | booking → `completed` |

## 3. Database changes (migration 085 — additive only)

Four new `SECURITY DEFINER` functions, four new triggers, no DDL on existing tables:

| Function | Trigger | Event |
| --- | --- | --- |
| `trg_notify_payment_order_event()` | `AFTER UPDATE OF status ON payment_orders` | payment failure/expiry + balance receipt |
| `trg_notify_refund_initiated()` | `AFTER INSERT ON refunds` (`status='requested'`) | refund initiated |
| `trg_notify_refund_failed()` | `AFTER UPDATE OF status ON refunds` (`→ failed`) | refund failed |
| `trg_notify_booking_completed()` | `AFTER UPDATE OF status ON bookings` (`→ completed`) | puja completed |

All four call the **existing** `public.create_in_app_notification(...)` from 084. No second writer, no new table, no new column, no index, no policy, no grant, no publication change.

**Why triggers instead of editing RPCs:** every authoritative path reaches a status write — webhook capture, `confirm_booking_payment`, `expire_stale_payment_orders`, `queue_balance_overpayment_refund`, `cancel_booking_and_calculate_refund`, `reconcile_failed_refund`, `mark_booking_completed` — so a row-level trigger covers all of them atomically without duplicating or altering business logic. `mark_booking_completed` and `confirm_booking_payment` are therefore byte-identical to their previous definitions.

## 4. Event and recipient mapping

| Event | Authoritative source | Recipient resolution | `related_booking_id` |
| --- | --- | --- | --- |
| Advance checkout expired | `payment_orders.status='expired'` | `bookings.customer_id` | yes |
| Advance payment failed | `payment_orders.status='failed'` | `bookings.customer_id` | yes |
| Balance checkout expired / failed | same, `purpose='booking_balance'` | `bookings.customer_id` | yes |
| Balance payment received | `payment_orders.status='paid'`, `purpose='booking_balance'` | `bookings.customer_id` | yes |
| Refund initiated | `refunds` INSERT, `status='requested'` | `payment_transactions → payment_orders → bookings.customer_id` | yes |
| Refund failed | `refunds.status='failed'` | same join | yes |
| Puja completed | `bookings.status='completed'` | `bookings.customer_id` | yes |

Deliberate scope guards:

- **Non-booking obligations are excluded.** Payment events require `purpose IN ('booking_advance','booking_balance')` **and** `booking_id IS NOT NULL`; refund events use an INNER JOIN on `bookings`. Kundli and astrology refunds stay silent until their own module phase (they also have no deep link today).
- **A captured charge suppresses "payment not completed".** If any `captured` / `refunded` / `partially_refunded` transaction exists on the order, the expiry/failure message is skipped — the refund producer explains the money instead. This is what removes the double message on the `confirm_booking_payment` capture-then-refund path.
- **Ended bookings stay quiet.** A `completed` booking never emits an expired-checkout message when `mark_booking_completed` expires its dangling balance orders, and a booking cancelled for any reason other than `payment_timeout` relies on `booking.cancelled`.
- **`cancelled` payment orders never notify** — they mean the booking itself ended.
- **No advance-payment receipt.** `booking_advance → paid` produces nothing; `booking.confirmed` already covers it.
- **No admin notifications.** The admin app has no notification centre.

## 5. Idempotency strategy

| Event key | Duplicate source it blocks |
| --- | --- |
| `booking.payment_failed:<status>:<order_id>` | webhook retry, housekeeping re-run, re-expiry |
| `booking.payment_succeeded:<order_id>` | repeated `confirm_booking_payment` idempotent returns |
| `payment.refund_initiated:<refund_id>` | dispatch/processing updates, re-queued refunds |
| `payment.refund_failed:<refund_id>` | repeated `reconcile_failed_refund` calls |
| `booking.completed:<booking_id>` | repeated `mark_booking_completed` |

Two layers protect every event: the trigger `WHEN` clause only fires on a genuine status transition, and `create_in_app_notification` inserts with `ON CONFLICT (event_key) DO NOTHING` against the existing unique index. NULL keys are impossible — the writer raises if the key is missing.

## 6. Exception-handling verification

Every producer wraps **all** of its work — recipient lookup, body selection, the captured-charge probe and the insert — in `BEGIN … EXCEPTION WHEN OTHERS THEN RAISE WARNING`. The business statement is never inside the guard.

Verified on real PostgreSQL by replacing `create_in_app_notification` with a function that always raises, then performing four business transitions:

- booking completion → booking still `completed`
- balance payment confirmation → order still `paid`
- refund creation → refund row still exists
- refund failure reconciliation → refund still `failed`, booking state unchanged

All four survived with only `WARNING` output.

## 7. PostgreSQL execution evidence

Test script: `supabase/tests/notification_phase1_money_test.sql` (16 numbered requirements, 21 assertions).

Executed against the local Supabase PostgreSQL 17 container **inside one transaction**: migrations 077→085 applied, tests run, then `ROLLBACK`. Verified afterwards that the local database is unchanged (no `notifications.event_key`, no Phase 1 function) — no migration was committed anywhere.

```
psql_exit=0
PASS 0:  no notification exists before a money/trust transition
PASS 1:  expired booking payment notifies the customer once
PASS 2:  expiry copy is distinct from a gateway failure
PASS 13/14: channel is in_app with the correct recipient and booking
PASS 1b/2b: failed booking payment notifies once with failure-specific copy
PASS 2c: a cancelled payment order stays silent
PASS 2d: a completed/cancelled booking never gets a second expired-checkout message
PASS 3:  astrology subscription expiry does not generate a booking failure notification
PASS 4:  duplicate expiry/webhook processing produces exactly one notification
PASS 5:  a verified balance payment notifies the customer with booking context
PASS 6:  advance payments create no payment-success notification, unverified callbacks stay silent
PASS 7:  refund creation notifies the customer once with "initiated" copy
PASS 8:  dispatch/processing creates no second initiation and 084 still fires once
PASS 9:  a genuinely failed refund notifies the customer once
PASS 10: repeated refund-failure processing produces exactly one notification
PASS 11: completion notifies the customer once with booking context
PASS 12: repeated completion produces exactly one notification
PASS 13: every Phase 1 notification is channel=in_app and idempotent
PASS 15: notification failures cannot reverse payment, refund or completion
PASS 16: authenticated still cannot insert notifications directly
PASS 16: RLS, grants, search_path and 084 producers are unchanged
ALL PHASE 1 MONEY/TRUST PRODUCER CHECKS PASSED
```

Regression: `supabase/tests/notification_producers_test.sql` (084) re-run against the 085 schema — **21/21 PASS, exit 0**, so none of 084's producers were disturbed.

## 8. Jest results

```
PASS __tests__/booking_payment_rpc_remediation.test.ts
PASS __tests__/booking_balance_payment_confirmation.test.ts (+ .tsx)
PASS __tests__/automatic_refund_dispatch.test.ts
PASS __tests__/mark_booking_completed_remediation.test.ts
PASS __tests__/booking_success_financial_authority.test.tsx
PASS __tests__/notification_event_producers.test.ts
PASS src/features/notifications/__tests__/notifications.test.tsx
PASS src/features/notifications/__tests__/notification_localization.test.tsx
PASS src/features/notifications/__tests__/notification_unknown_type.test.tsx
PASS src/features/notifications/__tests__/notification_phase1_money_types.test.tsx

Test Suites: 11 passed, 11 total
Tests:       257 passed, 257 total
```

## 9. TypeScript results

`npx tsc --noEmit` → **84 errors, the same pre-existing project-wide baseline** as before this phase; filtering the output for `notifications/` returns **zero** matches. No new `any`, `@ts-ignore`, or suppression was added, and unrelated pre-existing errors were left alone.

## 10. Complete final SQL location

```
supabase/migrations/085_notification_money_and_trust_producers.sql
```

It contains, in order: pre-execution verification (11 read-only checks), the four producers and triggers, post-execution verification (10 OK/Fail notices, non-fatal), and the recovery plan.

## 11. Manual deployment instructions

**Prerequisite:** migration 084 must already be applied (`notifications.event_key` + `uq_notifications_event_key` + the three 084 triggers present). The pre-execution block proves this; if any row is `false`, stop.

1. Open the Supabase SQL Editor on a new query tab.
2. Paste the entire contents of `085_notification_money_and_trust_producers.sql`.
3. Run it as one script (the editor wraps it in a single transaction).
4. Read the pre-check result set: all `ok = true`.
5. Read the notices: ten `OK …` lines, no `FAIL` warnings. `INFO notification row count after migration: N (unchanged by 085)` is expected.
6. Confirm with:
   ```sql
   SELECT tgname FROM pg_trigger
   WHERE tgname LIKE 'trg_notify_%' AND NOT tgisinternal
   ORDER BY tgname;   -- expect 7: 3 from 084, 4 from 085
   ```
7. Smoke test (safe, rolls back):
   ```sql
   BEGIN;
   SELECT public.create_in_app_notification(
     (SELECT customer_id FROM public.bookings LIMIT 1),
     'booking.completed', 'Puja Completed',
     'Your puja has been completed. Thank you for choosing Kashi Veda.',
     (SELECT id FROM public.bookings LIMIT 1), 'smoke:085:' || gen_random_uuid());
   ROLLBACK;
   ```
8. If the script errors: the transaction rolled back; nothing is half-applied. Fix and re-run in a **new** tab. To disable Phase 1 only, drop the four triggers (the recovery block in the file lists the exact statements); existing notifications are never deleted.

No `db push`, no `migration repair`, no automatic application was performed.

## 12. Remaining risks and limitations

1. **Expiry followed by late capture.** A booking payment can expire (customer is told "not completed"), then be confirmed by timeout recovery if the gateway charge settles late. Both messages are truthful at the moment they are sent, but the sequence can read oddly. Documented, not suppressed — suppressing it would hide the only notice an abandoned checkout ever gets.
2. **Kundli and astrology refunds stay silent.** Deliberate: no booking deep link and out of Phase 1 scope. They belong to their module phases.
3. **`payment_orders.status='failed'` is currently unreachable.** No migration or Edge Function writes it; only `expired` and `cancelled` are written today. The failure branch is implemented and tested by direct transition so it works the moment a gateway-failure writer exists, but production will exercise the `expired` copy in practice.
4. **Balance receipts depend on order status, not the RPC return.** Any future admin/backfill path that flips a balance order to `paid` will notify the customer. That is the correct contract, but it is a broader surface than the RPC alone.
5. **Refund "initiated" timing.** The row is created inside a transaction; the notification appears when it commits. For `queue_balance_overpayment_refund` the deferred trigger fires at commit, which is the intended moment.
6. **No push/FCM.** Everything is `in_app`; the customer must open the app. Out of scope for this phase.
7. **Rollout ordering.** Producers may be deployed before the app update — safe since Phase 0 renders unknown types with a generic icon and stored text, but the specific icons/labels only appear once the client build ships.
8. **No production verification yet.** Every result here is from local PostgreSQL 17 inside a rolled-back transaction; nothing has been observed on production data, and 085 is explicitly not applied.
