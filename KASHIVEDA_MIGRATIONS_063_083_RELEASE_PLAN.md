# Kashi Veda — Migrations 063–083 Release Plan

**Status:** planning document only. **Nothing in this plan has been applied, and no migration
history was repaired.**
**Scope:** the 21 migrations the linked remote project reports as unapplied (`063`–`083`), plus
`084` which is covered by its own corrections report.
**Linked project:** ref `wfovneedmwetxnzhhobh` (`supabase/.temp/project-ref`).
**Method:** static review of every file in `supabase/migrations/`, plus read-only remote inspection
(`supabase migration list --linked`, `supabase inspect db table-stats --linked`).

---

## 1. Headline finding: remote migration history does NOT match the deployed schema

`supabase migration list --linked` reports **062** as the last applied migration and `063`–`084` as
missing. That is **wrong for at least five of those migrations** — their objects exist in the remote
database *with production data in them*:

| Object | Created by | Remote state (read-only `table-stats`) |
| --- | --- | --- |
| `public.payment_webhook_events` | `075` | exists, 7 live rows |
| `public.payment_reconciliation_queue` | `075` | exists, 8,581 live rows |
| `public.gateway_rate_limits` | `075` | exists, 37 live rows |
| `public.pandit_temple_puja_offerings` | `067` | exists, 6 live rows |
| `public.pandit_profile_videos` | `079` | exists, 9 live rows |

The reconciliation queue holding 8,581 rows is not a coincidence: the webhook/reconciliation
pipeline has clearly been running in production. **The schema is ahead of the history ledger.**

Consequences:

- **`supabase db push` must not be used** to "fix" this backlog. It would attempt to replay 22
  migrations against a schema that already contains them.
- **`supabase migration repair` must not be used** to mark them applied. Doing so on the strength of
  the table evidence alone would silently skip any migration whose objects are *not* actually
  present (see §4 — several are function-only and cannot be verified remotely without SQL access).
- The ledger needs to be reconstructed from **object-level evidence per migration**, not from the
  table list above.

---

## 2. Why a blind replay is dangerous — and why it is also mostly survivable

Every migration in the backlog was written to be re-runnable:

| Pattern | Migrations | Effect on replay |
| --- | --- | --- |
| `CREATE TABLE IF NOT EXISTS` | 067, 075, 079 | no-op if present |
| `CREATE INDEX IF NOT EXISTS` | 064, 075, 078, 079 | no-op if present |
| `DROP POLICY IF EXISTS` before `CREATE POLICY` | 067, 068, 079, 080 | idempotent |
| `CREATE OR REPLACE FUNCTION` | 063, 065, 066, 069, 070, 071, 072, 073, 074, 075, 076, 077, 078, 079, 082, 083 | replaces definition |
| Column guards (`information_schema.columns` check inside `DO`) | 078 | idempotent |

So the replay is *unlikely to fail structurally*. The real risk is different and worse: **replaying a
function redefines live production code.** `069`, `070`, `072`, `077`, `082` and `083` would overwrite
the currently-deployed definitions of `create_or_validate_booking`, `confirm_booking_payment` and
`get_customer_pandits`. If the deployed definitions were hot-fixed in the SQL editor and never
committed to a migration file, a replay would **silently revert that hot-fix**.

That is the single largest hazard in this backlog, and it cannot be resolved by reading the repo —
it requires diffing each live function body against its migration file on the remote project.

---

## 3. Per-migration inventory

Order below is numeric, which is also a valid dependency order (verified: each migration's
dependencies are exclusively at lower numbers).

### `063_improve_pandit_discovery_and_geolocation.sql` (1,074 lines)
- **Purpose:** fix `approve_pandit_application` (admin authorisation, state invariants, multi-role preservation) and customer pandit discovery.
- **Schema:** none.
- **Data:** none.
- **RPCs:** `approve_pandit_application(UUID)`, `get_customer_pandits(...)`, `get_customer_pandit_detail(UUID)`.
- **Payment/booking impact:** none directly; onboards pandits that bookings depend on.
- **Dependencies:** `is_admin()`, `user_roles`, `pandit_profiles`.
- **Ordering:** must precede `065` (superseded by it).
- **Validation:** approve a test application, confirm one `user_roles` row and preserved roles. **Rollback:** redeploy previous definitions.

