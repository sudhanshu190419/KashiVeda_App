# Kashi Veda — Migration 084 Pre-Deployment Review

**Type:** Read-only, independent technical review
**Subject:** `supabase/migrations/084_notification_event_producers.sql`
**Method:** Static review of 084 against the full local migration chain (001–083), plus read-only
remote inspection through the linked Supabase CLI.

**Restrictions observed:** migration 084 was not modified; no migration was created or applied; no
production data was written; no test notifications inserted; no booking/payment/refund/Kundli logic
changed; no secrets read or printed.

---

## 1. Overall deployment recommendation

**Do not deploy 084 as-is yet.** The SQL is structurally sound and every referenced column, enum
and relationship resolves against the schema — but three issues must be resolved first:

1. **BLOCKER — the deployed database is 22 migrations behind local** (remote stops at `062`;
   `063–084` are missing). `supabase db push` would apply all 22 in one shot, including
   payment-critical changes (`075`, `083`). That is a far larger release than this migration.
2. **HIGH — notification code sits outside the exception guard** in two producers, so a
   notification-path failure can still abort a payment/refund transaction, contradicting the
   migration's central safety claim.
3. **MEDIUM — `payment_pending → cancelled` (payment timeout) notifies both customer and pandit**,
   including a pandit who never had a paid assignment.

There is also **no real PostgreSQL execution evidence** for 084 — only static assertions (see §6).

---

## 2. SQL correctness findings

### Verified correct

| Item | Evidence |
| --- | --- |
| `bookings.booking_number` is `TEXT NOT NULL` (used in the pandit body) | `006_bookings.sql:13` |
| `bookings.customer_id` → `profiles(id)` (auth identity) | `006:14` |
| `bookings.pandit_id` → `pandit_profiles(id)` | `006:15` |
| `bookings.reschedule_count SMALLINT` present, `CHECK 0..1` | `006:27` |
| `pandit_profiles.user_id` → `profiles(id)`, `UNIQUE NOT NULL` | `003_pandit_domain.sql:13` |
| `kundli_orders.customer_id` → `profiles(id)` | `008_kundli.sql:15` |
| `refunds.payment_transaction_id` → `payment_transactions(id)` | `007:75` |
| `payment_transactions.payment_order_id` → `payment_orders(id)` | `007:54` |
| `payment_orders.booking_id` → `bookings(id)` (nullable) | `007:19` |
| `notifications` has `recipient_id, channel, type, title, body, related_booking_id, status, sent_at, read_at, created_at` | `010_engagement.sql:35-47` |
| `notification_channel` includes `in_app`; `notification_status` includes `sent` | `001:355-372` |
| `booking_status` includes `confirmed/cancelled/rescheduled` | `001:131-142` |
| `refund_status` includes `processed` | `001:236-241` |
| `kundli_order_status` includes all seven mapped values | `001:272-282` |
| Trigger syntax `AFTER UPDATE OF status … FOR EACH ROW WHEN (…) EXECUTE FUNCTION` | PostgreSQL 11+ valid |
| `ON CONFLICT (event_key)` matches the new unique index | 084:33-34, 84-85 |
| `AFTER` trigger returning `NEW` | Correct (return value ignored for AFTER) |
| Default arguments | `p_related_booking_id UUID DEFAULT NULL, p_event_key TEXT DEFAULT NULL` — non-default params precede defaults ✔ |
| No `COMMIT` / autonomous transaction / `dblink` | Verified absent |

### Findings

**F1 — HIGH. Exception guard does not cover recipient resolution.**

In `trg_notify_booking_event` the following run **before** the `BEGIN … EXCEPTION` block:

```sql
SELECT pp.user_id INTO v_pandit_user
FROM public.pandit_profiles pp WHERE pp.id = NEW.pandit_id;

v_booking_label := COALESCE(' ' || NEW.booking_number, '');
```

`trg_notify_refund_processed` likewise performs its three-table `SELECT … INTO` outside the guard.

If any of those raise (permission drift, a future column rename, RLS forced on referenced tables, a
lock timeout), the exception propagates out of the trigger and **rolls back the business
transaction** — a payment confirmation or refund reconciliation would fail because of a
notification-path error. This is precisely the failure mode the migration claims to prevent.

**F2 — LOW. `SET search_path = public` rather than `''`.**

Every object reference is schema-qualified (`public.*`, `auth.uid()`), so the practical risk is low,
but the hardening relies on author discipline rather than the setting itself. `search_path = ''`
would enforce it.

