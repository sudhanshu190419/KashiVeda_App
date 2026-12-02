# KASHIVEDA — Phase 2: Pandit Lifecycle Notifications

**Scope:** the twelve missing Pandit-side events across onboarding, verification, Kundli assignment, payout and reviews — reused infrastructure, no rebuild.

**Status:** **READY FOR MANUAL PRODUCTION EXECUTION** with one product caveat that this phase also closes: the Pandit app had no notification centre at all, so the Pandit half of the feature was unreachable. A route and a dashboard entry point were added; see §5 and §12.

**Not applied anywhere.** Migration 086 is delivered as a file for the Supabase SQL Editor. Migrations 001–085 were not modified, 084 was not re-applied, and no historical notification row was read, written or backfilled.

---

## 1. Events implemented

| # | Event | Type | Authoritative source | Recipient |
| --- | --- | --- | --- | --- |
| 1 | Application approved | `pandit.application_approved` | `pandit_applications.status → approved` (approve_pandit_application) | Applicant |
| 2 | Application rejected + reason | `pandit.application_rejected` | `status → rejected`, `rejection_reason` (reject_pandit_application) | Applicant |
| 3 | Document action required | `pandit.documents_action_required` | `pandit_documents.verification_status → rejected` | Pandit |
| 4 | Bank account verified | `pandit.bank_verified` | `pandit_bank_accounts.verification_status → verified` | Pandit |
| 5 | Bank account rejected | `pandit.bank_rejected` | `… → rejected` (admin_verify_pandit_bank_account) | Pandit |
| 6 | Temple association approved | `pandit.temple_approved` | `pandit_temples.status → approved` | Pandit |
| 7 | Temple association rejected | `pandit.temple_rejected` | `pandit_temples.status → rejected` **or** `temple_addition_requests.status → rejected` | Pandit |
| 8 | Account suspended | `pandit.account_suspended` | `pandit_profiles.verification_status → suspended` (admin_suspend_pandit) | Pandit |
| 9 | Account reactivated | `pandit.account_reactivated` | `suspended → approved` (admin_reactivate_pandit) | Pandit |
| 10 | Kundli assigned / reassigned | `kundli.assigned` | `kundli_orders.pandit_id` change, or `payment_pending → paid` on an assigned order | New Pandit only |
| 11 | Payout paid | `pandit.payout_paid` | `pandit_payouts.status → paid` (record_manual_pandit_payout) | Pandit |
| 12 | New customer review | `pandit.review_received` | `reviews` INSERT with `visibility_status='published'` (submit_booking_review) | Pandit |

Deliberately **not** implemented, with reasons:

- **Application submitted acknowledgement** — the applicant is the actor of their own submission, and the wizard already shows the submitted state. Notifying the actor violates the actor-exclusion rule that 084/085 established.
- **Document approved** — auto-approved as internal bookkeeping inside `approve_pandit_application`; the approval notification already covers it.
- **Payout queued / approved / processing** — not a settlement; only the authoritative `paid` state notifies.
- **Booking completion (“payout settled”) for the Pandit** — `mark_booking_completed` is performed *by* the Pandit. Notifying them about their own action is exactly what the brief forbids. There is also no settlement event at completion time: payouts are created separately and paid by an admin.
- **Kundli document uploaded** — recipient would be the admin, and the admin app has no notification centre (stated in the brief).
- **Profile video approved/rejected** — no review status is ever written; `finalize-pandit-video` only transcode/upload. Nothing to observe.

## 2. Recipient mapping

| Event family | Resolution path |
| --- | --- |
| Applications | `pandit_applications.user_id` (a rejected applicant is still a customer profile) |
| Documents | `pandit_documents.pandit_id → pandit_profiles.user_id` |
| Bank | `pandit_bank_accounts.pandit_id → pandit_profiles.user_id` |
| Temples | `pandit_temples.pandit_id` / `temple_addition_requests.pandit_id → pandit_profiles.user_id` |
| Suspension | `pandit_profiles.user_id` |
| Kundli | `kundli_orders.pandit_id → pandit_profiles.user_id` (the **new** Pandit) |
| Payout | `pandit_payouts.pandit_id → pandit_profiles.user_id` |
| Reviews | `reviews.pandit_id → pandit_profiles.user_id` |

