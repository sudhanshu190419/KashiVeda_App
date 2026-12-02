# KASHIVEDA — PHASE 5: ASTROLOGY LIFECYCLE NOTIFICATIONS

**Status: `READY FOR MANUAL PRODUCTION EXECUTION`**

**Migration file to execute manually: `supabase/migrations/088_astrology_lifecycle_notifications.sql`**
(the single file; it now includes the language-eligibility correction, so no
second migration is required).

Migration 088 has been applied and verified against a disposable local PostgreSQL
database built from migrations 001–088, and its producers are covered by a
33-check SQL suite and a 24-test Jest suite. Nothing has been applied to the
production project `wfovneedmwetxnzhhobh`. The user runs it manually in the
Supabase SQL Editor.

Scope implemented: **E2 subscription activated, E4 subscription expired, E6
subscription cancelled, D1 aggregated daily horoscope availability.** The Phase 3
`astrology.subscription_expiring` reminder is untouched. The optional
`astrology_deliveries` nudge is **blocked and not implemented** (see §14).

**Language-eligibility correction (applied after review).** D1 no longer treats
"some language is complete" as sufficient. A customer is notified only when the
12-Rashi set for *that customer's own content language* is complete. The mobile
app persists no per-account language, so every account resolves to the
application default English through `public.customer_horoscope_language()`; the
finding and its evidence are in §7a. No preference column, table or setting was
added.

---

## 1. Source audit — authoritative write points

Taken from the migrations as they exist today, not from comments or earlier
reports. Where a function is redefined several times, the **latest** body is the
one that runs.

| Item | Authority found | Consequence |
|---|---|---|
| `confirm_booking_payment` | Last defined in **083**, and redefined in 054 before it. 083's subscription branch does `UPDATE public.astrology_subscriptions SET status = 'active', starts_at = v_starts_at, ends_at = v_ends_at` after a captured payment. Its early "already confirmed" return is the webhook-retry guard. | Activation is a real `payment_pending → active` UPDATE, so a status trigger sees it exactly once. |
| `cron_astrology_subscription_housekeeping` | **016**, `UPDATE … SET status='expired' WHERE status='active' AND ends_at < now()`. Scheduled `5 0 * * *` (00:05 UTC / 05:35 IST). | One statement can expire many rows; a row trigger fires per row, idempotently. |
| `admin_cancel_astrology_subscription` | Last defined in **048** (first in 027). Sets `status='cancelled'` and queues refunds. 054's cancelled-capture reconciliation only re-asserts an already-cancelled row (`IF status != 'cancelled'`). | One real cancellation transition; no competing path can notify twice. |
| `admin_save_daily_rashi_insight` | Last defined in **047**. Saves/publishes one `(insight_date, rashi_id, language)` row. The admin app's `publishDailyRashiInsightsSet` calls it once per Rashi (12 calls, sometimes per language). | A per-row trigger would emit 12–24 notifications/day. Aggregation is mandatory. |
| `get_daily_rashi_insight` | Last defined in **055** (AST-Q02 Option A). Entitlement = active + `starts_at <= now()` + `ends_at > now()` + `daily_in_app_enabled`, **without** `p.is_active`. | This exact predicate is reused verbatim; deactivated plans keep existing subscribers entitled. |
| `daily_rashi_insights` | `045`, unique on `(insight_date, rashi_id, language)`; admin readiness (`validateDailySetReadiness`) requires all 12 Rashis with non-empty `general_outlook`. | "Complete day" = 12 distinct Rashis, non-empty outlook. |
| `astrology_deliveries` | `009`/`016`: rows enter as `queued` via `cron_astrology_delivery_dispatch`. The only status writer anywhere is `admin_retry_astrology_delivery` (027), which moves `failed → queued`. **No worker ever sets `sent`.** | No authoritative delivery event exists → the nudge cannot be implemented honestly. |
| `notifications` / writer | `084`: `create_in_app_notification`, `event_key` column, `uq_notifications_event_key`, RLS enabled with 3 policies and no INSERT policy. | All new rows go through that writer; no new table, no new channel. |
| Preferences | `087`: `user_notification_preferences` with `booking_reminders_enabled`, `live_session_reminders_enabled`, `astrology_expiry_reminders_enabled`. | No applicable toggle for lifecycle or daily-ready notifications; no new toggle invented. |
| Client navigation | `src/features/astrology` — routes `AstrologySubscription` and `DailyHoroscope` exist in `CustomerStackParamList` and are mounted in `CustomerNavigator`. | Real routes used; no invented screens. |

