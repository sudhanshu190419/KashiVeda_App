# KASHIVEDA — Migration 084: Final Validation Report

**Scope:** `supabase/migrations/084_notification_event_producers.sql` (Phase 1B in-app notification producers), the client-side notification localisation added alongside it, and real PostgreSQL validation of the corrected SQL.

**Status:** **READY FOR MANUAL PRODUCTION EXECUTION**

Nothing was deployed. Migration 084 was never executed against production, no `db push` and no `migration repair` was run, and no historical notification, booking, payment or refund row was touched.

---

## 1. Correction strategy — in place, not superseded

Migration 084 is unreleased: it has never been applied to a shared development, staging or production database. It was therefore corrected **in place**, exactly as the brief allows, and there is no follow-up "085" migration to reconcile later.

The file was rewritten as a whole and re-validated from scratch (see §5), so the delivered file is a coherent, single-shot script — not a patch stack.

---

## 2. Fix C1 — every notification operation is inside the exception guard

**Previous state:** recipient resolution, the pandit-user lookup and the booking/refund/payment/order joins ran *outside* the protected block. A failure there aborted the business transaction — the exact opposite of the intent.

**Now:** the guard opens before any notification work in all three triggers.

| Function | Work now inside `BEGIN … EXCEPTION WHEN OTHERS` |
| --- | --- |
| `trg_notify_booking_event` | customer resolution, `pandit_profiles.user_id` lookup, `booking_number` label computation, `auth.uid()` actor detection, all four inserts |
| `trg_notify_refund_processed` | `refunds → payment_transactions → payment_orders → bookings` join, customer resolution, insert |
| `trg_notify_kundli_status` | status→copy `CASE` mapping, actor detection, insert |

Behaviour preserved on failure:

```sql
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'in-app notification skipped for booking %: %', NEW.id, SQLERRM;
```

- The business state change always stands: the trigger returns `NEW` regardless.
- Failures are **logged as WARNING with the SQL error message** — visible in Postgres logs and in the Supabase dashboard, never silently swallowed.
- `RETURN NEW` inside the guarded block (pre-payment cancellation, null recipient) exits the function without error; it cannot be swallowed by the handler and does not alter the row.

Proven by SQL checks 11a and 11b (§5): with a deliberately failing notification path and a deliberately failing insert, the booking status change still commits and the notification row is simply absent.

## 3. Fix C2 — no notifications for `payment_pending → cancelled`

At the top of the cancelled branch:

```sql
IF OLD.status = 'payment_pending'::public.booking_status THEN
    RETURN NEW;
END IF;
```

- Placed **before** both the customer and pandit notification paths, so neither party is notified.
- Covers all pre-payment cancellation sources (payment timeout, checkout conflict, abandoned-cart cleanup) without touching the cancellation workflow itself — the booking still transitions to `cancelled`; only the notification is suppressed.
- Genuine cancellations of paid bookings are untouched: the SQL test asserts **both** parties are still notified for a post-confirmation cancellation, and that customer-initiated and pandit-initiated cancellations each notify only the counterparty (actor exclusion preserved).

## 4. Fix C3 — `p_event_key` is required

```sql
IF p_event_key IS NULL OR btrim(p_event_key) = '' THEN
    RAISE EXCEPTION 'create_in_app_notification: p_event_key is required'
        USING ERRCODE = 'null_value_not_allowed';
END IF;
```

- Rejects `NULL`, empty string and whitespace-only keys, so no producer can write a row that is invisible to `ON CONFLICT (event_key) DO NOTHING` (unique indexes treat NULLs as distinct).
- The check runs **before** the null-recipient early return, so a malformed call can never be masked by "nothing to insert anyway".
- `ON CONFLICT (event_key) DO NOTHING` is preserved unchanged.
- Because every caller is a trigger whose notification work is guarded (§2), this exception is caught and logged as a WARNING — it cannot abort a booking, payment or refund.
- No other caller exists: a repository-wide search found no RPC, edge function or client code calling `create_in_app_notification`; the only call sites are the three producers inside this migration.