`recipient_id` always carries a `profiles.id`; no producer trusts caller input, and no producer writes an admin recipient.

## 3. Files modified

**New**
- `supabase/migrations/086_pandit_lifecycle_notification_producers.sql`
- `supabase/tests/notification_phase2_pandit_test.sql`
- `src/features/notifications/__tests__/notification_phase2_pandit_types.test.tsx`
- `KASHIVEDA_PHASE_2_PANDIT_LIFECYCLE_NOTIFICATION_REPORT.md`

**Edited**
- `src/features/notifications/types.ts` — 12 union members + nav entries
- `src/features/notifications/screens/NotificationsScreen.tsx` — icons, labels, role-aware navigation
- `src/features/notifications/notificationCopy.ts` — English + Hindi copy for all 12
- `src/shared/types/navigation.ts` — `PanditNotifications` route
- `src/navigation/PanditNavigator.tsx` — mounts the notification centre in Pandit mode
- `src/features/pandit/screens/PanditDashboardScreen.tsx` — bell entry point

No booking, payment, refund, Kundli, onboarding or admin RPC was modified.

## 4. Client notification types

Twelve types were added to the `NotificationType` union and to `NOTIFICATION_NAV_MAP`, with a dedicated Ionicons icon and a bilingual (`en`/`hi`) label each — `shield-checkmark`, `shield-outline`, `document-text`, `card`, `card-outline`, `business`, `business-outline`, `lock-closed`, `lock-open`, `wallet`, `chatbubble-ellipses`, `star`.

`notificationCopy.ts` carries the exact English strings the producers write plus Hindi translations. Three bodies are dynamic, and each is modelled as a **prefix** so the variable part survives translation verbatim:

| Type | Stored English | Variable tail |
| --- | --- | --- |
| `pandit.application_rejected` | `Your Pandit application was not approved. Reason: ` | admin's reason |
| `pandit.temple_approved` / `_rejected` | `Temple association approved: ` / `Temple association not approved: ` | temple name |
| `pandit.payout_paid` | `Your payout has been marked as paid: ₹` | amount |

Phase 0/1 behaviour is untouched: the unknown-type fallback still renders a generic icon, a localized “Notification” label and the stored text, and no lookup is ever indexed without an own-property/known-type guard.

**Privacy:** no document path, bank account number, IFSC, UPI id, transaction reference, admin identity, admin reason, reviewer name or review text is ever placed in a notification.

## 5. Navigation behaviour

| Type | Customer mode | Pandit mode |
| --- | --- | --- |
| Any booking type | `BookingDetail(bookingId)` / `Bookings` | `PanditBookingDetail(bookingId)` / `PanditBookings` |
| `kundli.assigned` | non-tappable | `PanditKundli` |
| `pandit.application_approved` | `PanditApplicationStatus` | `PanditDashboard` |
| `pandit.application_rejected`, `pandit.documents_action_required` | `PanditApplicationStatus` | non-tappable |
| `pandit.bank_*` | non-tappable | `PanditPayoutSetup` |
| `pandit.temple_*` | non-tappable | `PanditTemples` |
| `pandit.account_*`, `pandit.review_received` | non-tappable | `PanditProfile` |
| `pandit.payout_paid` | non-tappable | `PanditEarnings` |

Every target is an existing screen; no route was invented. A type whose screen does not exist in the stack the user is in resolves to `null`, so the row stays non-tappable instead of throwing a navigation error. `PanditApplicationStatus` lives in the customer stack because a rejected applicant is still a customer — that is why the application outcomes are reachable in customer mode and not in pandit mode.

**Notification surface:** `NotificationsScreen` was previously mounted only in `CustomerNavigator`; there was no bell, tab or route in `PanditNavigator` at all. `PanditNotifications` is now a Pandit stack route, mounted with the same screen, and `PanditDashboard` has a bell button. No new screen was written.

