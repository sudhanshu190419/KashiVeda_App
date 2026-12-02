# Kashi Veda — Phase 1B: Server-Side Notification Event Producers

**Implementation report**
**Scope:** Create the missing notification producers so authoritative business events write
`public.notifications` rows that the existing in-app notification centre can display.
**Phase 2 (FCM/APNs/native push): not started.**

---

## 1. What changed

| Artefact | Type | Purpose |
| --- | --- | --- |
| `supabase/migrations/084_notification_event_producers.sql` | New migration | Idempotent in-app notification producers for booking, refund and kundli events |
| `__tests__/notification_event_producers.test.ts` | New test suite | 23 assertions covering the producers' guarantees and integration contracts |

**No existing file was modified.** No RPC body, Edge Function, UI component, RLS policy, or
earlier migration was edited.

### Why triggers instead of rewriting RPCs

`confirm_booking_payment`, `cancel_booking_and_calculate_refund`, `pandit_cancel_booking`,
`request_booking_reschedule`, `reconcile_processed_refund` and the five kundli functions are
large, security-critical, and already covered by their own regression suites. Redefining them
would have duplicated business logic across ~2,500 lines of PL/pgSQL and risked silent drift.

The producers are therefore `AFTER` triggers on the authoritative **status columns**:

- They execute **inside the caller's transaction**, so they inherit atomicity and rollback
  exactly — no separate transaction, no `dblink`, no autonomous commit.
- They never alter business state (`RETURN NEW`, no writes to business tables).
- They fire only on real transitions (`WHEN NEW.status IS DISTINCT FROM OLD.status`).

This satisfies "prefer atomic notification creation inside authoritative database operations or
carefully designed database triggers" while leaving every workflow intact.

---

## 2. Schema change (minimal, justified)

```sql
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS event_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_event_key ON public.notifications(event_key);
```

**Why it is necessary:** the table had no event identifier. Webhook retries, reconciliation
replays and repeated RPC calls all re-reach the same status transition. A durable key is the only
reliable dedupe mechanism; counting on transient checks inside a trigger is racy under concurrent
retries.

**Why it is safe:** the column is nullable and PostgreSQL unique indexes treat `NULL`s as
distinct, so all existing rows remain valid and no backfill is required. No other column,
constraint, policy or index was added or changed.

---

## 3. Single authoritative writer

```sql
public.create_in_app_notification(
    p_recipient_id, p_type, p_title, p_body,
    p_related_booking_id DEFAULT NULL, p_event_key DEFAULT NULL
) RETURNS UUID
```

- Always writes `channel = 'in_app'` **explicitly** — the legacy `DEFAULT 'push'` is never relied on.
- Writes `status = 'sent'` and `sent_at = now()` because in-app delivery is immediate.
- `ON CONFLICT (event_key) DO NOTHING` makes every call idempotent.
- Returns `NULL` for incomplete input; never raises for a duplicate.
- `SECURITY DEFINER`, `SET search_path = public`, and `REVOKE ALL … FROM PUBLIC, anon, authenticated`,
  so no client role can call it directly.

There is exactly **one** `INSERT INTO public.notifications` statement in the entire repository.

---

## 4. Event → notification mapping

| Event | Trigger | Recipient | Type | Title / body | `related_booking_id` | Event key |
| --- | --- | --- | --- | --- | --- | --- |
| **A. Booking confirmed** (payment verified) | `bookings` → `status = 'confirmed'` | `bookings.customer_id` (profile/auth id) | `booking.confirmed` | *Puja Booking Confirmed* / “Your Puja booking has been confirmed successfully.” | booking id | `booking.confirmed:<bookingId>` |
| **B. Payment confirmed** | Same transition (canonical point) | customer (as above) | `booking.confirmed` | as above | booking id | `booking.confirmed:<bookingId>` |
| **C. Booking cancelled** | `bookings` → `status = 'cancelled'` | customer **and** pandit (`pandit_profiles.user_id`), each excluding the actor | `booking.cancelled` | *Booking Cancelled* / “Your Puja booking has been cancelled.” · “A Puja booking assigned to you has been cancelled.” | booking id | `booking.cancelled:customer:<id>` · `booking.cancelled:pandit:<id>` |
| **D. Booking rescheduled** | `bookings` → `status = 'rescheduled'` | counterparty (actor excluded) | `booking.rescheduled` | *Booking Rescheduled* / “Your booking schedule has been updated.” · “A booking assigned to you has been rescheduled.” | booking id | `booking.rescheduled:<role>:<id>:<reschedule_count>` |
| **E. Pandit assignment** | same `confirmed` transition | `pandit_profiles.user_id` for `bookings.pandit_id` | `booking.pandit_assigned` | *New Booking Assigned* / “A new Puja booking has been assigned to you. &lt;booking_number&gt;.” | booking id | `booking.pandit_assigned:<bookingId>` |
| **F. Refund processed** | `refunds` → `status = 'processed'` (from any other status) | customer resolved via `refunds → payment_transactions → payment_orders → bookings.customer_id` | `payment.refund_processed` | *Refund Processed* / “Your refund has been successfully processed.” | resolved booking id | `payment.refund_processed:<refundId>` |
| **G. Kundli order status** | `kundli_orders` → any status change | `kundli_orders.customer_id` (actor excluded) | `kundli.order_status` | *Kundli Order Updated* / status-specific body | `NULL` (the FK points at `bookings`, not kundli orders) | `kundli.order_status:<orderId>:<status>` |