Proven by SQL checks 9, 10a, 10b, 10c and 7b (duplicate `processed` transition creates no second row).

## 5. Security findings

| Item | Finding |
| --- | --- |
| `SET search_path = ''` | Safe and now applied to all four functions. Every object is schema-qualified (`public.notifications`, `public.pandit_profiles`, `public.booking_status`, `auth.uid()`), and enum casts are qualified. `'search_path=""'` is confirmed present in `pg_proc.proconfig` for each function. |
| Ownership / SECURITY DEFINER | All four remain `SECURITY DEFINER` and execute as the migration owner. That owner is what allows insertion into `public.notifications`, where RLS is enabled with no INSERT policy and `authenticated` holds no INSERT grant. |
| Execution grants | `REVOKE ALL … FROM PUBLIC, anon, authenticated` on all four; verified at runtime with `has_function_privilege('anon'/'authenticated', …)` = false. |
| Direct client insert | Still impossible: `public.notifications` grants `authenticated` **SELECT only** (`relacl` = `postgres=arwdDxtm, service_role=arwdDxtm, authenticated=r` in the local schema that mirrors repo history), has no INSERT policy, and SQL check 13 asserts the denial. |
| RLS | Unchanged. Still enabled with the same three policies (2 × SELECT, 1 × UPDATE); 084 adds no policy and no grant. |
| Privilege changes introduced | None beyond the four `REVOKE`s that were already part of the design. |

No `FORCE ROW LEVEL SECURITY` exists on `public.notifications`. If it were ever added, the definer owner's inserts would start being filtered — that is the only way this design could break, and it is not part of this change.

## 6. Idempotency and re-runnability

- `ALTER TABLE … ADD COLUMN IF NOT EXISTS event_key`, `CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_event_key`, `CREATE OR REPLACE FUNCTION`, `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER`.
- Verified by running the entire file **twice** against the same database: second run exits 0, emits the same 14 `OK` verification notices, 0 `FAIL` warnings, and changes nothing. Only the informational pre-check row `notifications.event_key already absent` flips from `t` to `f`, which is expected and documented in the file.
- No DML, no backfill, no `UPDATE`/`DELETE` against any table. Post-migration row count is reported, not modified.

## 7. PostgreSQL execution evidence

The previous implementation had only Jest assertions and string matching on the SQL. This round executed it for real.

**Environment**

- PostgreSQL 17 in the project's local Supabase Docker container (`supabase_db_KashiVeda`).
- Throwaway database `kv084_test`, created fresh, schema-cloned from the local project database via `pg_dump --schema-only --no-owner --no-privileges` (48 tables, 3 benign `pg_cron`/`log_min_messages` errors from the dump, unrelated).
- Migrations `077` → `083` applied in order: **all exit 0**.
- Migration `084` applied: **exit 0**.

**Pre-execution block output** (11 rows, all `t`):

```
table public.notifications exists                         | t
table public.bookings exists                              | t
table public.refunds exists                               | t
table public.kundli_orders exists                         | t
table public.pandit_profiles exists                       | t
enum notification_channel has in_app                      | t
enum notification_status has sent                         | t
enum booking_status has rescheduled                       | t
enum refund_status has processed                          | t
notifications.event_key already absent (expected true)     | t
RLS enabled on public.notifications                       | t
```

**Post-execution block output** — 14 `OK`, 0 `FAIL`:

```
OK   notifications.event_key exists
OK   unique index uq_notifications_event_key exists
OK   function public.create_in_app_notification is SECURITY DEFINER with search_path=''
OK   public.create_in_app_notification is not executable by anon/authenticated
OK   function public.trg_notify_booking_event is SECURITY DEFINER with search_path=''
OK   public.trg_notify_booking_event is not executable by anon/authenticated
OK   function public.trg_notify_refund_processed is SECURITY DEFINER with search_path=''
OK   public.trg_notify_refund_processed is not executable by anon/authenticated
OK   function public.trg_notify_kundli_status is SECURITY DEFINER with search_path=''
OK   public.trg_notify_kundli_status is not executable by anon/authenticated
OK   all three notification triggers attached
OK   RLS still enabled on public.notifications
OK   notifications still has 3 RLS policies
OK   notifications still has no INSERT policy
INFO notification row count after migration: 0 (unchanged by 084)
```

