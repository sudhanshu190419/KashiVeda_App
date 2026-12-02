# KashiVeda — Phase 6: Admin Platform Notifications

**Status:** implemented, reviewed, verified locally, **not deployed**.
**Migration:** `supabase/migrations/089_admin_platform_notifications.sql`
**Database test suite:** `supabase/tests/notification_phase6_admin_platform_test.sql` (54 checks)
**Admin portal:** `C:\Projects\kashi-veda-admin`
**Mobile app:** `C:\Projects\KashiVeda` (contract tests only — Phase 6 adds no customer/Pandit UI)

Phase 6 adds an admin notification inbox to the web portal, an operational alert
pipeline fed only by authoritative persisted state changes, and an announcement
(broadcast) system that delivers in-app notifications to customers and Pandits.

Phase 7 was not started. Migrations 001–088 are unmodified.

## Verdict

**NOT READY for full production deployment — one external blocker.**
The database migration and Phase 6 code are review-clean and pass every suite, but
the admin portal cannot produce a production artifact: `npx next build` fails in
`app/(dashboard)/reviews/page.tsx` because `export const dynamic = "force-dynamic"`
is incompatible with `cacheComponents: true` in `next.config.ts`. That file is
tracked, predates Phase 6, and was not touched by it, so it was left alone as
instructed. Once that one-line pre-existing incompatibility is resolved, Phase 6
is ready for the manual deployment runbook in §10. Migration 089 itself is ready
to apply as-is.

---

## 1. Pre-deployment review findings

This review focused on three risks. Two were real defects in the first cut of 089;
one was already correct and is documented as verified.

### 1.1 Resolved alerts lingered in the inbox — **fixed**

`resolve_admin_alert()` only flipped `admin_alert_incidents.status` to `resolved`.
The delivered `public.notifications` rows were never removed or marked, so:

* the alert kept occupying the admin inbox forever,
* it kept counting toward the unread badge,
* the earlier report claim that resolved alerts "disappear from the inbox" was
  **false**.

Fix: when an open incident is resolved, `resolve_admin_alert()` now deletes that
incident's delivered inbox rows:

```sql
DELETE FROM public.notifications
WHERE type LIKE 'admin.%'
  AND starts_with(event_key, 'admin.alert:' || p_alert_key || ':');
```

* `starts_with` is used instead of `LIKE` so `_` / `%` in alert keys (e.g. gateway
  bucket names such as `p6-test-bucket`) are matched literally.
* Only rows written by this pipeline (`type LIKE 'admin.%'`) are eligible.
* Customer/Pandit notifications can never match.
* The durable record is kept in `admin_alert_incidents` (status, generation,
  repeat_count, first/last seen, resolved_at). Its `notification_id` FK is
  `ON DELETE SET NULL`.
* Resolution still sends **no** recovery notification; re-arming after resolution
  still increments `generation` and produces exactly one new alert per recipient.
* The horoscope readiness check no longer bulk-updates stale incidents; it now
  calls `resolve_admin_alert()` per stale day so their inbox rows are removed too.

Inbox behaviour verified after the fix:

| Step | Result |
| --- | --- |
| Producer raises alert | 1 unread inbox row per routed admin |
| Same transition repeats while open | 0 new rows; `repeat_count` increments |
| Recovery transition (`under_review`, `processed`, `reconciled`, refill, cleanup completed, …) | incident `resolved`; **inbox rows deleted**; no notification created |
| Same alert happens again later | new generation, fresh unread row(s), old generation still absent |
| Admin inbox query (`fetchAdminNotifications`) | `recipient_id = auth.uid()` + `category IS NOT NULL` → only live rows remain |

### 1.2 Announcement audit could be bypassed — **fixed**

`authenticated` held `GRANT SELECT, INSERT` plus column-level `UPDATE` on
`admin_announcements`, and two permissive admin policies existed. An admin could
therefore:

* `INSERT` a row directly, skipping `announcement.created` audit logging, and even
  insert it already `published` with `published_at` set,
* `UPDATE` a published title (breaking immutability), or flip `status` to
  `published` without `announcement.published` audit and without the bounded
  fan-out path.

Fix: client writes are removed entirely; the audited RPCs are the only write path.

* `GRANT SELECT ON TABLE public.admin_announcements TO authenticated;` (read only)
* `REVOKE ALL … FROM PUBLIC, anon, authenticated;` remains
* `admin_announcements_insert_admin` and `admin_announcements_update_admin`
  policies are dropped (with `DROP POLICY IF EXISTS`, so re-running 089 cleans up
  databases that applied the earlier draft)