## 6. Database migration

`supabase/migrations/086_pandit_lifecycle_notification_producers.sql` — nine functions, nine triggers, nothing else. No table, column, index, policy, grant, publication or existing function is altered; 084's writer is called, not replaced.

| Function | Trigger | Timing |
| --- | --- | --- |
| `trg_notify_pandit_application_reviewed` | `pandit_applications` AFTER UPDATE OF status | row |
| `trg_notify_pandit_document_rejected` | `pandit_documents` AFTER UPDATE OF verification_status | row |
| `trg_notify_pandit_bank_reviewed` | `pandit_bank_accounts` AFTER UPDATE OF verification_status | row |
| `trg_notify_pandit_temple_reviewed` | `pandit_temples` AFTER INSERT OR UPDATE OF status | row |
| `trg_notify_temple_request_rejected` | `temple_addition_requests` AFTER UPDATE OF status | row |
| `trg_notify_pandit_verification_change` | `pandit_profiles` AFTER UPDATE OF verification_status | row |
| `trg_notify_kundli_assigned` | `kundli_orders` AFTER INSERT OR UPDATE OF pandit_id, status | row |
| `trg_notify_payout_paid` | `pandit_payouts` AFTER UPDATE, `REFERENCING NEW TABLE` | **statement** |
| `trg_notify_review_received` | `reviews` AFTER INSERT | row |

**Why the payout producer is statement-level:** `record_manual_pandit_payout` settles every eligible payout in a single `UPDATE`. A row trigger would send a Pandit one message per payout for one bank transfer. The transition table aggregates per Pandit and per settlement instant, so the message carries the total (`₹1250.00` for the two-row fixture).

**Kundli assignment rules:** an unpaid order is silent (an abandoned Kundli checkout must not tell a Pandit about work that does not exist); the notification fires when an assigned order becomes paid, or when an already-active order is reassigned. The previous Pandit is never notified as newly assigned.

## 7. Event keys

| Event | Key |
| --- | --- |
| Application approved | `pandit.application_approved:<application_id>:<epoch(approved_at)>` |
| Application rejected | `pandit.application_rejected:<application_id>:<epoch(reviewed_at)>` |
| Document action | `pandit.documents_action_required:<document_id>:<epoch(reviewed_at)>` |
| Bank verified / rejected | `pandit.bank_verified:<bank_account_id>:<epoch(verified_at)>` (same shape for rejected) |
| Temple association | `pandit.temple_approved:<pandit_id>:<temple_id>:<epoch(reviewed_at)>` |
| Temple request rejected | `pandit.temple_rejected:request:<request_id>` |
| Suspended / reactivated | `pandit.account_suspended:<pandit_profile_id>:<epoch(updated_at)>` |
| Kundli assigned | `kundli.assigned:<order_id>:<pandit_id>:<epoch(updated_at)>` |
| Payout paid | `pandit.payout_paid:<pandit_id>:<epoch(confirmed_at)>` |
| Review received | `pandit.review_received:<review_id>` |

Every key embeds the entity identity first, so two recipients can never collide on one globally unique key. Where the same entity can genuinely be decided twice (a resubmitted application, a re-verified bank account, a Kundli reassigned A→B→A), the key also carries the transition instant taken from the authoritative column the RPC writes (`approved_at`, `verified_at`, `reviewed_at`, `updated_at`, `confirmed_at`) — never `now()` inside the trigger, and never a random value. Replays of the same write reuse the same timestamp and are therefore deduplicated.

## 8. Exception handling

Each of the nine producers wraps **all** of its notification-only work — recipient lookup, temple/name lookup, copy selection, the aggregate query, the insert — inside `BEGIN … EXCEPTION WHEN OTHERS THEN RAISE WARNING`. The business statement is never inside the guard, because the guard lives in the trigger body, not the RPC.

Verified on real PostgreSQL by dropping `create_in_app_notification` and replacing it with a function that always raises, then performing four business transitions:

- bank verification → still `verified`
- Kundli reassignment → still the new Pandit
- suspension → still `suspended`
- payout settlement → still `paid`