### `064_pandit_documents_storage_path_uniqueness.sql` (44 lines)
- **Purpose:** one document row per `(pandit_id, storage_path)`.
- **Schema:** unique index `uq_pandit_documents_pandit_storage_path`.
- **Data:** none, but the index build fails (23505) if duplicates exist.
- **Payment/booking impact:** none.
- **Pre-flight (must run before apply):**
  ```sql
  SELECT pandit_id, storage_path, count(*) FROM public.pandit_documents
  GROUP BY 1,2 HAVING count(*) > 1;
  ```
  Must return zero rows. **Rollback:** `DROP INDEX`.

### `065_finalize_pandit_approval_hardening.sql` (1,092 lines)
- **Purpose:** final hardened `approve_pandit_application` + customer pandit RPCs (supersedes 063).
- **Schema/data:** none.
- **RPCs:** `approve_pandit_application`, `get_customer_pandits`, `get_customer_pandit_detail`.
- **Ordering:** after `063`; before `066`.
- **Validation:** approve + reject paths, geolocation radius behaviour.

### `066_fix_pandit_detail_reviewer_label.sql` (186 lines)
- **Purpose:** fix `42703 undefined_column` on `reviews.reviewer_label` in `get_customer_pandit_detail`.
- **RPCs:** `get_customer_pandit_detail`.
- **Ordering:** after `065` (patches its definition). **This is a live bug fix** — if the remote is missing it, pandit detail is broken today.

### `067_pandit_temple_specific_puja_pricing.sql` (264 lines)
- **Purpose:** temple-specific pricing foundation.
- **Schema:** table `pandit_temple_puja_offerings`, 2 indexes, trigger `trg_ptpo_updated_at`, 4 RLS policies.
- **RPCs:** `get_temple_pujas`.
- **Payment/booking impact:** pricing source for temple bookings; **no effect until 069 cuts over**.
- **Remote evidence:** table exists with 6 rows → **already applied**.
- **Rollback:** drop table (loses temple pricing data).

### `068_harden_pandit_temple_puja_offerings_rls.sql` (136 lines)
- **Purpose:** tighten INSERT/UPDATE policies on the new table (ownership, approved association, active puja).
- **Ordering:** after `067`. **Security-relevant:** skipping it leaves weaker policies.
- **Remote:** unverifiable without SQL; policies are re-creatable idempotently.

### `069_cutover_temple_specific_puja_pricing.sql` (1,145 lines)
- **Purpose:** enforce temple-specific pricing in `create_or_validate_booking` and `get_customer_pandits`.
- **Schema:** none. **Data:** none (the INSERTs in the file are inside the function body).
- **RPCs:** `create_or_validate_booking`, `get_customer_pandits`.
- **Payment/booking impact:** **HIGH** — changes how advance/balance are computed for temple mode.
- **Header warning:** “CREATED ONLY. DO NOT APPLY… APPLY ONLY AFTER Pandit Temple Pricing Readiness has been confirmed.”
- **Ordering:** after `067`/`068`; superseded by `077` for duration and `082` for discovery.
- **Validation:** create a temple booking end-to-end on staging; verify advance/balance arithmetic.

### `070_fix_booking_balance_payment_confirmation.sql` (1,022 lines)
- **Purpose:** fix HTTP 500 on balance payment confirmation (incident KV-BK-20261111-DB3798).
- **RPCs:** `confirm_booking_payment`.
- **Payment impact:** **CRITICAL** — superseded twice (`072`, then `083`).
- **Ordering:** must run before `072` and `083`; replaying it last would reintroduce the bug.

### `071_fix_mark_booking_completed_balance_arithmetic.sql` (207 lines)
- **Purpose:** fix `chk_bookings_amount_arithmetic` violation in `mark_booking_completed`.
- **RPCs:** `mark_booking_completed`.
- **Booking impact:** **HIGH** — ritual completion from the Pandit app.
- **Validation:** complete a partially-paid booking; confirm the arithmetic check passes.

### `072_fix_balance_payment_order_amount_immutability.sql` (1,688 lines)
- **Purpose:** stop balance-order amount mutation (B-2).
- **RPCs:** `confirm_booking_payment`, `create_booking_balance_payment_order`, `expire_stale_payment_orders`.
- **Payment impact:** **CRITICAL**. **Ordering:** after `070`, before `074`/`083`.
- **Validation:** existing test `supabase/tests/balance_payment_order_immutability_test.sql` (729 lines, real PostgreSQL).