* only `admin_announcements_select_admin` remains
* `save_admin_announcement`, `publish_admin_announcement` and
  `archive_admin_announcement` are `SECURITY DEFINER`, re-check
  `public.is_admin(auth.uid())`, write the audit entry, and stay granted to
  `authenticated`
* `service_role` keeps its grants for backend operations

Verified: test 52 (no direct privilege, exactly one policy), test 53 (direct
INSERT and direct publish-UPDATE both raise `insufficient_privilege` as a real
authenticated admin, and the draft stays `draft` with no audit row).

### 1.3 Phase 5 dependency — **verified, prerequisites strengthened**

Migration 088 contains the finalized language-aware eligibility logic:

* `normalize_horoscope_language()` maps missing/unsupported values to `en`,
* `customer_horoscope_language()` is the single resolution seam (returns `en`
  because no per-account language is persisted today),
* `dispatch_daily_horoscope_notifications()` groups published insights by
  normalized language, requires all 12 Rashis per language set, and only notifies
  a customer when **their** language set is complete; Hindi-only content does not
  reach English-default customers.

089 consumes exactly that set: `check_horoscope_content_readiness()` counts the
normalized `en` set and expects 12, which matches the app default. Its
pre-execution block now validates every prerequisite it depends on:

* Phase 5: `normalize_horoscope_language(text)`, `customer_horoscope_language(uuid)`,
  `daily_rashi_insights` + `language` column, `astrology_content_status` enum
* Phase 1–4: `create_in_app_notification(uuid,text,text,text,uuid,text)`, unique
  index on `notifications.event_key`, `is_admin(uuid)`, `admin_audit_logs`,
  `platform_settings`, `profiles.status`, `user_roles`
* producer tables/columns: applications, kundli documents/orders, refunds,
  reconciliation queue, webhook events, rate limits, `live_sessions.cleanup_status`
* `pg_cron` availability (informational — cron jobs are skipped with a warning if
  the extension is absent)

The two "already absent" rows are now labelled **first application** and are
informational: they read `false` on any re-run of an already-applied migration.

---

## 2. Database changes (migration 089)

### 2.1 `public.notifications` — three nullable columns

| Column | Type / constraint | Purpose |
| --- | --- | --- |
| `severity` | `CHECK (severity IS NULL OR severity IN ('info','warning','critical'))` | Inbox severity chip |
| `category` | `CHECK (… IN ('onboarding','kundli','finance','system','content','announcement'))` | Inbox filter + scoping marker |
| `action_path` | `CHECK (action_path IS NULL OR action_path LIKE '/%')` | Navigation to an existing admin screen |

Partial indexes, scoped to pipeline rows (`type LIKE 'admin.%'`):

* `idx_notifications_admin_inbox` — `(recipient_id, created_at DESC)`
* `idx_notifications_admin_unread` — `(recipient_id, severity) WHERE read_at IS NULL`

Customer/Pandit rows keep all three columns `NULL`; existing RLS policies, grants
and the mobile rendering path are unchanged (verified by test 54).

### 2.2 `public.admin_alert_incidents` — dedupe state, not a notification store

```
alert_key (PK) · type · category · severity · status ('open'|'resolved')
generation · title · action_path · first_seen_at · last_seen_at
resolved_at · repeat_count · recipient_count · notification_id
```

`REVOKE ALL … FROM PUBLIC, anon, authenticated`; `GRANT SELECT … TO service_role`.

### 2.3 Functions

| Function | Security | Callable by | Role |
| --- | --- | --- | --- |
| `admin_alert_roles(p_category)` | DEFINER, `search_path=''` | service_role, postgres | Routed roles from `platform_settings.notification_admin_alert_routing`, default `{admin, super_admin}` |
| `raise_admin_alert(…)` | DEFINER | service_role, postgres | Create/refresh one incident; notify each routed active admin once per generation |
| `resolve_admin_alert(key)` | DEFINER | service_role, postgres | Mark resolved, **delete the incident's inbox rows**, re-arm the key |
| `check_horoscope_content_readiness(p_now)` | DEFINER | service_role, postgres | Raise/resolve the English-set content alert; stale days resolved via `resolve_admin_alert` |
| `process_admin_announcement_fanout(p_limit)` | DEFINER | service_role, postgres | One bounded batch per call, cron-driven |
| `publish_admin_announcement(p_id)` | DEFINER | authenticated, service_role, postgres | Draft→published, audit, no synchronous fan-out |
| `save_admin_announcement(p_id,p_title,p_body,p_audience)` | DEFINER | authenticated | Create/update **drafts only**, audit |
| `archive_admin_announcement(p_id)` | DEFINER | authenticated | Soft-archive, idempotent, audit |

