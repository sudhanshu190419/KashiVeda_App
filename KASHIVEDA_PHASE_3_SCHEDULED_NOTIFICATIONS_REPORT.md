# KASHIVEDA — PHASE 3: SCHEDULED NOTIFICATIONS AND REMINDERS — REPORT

**Status: READY FOR MANUAL PRODUCTION EXECUTION**

**Scheduled reminders are IN-APP ONLY.** They are written to `public.notifications`
and appear in the in-app notification centre the next time the recipient opens the
app. They do **not** ring in the Android/iOS notification panel while the app is
closed. No Firebase, FCM, APNs, Notifee or push channel exists in this phase, and
none is claimed by the copy shown to users.

---

## 1. Executive summary

Phase 3 adds automatic reminders for time-bound events without touching any
business flow already in production:

| Reminder | Type | When | Recipients |
| --- | --- | --- | --- |
| Puja upcoming | `booking.upcoming_reminder` | 24 h and 1 h before `scheduled_start_at` | Customer + assigned Pandit |
| In-person Puja starting | `booking.ritual_reminder` | 30 min before start | Customer + assigned Pandit |
| Online session | `live.session_reminder` | 30 min before `live_sessions.scheduled_start_at` | Customer + assigned Pandit |
| Astrology expiry | `astrology.subscription_expiring` | 3 days before `astrology_subscriptions.ends_at` | Customer |

One dispatcher (`public.dispatch_scheduled_notifications`) runs every five
minutes from pg_cron, writes exclusively through the existing 084 writer, and is
idempotent per `(entity, recipient role, window, schedule instant)`.

Users get three independent switches in a new in-app screen reachable from both
customer **Account & Settings** and **Pandit Profile**. Transactional
notifications (payments, refunds, cancellations, assignment, application
decisions, payouts) stay outside this model and cannot be switched off.

## 2. Scope and constraints honoured

* Migrations 001–086 are preserved byte-for-byte. The only new file is
  `supabase/migrations/087_scheduled_notification_reminders.sql`.
* Migrations 084, 085 and 086 were **not** reapplied, modified or duplicated.
* No SQL was executed against production. All verification ran against the
  disposable local container (`supabase_db_KashiVeda`) inside
  `BEGIN … ROLLBACK`, so the local schema is still at migration 076.
* `supabase db push` and `supabase migration repair` were not run. The user
  applies 087 manually through the Supabase SQL Editor.
* Existing notification rows are never updated, deleted or backfilled.
* No RLS policy was weakened: the only new policies are three own-row policies on
  the new table; `public.notifications` policies are unchanged and still have no
  INSERT policy.
* No Firebase/FCM/APNs/Notifee, no edge function call, no pgmq consumer, no
  Phase 4 LiveKit lifecycle events, no Phase 5 horoscope publication.
* Implemented Phase 3 only.

## 3. Migration 087 — contents

`supabase/migrations/087_scheduled_notification_reminders.sql` is additive and
re-runnable. Sections:

0. Read-only pre-checks (notifications + `event_key` + writer + 084/085/086
   triggers + tables + enums + RLS + pg_cron presence).
1. `public.user_notification_preferences` (UUID PK → `profiles(id)`, three
   `BOOLEAN NOT NULL DEFAULT TRUE`, `created_at`/`updated_at`, `set_updated_at()`
   trigger, RLS, three own-row policies, `GRANT SELECT, INSERT, UPDATE` to
   `authenticated`, no DELETE).
2. `public.notification_preference_enabled(uuid, text)` — SECURITY DEFINER,
   `search_path=''`, missing row ⇒ `TRUE`.
3. `public.reminder_local_text(timestamptz, text)` — display-only IST formatter.
4. `public.dispatch_scheduled_notifications(p_now timestamptz DEFAULT NULL)` —
   the single dispatcher (`p_now` exists only so tests can move the clock).
5. Activation watermark `platform_settings['notification_reminders']` written
   with `ON CONFLICT (key) DO NOTHING`.