**F3 — INFO. `p_event_key` is nullable.**

`create_in_app_notification` accepts `NULL` and then `ON CONFLICT` cannot dedupe (NULLs are
distinct). All three producers pass a key today; a future caller might not, silently losing
idempotency.

**F4 — INFO. `reschedule_count` is capped at 1.**

Combined with the event key that includes `reschedule_count`, the key is effectively binary per
booking. Not a defect; noted for accuracy.

**F5 — INFO. Confirmation is deduped across a reschedule cycle.**

A booking that is rescheduled and later re-confirms (`status` returns to `confirmed`) will not
re-emit `booking.confirmed` because `booking.confirmed:<id>` is already taken. This is intentional
and was documented, but it means a re-paid booking produces no second confirmation.

---

## 3. Security findings

| Check | Result |
| --- | --- |
| `SECURITY DEFINER` with explicit `search_path` | ✔ present on all four functions |
| Client roles cannot call the helpers | ✔ `REVOKE ALL … FROM PUBLIC, anon, authenticated` on all four |
| RLS policies changed/weakened | ✘ none — no `CREATE/DROP/ALTER POLICY`, no `DISABLE ROW LEVEL SECURITY` |
| `authenticated` grants changed | ✘ untouched (`SELECT`, `UPDATE(read_at)` only, `012:1388-1389`) |
| Recipient derived from client input | ✘ no — always from `bookings` / `kundli_orders` rows |
| Event key derived from client input | ✘ no — server-side ids only |
| Secrets / service-role keys in SQL | ✘ none |

**S1 — MEDIUM (operational). Ownership dependency.**
`SECURITY DEFINER` executes with the privileges of the function owner. `public.notifications` has
RLS enabled and **no INSERT policy**; `authenticated` has no INSERT grant. Inserts therefore succeed
only because the owner bypasses RLS (no `FORCE ROW LEVEL SECURITY` exists anywhere —
verified). If 084 is ever applied by a non-owner role, every insert is denied, the `EXCEPTION`
handler converts it to a `WARNING`, and notifications silently never appear. `supabase db push`
runs as `postgres`, which is expected to work — but this must be confirmed after apply.

**S2 — LOW. Re-grant hazard.**
`REVOKE` statements apply to the function as created. A future `CREATE OR REPLACE FUNCTION` in a
later migration restores default `PUBLIC` execute privileges unless the revoke is repeated.

---

## 4. Event and recipient correctness

| Producer | Recipient resolution | Assessment |
| --- | --- | --- |
| Booking confirmed | `NEW.customer_id` (profile/auth id) | ✔ correct |
| Pandit assignment | `pandit_profiles.user_id` for `NEW.pandit_id` | ✔ correct; only fires on the first transition into `confirmed` |
| Customer cancellation | pandit notified, customer excluded via `auth.uid()` | ✔ correct |
| Pandit cancellation | customer notified, pandit excluded | ✔ correct |
| Reschedule | counterparty (actor excluded), keyed by `reschedule_count` | ✔ correct |
| Refund processed | `refunds → payment_transactions → payment_orders → bookings.customer_id` | ✔ correct; `LEFT JOIN` yields `NULL` customer → early return |
| Kundli status | `kundli_orders.customer_id`, `draft`/`payment_pending` silent | ✔ correct |

**Actor detection.** `auth.uid()` reflects the JWT of the invoking session, not the function
definer, so `pandit_cancel_booking` invoked by the pandit excludes the pandit correctly. When these
RPCs are invoked by the **service role** (`razorpay-webhook`, `process-webhook-events`,
`reconcile-payment-orders`, cron), `auth.uid()` is `NULL` and **both parties are notified**. That is
the intended behaviour, and it is also the trigger of the payment-timeout problem in §5.

**Duplicates.** Three independent layers hold up:
1. `WHEN (NEW.status IS DISTINCT FROM OLD.status)` — a re-applied UPDATE cannot fire.
2. Business-level idempotency already present in `reconcile_processed_refund` (`already_processed`)
   and `confirm_booking_payment`.
3. `ON CONFLICT (event_key) DO NOTHING` — covers concurrent retries that race past (1) and (2).

`pandit_cancel_booking` and `cancel_booking_and_calculate_refund` both perform
`UPDATE public.bookings SET status = 'cancelled'` (`024:552-555`, `024:221-224`), so the trigger
does see both cancellation paths.