All have `REVOKE ALL … FROM PUBLIC, anon`, explicit grants, and
`SET search_path = ''`. The three announcement entry points re-check
`is_admin(auth.uid())`.

### 2.4 Producers (all `AFTER`, `FOR EACH ROW`, exception-guarded)

| Trigger | Table / event | Raise on | Resolve on |
| --- | --- | --- | --- |
| `trg_admin_alert_pandit_application` | `pandit_applications` UPDATE OF `status` | `submitted` | `under_review`, `approved`, `rejected` |
| `trg_admin_alert_kundli_document` | `kundli_documents` INSERT (current doc only) | order status `document_uploaded` | — |
| `trg_admin_alert_kundli_order_status` | `kundli_orders` UPDATE OF `status` | — | `approved`, `rejected`, `completed` |
| `trg_admin_alert_refund` | `refunds` UPDATE OF `status` | `failed` | `processed`, `cancelled` |
| `trg_admin_alert_reconciliation` | `payment_reconciliation_queue` UPDATE OF `status` | `manual_review` | `reconciled`, `rejected` |
| `trg_admin_alert_webhook` | `payment_webhook_events` UPDATE OF `status` | `dead_letter` | `processed`, `ignored` |
| `trg_admin_alert_gateway_rate_limit` | `gateway_rate_limits` UPDATE OF `available_tokens` | ≤ 10 % of capacity | ≥ 50 % of capacity |
| `trg_admin_alert_livekit_cleanup` | `live_sessions` UPDATE OF `cleanup_status` | `failed` | `completed`, `not_applicable` |

Each body converts any alerting failure into a `WARNING`, so a notification defect
can never roll back a payment, refund, cleanup or application review. Alerts can
only originate from committed state changes, never from a failed UI action.

### 2.5 Scheduled work

| Job name | Schedule | Runs |
| --- | --- | --- |
| `daily-horoscope-content-readiness` | `30 0 * * *` (06:00 IST) | `check_horoscope_content_readiness()` |
| `admin-announcement-fanout` | `* * * * *` | `process_admin_announcement_fanout(200)` |

---

## 3. Event → recipient map

| Event | Alert key | Category / severity | Recipients | Action target |
| --- | --- | --- | --- | --- |
| Pandit application submitted | `pandit.application:<app_id>` | onboarding / info | `admin`, `super_admin` | `/pandit-applications/<id>` |
| Kundli document awaiting review | `kundli.review:<order_id>` | kundli / info | `admin`, `super_admin` | `/kundli/<id>` |
| Refund failed | `refund.failed:<refund_id>` | finance / **critical** | `admin`, `super_admin` | `/payments?tab=refunds` |
| Reconciliation → manual review | `reconciliation.manual_review:<queue_id>` | finance / warning | `admin`, `super_admin` | `/payments?tab=action_required` |
| Webhook exhausted retries | `webhook.dead_letter:<event_id>` | system / **critical** | `admin`, `super_admin` | `/payments?tab=orders` |
| Gateway token bucket ≤ 10 % | `gateway.rate_limit:<bucket>` | system / warning | `admin`, `super_admin` | `/dashboard` |
| LiveKit cleanup failed | `livekit.cleanup:<session_id>` | system / warning | `admin`, `super_admin` | `/bookings/<booking_id>` |
| English horoscope set incomplete | `horoscope.incomplete:<date>` | content / warning | `admin`, `super_admin` | `/astrology/daily-insights` |
| Announcement published | `admin.announcement:<ann_id>:<recipient>` | announcement / info | `customers` \| `pandits` \| both | none (text-only) |

Routing is data-driven from `platform_settings`, defaulting to the two roles that
actually exist. Inactive profiles are skipped. Alert bodies contain fixed strings
plus opaque IDs — no payment secret, webhook payload, bank detail or customer PII.

---

## 4. Admin gatekeeping