### Why a trigger rather than editing each RPC

Activation lives inside a 1 200-line payment function, cancellation inside a
refund-aware admin RPC, and expiry inside a scheduled housekeeping job. Editing
all three duplicates the same copy, and any later write path silently loses its
notification. A single `AFTER UPDATE OF status` trigger on the authoritative
column covers every current and future path, runs inside the caller's
transaction, and is wrapped so it can never undo the business change.

---

## 2. Files changed

**Added**

| File | Purpose |
|---|---|
| `supabase/migrations/088_astrology_lifecycle_notifications.sql` | Lifecycle trigger, aggregated daily dispatcher with per-customer language gating, language helpers, watermark, cron, checks, recovery notes |
| `supabase/tests/notification_phase5_astrology_test.sql` | 33-check PostgreSQL integration suite (33 `PASS` statements) |
| `__tests__/notification_phase5_astrology.test.tsx` | 24 Jest tests: migration contract, language gating, types, copy, navigation, rendering |
| `KASHIVEDA_PHASE_5_ASTROLOGY_LIFECYCLE_NOTIFICATION_REPORT.md` | This report |

**Modified**

| File | Change |
|---|---|
| `src/features/notifications/types.ts` | `NotificationType` union + 4 `NOTIFICATION_NAV_MAP` entries |
| `src/features/notifications/screens/NotificationsScreen.tsx` | Icons, labels, customer-only astrology navigation group |
| `src/features/notifications/notificationCopy.ts` | EN/HI copy for the 4 types; header list updated |
| `__tests__/notification_phase3_scheduled_reminders.test.tsx` | One assertion relaxed: it pinned "087 is the newest migration file", which 088 necessarily breaks. It now asserts 087 sorts directly after 086 (the original intent). No production code touched. |

No migration in 001–087 was edited. No other feature file was touched.

---

## 3. Database objects added or modified

Added:

1. `public.trg_notify_astrology_subscription_event()` — `SECURITY DEFINER`,
   `SET search_path = ''`, `REVOKE ALL … FROM PUBLIC, anon, authenticated`.
2. Trigger `trg_notify_astrology_subscription_event`
   `AFTER UPDATE OF status ON public.astrology_subscriptions
   FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status)`.
3. `public.dispatch_daily_horoscope_notifications(p_insight_date DATE DEFAULT NULL,
   p_now TIMESTAMPTZ DEFAULT NULL)` — definer, empty `search_path`, execute
   granted only to `service_role`/`postgres`.
4. `platform_settings` row `notification_daily_horoscope`
   = `{"activated_at": …, "migration": "088"}`, inserted `ON CONFLICT (key) DO NOTHING`.
5. pg_cron job `daily-horoscope-notification-dispatch`, `*/15 * * * *`,
   `SELECT public.dispatch_daily_horoscope_notifications();`.
6. `public.normalize_horoscope_language(TEXT)` — trims and lower-cases a content
   language, returns `en` or `hi`, and falls back to `en` for NULL, blank or
   unsupported values.
7. `public.customer_horoscope_language(UUID)` — the single resolution seam for a
   customer's content language (see §7a). `STABLE`, `search_path=''`, execute
   revoked from `PUBLIC`/`anon`/`authenticated`.

Modified: **none.** No table, column, enum, policy, grant or existing function is
altered. `dispatch_scheduled_notifications` (Phase 3) is only *read* by the
post-check to prove it still exists.

---

## 4. Event → recipient mapping

| Event | Type | Recipient | Title stored | Body stored |
|---|---|---|---|---|
| E2 | `astrology.subscription_activated` | `astrology_subscriptions.customer_id` | `Astrology Subscription Active` | `Your astrology subscription is now active.` |
| E4 | `astrology.subscription_expired` | same | `Astrology Subscription Expired` | `Your astrology subscription has expired.` |
| E6 | `astrology.subscription_cancelled` | same | `Astrology Subscription Cancelled` | `Your astrology subscription has been cancelled.` |
| D1 | `astrology.daily_ready` | every customer satisfying the entitlement predicate | `Daily Horoscope Ready` | `Your daily Vedic horoscope is now available. Open Daily Horoscope to read it.` |