All four committed with `WARNING` output only. The real writer definition is then restored from `pg_get_functiondef`.

## 9. PostgreSQL execution evidence

`supabase/tests/notification_phase2_pandit_test.sql` — 20 numbered requirements, run against the local Supabase PostgreSQL 17 container inside one transaction: migrations 077→086 applied, tests run, `ROLLBACK`. Afterwards the database is unchanged (no `trg_notify_%` function, no `notifications.event_key`), proving nothing was persisted.

```
psql_exit=0
PASS 0:  no notification exists before any Pandit transition
PASS 1:  application approval notifies the applicant in-app
PASS 2:  application rejection notifies the applicant and carries the reason
PASS 3:  a rejected document requests action without exposing the file
PASS 4:  bank verification notifies the Pandit without bank details
PASS 5:  bank rejection notifies the Pandit once
PASS 6:  temple association approval names the temple and reaches the right Pandit
PASS 7:  a rejected temple request notifies the requesting Pandit
PASS 8:  suspension notifies the Pandit without admin detail
PASS 9:  reactivation notifies the Pandit
PASS 10: initial Kundli assignment notifies only after payment, exactly once
PASS 11: reassignment notifies the new Pandit and never re-notifies the previous one
PASS 12/13: queued payouts stay silent and a paid settlement sends one aggregated message
PASS 14: a new review notifies the Pandit without reviewer content
PASS 15: every Phase 2 event reaches the correct Pandit-side recipient
PASS 16: repeated writes of the same status never duplicate a notification
PASS 17: the acting applicant is never notified of their own action
PASS 18: all 11 pandit notifications use channel = in_app
PASS 19: notification failures cannot reverse onboarding, assignment, suspension or payout state
PASS 20: 084/085 notifications are unchanged and still fire
ALL PHASE 2 PANDIT NOTIFICATION CHECKS PASSED
```

Migration self-verification (inside the same run): **24 `OK` notices, 0 `FAIL`** from the 086 block (53 `OK` across all three blocks with 084 and 085) — SECURITY DEFINER + `search_path=''` on all nine functions, no EXECUTE for anon/authenticated, all nine triggers attached, the seven earlier producers still attached, RLS still enabled with 3 policies, no INSERT policy, `authenticated` still cannot insert, row count 0.

Regression suites re-run with 086 applied: `notification_producers_test.sql` **21/21 PASS**, `notification_phase1_money_test.sql` **22/22 PASS**.

## 10. Jest results

```
PASS src/features/notifications/__tests__/notification_phase2_pandit_types.test.tsx   (24 tests)
PASS src/features/notifications/__tests__/notification_phase1_money_types.test.tsx
PASS src/features/notifications/__tests__/notifications.test.tsx
PASS src/features/notifications/__tests__/notification_localization.test.tsx
PASS src/features/notifications/__tests__/notification_unknown_type.test.tsx
PASS __tests__/notification_event_producers.test.ts
PASS __tests__/pandit_customer_reviews.test.tsx
PASS __tests__/pandit_booking_detail_refresh.test.tsx
PASS __tests__/pandit_temple_specific_pricing.test.tsx
PASS __tests__/customer_bottom_tab_bar.test.tsx

Test Suites: 10 passed, 10 total
Tests:       158 passed, 158 total
```

The 24 new client tests cover: type registry, nav-map targets, bilingual titles/bodies, prefix-preserving Hindi, rendering, distinct icons, Hindi rendering in the list, pandit booking → `PanditBookingDetail`, nine pandit-screen routes, applicant routes in customer mode, unchanged customer navigation, no cross-stack routing, unknown-type fallback (including non-navigability) and unchanged kundli/refund mapping.

## 11. TypeScript results

`npx tsc --noEmit` → **84 errors**, exactly the pre-existing project-wide baseline measured before this phase (the same 84 as Phase 1). Filtering the output for `notifications/`, `PanditNavigator`, `PanditDashboardScreen` and `navigation.ts` returns **zero** matches. One error was introduced by the new test during development (`pandit.something_new` not assignable to the union) and fixed by casting the *stored-row fixture* — the production union remains closed. No `any`, `@ts-ignore` or suppression was added, and unrelated pre-existing errors were left alone.