1. `app/(dashboard)/layout.tsx` calls `requireAdmin()` before rendering the shell;
   every new route and server action re-checks it.
2. The inbox query filters `recipient_id = auth.uid()`, and the existing
   notifications SELECT policy enforces the same at the database.
3. `read_at` is the only column clients may update on `notifications`; the existing
   policy restricts updates to the caller's own rows. There is no client INSERT
   path.
4. `admin_announcements` is **read-only for authenticated**: SELECT policy only, no
   INSERT/UPDATE/DELETE grant or policy. Every write goes through the audited RPCs.
5. Customers/Pandits have no grant on `admin_alert_incidents`, cannot read
   `admin_announcements`, and cannot read notifications addressed to others. The
   only Phase 6 row they can receive is `admin.announcement`.
6. The existing mobile sign-out/redirect behaviour is untouched — only a bell link
   was added to the header.

---

## 5. Admin portal UI

| File | Purpose |
| --- | --- |
| `lib/types/notifications.ts` | Enums, label maps, row/filter contracts |
| `lib/notifications/queries.ts` | Inbox query (recipient-scoped, filters, exact count, pagination), unread count, announcement list, filter coercion |
| `lib/actions/notification-management.ts` | Read page data, mark one/all read, save draft, publish, archive |
| `app/(dashboard)/notifications/page.tsx` | Inbox route + explicit error state |
| `components/admin/notifications/notification-inbox.tsx` | Filters, rows, empty state, pagination |
| `app/(dashboard)/announcements/page.tsx` | Announcement route + banners |
| `components/admin/announcements/announcement-manager.tsx` | Create, draft edit, publish, archive, delivery counters |
| `components/admin/sidebar.tsx` | Notifications (unread badge) + Announcements entries |
| `components/admin/header.tsx` | Bell with unread count |
| `components/admin/admin-shell.tsx`, `app/(dashboard)/layout.tsx` | Thread the server-fetched unread count |

Unread counts are server-rendered (correct on first paint); filters are shareable
URLs; read state changes are form-based server actions; a failed read renders a
distinct error card, never an empty inbox. No new design system was introduced.

---

## 6. Announcements: audience and fan-out

* Audience is `all`, `customers` or `pandits`, resolved via `user_roles`.
* Publishing only flips status, stamps `published_at` and writes
  `announcement.published`; delivery is cron-driven and bounded (one batch of up
  to 200 recipients per announcement per minute, `profiles.id` keyset).
* Deliveries use `event_key = admin.announcement:<id>:<recipient>`, so retries
  insert nothing twice.
* Drafts notify nobody; archived announcements are excluded from fan-out and are
  never re-publishable.
* Admins are excluded from every broadcast because migration 002 grants every
  signup the baseline `customer` role.
* No WhatsApp/email/push transport exists in this phase.

---

## 7. Idempotency and alert hygiene

* Stable business alert keys, per-recipient `event_key` with generation.
* Repeats while open bump `repeat_count` and send nothing.
* Resolution removes the inbox rows and notifies nobody.
* A genuine re-occurrence after resolution is a new generation (one fresh alert).
* `resolve_admin_alert` is the single resolution path, including stale horoscope
  days, so no resolved incident can leave an inbox row behind.

---

## 8. Tests and results (post-review)

### PostgreSQL integration — 54/54 PASS, `psql_exit=0`, no `WARNING`

`supabase/tests/notification_phase6_admin_platform_test.sql` applies 077–089 and
the suite inside one transaction, then rolls back. It now additionally proves:

* resolution removes the incident's inbox rows (checks 10, 15, 47),
* no row references a resolved incident (check 47),
* `authenticated` holds no INSERT/column-UPDATE privilege on
  `admin_announcements` and exactly one policy exists (check 52),
* a real authenticated admin cannot INSERT an announcement or publish one by
  direct UPDATE — both raise `insufficient_privilege`, the draft stays `draft`,
  and no audit row appears (check 53),
* customer/Pandit deliveries still carry none of the new columns (check 54),
* everything from the earlier 52 checks (producers, routing, dedupe, generation,
  recovery, no secrets, RLS, fan-out batching/idempotency, audit RPCs).

### Regressions (all exit 0)

| Suite | Result |
| --- | --- |
| `notification_producers_test.sql` | 20 PASS |
| `notification_phase1_money_test.sql` | 21 PASS |
| `notification_phase2_pandit_test.sql` | 20 PASS |
| `notification_phase3_scheduled_test.sql` | 31 PASS |
| `notification_phase5_astrology_test.sql` | 33 PASS |
| `notification_phase6_admin_platform_test.sql` | 54 PASS |