`related_booking_id` is always `NULL`: that column references `bookings`, and a
subscription or a horoscope date is not a booking. No body contains an amount,
plan name, order id, payment id, product id or cancellation reason.

Client destinations: the three subscription events → `AstrologySubscription`;
`astrology.daily_ready` → `DailyHoroscope`. Both are customer-stack routes, so
`getNavTarget` returns `null` in Pandit mode instead of throwing a
"screen not found".

---

## 5. Idempotency key design

| Event | `event_key` |
|---|---|
| Activated | `astrology.subscription_activated:<subscription_id>:<customer_id>` |
| Expired | `astrology.subscription_expired:<subscription_id>:<customer_id>` |
| Cancelled | `astrology.subscription_cancelled:<subscription_id>:<customer_id>` |
| Daily ready | `astrology.daily_ready:<insight_date>:<customer_id>` |

All inserts go through `create_in_app_notification`, which requires a non-empty
key and does `ON CONFLICT (event_key) DO NOTHING` against
`uq_notifications_event_key`. Therefore:

* a retried payment webhook cannot duplicate activation — the RPC returns
  `already_confirmed` before any status change, and the key is a second guard;
* running the housekeeping cron or the daily job any number of times adds
  nothing;
* republishing/editing an already-published Rashi does not create a second row;
* the daily key is per date, so 12 Rashi publications collapse into one row.

---

## 6. Entitlement verification (D1)

Copied verbatim from `get_daily_rashi_insight()` (055):

```sql
SELECT DISTINCT s.customer_id
FROM public.astrology_subscriptions s
JOIN public.astrology_subscription_plans p ON p.id = s.plan_id
WHERE s.status = 'active'::public.astrology_subscription_status
  AND s.starts_at <= v_now
  AND s.ends_at > v_now
  AND p.daily_in_app_enabled = true
```

* `p.is_active` is deliberately **not** required (AST-Q02 Option A): deactivating
  a plan stops new sales, it does not strip an existing paid term.
* `v_now` is the dispatcher's clock (cron passes `now()`), so a subscription
  that starts later today is not notified before it starts, and one that ended
  minutes ago is not notified at all.
* Customers without a subscription, with a non-daily plan, an expired term or a
  future start are excluded — proven by checks 17/18 of the SQL suite.

---

## 7. Daily aggregation and IST scheduling

* **Completeness**: a `(date, language)` set is available when 12 distinct
  `rashi_id` rows have `status='published'` and a non-empty `general_outlook`.
  This mirrors the admin app's own publish-readiness rule, so a partial
  publication is never announced. The dispatcher builds the set of complete
  languages for the date (keys trimmed and lower-cased, so `EN` and `en` cannot
  split a set) and never announces a language that is missing one Rashi.
* **Completion instant**: `MAX(published_at)` per language set — the moment the
  last missing Rashi of *that* set went live.
* **Per-customer gating**: the fan-out loop resolves each customer's content
  language first, then requires that customer's set to exist and to have
  completed at/after the watermark. A customer whose language set is missing or
  too old is counted in `skipped_language` and left for a later run; nobody
  receives content in a language they do not read.
* **Date handling**: the horoscope date is always
  `(now() AT TIME ZONE 'Asia/Kolkata')::DATE`. The database server's UTC date is
  never used as the horoscope date.
* **Schedule**: `*/15 * * * *`. A single daily run would miss an admin who
  publishes at 11:00 IST; a per-publication trigger would emit 12–24 rows per
  customer. Fifteen minutes bounds latency while each run is one indexed
  aggregate over a single date (`idx_daily_rashi_insights_lookup`).
* **Delayed publication** is safe: the job keeps evaluating today until the day
  is complete, and the date window keeps it from ever announcing a past day
  late.
* **D1 never fans out per Rashi**: the loop is over eligible customers, not over
  `daily_rashi_insights` rows.

### 7a. Language eligibility — source inspection and correction

**Finding: the mobile app has no persisted per-account language preference, and
the database stores none.** This was verified, not assumed:

| Check | Evidence |
|---|---|
| Client language state | `src/shared/i18n/LanguageProvider.tsx` keeps the active language in `useState(initialLanguage)`; nothing writes it to storage |
| Client default | `src/app/AppProviders.tsx` mounts `<LanguageProvider initialLanguage="en">`; `src/app/config.ts` pins `defaultLocale: "en-IN"` |
| Supported languages | `src/shared/i18n/strings.ts`: `export type Language = 'hi' \| 'en'` |
| Persistence | No `AsyncStorage` key holds a language; the only per-account client cache is the preferred-Rashi cache in `dailyRashiService.ts` |
| Schema | `information_schema.columns` across `public` shows no customer language/locale column; `profiles` gained only `preferred_rashi_id` in 045. The project's own audit (`KASHIVEDA_AST_Q04_LANGUAGE_SELECTION_ASSESSMENT_REPORT.md`) records the same conclusion |

Consequences, implemented as required without inventing a preference:

1. `public.customer_horoscope_language(uuid)` is the **only** place a customer's
   language is decided. It currently returns the application's own default,
   English, via `public.normalize_horoscope_language(NULL)`.
2. `public.normalize_horoscope_language(text)` accepts `en`/`hi`
   (case-insensitive, trimmed) and maps NULL, `''`, whitespace and unsupported
   values to `en` — the same fallback the app applies.
3. `dispatch_daily_horoscope_notifications` notifies a customer only if
   `v_completed_langs ->> v_language` is non-null **and** at/after the watermark.
   Everything else increments `skipped_language`; the day is re-evaluated every
   15 minutes, so a late second-language publication is caught.

Behaviour matrix now proven by the SQL suite:

| Published content for the date | English-default customer |
|---|---|
| Hindi complete only | **not notified** (the reported defect) |
| English complete only | notified once |
| Hindi complete + English 11/12 | **not notified** |
| English + Hindi complete | notified once (never once per language) |
| English incomplete entirely | not notified |

When the app begins persisting a preference, the change is confined to the body
of `customer_horoscope_language` (documented inline in 088). Nothing else in the
dispatcher, the event key or the client changes.

---

## 8. Deployment activation watermark

`platform_settings.notification_daily_horoscope.activated_at` is written once at
deployment (`ON CONFLICT DO NOTHING`, so re-running 088 can neither move it
forward nor backward). Two independent gates use it:

1. **Date gate** — `v_date` must satisfy `activated_on <= v_date <= today (IST)`.
   This blocks historical dates *and* future-dated pre-publication, and it also
   blocks a later edit of an old day, which would otherwise refresh
   `published_at`.
2. **Completion gate** — the day's completion instant must be `>= activated_at`.
   So a day that was already fully published before deployment is never
   announced, even though it is "today".

No `INSERT`, `UPDATE` or backfill of historical notifications is performed. The
migration's post-check prints the notification row count before/after as
evidence (`unchanged by 088`).

---

## 9. Client integration

* **Types** — four new members in `NotificationType`; `NOTIFICATION_NAV_MAP`
  gains their targets, so `isKnownNotificationType` recognises them and the
  unknown-type fallback still covers anything else.
* **Icons** — activated `sparkles` (green), expired `hourglass` (stone),
  cancelled `close-circle` (red), daily ready `sunny` (amber). Existing card
  design untouched.
* **Labels** — EN/HI for each type.
* **Copy** — exact stored English bodies plus Hindi translations; English always
  renders the stored text, Hindi falls back to stored text if a body variant is
  ever unknown.
* **Navigation** — `getNavTarget` groups the five astrology types as
  customer-only: subscription events → `AstrologySubscription`, daily ready →
  `DailyHoroscope`, Pandit mode → `null` (row stays non-navigable).
* **Unread count / Realtime** — unchanged; the new rows are ordinary
  `notifications` rows consumed by the existing hook.
* **Unknown types** — still render with the generic label and icon.

---

## 10. Notification preferences

* **Lifecycle (activated/expired/cancelled)** are transactional account events.
  None of the existing switches covers them, and they are intentionally ungated:
  a user can never silence them by turning off reminders.
* **Daily ready** follows "the existing applicable preference policy, if one
  exists". The only existing keys are booking, live-session and
  astrology-expiry reminders; none describes daily content availability, so no
  gate is applied and **no new toggle was added**, as instructed.
* The Phase 3 table, helper, screen and behaviour are unchanged.

---

## 11. Test commands and actual results

### 11.1 Local PostgreSQL integration (executed)

Local disposable container `supabase_db_KashiVeda` (at 076); migrations 077–088
and the test body are applied inside **one transaction** that always rolls back:

```bash
T=supabase/tests/notification_phase5_astrology_test.sql
{ sed -n '/^BEGIN;$/,$p' "$T" | head -1; \
  for f in supabase/migrations/07[7-9]*.sql supabase/migrations/08*.sql; do echo "-- $f"; cat "$f"; done; \
  sed -n '/^BEGIN;$/,$p' "$T" | tail -n +2; } > /tmp/run5.sql

docker exec -i supabase_db_KashiVeda psql -U postgres -d postgres \
  -v ON_ERROR_STOP=1 -q < /tmp/run5.sql
```

**Result: `psql_exit=0`, 33/33 PASS, no FAIL, no WARNING from 088.**

Checks cover: migration pre/post verification; trigger attachment; definer +
empty `search_path` + no client EXECUTE; no notification on checkout initiation;
activation through the **real** `confirm_booking_payment` (exactly one row,
`channel=in_app`, correct key, no payment detail in the body); retried webhook
duplicate-free; expiry through the **real** housekeeping cron; repeated cron
duplicate-free; unrelated status change silent; cancellation through the **real**
`admin_cancel_astrology_subscription` as a super admin; repeated cancellation
`already_cancelled` and duplicate-free; one-Rashi publication silent; 11/12
Rashis silent; complete day = exactly 2 rows for 2 entitled customers (not 12
each); ineligible customers (no plan feature / no subscription / expired /
future start) excluded; deactivated plan still entitled; daily key format and
copy; repeat run `duplicates=2, notified=0`; republish duplicate-free;

**language eligibility:** Hindi-only day → 0 notifications and 2
`skipped_language` (the reported defect); English-only day → 2 notifications;
complete Hindi with 11/12 English → 0 notifications; both languages complete →
2 rows total, not 4; `normalize_horoscope_language` matrix for NULL, `''`,
whitespace, `fr`, `en`, `' HI '`; `customer_horoscope_language` returns `en` for
a customer and for NULL;

historical date blocked; future date blocked; pre-activation content blocked
(`notified=0`); Phase 3 dispatcher preserved; RLS unchanged; final astrology row
count exactly 9 (3 lifecycle + 6 daily across the four language scenarios).

### 11.2 Regression suites with 088 applied (executed)

Same driver, one suite per transaction:

| Suite | PASS statements | Exit |
|---|---|---|
| `notification_producers_test.sql` (Phase 1) | 20 | 0 |
| `notification_phase1_money_test.sql` | 21 | 0 |
| `notification_phase2_pandit_test.sql` | 20 | 0 |
| `notification_phase3_scheduled_test.sql` | 31 | 0 |

### 11.3 Jest (executed)

```bash
npx jest __tests__/notification_phase5_astrology.test.tsx
# 24 passed, 24 total

npx jest __tests__/notification_event_producers.test.ts \
         __tests__/notification_phase3_scheduled_reminders.test.tsx \
         __tests__/notification_phase5_astrology.test.tsx
# 3 suites passed, 78 tests passed
```

### 11.4 TypeScript (executed)

```bash
npx tsc --noEmit | grep -c "error TS"
# 84
```

84 errors, identical to the pre-existing baseline, **zero** in any file this
phase created or touched (verified by filtering the output for the notification
paths).

### 11.5 What was *not* executed

* The full Jest suite (not required for this change; only the notification
  suites were run).
* Any statement against production `wfovneedmwetxnzhhobh`.
* Production smoke testing — impossible before the user deploys.

### 11.6 Pre-existing, unrelated failure

`__tests__/live_session_token.test.ts` calls the real LiveKit cloud with a mock
API key and fails with `invalid API key` / HTTP 500 (15 tests). It is unrelated
to this phase and was not modified.

---

## 12. Security and RLS review

* Both producer functions are `SECURITY DEFINER`, `SET search_path = ''`, and
  reference every object fully qualified (`public.…`, `auth.uid()` not used at
  all). No caller-controlled schema can shadow a name. The two language helpers
  are plain `STABLE`/`IMMUTABLE` functions but carry the same pinned empty
  `search_path`.
* `EXECUTE` is revoked from `PUBLIC`, `anon` and `authenticated` on all four
  functions. `dispatch_daily_horoscope_notifications`,
  `normalize_horoscope_language` and `customer_horoscope_language` are granted to
  `service_role` and `postgres` only, so a customer cannot trigger a fan-out or
  probe entitlement.