**Integration test run** — `supabase/tests/notification_producers_test.sql`, `psql -v ON_ERROR_STOP=1`, wrapped in `BEGIN … ROLLBACK`:

```
PASS 0:  no notification exists before a status transition
PASS 1:  booking confirmation writes one in_app notification to the customer
PASS 2:  pandit assignment reaches the intended pandit only
PASS 3:  post-confirmation cancellation notifies the counterparty only
PASS 4:  pre-payment cancellation produces no customer or pandit notification
PASS 4b: post-payment cancellation still notifies both parties
PASS 5:  reschedule notifies once per occurrence and excludes the actor
PASS 6:  requesting or dispatching a refund notifies nobody
PASS 7:  processed refund notifies the customer with booking context
PASS 7b: repeat processed transition produces no duplicate
PASS 8:  kundli transitions notify the customer with the right copy, silent pre-payment
PASS 9:  duplicate event keys cannot produce duplicate notifications
PASS 10a: NULL event_key is rejected
PASS 10b: blank event_key is rejected
PASS 10c: rejected calls never insert without idempotency protection
PASS 11a: a failing notification path cannot abort the business transaction
PASS 11b: a failing notification INSERT cannot abort the business transaction
PASS 12: producer rows are channel=in_app with an event_key
PASS 13: authenticated cannot insert notifications directly
PASS security: search_path is pinned on all four functions
```

`ALL NOTIFICATION PRODUCER CHECKS PASSED`, exit 0, then `ROLLBACK`. Post-run residue: **0 notification rows**, no fixture data left behind.

The two `WARNING` lines in that output are the *expected* evidence for C1 — they are the simulated failure being logged while the transaction survives — plus one unrelated Vault-configuration warning from the existing refund-dispatch code.

The test fixtures insert `auth.users` before `profiles` and run as customer, pandit and service-role actors via session-level `set_config('request.jwt.claims', …)`, so recipient resolution, actor exclusion and grant denial are exercised with real GUCs, not mocks.

## 8. Jest results

| Suite | Result |
| --- | --- |
| `__tests__/notification_event_producers.test.ts` | **26 / 26 pass** (includes the new assertions 14 event-key required, 15 guard wraps recipient resolution, 16 C2 suppression) |
| `src/features/notifications/__tests__/notification_localization.test.tsx` | pass — Hindi + English rendering, fallback for unknown types |
| `src/features/notifications/__tests__/notifications.test.tsx` | pass |
| Combined notifications + producers run | **3 suites, 51 tests, all pass** |
| Wider targeted run (producers, notifications, `booking_balance_payment_confirmation`, `automatic_refund_dispatch`) | **6 suites, 116 tests, all pass** |

**Full-suite run:** 128 suites — 112 passed, 16 failed; 2361 tests — 2324 passed, 37 failed.

These 16 failures are **pre-existing and unrelated**: none of the 16 failing suites imports anything from `src/features/notifications/` or the migration, so the changes in this task cannot reach them. The set is stable UI/native-mock drift (`mobile_foundation` fails inside `useNotifications.ts` on a `useFocusEffect` mock gap — a hook this task never touched; the astrology, live-sanctum, geolocation and discovery suites fail on stale UI expectations). They were not "fixed" because doing so would mean editing unrelated files, which the brief forbids.

## 9. TypeScript

`npx tsc --noEmit` → **84 errors, none in any file created or modified by this task** (verified by filtering the output for `notificationCopy`, `NotificationsScreen`, `notification_localization`, `notification_event_producers` — zero matches). The 84 are the pre-existing project-wide set (a `bodySmall` type-variant mismatch in `UpcomingPujaCard.tsx`, `btoa` in an edge function, etc.). No suppression or `any` was introduced to hide them.

## 10. Client-side Hindi/English notification localisation

Server copy stays English; translation happens in the client, so no schema change and no Realtime payload change is required.