### Jest (mobile repo) — 91/91 PASS across 4 notification suites

`__tests__/notification_phase6_admin_platform.test.tsx` is now 13 checks, adding:

* resolution must contain the `starts_with` DELETE against `notifications`,
* no INSERT/UPDATE policy is created for announcements, only the SELECT policy
  remains, no direct write grant reaches `authenticated`, and all three audited
  RPCs stay executable by it.

### Type checks

* **Admin repo:** `tsc --noEmit` → 0 errors; targeted ESLint → 0 problems.
* **Mobile repo:** `tsc --noEmit` → 84 pre-existing errors in unrelated files,
  **0** in Phase 6 files.

### Deployment blockers / limitations

* **Admin production build is currently broken by a tracked pre-existing file:**
  `app/(dashboard)/reviews/page.tsx:5` uses `export const dynamic = "force-dynamic"`,
  which Next 16 rejects while `cacheComponents: true` is set. It is unrelated to
  Phase 6 and was not modified. This is the sole reason the verdict is NOT READY.
* The migration has not been applied to staging; verification ran against a
  disposable local database at migration 076 with 077–089 applied in-transaction.

---

## 9. Security review

| Requirement | How it is met |
| --- | --- |
| Server-side RBAC | `requireAdmin()` in layout/actions + `is_admin()` inside every RPC + RLS |
| No sensitive alert data | Fixed strings + opaque IDs; payload/secrets/PII never selected; `cleanup_error` never copied |
| No alerts from failed UI actions | AFTER triggers on committed state, exception-guarded |
| Resolved alerts suppressed | Resolution deletes the delivered inbox rows and creates nothing |
| No duplicate alerts | Incident table + open-state suppression + generation + `event_key` |
| No second notification database | `public.notifications` reused; incident/announcement tables store state |
| No notification spoofing | No client INSERT on `notifications`; no client writes on the incident table |
| Audit cannot be bypassed | Announcements are SELECT-only for `authenticated`; writes only via audited DEFINER RPCs |
| Customers/Pandits isolated | Recipient RLS + no table grants; only `admin.announcement` reaches them |
| Injection / search_path | DEFINER + `SET search_path = ''` + schema-qualified references |
| Unbounded work | One bounded fan-out batch per call; publish does not loop the audience |

---

## 10. Manual deployment through Supabase Dashboard → SQL Editor

No `supabase db push`, no `migration repair`, no CLI link/push step. Nothing in
this runbook has been executed against production.

### 10.1 Before you start

1. Confirm the target project is the intended one and that **migration 088 is
   already applied** (Phase 5). 089 depends on 088's
   `normalize_horoscope_language` / `customer_horoscope_language` and the
   `daily_rashi_insights` schema.
2. Confirm **pg_cron** is enabled (Database → Extensions). Supabase enables it by
   default; if it is missing, 089 still applies but skips both jobs with a warning.
3. Confirm `public.admin_announcements` and `public.admin_alert_incidents` do not
   already exist (first application). Re-running 089 is supported; the two
   "first application" pre-check rows simply read `false` on a re-run.
4. Choose a low-traffic window: `ALTER TABLE public.notifications ADD COLUMN` and
   the two non-concurrent index builds take brief locks. The table is small, so
   this is seconds, not minutes.

### 10.2 Pre-deployment check (run as its own query)

In the SQL Editor, run only the **pre-execution verification block at the top of
089** — from `SELECT 'table public.notifications exists' AS check_name` to its
terminating `;` (before `-- 1. Admin inbox support`). Every row must be `true`,
with these two exceptions that are informational:

* `first application: admin inbox columns not yet present` — normally `true` on a
  fresh database,
* `first application: admin_announcements not yet present` — same.

If any dependency row (`create_in_app_notification`, `normalize_horoscope_language`,
`customer_horoscope_language`, `daily_rashi_insights`, `admin_audit_logs`,
`platform_settings`, `is_admin`, `profiles.status`, `event_key` index, producer
tables, `cleanup_status`) is `false`, **stop**: the target is not at 088.

### 10.3 Execute the migration

1. Open **SQL Editor → New query**.
2. Paste the **entire** contents of
   `supabase/migrations/089_admin_platform_notifications.sql`.