### `073_customer_booking_pandit_identity.sql` (100 lines)
- **Purpose:** let a customer resolve their booking's pandit name/avatar without widening RLS.
- **RPCs:** `get_customer_booking_pandit_identities`.
- **Booking impact:** customer booking detail display. **Security:** narrow SECURITY DEFINER surface — review grants.

### `074_balance_checkout_guard_and_overpayment_reconciliation.sql` (414 lines)
- **Purpose:** checkout lease on `payment_orders`; stop expiring locally-payable balance orders; overpayment refund queueing.
- **RPCs:** `claim_balance_checkout_lease`, `expire_stale_payment_orders`, `queue_balance_overpayment_refund`.
- **Payment impact:** **HIGH** — double-capture prevention. **Ordering:** after `072`; its `expire_stale_payment_orders` supersedes 072's.

### `075_payment_webhook_reconciliation.sql` (1,710 lines)
- **Purpose:** durable webhook ingestion, reconciliation queue, distributed gateway rate limiter.
- **Schema:** 3 tables + 7 indexes.
- **RPCs:** `acquire_gateway_tokens`, `claim_payment_reconciliation_jobs`, `claim_payment_webhook_events`, `complete_payment_reconciliation_job`, `complete_payment_webhook_event`, `escalate_reconciliation_to_manual_review`, `fail_payment_reconciliation_job`.
- **Payment impact:** **CRITICAL**.
- **Remote evidence:** **already applied and actively used** (8,581 queue rows).
- **Caveat:** the Edge Functions that consume this queue (`process-webhook-events`, `reconcile-payment-orders`) must be deployed; their presence is not verifiable from SQL history.

### `076_payment_reconciliation_scheduling.sql` (201 lines)
- **Purpose:** cron dispatch of the two sweepers via `pg_net`, credentials from Vault.
- **RPCs:** `cron_dispatch_webhook_worker`, `cron_dispatch_reconciliation_worker`.
- **Operational dependency:** Vault secrets `supabase_url`, `internal_worker_secret`, `supabase_publishable_key` **must exist before this runs**, otherwise every dispatch logs a warning and the queue is never swept. (Observed locally: “Automatic refund dispatch skipped … missing required Supabase Vault configuration”.)
- **Validation:** confirm `cron.job` rows and that a dispatch produces an HTTP 2xx in `net._http_response`.