6. Idempotent cron registration (`cron.unschedule` inside an exception block,
   then `cron.schedule('notification-reminder-dispatch', '*/5 * * * *', …)`),
   skipped with a notice when pg_cron is absent.
7. Read-only post-checks (RLS, policy count, privileges, function hardening,
   watermark, cron job count, unchanged notification row count).
8. Recovery plan in comments.

## 4. Preference model and RLS

* One row per profile, keyed by `profiles.id`, so a Pandit gets exactly the same
  preferences in customer mode and Pandit mode.
* Missing row ⇒ every reminder enabled (matches the database helper and the
  screen's initial state).
* Reading/writing is limited to `user_id = auth.uid()` on SELECT, INSERT and
  UPDATE; DELETE is neither granted nor policied.
* `anon` cannot read the table; `authenticated` cannot delete rows.
* The preference helper and the dispatcher are not executable by `anon` or
  `authenticated`.
* Verified by database checks 1–11 and 12–13.

## 5. Phase A/G — client readiness before new types are emitted

Delivered before the producer could run:

* `src/features/notifications/types.ts`: `live.session_reminder` and
  `astrology.subscription_expiring` added to the union and to
  `NOTIFICATION_NAV_MAP` (the registry used by `isKnownNotificationType`).
* `NotificationsScreen.tsx`: icons (`videocam`, `hourglass-outline`), labels
  (EN “Live Session Reminder” / “Subscription Expiring”), and navigation rules:
  live reminders open the booking for both roles (room tokens are minted at join
  time, so the booking is the only safe target); expiry reminders open
  `AstrologySubscription` for customers and do nothing in Pandit mode.
* `notificationCopy.ts`: Hindi copy for all four reminder types, including every
  role-specific body variant, with the rendered date/time preserved verbatim.
* Unknown-type fallback (`Notification` / `सूचना`, generic bell icon) is untouched
  and re-asserted by test 24.

## 6. Phase B — Puja reminders

* Selected rows: `status IN ('confirmed','rescheduled')`, `scheduled_start_at`
  not null, start still in the future. `draft`, `payment_pending`, `cancelled`
  and `completed` are never selected.
* 24 h window: due at `start - 24h`; delivered late only while
  `now < start - 1h`.
* 1 h window: due at `start - 1h`; delivered late only while `now < start`.
* Never produced at or after the start instant.
* Each booking produces at most one reminder per recipient per window per
  schedule; the event key contains the epoch of `scheduled_start_at`, so a
  reschedule yields one reminder for the new schedule and leaves the previous
  rows untouched.
* Both recipients are the booking's `customer_id` and the assigned Pandit's
  `user_id`; no one else.
* Bodies carry the scheduled time rendered from `scheduled_start_at`.

## 7. Phase C — 30-minute ritual reminder (implemented, with a documented rule)

The schema identifies the mode reliably: `bookings.service_mode` is
`home | temple | remote`, and `remote` is the only online mode. The 30-minute
`booking.ritual_reminder` is therefore produced **only** for `service_mode <> 'remote'`.

Consequence: an online booking can never receive both a ritual reminder and a
LiveKit reminder for the same session, because the online one is excluded here
and covered by Phase D instead. Verified by database check 31.

Preferences: this reminder is governed by `booking_reminders_enabled`, the same
category that already covers the 24 h/1 h Puja reminders, so a user who turns
Puja reminders off receives none of the three booking windows.

## 8. Phase D — LiveKit session reminders

* Source: `live_sessions` joined to its booking; only `created`/`scheduled`
  sessions with `scheduled_start_at` in the future on a confirmed/rescheduled
  booking.
* 30 minutes before start, never after start, never for `live`, `ended`,
  `failed`, `cancelled` sessions or cancelled/completed bookings.
* Recipients: booking customer and assigned Pandit; `related_booking_id` points
  at the booking so both roles can open a screen their stack actually mounts.
* Key: `live.session_reminder:<session_id>:<role>:30m:<scheduled epoch>`.
* No Phase 4 events (no `session_started`/`session_ended`) are produced.

## 9. Phase E — Astrology subscription expiry

* Only `status='active'` rows with `ends_at > now()`.
* 3 days before `ends_at`; the key is
  `astrology.subscription_expiring:<subscription_id>:<ends_at epoch>`, so a
  changed period produces one reminder for the new date and never repeats the old.
* Body contains the expiry date.
* No backfill: subscriptions already inside their 3-day window before deployment
  produce nothing (check 32).

## 10. Phase F — single dispatcher and pg_cron

* One function, `public.dispatch_scheduled_notifications`, called every 5 minutes
  by the job `notification-reminder-dispatch`. It is registered with
  `cron.unschedule` → `cron.schedule`, so re-running the migration cannot create
  a duplicate schedule (verified by check 14).
* SECURITY DEFINER, `SET search_path = ''`, `REVOKE ALL … FROM PUBLIC, anon,
  authenticated`, `GRANT EXECUTE … TO service_role, postgres`.
* Comparisons are pure `TIMESTAMPTZ` arithmetic against `now()`/`p_now`. The only
  timezone in the file is the display formatter's `Asia/Kolkata`; the dispatcher
  body contains no `AT TIME ZONE` and no timezone literal (Jest test 15).
* Every insert is wrapped in its own `BEGIN … EXCEPTION WHEN OTHERS` that raises
  a `WARNING` with the entity id and counts the failure; one bad row cannot abort
  the run.
* Writes go only through `public.create_in_app_notification`; the migration
  contains no `INSERT/UPDATE/DELETE` against `public.notifications` (test 14).
* Returns a JSONB summary of insert counts per window plus `errors`.

## 11. Activation watermark — no historical reminders

`platform_settings['notification_reminders'].activated_at` is written once, at
migration time, with `ON CONFLICT DO NOTHING`. Every window additionally requires
`due_at >= activated_at`. Therefore:

* a booking whose 24 h/1 h/30 min instant already passed before deployment gets
  no reminder for that window;
* a subscription already inside its 3-day window at deployment gets none;
* re-running the migration cannot move the watermark (so it cannot re-enable a
  backfill), and dropping the row later re-arms “activate now” rather than
  “catch up”.

Check 16 asserts the run at activation time inserts zero rows.

## 12. PostgreSQL verification — 33 checks, all pass

File: `supabase/tests/notification_phase3_scheduled_test.sql`. Runs entirely in
`BEGIN … ROLLBACK`, drives the clock through `p_now`, and asserts:

1–4 preference table shape, RLS, three own-row policies, least-privilege grants ·
5–6 missing row ⇒ enabled, per-category opt-out isolation ·
7–11 real `authenticated` role cannot read/insert/update another user's row but
can do all three on its own ·
12–15 SECURITY DEFINER + empty search_path, service_role-only execution, exactly
one 5-minute cron job, watermark present ·
16 no backfill at activation ·
17–18 24 h reminders for confirmed and rescheduled bookings, exactly
customer+Pandit ·
19–21 channel `in_app`, body carries the scheduled time, keys encode
booking/role/window/epoch ·
22 repeat run inserts nothing ·
23 late 24 h window skipped inside the last hour while the 1 h reminder still fires ·
24 1 h reminders with correct copy ·
25 nothing at/after start ·
26 draft/payment_pending/cancelled/completed excluded ·
27 reschedule produces one new reminder per recipient and preserves history ·
28–30 live reminders for both parties, stable keys, cancelled sessions/bookings and
out-of-window sessions ignored ·
31 ritual reminder only for in-person bookings ·
32 subscription reminder exactly once in the window, no backfill, inactive ignored ·
33 opt-out suppresses only its own category; enabled categories still deliver.

**Result:** `psql_exit=0`, `ALL 33 PHASE 3 REMINDER CHECKS PASSED`.

Commands (disposable local database only; migrations applied inside the
transaction and rolled back):

```bash
{ sed -n '/^BEGIN;$/,$p' supabase/tests/notification_phase3_scheduled_test.sql | head -1; \
  cat supabase/migrations/07[7-9]*.sql supabase/migrations/08[0-7]*.sql; \
  sed -n '/^BEGIN;$/,$p' supabase/tests/notification_phase3_scheduled_test.sql | tail -n +2; } > /tmp/run_p3.sql
docker exec -i supabase_db_KashiVeda psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q < /tmp/run_p3.sql
```

Regression suites re-run with 087 applied: Phase 1 money/trust **22/22** and
Phase 2 Pandit lifecycle **21/21** PASS (`psql_exit=0`), proving the new scheduler
does not disturb producers 084–086.

## 13. Jest and TypeScript verification

New file `__tests__/notification_phase3_scheduled_reminders.test.tsx`: **28/28 pass**.

* Migration contract: ordering after 086, table shape, RLS/policies/grants,
  hardening, watermark + `ON CONFLICT`, all four windows, status filters, event
  keys, per-reminder isolation, single-writer reuse, no push/pgmq, timezone kept
  out of comparisons, 084–086 untouched.
* Client contract: both new types known with correct nav targets, Hindi copy for
  every role variant with the timestamp preserved, English passthrough,
  unknown-type fallback.
* Rendering: live reminder label/icon, expiry label/icon, generic fallback for an
  unknown type.
* Preferences screen: loads stored values, shows all three categories, states the
  in-app-only limitation and that transactional notices cannot be turned off,
  persists a single-category opt-out, rolls back and surfaces an error on a
  failed save, and surfaces a load failure instead of pretending everything is on.

Adjacent suites re-run: `notification_event_producers`, `account_subpages`,
`live_session_ui_layout`, `livekit_automatic_shutdown`,
`astrology_subscription_payment_serialization` all pass.

`npx tsc --noEmit` → **84 errors**, identical to the pre-existing baseline, with
**zero** errors in any file created or touched by this phase.

## 14. Deployment, manual execution and recovery

1. Open the Supabase SQL Editor for production.
2. Confirm the project is at migration 086 (the pre-check block must report `ok`
   for the 084/085/086 objects).
3. Paste `supabase/migrations/087_scheduled_notification_reminders.sql` and run it.
4. Read the notices: every `OK` line should appear; the last line reports the
   notification row count, which must be unchanged.
5. Confirm `cron.job` contains `notification-reminder-dispatch` with schedule
   `*/5 * * * *`, and that `select * from platform_settings where key =
   'notification_reminders'` shows the deployment timestamp.
6. Open **Account & Settings → Notification Preferences** and **Pandit Profile →
   Reminder Preferences** in the shipped app build to confirm the screen resolves.

If the script errors, start a new query tab (the aborted session rejects further
statements) and re-run the corrected file — it is idempotent.

To disable the scheduler without touching data:
`SELECT cron.unschedule('notification-reminder-dispatch');`

Full removal order (after unscheduling) is documented at the end of the migration.
Dropping `platform_settings['notification_reminders']` re-arms “activate now” on a
later reinstall, so no historical reminders are ever generated retroactively.

## 15. Known limitations and follow-ups

* **In-app only.** Nothing reaches the phone's notification panel while the app is
  closed; delivery is bounded by the user opening the app. Push transport is a
  separate, later phase.
* Delivery latency is up to 5 minutes (cron cadence). Windows are chosen so this
  can never push a reminder past the event start.
* A reminder whose window closed before deployment is intentionally dropped; the
  app still shows the live booking in My Pujas.
* Kundli orders and astrology content publication are out of scope for Phase 3.
* Phase 4 (LiveKit lifecycle events) and Phase 5 (horoscope publication) are not
  implemented.
* Pre-existing, unrelated failure: `__tests__/live_session_token.test.ts` fails
  because the Edge Function test calls the real LiveKit cloud with a mock key
  (`invalid API key`, HTTP 500). It is independent of this phase and was failing
  before it.