## 12. Manual SQL deployment instructions

**Prerequisites:** 084 applied (`notifications.event_key`, the writer, 3 triggers) and 085 applied (4 triggers). The pre-execution block verifies both and stops the reader if they are missing.

1. Supabase SQL Editor → new query tab.
2. Paste all of `086_pandit_lifecycle_notification_producers.sql`.
3. Run it as one script (single transaction).
4. Pre-check result set: all `ok = true`.
5. Notices from the 086 block: **24 `OK …`** lines and no `FAIL`. `INFO notification row count after migration: N (unchanged by 086)` is expected.
6. Verify trigger inventory — expect **16** rows:
   ```sql
   SELECT tgname FROM pg_trigger
   WHERE tgname LIKE 'trg_notify_%' AND NOT tgisinternal
   ORDER BY tgname;
   ```
7. Rollback-safe smoke test (no data changes):
   ```sql
   BEGIN;
   SELECT public.create_in_app_notification(
     (SELECT user_id FROM public.pandit_profiles LIMIT 1),
     'pandit.application_approved',
     'Application Approved',
     'Congratulations! Your Pandit application has been approved.',
     NULL,
     'smoke:086:' || gen_random_uuid());
   ROLLBACK;
   ```
8. If the script errors: the transaction rolled back and the schema is still at 085. Start a **new** tab, re-paste, re-run. To disable Phase 2 only, drop the nine triggers listed in the recovery block; existing notification rows are never deleted.

No `db push`, no `migration repair`, no automatic application.

## 13. Remaining limitations

1. **`pandit.documents_action_required` is dormant.** No RPC or Edge Function ever writes `pandit_documents.verification_status='rejected'` — documents are only auto-approved inside `approve_pandit_application`. The producer is implemented and PostgreSQL-tested against the transition, and will simply start working once an admin document-review RPC exists. Labeling it live would be false.
2. **Kundli notifications still carry no order reference.** `notifications.related_booking_id` references `bookings` only, so `kundli.assigned` opens the Pandit's Kundli queue rather than that one order (the same limitation 084 has for `kundli.order_status`). The brief asked for this to be evaluated before implementing a column. **Proposed, not implemented:** a nullable `notifications.related_kundli_order_id UUID REFERENCES public.kundli_orders(id)` plus a 7-argument writer overload. It was deliberately deferred because it changes the shared writer's surface and every producer call site, which is a schema phase of its own, not a copy phase. The client already maps `kundli.order_status` to `KundliDetail` should that column ever materialise.
3. **Payout batches cannot currently exceed one row.** `record_manual_pandit_payout` writes the same UTR into `provider_payout_id` for every row it settles, and that column is UNIQUE, so settling two payouts in one call raises a constraint violation. This is pre-existing business-layer behaviour, outside Phase 2 and not modified. The statement-level producer is correct for the intended shape (and was tested with two rows), but with today's RPC every settlement carries exactly one payout.
4. **Temple approval uses `pandit_temples`, temple rejection can arrive from two sources.** `admin_review_temple_request(approve)` inserts an approved association (one notification, via the association trigger) and a rejected request produces one notification (via the request trigger). If a future admin path both rejects an association *and* leaves its request pending, the Pandit gets one rejection — correct, but the keys differ by source, which is intended.
5. **Suspension is silent about cause.** The admin's reason is internal moderation context and is not copied into the notification; the Pandit is pointed at support. That is a deliberate privacy choice, not an oversight.
6. **Pandit notification discovery is new.** The route and bell are added, but there is no unread badge on the Pandit dashboard (the customer home has one). Adding it means running the notifications query for every Pandit dashboard load; it was left out of this phase to keep the change minimal.
7. **No production verification.** Everything above was measured on local PostgreSQL 17 inside a rolled-back transaction, and on Jest against the compiled client. Nothing has been observed on production data, and 086 is explicitly not applied.