### Recipient determination rationale

- **Customer** is `bookings.customer_id` / `kundli_orders.customer_id`; both reference
  `public.profiles(id)`, which is the auth identity used by `recipient_id` RLS and by the
  notification centre's `auth.uid()` query.
- **Pandit** is resolved through `pandit_profiles.user_id`, never by phone/name matching.
- **Actor exclusion:** `auth.uid()` is read defensively (wrapped in an exception guard). A party
  is skipped when it is the actor, so a customer cancelling does not self-notify while the pandit
  still does — and vice versa. `auth.uid()` is `NULL` for service-role calls (webhooks,
  reconciliation), in which case all affected parties are notified. This is why
  `razorpay-webhook` yields a customer confirmation **and** a pandit assignment.
- **Reschedule** recipients are keyed per occurrence using `reschedule_count`, so two genuine
  reschedules produce two notifications while a retried call cannot.

### Kundli body mapping

| Status | Body | Notifies |
| --- | --- | --- |
| `draft`, `payment_pending` | — | **No** (internal/pre-payment) |
| `paid` | “Your Kundli order payment has been received.” | Yes |
| `in_progress` | “Your Kundli order is now being prepared.” | Yes |
| `document_uploaded` | “Your Kundli is ready for review.” | Yes |
| `customer_confirmed` | “Your Kundli order confirmation has been recorded.” | Yes (unless the customer is the actor) |
| `completed` | “Your Kundli order has been completed.” | Yes |
| `cancelled` | “Your Kundli order has been cancelled.” | Yes |
| `disputed` | “Your Kundli order has been flagged as disputed.” | Yes |

---

## 5. Duplicate-prevention strategy

Three independent layers:

1. **Transition predicate.** Every trigger is `AFTER UPDATE OF <status>` with
   `WHEN (NEW.status IS DISTINCT FROM OLD.status)`. A re-applied `UPDATE` that leaves the status
   unchanged cannot fire the producer.
2. **Existing business idempotency.** `reconcile_processed_refund` already short-circuits with
   `already_processed`; `confirm_booking_payment` is likewise re-entrant. Those guarantees are
   untouched.
3. **Durable event key.** `ON CONFLICT (event_key) DO NOTHING` makes the insert itself idempotent,
   so even a concurrent duplicate (webhook retry racing the reconciliation sweeper) produces a
   single row.

Event keys encode the natural identity of the event — booking id, refund id, kundli order +
status, and `reschedule_count` for reschedules — never a timestamp or random value.

### Known, intentional consequence

A rescheduled booking that later re-confirms re-enters `status = 'confirmed'`, but
`booking.confirmed:<bookingId>` is already taken, so no second confirmation notification is
created. The customer was already informed via `booking.rescheduled`. This is deliberate.

---

## 6. Atomicity and failure isolation

- **Same transaction.** Triggers are part of the statement that changes business state. If
  `confirm_booking_payment` rolls back, the notification insert rolls back with it — a failed
  payment can never leave a notification behind.
- **Notification failure cannot reverse business success.** Each producer wraps its insert in
  `BEGIN … EXCEPTION WHEN OTHERS THEN RAISE WARNING …; END`. A notification defect degrades to a
  warning; it can never abort a captured payment, a cancellation or a refund. (There is no
  `RAISE EXCEPTION` in any producer.)
- **No distributed side effects.** No `pgmq` sends, no HTTP calls, no autonomous transactions in
  this migration.
- **No historical writes.** No `UPDATE`/`DELETE` on `notifications`, no `INSERT … SELECT` backfill.
  Producers only observe new transitions.

---

## 7. Compatibility with the notification centre

| Requirement | Status |
| --- | --- |
| `channel = 'in_app'` on every row | Enforced in the single writer |
| `recipient_id` = auth identity | Resolved from profiles / pandit_profiles.user_id |
| `type` understood by `NOTIFICATION_NAV_MAP` | All emitted types are members |
| `related_booking_id` populated where applicable | Bookings + refunds; null for kundli (FK is to bookings) |
| Retrieved by `fetchPage` | `recipient_id` + `channel='in_app'` + `created_at` ordering all satisfied |
| Unread count / badge | New rows have `read_at = NULL` → counted by `fetchUnreadCount` |
| Mark-as-read | Unchanged (`UPDATE … SET read_at` under existing RLS) |
| Realtime insertion | `notifications` is already in the publication; `INSERT` events will now occur |
| UI changes | **None required** |

Text is English-only at the database layer, matching the existing schema convention
(`notifications.title` / `body` are plain `TEXT`); the UI already renders bilingual labels and
falls back to the stored body. No hardcoded language switch was introduced.