**Kundli coverage.** `admin_cancel_kundli_order` (status → `cancelled`), the document-upload trigger
(`019` → `document_uploaded`), and `confirm_kundli_and_enable_payout` all route through the status
change and are covered. `admin_reassign_kundli_pandit` changes `pandit_id`, not `status`, so it
correctly produces nothing.

---

## 5. Payment-timeout notification decision

**Transitions found** (all pre-payment):

| Location | Condition | Result |
| --- | --- | --- |
| `056:1693-1699` | booking unpaid and overdue / conflicting | `status='cancelled'`, `cancellation_reason = 'payment_timeout'` **or** `'booking_conflict'` |
| `056:2384-2388` | payment-order expiry sweep | `status='cancelled'`, `cancellation_reason='payment_timeout'` |

**Current behaviour of 084:** both are ordinary `→ cancelled` transitions, so the cancelled branch
runs.

- **Customer:** notified — “Your Puja booking has been cancelled.” (unless the customer is the
  actor).
- **Pandit:** notified — “A Puja booking assigned to you has been cancelled.” whenever
  `auth.uid()` is `NULL` (cron/webhook sweep) or is not the pandit.

**Assessment**

- **Pandit notification: inappropriate.** Payment never succeeded, so the booking was never a real
  assignment. This produces cancellation noise for pandits from abandoned checkouts, and it
  discloses customer booking attempts that never became business. This is the clearest defect.
- **Customer notification: questionable but defensible.** They abandoned the booking; telling them
  it expired is not wrong, but it is not an “affected party” in the Phase 1B sense.

**Recommended minimal correction (not implemented):** guard the cancelled branch on the previous
state, e.g.

```sql
ELSIF NEW.status = 'cancelled'::public.booking_status
      AND OLD.status <> 'payment_pending'::public.booking_status THEN
```

One clause, no schema change, keeps every post-payment cancellation intact, and removes both
timeout notifications. If product wants to keep a *customer-only* expiry notice, the narrower guard
`AND NOT (OLD.status = 'payment_pending' AND NEW.cancellation_reason = 'payment_timeout')` plus a
pandit-side condition is the alternative.

---

## 6. Localization findings

**How the screen renders today** (`NotificationsScreen.tsx:159-162`):

```ts
const typeLabel = isHi ? TYPE_LABEL[notification.type].hi : TYPE_LABEL[notification.type].en;
const displayTitle = notification.title ?? typeLabel;
const displayBody = notification.body;
```

- `title` is used verbatim when present; the localized `TYPE_LABEL` only appears when `title` is
  `NULL`.
- `body` is always rendered verbatim.

**Consequence:** because every producer writes an English `title`, a Hindi user sees English titles
and English bodies for all six produced types. The existing Hindi `TYPE_LABEL` map is bypassed.

**Options that do not disturb types, navigation, Realtime or existing rows**

1. **Recommended — client-side translation keyed by `type`.** Keep the DB text as the canonical
   fallback and add per-type localized title/body to `src/shared/i18n`. No schema change, no change
   to `type` values, no change to the Realtime payload, and the 7 existing rows keep rendering via
   the fallback chain (`localized(type) ?? notification.title ?? typeLabel`).
2. **Schema route — add nullable `title_hi` / `body_hi`.** Producers write both; UI prefers `_hi`
   when `language === 'hi'` and falls back to English. Larger payloads and a migration; unnecessary
   while content is a fixed set of six strings.
3. **Cheap partial — stop writing `title`.** The localized `TYPE_LABEL` then renders, but bodies
   remain English, so this fixes only half the problem. Also reduces information when the type
   label is generic.

All three preserve navigation (which keys off `type`, not text), Realtime (payload shape unchanged)
and existing records. **Not implemented**, per the brief.

---

## 7. Local versus remote database verification

**Link status**

- `supabase/.temp/project-ref` contains a project ref → the CLI **is linked**.
- `supabase/config.toml` has `project_id = "KashiVeda"` (the local instance name, not the remote ref).

**Remote migration state (read-only, `supabase migration list --linked`)**

| Result | Detail |
| --- | --- |
| Applied remotely | `001` – `062` |
| **Missing remotely** | `063 064 065 066 067 068 069 070 071 072 073 074 075 076 077 078 079 080 081 082 083 084` (22 migrations) |

This is the single most important deployment fact: **the deployed schema is not the schema 084 was
written against.** 084's own dependencies all live at or below `062` (see §2), so it *can* apply —
but it cannot be applied alone without dragging in 22 other migrations.