* `public.notifications` keeps RLS enabled with exactly 3 policies and **no**
  INSERT policy; rows are written only by the definer-owned writer. Post-check
  asserts policy count = 3 and INSERT policies = 0.
* No table grant, enum, policy or owner changed in this migration.
* Notification bodies contain no payment identifier, amount, plan, order id or
  cancellation reason.
* The trigger's exception block raises only `WARNING`, so a notification defect
  cannot roll back an activation, a cancellation, or the housekeeping UPDATE.
* The daily dispatcher isolates each customer insert in its own exception block
  and counts `errors` separately.

---

## 13. Event-to-recipient and scope table (summary)

| ID | Type | Recipient | Status |
|---|---|---|---|
| E2 | `astrology.subscription_activated` | Customer | Implemented |
| E4 | `astrology.subscription_expired` | Customer | Implemented |
| E6 | `astrology.subscription_cancelled` | Customer | Implemented |
| D1 | `astrology.daily_ready` | Entitled customers, gated on their own content language | Implemented (aggregated) |
| — | `astrology.subscription_expiring` | Customer | Phase 3, untouched |
| §7 | Content-delivery nudge | — | **Blocked / not implemented** |

---

## 14. Scope items that could not be safely implemented

**Content-delivery nudge (scope §7) — blocked.**

`astrology_deliveries` rows are created as `queued` by
`cron_astrology_delivery_dispatch`. Across all 88 migrations the only statement
that changes a delivery status is `admin_retry_astrology_delivery`, which moves
`failed → queued`. No worker or Edge Function ever sets `sent`, and
`sent_at` is never written. A queued row therefore means "content is scheduled",
not "content was delivered", and announcing it would tell customers something
that did not happen. Implementing this honestly would require a delivery worker,
which this phase is explicitly forbidden to add.

**Limitations to be aware of after deployment**

1. A brand-new subscription inserted directly with `status='active'` (rather
   than activated by the payment RPC) would not produce an activation
   notification — inserts are not in scope of the transition trigger. Current
   code always inserts `payment_pending` and activates by UPDATE.
2. Language eligibility resolves to the app default (English) for every account,
   because the app persists no per-account language (§7a). Consequences: a
   Hindi-only day notifies nobody, and a customer who toggled to Hindi in-app can
   still receive the English-default notification and land on the Daily Horoscope
   screen in Hindi, where that day's Hindi set may be missing. Both behaviours
   disappear once the app persists a preference and
   `customer_horoscope_language` reads it — the only code that would change.
   The stored copy names neither a Rashi nor a language.
3. Latency up to 15 minutes between the last Rashi of the day and the
   notification.
4. If a completed day is later unpublished or its rows deleted before a run,
   nothing is announced — which is the correct direction.
5. The client cannot re-localise legacy rows: Hindi text is applied by type +
   exact English body match, which all new producers satisfy.
6. Notifications remain in-app only. Nothing appears in the Android notification
   panel while the app is closed; this phase adds no FCM/APNs path.

---

## 15. Manual production deployment instructions

1. Open **Supabase Dashboard → SQL Editor → New query** for project
   `wfovneedmwetxnzhhobh`.
2. Paste the **entire** contents of
   `supabase/migrations/088_astrology_lifecycle_notifications.sql` and run it
   once. Do **not** use `supabase db push`, `supabase migration repair`, or any
   automated migration runner.
3. Read the output before closing the tab:
   * a 13-row table of pre-checks, **all `ok = t`**; if any row is `f`, the
     schema is not at 087 — stop and report it;
   * `OK cron job daily-horoscope-notification-dispatch scheduled every 15 minutes`;
   * `OK astrology subscription lifecycle trigger attached`;
   * `OK … SECURITY DEFINER with search_path=''` and
     `OK … not executable by anon/authenticated` for the lifecycle trigger and
     the dispatcher;
   * `OK public.normalize_horoscope_language resolves with an empty search_path`
     and `OK public.customer_horoscope_language resolves with an empty search_path`,
     each followed by `OK … is not executable by anon/authenticated`;
   * `OK content-language normalisation falls back to English`;
   * `OK daily horoscope activation watermark set to …`;
   * `OK Phase 3 dispatcher preserved`;
   * `OK RLS still enabled on public.notifications`,
     `OK notifications still has 3 RLS policies`,
     `OK notifications still has no INSERT policy`;
   * `INFO notification row count after migration: N (unchanged by 088)`.
   There must be **no `WARNING` or `ERROR`** line. A WARNING means the script
   committed but a check failed — capture the line and stop.