3. Run it once. The file intentionally has **no `BEGIN`/`COMMIT`**: the editor
   sends the batch as one implicit transaction, so it is all-or-nothing.
4. Do not split it, do not run only part of it, and do not add transaction control.
5. Supabase's editor may not display `RAISE NOTICE` output from the post-check
   block, so treat §10.4 as the authoritative verification.
6. If the editor reports an error, the batch rolled back. Fix the reported
   dependency and re-run; do not "repair" migrations.

### 10.4 Post-deployment verification (run as one query)

```sql
SELECT * FROM (
  SELECT 'inbox columns (3)' AS check_name,
         (SELECT count(*) FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'notifications'
            AND column_name IN ('severity','category','action_path')) = 3 AS ok
  UNION ALL
  SELECT 'phase 6 functions (8)',
         (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname IN ('admin_alert_roles','raise_admin_alert','resolve_admin_alert',
                              'check_horoscope_content_readiness','process_admin_announcement_fanout',
                              'publish_admin_announcement','save_admin_announcement',
                              'archive_admin_announcement')) = 8
  UNION ALL
  SELECT 'admin alert triggers (8)',
         (SELECT count(*) FROM pg_trigger
          WHERE NOT tgisinternal AND tgname LIKE 'trg_admin_alert_%') = 8
  UNION ALL
  SELECT 'announcements: one SELECT-only policy',
         (SELECT count(*) FROM pg_policies
          WHERE schemaname = 'public' AND tablename = 'admin_announcements') = 1
  UNION ALL
  SELECT 'announcements: no direct client write',
         NOT has_table_privilege('authenticated','public.admin_announcements','INSERT')
         AND NOT has_any_column_privilege('authenticated','public.admin_announcements','UPDATE')
  UNION ALL
  SELECT 'announcements: admins can read',
         has_table_privilege('authenticated','public.admin_announcements','SELECT')
  UNION ALL
  SELECT 'notifications: still 3 policies, no INSERT',
         (SELECT count(*) FROM pg_policies
          WHERE schemaname = 'public' AND tablename = 'notifications') = 3
         AND NOT EXISTS (SELECT 1 FROM pg_policies
                         WHERE schemaname = 'public' AND tablename = 'notifications'
                           AND cmd = 'INSERT')
  UNION ALL
  SELECT 'no data backfilled',
         (SELECT count(*) FROM public.admin_alert_incidents) = 0
         AND (SELECT count(*) FROM public.admin_announcements) = 0
  UNION ALL
  SELECT 'existing notifications untouched',
         (SELECT count(*) FROM public.notifications
          WHERE category IS NULL
            AND (severity IS NOT NULL OR action_path IS NOT NULL)) = 0
) AS checks
ORDER BY check_name;
```

Every row must be `true`. Then verify the cron jobs separately:

```sql
SELECT jobname, schedule, active FROM cron.job
WHERE jobname IN ('daily-horoscope-content-readiness','admin-announcement-fanout')
ORDER BY jobname;
```

Expect two active rows: `30 0 * * *` and `* * * * *`.

Finally exercise one real event and one announcement in staging:

```sql
-- after submitting a Pandit application in the portal
SELECT recipient_id, type, severity, category, action_path, read_at
FROM public.notifications
WHERE type = 'admin.pandit_application_submitted'
ORDER BY created_at DESC LIMIT 5;
```

Then start the review in the portal (status → `under_review`) and confirm the same
query returns **no** rows for that incident, while
`admin_alert_incidents.status = 'resolved'`.

### 10.5 Rollback

The recovery block at the end of 089 lists the exact statements: unschedule both
jobs, drop the eight triggers and their functions, drop the announcement RPCs and
tables, delete the routing setting, then drop the three inbox columns. Delivered
notifications are not deleted by a rollback.

---

## 11. Limitations and deliberately excluded work

* No admin mobile inbox; the inbox is the web portal only.
* No FCM/APNs, WhatsApp or email transport.
* No announcement scheduling, expiry or city-level targeting; audience is the
  three specified values.
* Archiving is a soft state (no bulk delete) so delivered notifications and the
  audit trail stay consistent.
* Alert routing is a `platform_settings` JSON value, not a UI.
* Phase 4 LiveKit customer/Pandit notifications, new payment/refund/Pandit
  workflows and unrelated admin redesigns were not touched.
* Nothing was committed, pushed or deployed in either repository.