- `src/features/notifications/notificationCopy.ts` — `NOTIFICATION_COPY` keyed by notification type, `localizeNotification(notification, language)` returning `{ title, body }` or `null`.
- `src/features/notifications/screens/NotificationsScreen.tsx` — renders `localized.title ?? typeLabel` and `localized.body ?? notification.body`, with `language` in the dependency list. Unknown types, missing keys and legacy rows fall back to the stored English text.
- Matching covers exact bodies plus every producer variant that actually exists (2 cancellation copies, 2 reschedule copies, 7 kundli status copies), so no producer body string is left untranslated.
- Routing, unread counter, mark-as-read and Realtime behaviour are untouched; the Phase 1 notification centre is preserved.
- `src/features/notifications/__tests__/notification_localization.test.tsx` proves the pure mapping plus actual Hindi and English screen rendering.

## 11. Manual deployment instructions

The migration is applied by hand through **Supabase Dashboard → SQL Editor**, not by CLI.

1. Open a **new** SQL Editor tab in the production project.
2. Paste **only the pre-execution block** (section 0 of the file, the `SELECT … UNION ALL …` ending at `RLS enabled on public.notifications`). Run it. **Every row must read `t`.** If any row is `f`, stop — the schema is not the one this file was validated against.
3. Paste the **entire file** and run it once, as a single script. The editor wraps the script in a transaction, so a failure leaves the schema untouched.
4. Read the output: the pre-check table again, then `ALTER TABLE`, `CREATE INDEX`, `COMMENT`, four `CREATE FUNCTION`, four `REVOKE`, three `DROP TRIGGER`/`CREATE TRIGGER` pairs, then the `DO` block.
5. Confirm the post-execution block printed **14 `OK` notices and no `WARNING`**, plus `INFO notification row count after migration: <n>`.
6. Smoke test: make one booking payment in the app and confirm exactly one `booking.confirmed` row appears in `Notifications` for the customer, and one `booking.pandit_assigned` for the pandit.

**If something fails:** the transaction rolled back and the schema is still at 083. Read the failing statement, correct the file, and re-run in a **fresh** tab (a stale aborted session rejects every subsequent statement). The full recovery plan, including per-trigger disable and complete rollback, is written into section 7 of the migration file itself.

## 12. Remaining risks

1. **Production schema drift.** The validation clone was rebuilt from the repository's 077–083 files, while production received 083 by hand. Any manual divergence would show up as a `false` in the pre-execution block — which is exactly why step 2 above is mandatory, not optional.
2. **Pre-existing red test suites.** 16 suites / 37 tests fail across the repo for reasons unrelated to notifications. They do not affect migration safety but they do mean the repo-wide suite is not currently a clean gate.
3. **C3 is a behaviour change for future callers.** Any future code that calls `create_in_app_notification` without a key now errors; those callers must be triggers (or otherwise guarded), as all current ones are.
4. **Suppression breadth of C2.** Any genuine customer-initiated cancellation that happens while a booking is still `payment_pending` will now be silent. That is the requested behaviour, but it is a deliberate loss of one notification case.
5. **Localisation is copy-level only.** New producer body strings added later will render in English until a matching entry is added to `notificationCopy.ts`. Unknown types degrade gracefully rather than breaking.
6. **WARNING-only failure mode.** If the notification insert path breaks in production (for example, a future `FORCE ROW LEVEL SECURITY` on `notifications`), bookings and payments keep working and the only signal is a Postgres WARNING. Log-based alerting on `in-app notification skipped` is advisable before Phase 2.

---

## Final status

**READY FOR MANUAL PRODUCTION EXECUTION**

Requirements met: C1, C2 and C3 corrected in place; `search_path` pinned with grants unchanged; all 20 real-PostgreSQL integration checks pass on a disposable clone at schema 083 → 084; the migration re-applies cleanly and leaves no residue; 51 notification-related Jest tests pass; TypeScript shows no new errors; production has not been modified and no CLI deployment command was run.

Do not begin Phase 2, and do not implement native push notifications, until this migration has been executed and smoke-tested in production.