**Remote `public.notifications`**

- Exists, contains **7 rows** (so production is not empty — contrary to the earlier assumption).
- Index list confirms only the six legacy indexes plus the primary key:
  `idx_notifications_recipient_id`, `idx_notifications_status`, `idx_notifications_channel`,
  `idx_notifications_created_at`, `idx_notifications_related_booking_id`,
  `idx_notifications_recipient_unread`, `notifications_pkey`.
- **No `uq_notifications_event_key`** → 084 is definitively not applied.
- `idx_notifications_recipient_unread` recorded 86 index scans, so the centre is actively queried in
  production; the 7 rows mean most users see an empty list.
- Channel values of those 7 rows are **not verifiable** read-only; if any are `'push'` they would be
  invisible to the centre.

**Could not be verified remotely**

- Column list of `notifications` (inferred only from indexes).
- Existence of the three functions/triggers — necessarily absent, since 084 is unapplied.
- Whether `notifications` is a member of the deployed `supabase_realtime` publication.

Reason: `supabase db dump` and arbitrary SQL require a running Docker daemon
(`dockerDesktopLinuxEngine` pipe unavailable), and `psql` is not installed. Only the CLI's built-in
read-only inspectors were usable.

---

## 8. Critical blockers

| # | Blocker | Severity |
| --- | --- | --- |
| B1 | Remote is 22 migrations behind local (`063–084`); 084 cannot ship independently of that backlog, which includes payment-critical `075`/`083` | **Critical** |
| B2 | No real PostgreSQL execution of 084 — trigger and PL/pgSQL errors would surface only at apply/first execution | **High** |
| B3 | Recipient resolution outside the exception guard can abort payment/refund transactions | **High** |
| B4 | Payment-timeout cancellations notify the pandit | **Medium** |
| B5 | `SECURITY DEFINER` insert success depends on function ownership vs `notifications` table owner | **Medium** (verify post-apply) |

---

## 9. Minimal recommended corrections (none implemented)

1. **C1 — close the guard.** Move the recipient `SELECT … INTO` and label computation inside the
   `BEGIN … EXCEPTION` block in `trg_notify_booking_event`, and move the three-table `SELECT` inside
   the guard in `trg_notify_refund_processed` (or wrap the entire body).
2. **C2 — suppress pre-payment cancellations.** Add
   `AND OLD.status <> 'payment_pending'::public.booking_status` to the cancelled branch.
3. **C3 — require the event key.** Reject `NULL` `p_event_key` in `create_in_app_notification`
   (`RAISE` or `NOT NULL` parameter) so dedupe cannot be lost silently.
4. **C4 — get execution evidence.** Add `supabase/tests/notification_producers_test.sql` following
   the existing `BEGIN … ROLLBACK` pattern used by `balance_payment_order_immutability_test.sql`,
   and run it against a disposable database with 001–084 applied.
5. **C5 — release plan.** Treat `063–083` as its own reviewed release; do not bundle 084 with them
   by accident.

---

## 10. Test evidence classification

| Evidence type | What exists | Strength |
| --- | --- | --- |
| Unit tests | 23 Jest assertions in `__tests__/notification_event_producers.test.ts`, plus 12 in `notifications.test.tsx`; 148 passing across 4 suites | Good for contracts and regressions |
| Static SQL validation | The 23 tests parse the migration text and assert literals, keys, trigger predicates, absence of backfill/policy changes. A structural script confirmed dollar-quote balance, one `$$;` per function, 3 triggers, `BEGIN`/`END` balance | Medium — catches structural regressions, **not** runtime behaviour |
| Real PostgreSQL execution | **None** | — |
| Remote deployment | Migration history + table/index inspection only | Partial |

**Honest statement:** the Phase 1B tests do **not** prove that the triggers behave correctly in a
database. They prove the migration text still expresses the intended design. No SQL in 084 has ever
been executed. Any claim of database validation for this migration would be incorrect.

---

## 11. Final recommendation

**NO-GO as-is.**

**GO** once:
- C1 and C2 are applied (small, contained edits),
- C3 is applied or consciously accepted,
- C4 produces real execution evidence on a disposable database with 001–084,
- C5 defines how the `063–083` backlog ships,
- and the post-apply ownership/permission check (§3, S1) is run to confirm inserts bypass RLS as
  intended.

Until then the notification centre remains correctly built but unproduced in production, exactly as
the Phase 1 audit found.