### `077_authoritative_puja_duration.sql` (751 lines)
- **Purpose:** stop trusting per-pandit duration snapshots; use catalog `default_duration_minutes`.
- **RPCs:** `create_or_validate_booking` (supersedes 069's).
- **Booking impact:** **HIGH** — scheduled slot duration. **Ordering:** after `069`; before `082` is irrelevant (different function) but must precede any booking created post-deploy.

### `078_scheduled_livekit_shutdown.sql` (229 lines)
- **Purpose:** LiveKit room lifecycle, metadata, scheduled shutdown.
- **Schema:** 12 guarded columns on `live_sessions`, 2 indexes.
- **RPCs:** `cron_dispatch_livekit_shutdown_worker`.
- **Booking impact:** live puja sessions only. **Ordering:** independent.
- **Caveat:** needs the LiveKit Edge Function + Vault secrets; cron must be enabled.

### `079_pandit_profile_videos_and_storage.sql` (326 lines)
- **Purpose:** private `pandit-videos` bucket (45 MB, mp4), storage RLS, `pandit_profile_videos` table, 3-video limit via advisory locks.
- **Schema:** bucket + storage policies + table + 4 indexes + table policies.
- **Remote evidence:** table exists with 9 rows → **already applied**.
- **Ordering:** before `080`/`081`.

### `080_harden_pandit_profile_videos_rls.sql` (24 lines)
- **Purpose:** revoke client INSERT, restrict INSERT to admins, force writes through the `finalize-pandit-video` Edge Function.
- **Security:** **must not be skipped** — without it any authenticated user can insert video rows directly.
- **Ordering:** after `079`.

### `081_pandit_video_thumbnails.sql` (16 lines)
- **Purpose:** allow JPEG thumbnails in the `pandit-videos` bucket.
- **Schema:** storage bucket `allowed_mime_types` update. **Ordering:** after `079`/`080`.

### `082_distance_first_pandit_discovery.sql` (415 lines)
- **Purpose:** distance-first ordering in `get_customer_pandits`, preserving 069's visibility invariants.
- **RPCs:** `get_customer_pandits` (supersedes 063/065/069).
- **Booking impact:** discovery ordering only — not visibility, not pricing.
- **Ordering:** **must be the last** `get_customer_pandits` definition. If any earlier migration is replayed after it, ranking regresses.

### `083_fix_confirm_booking_payment_astrology_enum.sql` (1,200 lines)
- **Purpose:** fix `22P02 invalid input value for enum astrology_subscription_status: "pending_payment"` in `confirm_booking_payment`.
- **RPCs:** `confirm_booking_payment` (supersedes 070 and 072).
- **Payment impact:** **CRITICAL**. **Ordering:** **must be the last** `confirm_booking_payment` definition.
- **Existing test:** `supabase/tests/astrology_subscription_payment_confirmation_test.sql`.

---

## 4. What can and cannot be verified remotely today

| Verification | Available? |
| --- | --- |
| Migration history (`migration list`) | yes — but demonstrably inaccurate (§1) |
| Table existence + row counts (`inspect db`) | yes |
| Index inventory (`inspect db index-usage`) | yes |
| Column lists | **no** |
| Function bodies / definitions | **no** |
| RLS policies | **no** |
| Bucket / storage policy state | **no** |
| Vault secret names | **no** |

Reason: `supabase db dump` and `db query` need a Docker daemon; `psql` is not installed on this
workstation. Any ledger reconstruction therefore requires an environment where the above can be
queried — a staging project, or a support-approved read-only SQL session.

**Do not repair history on the strength of table evidence alone.** Five migrations are accounted for
by tables; the other sixteen are function-only and remain unverified.

---

## 5. Recommended release sequence

1. **Freeze the ledger question first.** Do not mark anything applied. The ledger is cosmetic;
   the deployed schema is what serves traffic.
2. **Diff production functions against the migration files** (staging project, or a read-only
   session). Specifically `confirm_booking_payment` (070/072/083), `create_or_validate_booking`
   (069/077), `get_customer_pandits` (063/065/069/082), `approve_pandit_application` (063/065),
   `get_customer_pandit_detail` (065/066), `mark_booking_completed` (071),
   `expire_stale_payment_orders` (072/074).
   If any live body differs from *every* committed migration, a hot-fix exists that must be captured
   in a new migration **before** any replay.
3. **Snapshot.** Take a PITR restore point / logical backup before touching anything.
4. **Staging rehearsal.** Create a staging project at 061, apply `062`–`084` in numeric order, run
   the full `supabase/tests/` suite there. Record the exact failure points.
5. **Apply only the genuinely missing objects.** Given the evidence, the most likely truth is that
   only a subset of the function-only migrations are actually absent (066, 071, 073, 074, 077, 082,
   083 are the plausible candidates). Applying those individually — as reviewed, targeted
   statements — is far safer than a 22-migration replay.
6. **Ledger repair, last, with evidence.** Once every one of 063–084 has been verified present
   object-by-object, repair the history in one audited step. Repair is a bookkeeping action and must
   not be used to *enable* a push.
7. **Only then** ship `084` (its own corrections report covers the pre-conditions).

---

## 6. Rollback considerations

- There are **no down migrations** in this repository. Rollback = PITR restore to the pre-release
  timestamp. Budget for that.
- Purely additive migrations (064, 067, 079, 081): revert by dropping the added objects.
- Function-only migrations: revert by redeploying the previous definition — **which is exactly what
  step 2 must capture first**. Without that diff, there is no rollback path for a function replay.
- `069` changes booking arithmetic; a rollback after bookings were created under the new rules
  leaves stored totals that the old code may reject (`chk_bookings_amount_arithmetic`). This is the
  single hardest object to roll back.

---

## 7. Explicit non-actions

- No migration was applied to the linked project.
- `supabase db push` was **not** run against the linked project.
- `supabase migration repair` was **not** run.
- No production data was modified; no historical payments, refunds or bookings were replayed.
- No migration was marked as applied.