---

## 8. Test results

```
npm test -- --testPathPattern="(notification_event_producers|notifications.test|automatic_refund_dispatch|booking_payment_rpc_remediation)"
→ Test Suites: 4 passed, 4 total
→ Tests:       148 passed, 148 total
```

New suite `__tests__/notification_event_producers.test.ts` — **23/23 passing**, covering the
requested scenarios:

| Required scenario | Test |
| --- | --- |
| 1. Booking confirmation → exactly one notification | `booking confirmation produces exactly one customer notification` |
| 2. Duplicate webhook does not duplicate | `webhook retries cannot duplicate a notification` |
| 3. Customer cancellation notifies the affected party | `customer cancellation notifies the counterparty (pandit)` |
| 4. Pandit cancellation notifies the affected party | `pandit cancellation notifies the counterparty (customer)` |
| 5. Reschedule notifies the correct event | `rescheduling notifies the correct event, keyed per occurrence` |
| 6. Pandit assignment reaches the correct pandit | `new pandit assignment notifies the pandit, once per booking` |
| 7. Refund requested ≠ processed | `refund requested or dispatched does not create a processed notification` |
| 8. Refund processed notifies | `successful refund processing notifies the customer with booking context` |
| 9. Kundli transitions notify | `kundli status transitions notify the customer, pre-payment states stay silent` |
| 10. Failed transactions leave no records | `failed transactions cannot leave notification records` + `notification failure can never reverse a completed payment/refund` |
| 11. Every row has `channel='in_app'` | `every notification written by the producers uses channel = 'in_app' explicitly` |
| 12. Types match UI navigation | `every produced type is understood by the notification centre` |
| 13. Cross-user isolation | `does not weaken RLS …` + existing `notifications.test.tsx` account-switching test |

Additional structural assertions: single writer, no second table, no backfill, no policy changes,
`SECURITY DEFINER` + `search_path` hardening, helper not callable by client roles.

### Database-level validation

A structural check of the migration was run (dollar-quote balance, one `$$;` per function,
trigger count, `BEGIN`/`END` balance including the `CASE` terminator, explicit `in_app` literal,
absence of the `push` default) — all clean.

**A live Postgres apply was not possible:** the Supabase CLI (2.109.0) and Docker CLI are present,
but the Docker daemon is not running (`dockerDesktopLinuxEngine` pipe unavailable), so
`supabase db start/reset` cannot execute. The migration was therefore **not applied anywhere**,
including production.

### TypeScript

```
npx tsc --noEmit
→ 84 errors, 0 in `supabase/migrations/**` (SQL) or in any Phase 1B file
```

The 84 errors are pre-existing and confined to 18 unrelated files
(`BecomeAPanditBanner.tsx`, `MuhuratProposalCard.tsx`, `BookingWizardScreen.tsx`,
`ExploreScreen.tsx`, `PanchangScreen.tsx`, `KundliScreen.tsx`, `TemplesScreen.tsx`,
`PanchangCard.tsx`, `PujaKitCard.tsx`, `UpcomingPujaCard.tsx`,
`supabase/functions/reconcile-payment-orders/index.ts`, and 7 legacy test files).
None were introduced or touched by Phase 1B.

---

## 9. Unresolved issues / follow-ups

1. **Migration not executed.** It must be reviewed and applied by the team
   (`supabase db push` / `supabase migration up`) before producers go live. Until then the
   notification centre will continue to show an empty list.
2. **Realtime requires the publication to include `notifications`** on the deployed project
   (migration `015` declares it locally; not verified remotely).
3. **Payment-timeout cancellations also notify.** A `payment_pending → cancelled` timeout now
   sends “Your Puja booking has been cancelled.” to the customer. This is a genuine committed
   transition and was left in; if product prefers silence for expired unpaid bookings, the
   cancellation branch should additionally require `OLD.status <> 'payment_pending'`.
4. **`payment.refund_dispatched` is not produced.** The UI supports it, but Phase 1B deliberately
   emits only the authoritative `processed` state, per the brief.
5. **Bilingual content** is English at the DB layer. Localising stored bodies would need a
   language column or client-side key mapping — out of scope here.
6. **Grouped deliveries** (e.g. a cancellation that immediately refunds) intentionally produce two
   different notifications with different types and keys.

---

## 10. Confirmations

- **No historical data was modified.** No rows were inserted, updated or deleted by this work; the
  migration was never applied to any database. Producers only fire on new status transitions, and
  there is no backfill statement.
- **No unrelated workflow was altered.** Zero existing files were edited; the producers are
  additive triggers that do not change business state or transaction boundaries.
- **No RLS was weakened.** No policy statements in the migration; existing
  `notifications_select_recipient` / `notifications_update_recipient` / `notifications_select_admin`
  remain the only access paths, and helper functions are revoked from client roles.
- **No credentials were read or exposed.**
- **Native push was not implemented.** No FCM, APNs, Notifee, Expo notifications, push tokens or
  device-token tables. Phase 2 has not been started.