4. If the editor reports `current transaction is aborted`, the script rolled
   back: open a **new** query tab (a stale tab rejects every statement) and
   re-run the file. Nothing needs to be undone by hand.
5. Confirm the job:
   ```sql
   SELECT jobid, jobname, schedule, active
   FROM cron.job
   WHERE jobname = 'daily-horoscope-notification-dispatch';
   ```

Nothing in 088 needs to be run twice. Re-running it is safe (all objects are
`CREATE OR REPLACE` / `IF EXISTS` / `ON CONFLICT DO NOTHING`).

---

## 16. Production smoke test (to be performed by the user after deployment)

1. **Expiry**: pick a test subscription whose `ends_at` is already past and
   `status='active'`, run
   `SELECT public.cron_astrology_subscription_housekeeping();`, then
   `SELECT type, recipient_id, event_key FROM public.notifications WHERE type='astrology.subscription_expired' ORDER BY created_at DESC LIMIT 1;`
   Expect one row. Re-run the cron and confirm the count does not grow.
2. **Cancellation**: cancel a disposable subscription through the admin app and
   confirm exactly one `astrology.subscription_cancelled` row for its customer.
   Repeat the cancellation: no second row.
3. **Activation**: complete one low-value real/ sandbox subscription purchase and
   confirm exactly one `astrology.subscription_activated` row after the payment
   is captured — never on checkout start.
4. **Daily ready**: after the admin publishes all 12 Rashis for a date
   (post-deployment), wait up to 15 minutes or run
   `SELECT public.dispatch_daily_horoscope_notifications();` as `service_role`.
   Confirm one row per entitled customer for that date, and none for customers
   without an active daily-plan subscription.
5. **Language gating**: for a date where only Hindi has all 12 Rashis published,
   run the dispatcher and confirm no `astrology.daily_ready` row is created and
   the returned JSON shows `"skipped_language"` equal to the number of entitled
   customers. Then complete the English set and confirm one row per entitled
   customer — not two when Hindi is also complete.
6. **Client**: open the notification centre in both EN and HI. Each new row must
   show its own icon/label, translated copy in HI, and tap through to the
   subscription screen (three lifecycle types) or the Daily Horoscope screen.
7. **Phase 3 regression**: confirm a subscription that is 3 days from expiry
   still receives `astrology.subscription_expiring` from the existing
   `notification-reminder-dispatch` job, and that Phase 5 does not add a second
   expiry reminder.

---

## 17. Recovery

```sql
-- Stop only the daily job
SELECT cron.unschedule('daily-horoscope-notification-dispatch');

-- Stop only the lifecycle producer
DROP TRIGGER IF EXISTS trg_notify_astrology_subscription_event
    ON public.astrology_subscriptions;

-- Full Phase 5 removal (existing notification rows are never deleted)
DROP TRIGGER IF EXISTS trg_notify_astrology_subscription_event
    ON public.astrology_subscriptions;
DROP FUNCTION IF EXISTS public.trg_notify_astrology_subscription_event();
DROP FUNCTION IF EXISTS public.dispatch_daily_horoscope_notifications(DATE, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.customer_horoscope_language(UUID);
DROP FUNCTION IF EXISTS public.normalize_horoscope_language(TEXT);
DELETE FROM public.platform_settings WHERE key = 'notification_daily_horoscope';
```

Re-running 088 after any of the above restores the objects. Deleting the
watermark does not cause a backfill: a re-install treats its own deployment
instant as the new activation point. Phase 3 (087) is unaffected by every step.

---

## 18. Validation status — explicit

| Layer | State |
|---|---|
| Static code validation (Jest contracts + `tsc`) | **Done** — 24/24 new tests, 78/78 notification tests, 84 baseline `tsc` errors (no TypeScript file changed by the correction) |
| Local PostgreSQL integration testing | **Done** — 33/33 PASS, exit 0, plus 4 regression suites at exit 0 |
| Production deployment | **Not done** — awaits the user; migration is additive and re-runnable |
| Production smoke testing | **Not done** — checklist in §16 |
