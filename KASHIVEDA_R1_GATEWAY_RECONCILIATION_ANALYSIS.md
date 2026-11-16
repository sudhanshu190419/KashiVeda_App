# KashiVeda — R-1: Complete Gateway Payment Reconciliation Analysis

**Scope:** read-only investigation and design of automatic detection/recovery for Razorpay captures that never reach Supabase financial records.
**Date:** 2026-11-14
**Status:** Analysis only. Nothing was implemented, deployed, mutated, or reconciled.

---

## 0. Environment and Method

### 0.1 Environment (verified, not assumed)

| Item | Value | How verified |
|---|---|---|
| Project root | `/c/Projects/KashiVeda` | shell `pwd` |
| Branch / commit | `main` @ `0945b79` | `git rev-parse` |
| Working tree | 281 entries before and after this audit (70 modified, 211 untracked) | `git status --porcelain` (count identical at start and end) |
| Linked Supabase project | `wfovneedmwetxnzhhobh` | `supabase/.temp/project-ref`, `supabase projects list` (linked marker) |
| Project name / region | `kashi-veda-dev` / Northeast Asia (Seoul) | `supabase projects list` |
| Environment class | **Development** (22 payment orders, 14 transactions, 1 refund, dated 2026-10-08 → 2026-11-13) | live aggregates via `supabase db query --linked` |
| Payment Edge Functions deployed | `create-razorpay-order` v12, `verify-payment-order` v3, `razorpay-webhook` v12, `execute-razorpay-refund` v12, `live-session-token` v17 | `supabase functions list` (verified in the preceding audit; unchanged) |
| `pg_cron` + `pg_net` | present and in use | `cron.job`, function bodies |

The linked project is the **same development project** inspected previously. No production project is linked to this working tree, so no production behaviour is asserted anywhere in this report.

### 0.2 Constraints honoured

- No Razorpay API request of any kind was made (no GET either), per instruction. All provider-behaviour statements below are therefore either (a) derived from the *existing* code paths that already call Razorpay, or (b) explicitly labelled as a design assumption to confirm before implementation.
- No source, config, migration, function, trigger, policy, cron job, or record was created or modified. The only file written is this report.
- No confirmation RPC, refund queue, or reconciliation was executed. All database access was `SELECT` / catalog reads through `supabase db query --linked`.
- Per instruction, the migration-history issue (063–074 ledger state) is **not** investigated, audited, or referenced in any recommendation here.
- Historical demo anomalies are **not** re-investigated or repaired. Where current-state counts are quoted (Section C.4) they are used only as evidence of *state shape*, never as a claim about lost money.

### 0.3 Evidence standard

Every finding cites file + line or a deployed database object. Items that could not be verified without calling Razorpay or writing data are marked **Suspected** or **Unable to verify** and say why.

---

## A. Executive Summary

KashiVeda records a Razorpay capture through exactly one automatic path: the `razorpay-webhook` Edge Function receiving a `payment.captured` event, which calls `confirm_booking_payment(...)`. The only other provider-aware code, `verify-payment-order`, is **read-only**: it asks Razorpay what happened and returns a verdict to the customer, but it never inserts a `payment_transactions` row, never calls the confirmation RPC, and never queues a refund.

Consequences, stated precisely:

1. **A captured advance or balance payment whose webhook never arrives stays unrecorded indefinitely.** There is no scheduler, no retry, and no self-healing path. The customer's money is at Razorpay, the booking is still `payment_pending` (advance) or the balance is still outstanding (balance), and no refund obligation exists.
2. The system does detect some of these situations but deliberately refuses to act: `verify-payment-order` returns `reason: "payment_captured"` with the message *"…is still being recorded. Please do not pay again"* (`supabase/functions/verify-payment-order/index.ts:719`). The customer is told to wait for a process that does not exist.
3. **A capture for a Razorpay order that has no local `payment_orders` row is acknowledged with HTTP 200 and dropped** (`razorpay-webhook/index.ts:172-184`, `status: "order_not_found"`). Razorpay therefore stops retrying, and nothing in the database records that the event ever arrived. This is the one scenario that a plausible future reconciler *anchored on `payment_orders`* can never find.
4. **A webhook that arrives but fails in the database returns 500**, so Razorpay retries; but there is no local retry queue and no persisted receipt, so if provider retries are exhausted the capture is lost exactly as in (1).
5. Refund outcomes have the same shape: `execute-razorpay-refund` is already driven by `pg_cron → pg_net → Edge Function` with a Vault-backed worker secret, and leaves ambiguous outcomes in `processing` rather than guessing. That existing pattern is the correct template for the missing payment-confirmation worker — the architecture gap is narrow, not structural.

**Financial exposure:** the failure mode is *money received, obligation not recorded*. The customer cannot enter a remote LiveKit session (balance gate in `live-session-token/index.ts:403+`), the booking is never confirmed (advance), and because no transaction row exists no refund is ever queued. Recovery today requires a human noticing and manually invoking the RPC with the provider payment id — for which there is currently **no admin operation at all** (refunds have one; captures do not).

**Recommendation:** Option C (hybrid). Keep the webhook as the real-time primary path, and add a bounded, backoff-scheduled reconciliation worker that reuses `confirm_booking_payment` unchanged, runs on the existing cron/pg_net/worker-secret pattern, and uses a dedicated reconciliation claim (never the customer checkout lease). Additionally persist unknown-capture webhook events so the one class a `payment_orders`-anchored worker cannot see is at least visible and alertable.

---

## B. Current Architecture

### 1. Capture path (the only automatic confirmation path)

```
Razorpay capture
  → POST /functions/v1/razorpay-webhook          (verify_jwt = false; supabase/config.toml:420-421)
  → raw body read before parsing                 (razorpay-webhook/index.ts:57-66)
  → constant-time HMAC-SHA256 over raw body      (:68-92)
  → JSON.parse only after signature passes       (:94-103)
  → switch(event)                                (:111)
     ├─ payment.captured  → lookup payment_orders by provider_order_id (:150-184)
     │                    → exact paise amount equality               (:201-212)
     │                    → rpc confirm_booking_payment               (:215-232)
     │                    → 200 on success / idempotent statuses      (:241-259)
     │                    → 500 if the RPC errors (provider retries)  (:228-240)
     ├─ payment.failed    → log only, order stays open                (:276-300)
     └─ refund.processed  → refunds row by notes.refund_id → provider_refund_id → open exact amount (:306-530)
```

Webhook event coverage is **three events**. There is no `order.paid`, no `payment.authorized`, no `refund.failed`, and no persisted event ledger.

### 2. Verification path (read-only by construction)

```
Customer app (balance retry gate)
  → POST /functions/v1/verify-payment-order      (verify_jwt = true)
  → auth.getUser(jwt)                            (verify-payment-order/index.ts:398-430)
  → bookings WHERE id = :booking_id AND customer_id = auth.uid  (:461-486)  → 404 otherwise
  → rpc calculate_booking_balance                (:489-506)
  → payment_orders WHERE booking_id = :id AND purpose = 'booking_balance' LIMIT 10 (:508-527)
  → GET /v1/orders/:provider_order_id            (:232-248, 8 s abort)
  → GET /v1/orders/:provider_order_id/payments   (:250-262, same abort)
  → read refund state from payment_transactions + refunds (:118-190)
  → decision: retry_allowed | blocked            (:680-830)
```

**Exactly what this function does and does not persist** (question 4.1–4.5):

| Question | Answer | Evidence |
|---|---|---|
| Merely reports provider state? | **Yes — and additionally computes a refund-aware verdict.** | no `.insert`/`.update`/`.upsert` anywhere in the file; only `.select` and two RPCs (`calculate_booking_balance`, `claim_balance_checkout_lease`) |
| Records captured transactions? | **No.** | same |
| Calls `confirm_booking_payment`? | **No.** | `grep confirm_booking_payment` in `src/` and `supabase/functions/` returns only the webhook and local migrations |
| Can recover a capture after a permanently failed webhook? | **No. It can only block a retry.** | `:719` returns `payment_captured`; `:734` returns `payment_authorized` |
| Advance or balance? | **Balance only.** | hard-coded `.eq("purpose", "booking_balance")` at `:511` |
| Side effects it does have | Claims the **checkout lease** when `claim_lease: true` and the order is `created`/`pending` (`:770-830`) | this is the only write, and it is a customer-facing mutex, not a financial record |

Two early returns make it blind to whole classes of inconsistency:

- `outstandingBalance <= 0` → returns `no_outstanding_balance` **before any provider call** (`:541-549`). A captured balance payment on a booking whose balance has since been recomputed to zero (e.g. ritual completed) is never even looked for by this function.
- booking status not in `confirmed/upcoming/in_progress/rescheduled` → returns `booking_not_payable` before any provider call (`:555-570`). A capture on a cancelled booking is therefore invisible to the client-facing verifier.

### 3. Confirmation RPC (the only financial writer)

`public.confirm_booking_payment(uuid,text,numeric,text,jsonb)` — `SECURITY DEFINER`, `EXECUTE` granted to `service_role`, `postgres` only (`072_...sql:1522-1531`). Deployed definition verified identical to migration 072 in the preceding audit.

Sequence (`072_fix_balance_payment_order_amount_immutability.sql`):

| Step | Behaviour | Lines |
|---|---|---|
| 1 | Rejects null order id / null provider payment id / null amount / amount ≤ 0 | 399-406 |
| 2 | Locks **booking row → payment order row** (canonical order), revalidates booking/purpose immutability | 408-473 |
| 2d | **Strict equality**: `p_verified_amount != v_order.amount` → EXCEPTION | 476-480 |
| 2e | Derives event time from `p_raw_response->>'created_at'`, else `now()`; `v_is_overdue := paid_at > COALESCE(due_at, created_at + 30 min)` | 482-497 |
| 3 | Subscription orders take a per-customer advisory lock | 499-513 |
| 4 | Looks up existing transaction by `provider_payment_id`; **rejects cross-order reuse** | 517-526 |
| 5 | If order already `paid`: returns `already_confirmed` (per purpose) | 529-593 |
| 6 | If transaction exists **and** order is `cancelled`/`expired`: refund already queued / processed / failed→re-queued, or creates the missing recovery refund | 595-678 |
| 7 | Allows status `created`, `pending`, `expired`, `cancelled`; anything else raises | 680-684 |
| 8 | UPDATE existing transaction, or INSERT new `captured` row | 686-711 |
| 9 | Purpose branch (see below) | 714-1501 |
| — | Unknown purpose → `RAISE ... ERRCODE '22000'` | 1498-1501 |
| Deferred | `trg_queue_balance_overpayment_refund` recomputes excess after commit | `074_...sql:407+` |

Purpose branches actually implemented: `booking_advance` (720), `booking_balance` (885), `prepone_fee` (1115), `kundli` (1372), `subscription` (1413). **`samagri`, `live_service`, `other` have no branch** and raise 22000.

Late-capture decisions that already exist and that a reconciler should reuse verbatim:

- **Advance, order expired/cancelled, booking still confirmable and not overdue:** confirms the booking (and recovers `payment_timeout` cancellations) — `:722-745`.
- **Advance, otherwise:** expires/cancels, then queues a **full** refund with an explicit reason — `:726-858`.
- **Balance, booking cancelled:** order `cancelled` + **full** refund — `:901-935`.
- **Balance, booking completed:** order `cancelled` + **full** refund — `:937-970`.
- **Balance, no obligation remained at capture time:** order `cancelled` + **full** refund — `:1025-1066`.
- **Balance, partial excess:** order `paid`, obligation settled, **excess** refund queued — `:1076-1096`.
- **Balance, normal:** order `paid`, no booking mutation (preserves `chk_bookings_amount_arithmetic`) — `:1066-1080`.

A capture never silently disappears *once the RPC is entered*, and a cancelled booking is never reopened by a late capture except the deliberate `payment_timeout` recovery.

### 4. Refund and scheduling paths (the template that already works)

```
pg_cron */2  → cron_dispatch_queued_refunds()          (deployed; cron.job id 5)
             → vault: supabase_url, internal_worker_secret, supabase_publishable_key
             → net.http_post /functions/v1/execute-razorpay-refund
               headers: apikey=<publishable>, x-worker-secret=<internal_worker_secret>
               body: { mode: 'dispatch_queued', batch_size: 10 }
             → Edge Function: timing-safe secret check (execute-razorpay-refund/index.ts:59-90)
             → atomic claim RPC → gateway refund → processing|processed|failed
```

Existing cron jobs (`cron.job`, all `active = true`):

| jobid | schedule | command |
|---|---|---|
| 1 | `5 0 * * *` | `cron_astrology_subscription_housekeeping()` |
| 2 | `30 0 * * *` | `cron_astrology_delivery_dispatch()` |
| 3 | `*/10 * * * *` | `expire_stale_payment_orders(100)` |
| 5 | `*/2 * * * *` | `cron_dispatch_queued_refunds()` |

**None of these inspects Razorpay.** Job 3 is the closest neighbour and it is explicitly *not* a reconciler: since F-1 it refuses to expire a provider-linked `booking_balance` order on an active booking precisely because *"These rows stay open and are resolved by provider reconciliation instead"* (`expire_stale_payment_orders` deployed body, F-1 comment). That comment names a component that does not exist — this is the concrete origin of R-1.

---

## C. Reconciliation Gap

### C.1 The precise gap

> No component in KashiVeda ever asks Razorpay "did this stored order get paid?" on a schedule, and no component can convert a provider capture into a `payment_transactions` row except the webhook.

Everything else follows from that sentence.

### C.2 State matrix (actual statuses, not illustrative)

`payment_order_status` observed in use: `created`, `pending`, `paid`, `expired`, `cancelled`. `payment_transaction_status` in use: `captured`, `refunded`, `partially_refunded`. Live `payment_orders.purpose` values today: `booking_advance` (13), `booking_balance` (8), `kundli` (1); the enum also defines `samagri`, `subscription`, `prepone_fee`, `live_service`, `other`.

| Supabase state | Razorpay state | Possible? | Cause | Current recovery path | Reconciler needed? | Consequence if unrecovered |
|---|---|---|---|---|---|---|
| `pending` + provider_order_id | order `created`, no payment | Yes, routine | Customer abandoned checkout | `expire_stale_payment_orders` (10 min) — except provider-linked balance orders on active bookings, which F-1 deliberately keeps open | **Yes (low priority)** — to close them and stop indefinite blocking | Balance checkout blocked; customer cannot retry while the old lease/attempt marker persists |
| `pending` + provider_order_id | payment `authorized` (not captured) | Yes, if auto-capture is off or capture is delayed | Bank authorisation without capture | **None**; `verify-payment-order` blocks retry (`:734`) | **Yes** — detect and decide; do **not** treat as paid | Money held on the customer's instrument, order never settles |
| `pending` + provider_order_id | payment `captured` | **Yes** — the core defect | Webhook not delivered, delivered to a failing endpoint, or DB processing failed | **None.** `verify-payment-order` reports `payment_captured` and blocks (`:719`) | **Yes — primary target** | Booking unconfirmed / balance unsettled / no refund obligation; money held |
| `expired` + provider_order_id | payment `captured` | Yes | Capture after local expiry (customer paid late, or expiry raced the capture) | Only if a webhook arrives; the RPC then applies the overdue/late rules (advance → refund) | **Yes** | Unrecorded capture, no refund |
| `cancelled` + provider_order_id | payment `captured` | Yes | Capture after cancellation / supersede | Only via webhook; RPC queues a full refund (`:901-935`, `:649-673`) | **Yes** | Unrecorded capture, no refund |
| `paid` | no captured payment | No by convention; would be a data defect | Partial write, manual edit | RPC raises `Payment order is marked paid but no corresponding transaction exists` (`:529-534`) | Detect + alert only (never auto-"fix") | False success shown to customer |
| `pending` | no payment found | Yes, routine | Abandoned checkout | None needed | No (after backoff, expire per existing rules) | None |
| `pending` | provider API unavailable | Yes, routine | Timeout / 5xx / rate limit | None | **Yes — retry, never conclude "unpaid"** | A false "unpaid" conclusion would permit double payment |
| any | capture for a `provider_order_id` **not in `payment_orders`** | Yes | Provider order created but local persist failed (the H-2 class), or wrong-environment order | **None — webhook returns 200 `order_not_found` and drops it** (`:172-184`) | **Not solvable by a `payment_orders`-anchored worker**; needs event persistence + optional payment-list sweep | Capture permanently invisible; no refund, no booking |
| any | capture for order with purpose `samagri`/`live_service`/`other` | Possible only if such orders are ever created with gateway orders | RPC has no branch → `22000` | Webhook returns 500 → provider retries → still fails forever | **Yes — must be excluded from auto-confirm and alerted** | Money captured, nothing fulfilled, retry storm |

### C.3 Which of these are confirmed vs theoretical

**Confirmed in code (the mechanism exists):**
- webhook-only confirmation with no scheduler (Section B.1, `cron.job`);
- `verify-payment-order` detects but cannot repair (B.2);
- HTTP 200 + drop for unknown provider orders (`:172-184`) and unsupported targets (`:186-199`);
- 500 on RPC failure with no local retry (`:228-240`);
- currency never compared in the webhook (`currency` is selected at `:157` and never used);
- RPC has no branch for three enum purposes (`:1498-1501`);
- no reconciliation audit table exists (`information_schema` search for `%recon%`/`%webhook%`/`%event%` returns only `admin_audit_logs`).

**Theoretical / cannot be confirmed without provider access:**
- *How often* Razorpay webhooks actually fail in this account (no event ledger to measure it);
- whether auto-capture is enabled on the account (determines whether `authorized` is a transient or terminal state);
- whether any historical capture is genuinely unrecorded (deliberately not investigated; see 0.2).

### C.4 Current population shape (state inspection only, no repair)

Provider-linked orders by status/purpose, with an explicit "no captured transaction" count:

| status | purpose | orders | orders with no captured tx | oldest |
|---|---|---|---|---|
| `paid` | booking_advance | 7 | 0 | 2026-10-08 |
| `paid` | booking_balance | 4 | 0 | 2026-11-11 |
| `paid` | kundli | 1 | 0 | 2026-10-08 |
| `cancelled` | booking_balance | 1 | 1 | 2026-11-13 |
| `expired` | booking_advance | 4 | 4 | 2026-11-12 |

There are **zero `pending` provider-linked orders** at this instant, and zero `samagri`/`live_service`/`other` orders of any kind. The five terminal-state rows with no transaction are the shape a reconciler would examine; per instruction they are dev fixtures and are **not** treated as evidence that money was captured, nor repaired.

---

## D. Payment-Purpose Coverage

`payment_order_purpose` has eight values. Only five are routable by the confirmation RPC.

| Payment purpose | Provider order source | Confirmation mechanism | Existing verification | Reconciliation required | Special rules |
|---|---|---|---|---|---|
| `booking_advance` | `create-razorpay-order` (claim → gateway order → persist), `due_at` deadline gate for advance | webhook → `confirm_booking_payment` branch A | **None** (`verify-payment-order` is balance-only) | **Yes — highest value** | Overdue/timeout captures must refund, not confirm; `payment_timeout` recovery is the only legal un-cancel; never confirm if slot was taken |
| `booking_balance` | `create-razorpay-order` | webhook → branch B; readiness gate `verify-payment-order` (read-only) | Detection + retry blocking only, no repair, and only while `outstanding_balance > 0` and booking payable | **Yes** | Excess → partial/full refund; booking cancelled/completed → full refund; F-1 keeps provider-linked orders open forever |
| `samagri` | **No creator found in `src/` or `supabase/functions/`** | **None — RPC raises 22000** | None | **No — must be blocked and alerted** | Capturing money on this purpose is currently unfulfillable; do not auto-confirm |
| `kundli` | `create-razorpay-order` (kundli_order_id) | webhook → branch D (`kundli_orders.status → paid`) | None | **Yes — low volume, cheap** | Requires `kundli_orders.status = payment_pending`; otherwise RPC raises |
| `subscription` | `create-razorpay-order` (subscription_id, frozen `duration_days`) | webhook → branch E (activates subscription, sets starts/ends) | None | **Yes** | Per-customer advisory lock; cancelled subscription → refund path |
| `prepone_fee` | `create-razorpay-order` (booking_id) | webhook → branch C | None | **Yes** | Needs matching `booking_reschedule_requests` row in `requested`; otherwise RPC raises (permanent error) |
| `live_service` | **No creator found** | **None — 22000** | None | **No — block and alert** | Same as samagri |
| `other` | **No creator found** | **None — 22000** | None | **No — block and alert** | Same as samagri |

**Recommended scope:** the worker should handle the five routable purposes, because they all share one RPC and one provider API strategy, and each already has full late-capture/refund logic. It must **not** silently skip the three unroutable purposes: if a provider-linked order of those purposes is ever found, that is an alert condition (money can be captured but not fulfilled), not a no-op.

Do **not** apply booking-specific rules to kundli/subscription: the RPC branches already separate them. The worker's job is to establish provider truth and pass the stored order amount; the RPC decides fulfilment.

---

## E. Recommended Architecture

### E.1 Option comparison

| Criterion | A — scheduled polling only | B — webhook retry + manual recovery | C — hybrid |
|---|---|---|---|
| Reliability | High for detection, but 1–5 min latency and no real-time UX | Depends entirely on provider delivery; unbounded blind spot | Real-time for the normal case, bounded blind spot (≈ one schedule interval + backoff) |
| Idempotency | Must be built; RPC already idempotent | Already correct (`already_confirmed`, unique `provider_payment_id`) | Reuses the same guarantees; no new financial writer |
| Operational complexity | Medium (new worker + scheduler) | Low code, high human cost per incident | Medium; one worker, reusing an existing pattern |
| Provider API usage | Polls regardless of webhook success → wasteful if unbounded | Zero | Only unresolved orders, with exponential backoff → bounded |
| Expected recovery time | 1 interval (5 min) | Hours/days (manual) | Webhook: seconds. Worker: 5 min default, ≤ 5 min for freshly stuck orders |
| Failure scenarios | Provider outage → defer, never conclude unpaid | Webhook permanently lost → indefinite loss | Provider outage → defer; duplicate delivery → idempotent |
| DB load | Low with claim + index; high if scanning all orders | None | Low (bounded batch, partial index) |
| Security requirements | Worker secret + service role isolation | Admin JWT | Same as A, reusing the proven refund-worker auth |
| Suitability | Necessary but not sufficient | Insufficient | **Recommended** |

**Option B alone is not acceptable** because it leaves the confirmed gap (C.2 row 3) permanently open and depends on a human noticing. **Option A alone is not acceptable** because it discards the seconds-level confirmation the product already has and pays provider API cost on every order even when the webhook worked.

### E.2 Recommended design (Option C, minimal viable shape)

**One new Edge Function `reconcile-payment-orders`,** invoked every 5 minutes by `pg_cron → pg_net`, reusing the *exact* authenticated-invocation pattern already proven by `cron_dispatch_queued_refunds()`:

```
pg_cron */5 → reconcile_payment_orders_dispatch()  (SECURITY DEFINER, Vault secrets)
            → net.http_post /functions/v1/reconcile-payment-orders
              apikey=<publishable>, x-worker-secret=<internal_worker_secret>
              body { batch_size: 10 }
Edge Function:
  1. timing-safe x-worker-secret check          (mirror execute-razorpay-refund/index.ts:59-90)
  2. rpc claim_payment_reconciliation_batch(batch_size)
       → SELECT ... FOR UPDATE SKIP LOCKED, sets reconcile_lease_token / reconcile_lease_until
  3. per claimed order (bounded, sequential):
       a. GET /v1/orders/:id            (amount, currency, status)
       b. GET /v1/orders/:id/payments   (capture evidence, payment id, created_at)
       c. classify + decide (Section F/G)
       d. on capture with exact match → rpc confirm_booking_payment(
            p_payment_order_id, p_provider_payment_id,
            p_verified_amount = order.amount,
            p_provider_signature = null,
            p_raw_response = { created_at: <payment.created_at epoch> } )
       e. write reconciliation audit row + structured log
  4. release/expire claim; return summary JSON {claimed, checked, confirmed, refunded, deferred, failed}
```

Why an Edge Function rather than doing the HTTP calls inside Postgres:

- Razorpay credentials already live in function env (`RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET`), and `verify-payment-order` already implements the exact lookup/parse/mismatch logic (`:227-320`). Reimplementing it in PL/pgSQL (`pg_net` + JSON parsing + Basic auth) duplicates the most safety-critical parsing in the system.
- `confirm_booking_payment` is `service_role`-only by design; keeping the caller inside the function boundary preserves that.
- The refund pipeline already demonstrates that cron → pg_net → function, with Vault secrets and a worker header, is operational in this project.

What the function must **not** do: create orders, refund, mutate booking status directly, or write `payment_transactions` itself. It only calls the one existing RPC.

### E.3 Minimal required database additions (design only — not created)

1. Reconciliation scheduling/claim state, ideally a dedicated table rather than columns on `payment_orders` (keeps hot financial table narrow, keeps audit history):
   - `payment_reconciliation_attempts(id uuid pk, payment_order_id uuid fk, attempt_no int, claimed_at, finished_at, provider_order_status text, provider_payment_id text, outcome text, error_code text, error_detail text, created_at)`
   - claim columns can live here as `claim_token`, `claim_until` on a one-row-per-order queue table, or as `payment_orders.reconcile_lease_token/reconcile_lease_until/reconcile_attempts/reconcile_next_at` (fewer moving parts, slightly wider hot table).
2. Optional but strongly recommended: `payment_webhook_events(id, provider_event_id text unique, event_type, provider_order_id, provider_payment_id, received_at, processed_status, raw_payload jsonb)` to persist receipts — this is what makes C.2's `order_not_found` case visible at all, and gives an idempotency key for webhook replays.
3. Partial index for candidate selection:
   `CREATE INDEX ... ON payment_orders (COALESCE(due_at, created_at)) WHERE provider_order_id IS NOT NULL AND status IN ('created','pending','expired','cancelled')`

No existing table, trigger, function, or cron job needs alteration for the recommended design. `expire_stale_payment_orders` already defers provider-linked balance orders to "provider reconciliation"; the worker simply becomes that missing consumer.

---

## F. Order Eligibility Rules

### F.1 Candidate predicate

```sql
provider_order_id IS NOT NULL
AND purpose IN ('booking_advance','booking_balance','prepone_fee','kundli','subscription')
AND status IN ('created','pending','expired','cancelled')
AND (reconcile_next_at IS NULL OR reconcile_next_at <= now())
AND (reconcile_attempts < 8)
AND (checkout_lease_expires_at IS NULL OR checkout_lease_expires_at <= now())   -- active checkout guard
AND updated_at <= now() - interval '2 minutes'                                   -- debounce immediate retries
ORDER BY COALESCE(reconcile_next_at, updated_at) ASC
LIMIT batch_size FOR UPDATE SKIP LOCKED
```

Explicitly **excluded**: `paid` (nothing left to discover); rows with a captured transaction *and* a consistent `paid` order; rows already inside an unexpired reconciliation claim.

### F.2 Timing rules

| Rule | Value | Rationale |
|---|---|---|
| Never check a brand-new order | `now() - created_at >= 2 min` and status `pending` | The customer may still be in the Razorpay sheet; a `no_payment` verdict 3 s after creation is noise, and querying the order does not stop the payment |
| Never check during an active checkout | skip while `checkout_lease_expires_at > now()` | The lease (`verify-payment-order` `DEFAULT_LEASE_SECONDS = 180`, `:49`) already means "a checkout is in progress"; the worker must not race the client. Because the lease expires in 3 min, this can never starve an order |
| Old pending order becomes eligible | after 2 min, then 5 m → 30 m → 2 h → 6 h → 24 h → 48 h | Captures normally land within seconds; the first check catches webhook loss, later checks are cheap paranoia |
| Terminal order (`expired`/`cancelled`) | first check immediately, then 15 m → 2 h → 24 h, up to 48 h after terminal transition | The gateway order may still be payable; a late capture must be caught, and once caught the RPC handles refund vs confirm |
| Give up | after 8 attempts **with no capture ever seen** | Prevents indefinite polling; webhook remains the safety net. Record `reconcile_exhausted` for observability, not as a financial state |

`due_at` is **not** used as an eligibility gate: a capture can arrive after `due_at`, and those are exactly the late-capture cases the RPC already handles. `due_at` matters only inside the RPC (overdue evaluation), which is why the worker must pass the provider event time.

### F.3 Which orders are *not* reconciled, and why that is safe

- **`paid` orders** — no unknown state remains; a duplicate webhook is already idempotent.
- **Orders without `provider_order_id`** — nothing to ask the gateway about; these are pre-claim rows that `expire_stale_payment_orders` owns, with a 10-minute in-flight guard (H-2).
- **`samagri` / `live_service` / `other`** — must be *alerted*, not reconciled (Section D).

---

## G. Idempotency and Concurrency

### G.1 Existing guarantees (verified)

| Guarantee | Mechanism | Evidence |
|---|---|---|
| One transaction per provider payment | `UNIQUE (provider_payment_id)` | `pg_constraint` on `payment_transactions` |
| One provider order per local order | `UNIQUE (provider_order_id)` | `payment_orders_provider_order_id_key` |
| Cross-order payment-id reuse rejected | explicit check | RPC `:517-526` |
| Repeat confirmation of a paid order is a no-op | `already_confirmed` branch | RPC `:529-593` |
| Repeat capture on a closed order is a no-op | `refund_already_queued` / `already_refunded` | RPC `:595-678` |
| Serialization of confirm vs. confirm | booking row then order row `FOR UPDATE` | RPC `:440-473` |
| Serialization of confirm vs. cancel vs. balance-order creation | canonical lock order documented and enforced | RPC header `:408-437`, `expire_stale_payment_orders` locked booking-first |
| One refund per capture from the excess trigger | `IF EXISTS (refund for this payment_transaction_id) THEN RETURN` | `074_...sql:345-350` |
| One refund per capture from the RPC | searches existing refund before inserting | RPC `:598-673` |

### G.2 Worker vs. webhook racing (the critical case)

Webhook and worker both call `confirm_booking_payment` with the same `provider_payment_id` and the same amount:

1. Both enter; one takes `FOR UPDATE` on the booking row, the other blocks.
2. The winner inserts the transaction and applies the purpose branch (possibly queuing a refund).
3. The loser then reads order status `paid` (advance/balance/kundli/subscription) or `cancelled` with an existing transaction (refund path) and returns `already_confirmed` / `refund_already_queued` / `already_refunded`.
4. Because the deferred overpayment trigger (`trg_queue_balance_overpayment_refund`) re-evaluates at commit and skips when a refund already exists for that transaction, no duplicate refund is created.

**Conclusion: the existing RPC can safely serve as the authoritative reconciliation confirmation path, unchanged.** It is already the single writer, already idempotent, and already purpose-aware.

One caveat the worker must respect: the RPC's strict amount equality (`:476-480`). The worker must pass **`order.amount`** from the database, not a provider-derived number, and only *after* verifying that the provider's captured amount equals it. Passing a provider amount that differs produces a hard exception and (worse) nothing is recorded.

### G.3 Worker vs. worker

Two concurrent invocations are possible (cron overlap, manual trigger). Protection, in order of importance:

1. **Database claim with `FOR UPDATE SKIP LOCKED`** in a `claim_payment_reconciliation_batch` RPC that also stamps `reconcile_lease_token` / `reconcile_lease_until = now() + interval '90 seconds'`. Two workers can never claim the same row.
2. Even if a claim expires and two workers process the same order, the confirmation RPC's unique constraint + row locks make the financial outcome identical.
3. A single-writer advisory lock around the batch claim (`pg_try_advisory_xact_lock(hashtext('payment_reconciliation_dispatch'))`) prevents a stampede without serializing the whole run.
4. Per-order failure isolation: one order's exception must not abort the batch (catch per order, record outcome, continue).

### G.4 What the worker must NOT reuse

**The checkout lease (`checkout_lease_token` / `checkout_lease_expires_at`, `074_...sql:25-26`) must not be used as worker ownership.** It is a *customer-facing mutex* whose semantics are "a checkout sheet is open; block another customer attempt" (`verify-payment-order:770-830`, `claim_balance_checkout_lease`). Reusing it would (a) make the worker look like an active customer checkout and block the real customer, (b) let a customer's retry silently steal the worker's claim, and (c) expire in 180 s mid-provider-call. **Reconciliation needs its own lease columns/table.** The worker should *read* the checkout lease only to decide eligibility (F.2).

---

## H. Late Capture and Refund Handling

### H.1 Reuse the RPC's existing late-capture branches

Because the worker calls `confirm_booking_payment` with the stored amount, every existing branch applies automatically:

| Situation | RPC outcome | Refund? |
|---|---|---|
| Advance captured on `expired` order, booking still confirmable, capture **before** `due_at` | booking `confirmed`, order `paid` | none |
| Advance captured **after** `due_at` (overdue) | order `expired`, booking `cancelled` (reason `payment_timeout` if it was `payment_pending`), **full refund requested** | full |
| Advance captured after customer cancellation / slot lost | order `expired`, **full refund requested** | full |
| Balance captured on `cancelled` booking | order `cancelled`, **full refund requested** | full |
| Balance captured on `completed` booking | order `cancelled`, **full refund requested** | full |
| Balance captured with no outstanding obligation left | order `cancelled`, **full refund requested** | full |
| Balance captured exceeding a remaining obligation | order `paid`, obligation settled, **excess refund requested** | partial |
| Balance captured normally | order `paid`, booking untouched | none |
| Kundli captured but kundli order no longer `payment_pending` | **RAISE** → whole transaction rolls back | none (must be handled as permanent failure, see H.3) |

**A cancelled booking is never reopened** except by the explicit `payment_timeout` recovery branch, which requires `cancellation_reason = 'payment_timeout'`, `confirmed_at IS NULL`, no `booking_cancellations` row, a future start time, and an available slot (`:722-745`). Payment reconciliation can never resurrect a customer-cancelled booking.

### H.2 Duplicate refund protection

- The RPC looks up a refund for the transaction before inserting (`:598-673`) and re-queues a `failed` one rather than duplicating.
- The deferred trigger skips when any refund exists for the transaction (`074:345-350`).
- `refunds_provider_refund_id_key` is unique (NULLs allowed), so gateway-side duplicates are blocked once an id is known.

There is **no** unique constraint on "(payment_transaction_id, reason)" — dedupe is procedural, which is safe only because both writers take the order/booking locks first. The worker inherits that safety by calling the RPC, and must never insert into `refunds` directly.

### H.3 Permanent vs. transient failures (worker must classify)

| RPC error class | Example | Worker behaviour |
|---|---|---|
| `22000` unsupported purpose | `samagri`, `live_service`, `other` | **Do not retry. Alert. Exclude from auto-confirm.** |
| Business-state exception | `Booking must be in confirmed/active state…`, `Kundli order is not in payment_pending state`, `No matching prepone reschedule request` | **Do not retry blindly.** Record `permanent_failure`, alert, keep order in candidate view for manual handling |
| `40001` revalidation failure | order changed while confirming | Retry (transient) |
| `40P01` deadlock | concurrent cancel/confirm | Retry with jitter |
| Network/timeout to PostgREST | — | Retry next cycle |

Because the RPC runs in one transaction, an exception rolls back **both** the transaction insert **and** any refund queueing. A naive "retry until success" loop on a permanent error would therefore spin forever while the capture stays unrecorded. This is the single most important operational caveat of the whole design.

### H.4 Refund execution after queueing

Queued refunds are already handled: `cron_dispatch_queued_refunds` runs every 2 minutes and invokes `execute-razorpay-refund`, which claims atomically, and leaves ambiguous network outcomes in `processing` rather than guessing (`execute-razorpay-refund/index.ts:896-925`). The reconciliation worker therefore only needs to *queue* the obligation correctly; it must not attempt refunds itself.

Known pre-existing gap (out of R-1 scope, not re-investigated): a refund that ends `failed` has no automatic retry loop of its own; a re-invocation of `confirm_booking_payment` is what re-queues it. Worth noting because the reconciler is the natural place to later observe that state.

---

## I. Security

### I.1 Proposed worker trust model

| Requirement | Design |
|---|---|
| Only trusted server-side workers can reconcile | `verify_jwt = false` + mandatory `x-worker-secret`, compared with `timingSafeEqual` against `INTERNAL_WORKER_SECRET` (mirror `execute-razorpay-refund/index.ts:59-90`). Missing/incorrect secret → 401 before any DB or provider call |
| Secret storage | Vault `internal_worker_secret`, read only by the `SECURITY DEFINER` dispatcher; never in the repo, never in the client |
| Anon/publishable key | Used only as the `apikey` header for the function gateway, exactly as `cron_dispatch_queued_refunds()` already does; it grants no table access |
| Service-role exposure | Admin client constructed inside the function only; never returned. Existing tests already assert secrets are not leaked in bodies (`__tests__/payment_edge_functions.test.ts:1259`) |
| Customer cannot trigger reconciliation for another customer | No customer-callable endpoint. `verify-payment-order` stays read-only and ownership-scoped (`:461-486`) |
| Provider payment id bound to the correct order | Worker derives `provider_payment_id` from `GET /orders/:id/payments` for that exact order; RPC additionally rejects cross-order reuse (`:517-526`) and enforces `UNIQUE(provider_payment_id)` |
| Amount from authoritative records | `p_verified_amount = payment_orders.amount`; provider amount must equal it first. Never trust client or webhook-supplied amounts |
| Currency checked | **Must be added in the worker** (provider order `currency` vs `payment_orders.currency`). The webhook does not check it today (Section L, R1-5) |
| Purpose checked | Worker allow-lists the five routable purposes; everything else is alerted, not confirmed |
| Booking/user association not substitutable | The RPC resolves `booking_id`/`kundli_order_id`/`subscription_id` from the locked order row; the worker never passes them |
| Replay / duplicate processing safe | `UNIQUE(provider_payment_id)` + `already_confirmed` branch + row locks; worker claim prevents most duplicates before they reach the RPC |

### I.2 Existing RPC permissions (verified)

- `confirm_booking_payment`: `REVOKE ALL ... FROM PUBLIC, anon, authenticated`; `GRANT EXECUTE ... TO service_role, postgres` (`072:1522-1531`). Unchanged requirement: the worker must not introduce an `authenticated`-callable wrapper.
- `claim_balance_checkout_lease`: customer-callable by design (it is the checkout gate). Must not be repurposed.
- `queue_balance_overpayment_refund()`: `EXECUTE` is granted to `anon` but it is a trigger function and direct invocation fails; noted previously, not changed by this design.
- `cron_dispatch_queued_refunds()`: `SECURITY DEFINER`, reads Vault, invoked only by cron.

### I.3 Do not expose a manual customer path

If an admin manual-recovery operation is added later (recommended, Section J.4), it must follow the refund-worker model: admin/super-admin JWT + role check (`execute-razorpay-refund/index.ts:113-133`), server-side provider lookup, `admin_audit_logs` entry, and the same `confirm_booking_payment` call. It must never accept a client-supplied amount or payment id.

---

## J. Scheduling and Operations

### J.1 Placement and cadence

| Decision | Recommendation | Rationale |
|---|---|---|
| Placement | New Edge Function `reconcile-payment-orders` + thin `SECURITY DEFINER` cron dispatcher | Reuses proven cron/pg_net/Vault pattern; keeps Razorpay keys and parsing in one runtime |
| Schedule | `*/5 * * * *` | Worst-case blind window 5 min, negligible cost with backoff, and well inside the 10-min expiry sweep so late captures are found before orders churn |
| Batch size | 10 per run (body-configurable, hard cap 25) | 10 × 2 provider GETs ≈ 20 requests/5 min worst case; each with an 8 s abort (existing constant) keeps the function under its wall clock |
| Ordering | `COALESCE(reconcile_next_at, updated_at)` ascending | Oldest unresolved first |
| Overlap protection | DB claim + `SKIP LOCKED` + advisory lock on the dispatcher | Overlapping cron runs cannot double-process |
| Timeout handling | Per-order `AbortController` (8 s each, reuse `PROVIDER_TIMEOUT_MS`); remaining unclaimed rows released by lease expiry | A hung provider call cannot block the batch |
| Retry/backoff | 5 m, 30 m, 2 h, 6 h, 24 h, 48 h (cap 8 attempts) with ±20 % jitter | Detects fast, stops wasting quota |
| Rate limiting | 429/5xx → defer without incrementing "capture attempts", exponential backoff per order | Never converts a provider error into "unpaid" |
| Failure isolation | try/catch per order; batch continues; summary counts returned | One poison order cannot stall the queue |

### J.2 Calls per run — why this is efficient

A healthy system produces zero eligible rows: every order is `paid` within seconds of creation via webhook, and `paid` is excluded. Reconciliation therefore costs nothing in the normal case and only spends API calls on genuinely unresolved orders, each bounded to 8 attempts. This is the explicit requirement not to "poll every payment order indefinitely".

### J.3 Logging and monitoring (recommended, not created)

Authoritative financial records stay where they are (`payment_transactions`, `refunds`). Operational visibility belongs in structured logs **plus** one audit table, because logs are not queryable for finance:

| Signal | Where | Alert |
|---|---|---|
| Unresolved provider-linked orders (count) | audit table query | > 0 for > 15 min → warn |
| Oldest unresolved order age | audit table | > 30 min → warn; > 24 h → page |
| Capture found but not confirmed (by reason) | audit row `outcome='capture_detected'` + confirm result | any → info; `permanent_failure` → page |
| Successful recoveries | audit `outcome='confirmed'` | daily digest (proof the worker works) |
| Provider API errors / timeouts / 429 | audit `error_code` + logs | consecutive > 3 → warn |
| DB confirmation errors | audit `error_code` (SQLSTATE) | any `22000`/business-state → page |
| Captures on expired/cancelled orders | audit `outcome='refund_queued'` | daily review (money movement) |
| Duplicate events / duplicate runs | audit unique `(payment_order_id, attempt_no)`; webhook `provider_event_id` unique | anomaly → warn |
| Refunds queued by reconciliation | `refunds.reason` prefix + audit link | daily |
| Failed refunds | `refunds.status='failed'` | already needs alerting (pre-existing gap) |
| Orders repeatedly failing | `reconcile_attempts >= 8` or `permanent_failure` | page |

**Dashboard vs. alerts:** start with alerts + a single read-only SQL view (`payment_reconciliation_health`) over the audit table and `payment_orders`; an admin UI is only justified once the alert volume is understood. A secure manual recovery operation *is* justified (Section J.4).

### J.4 Recommended companion operations

1. **Persist unknown-capture webhook events** (Small): change `order_not_found` / `unsupported_order_target` from "log and 200" to "insert into `payment_webhook_events`, then 200" so a capture with no local order is at least durable and alertable. This is the only class the reconciler cannot see.
2. **Admin manual confirmation** (Medium): admin-only endpoint that performs the same provider lookup + `confirm_booking_payment` call and writes `admin_audit_logs`, for cases the worker marks permanent.
3. **Currency check in the webhook** (Small): compare `paymentEntity.currency` with `payment_orders.currency`.
4. **Optional daily sweep of Razorpay payments by date** (Phase 3): the only way to find captures whose local order row never existed. Higher cost and requires pagination; do it once, daily, with a persisted checkpoint, and never auto-confirm from it without a matching local order — route hits to manual review.

---

## K. Test Plan

### K.1 Existing coverage (verified by inspection; not re-run beyond the 480-test payment baseline recorded in the previous audit)

| Suite | Covers | Gap relevant to R-1 |
|---|---|---|
| `__tests__/verify_payment_order_reconciliation.test.ts` (35 tests) | ownership, provider timeout/network/mismatch/malformed, authorized-not-captured, captured-not-recorded, refund states, expired/historical orders, lease | Nothing tests *repair*, because the function cannot repair |
| `__tests__/payment_edge_functions.test.ts` | webhook HMAC, amount equality, idempotent statuses, gateway error handling, create-order CAS/claim behaviour | No test for `order_not_found` persistence (there is none), no currency mismatch test |
| `__tests__/booking_balance_payment_confirmation.test.ts(.tsx)` | RPC balance branches incl. excess/refund paths | No "worker calls RPC" path |
| `__tests__/balance_payment_order_immutability.test.ts` | amount immutability / supersede | — |
| `__tests__/automatic_refund_dispatch.test.ts` | cron dispatcher + worker secret | No payment-confirmation counterpart |
| `__tests__/astrology_payment_backend.test.ts`, `astrology_subscription_payment_serialization.test.ts` | kundli/subscription confirmation | — |
| `supabase/tests/balance_payment_concurrency_test.sh`, `balance_payment_order_immutability_test.sql`, `booking_advance_lock_order_test.sh`, `prepone_fee_lock_order_test.sh`, `booking_balance_payment_confirmation_test.sql` | real-Postgres concurrency/lock-order harnesses | **Not executable here** (no `psql`, no Docker/local DB); they require a disposable database and must not run against the shared dev project |

### K.2 Required new regression suite for R-1

Legend: **U** unit (pure classification), **F** Edge Function (mocked provider + mocked DB), **P** PostgreSQL integration (disposable DB), **C** concurrency, **M** mocked provider API.

| # | Case | Type | Key assertion |
|---|---|---|---|
| 1 | Captured advance, missing webhook | F+P | RPC called once with `order.amount` + payment `created_at`; booking `confirmed`; no refund |
| 2 | Captured balance, missing webhook | F+P | order `paid`; balance settled; booking status untouched |
| 3 | Webhook + worker simultaneously | C | exactly one `payment_transactions` row; one refund at most; second caller gets `already_confirmed` |
| 4 | Duplicate reconciliation runs | C | claim prevents second processing; no duplicate audit rows |
| 5 | Multiple payment attempts on one order | M+F | only the captured attempt is used; failed attempts ignored |
| 6 | Authorized, not captured | M+F | no RPC call; order left open; defer |
| 7 | Provider `failed` payment only | M+F | treated as no capture; defer, never mark paid |
| 8 | Provider timeout / 429 / 5xx | M+F | defer, no state change, attempt counter not treated as "capture attempts" |
| 9 | DB RPC failure (transient) | F | order stays eligible; retried next cycle |
| 10 | Capture on expired order, pre-`due_at` | P | advance confirms (or refunds per booking state) exactly as webhook path |
| 11 | Capture on cancelled booking | P | full refund queued once; booking **not** reopened |
| 12 | Capture when balance already settled | P | full refund queued with excess reason; no second settlement |
| 13 | Overpayment / excess capture | P | partial refund equals `captured - outstanding` |
| 14 | Existing refund obligation | P | `refund_already_queued`; no second row |
| 15 | Duplicate refund prevention | C | deferred trigger + RPC dedupe both hold under race |
| 16 | Currency mismatch | F | no RPC call; alert; order unresolved |
| 17 | Ownership/authorization | F | missing/wrong `x-worker-secret` → 401 with no DB or provider access; no customer-reachable path |
| 18 | Purpose coverage | U+F | five purposes routed; `samagri`/`live_service`/`other` never confirmed and always alerted |
| 19 | Overdue capture event time | P | passing provider `created_at` yields refund (not confirm) when capture happened after `due_at`; passing NULL would misclassify |
| 20 | Unknown provider order in webhook | F | event persisted, response still 200, alert emitted |

**Execution limits for this audit:** none of 1–20 were executed (they require mocked-provider harnesses, a disposable Postgres, or would write data). The safe local baseline already measured is the 18 payment Jest suites / 480 tests passing.

---

## L. Findings Register

| ID | Severity | Component | Finding | Evidence | Scenario | Financial impact | Status | Recommendation | Regression test |
|---|---|---|---|---|---|---|---|---|---|
| **R1-1** | **High** | Payment confirmation pipeline | No scheduled DB↔Razorpay reconciliation exists; a captured payment is recorded only if the webhook succeeds | `cron.job` (4 jobs, none provider-aware); `razorpay-webhook/index.ts:215-232` is the only `confirm_booking_payment` caller; `expire_stale_payment_orders` F-1 comment says provider-linked balance orders "are resolved by provider reconciliation" | Webhook never delivered (endpoint down, misconfig, network, secret rotation, provider retry exhaustion) | Capture held at Razorpay with no transaction, no booking confirmation, no refund obligation. Money received, obligation unrecorded | **Confirmed** | Add Option C worker (Sections E, J) reusing the RPC and the cron/pg_net/worker-secret pattern | K.2 #1, #2, #3 |
| **R1-2** | **High** | `verify-payment-order` | Detects a capture but cannot repair it, and only for `booking_balance` while an outstanding balance and a payable booking still exist | `index.ts:118-190` (read-only), `:511` (`purpose='booking_balance'`), `:541-570` (early returns before any provider call), `:719` (`payment_captured`, "still being recorded") | Customer paid advance by balance flow, webhook missing; or balance capture on a now-completed/cancelled booking | Customer is told to wait for a recorder that does not exist; retry permanently blocked; no refund | **Confirmed** | Do not extend this function into a writer (it is customer-callable). Add the server-side worker; keep this function as the UX gate | K.2 #2, #12, #17 |
| **R1-3** | **High** | `razorpay-webhook` | A `payment.captured` for a `provider_order_id` with no local row is acknowledged 200 and dropped; nothing is persisted | `:172-184` (`status: "order_not_found"`, HTTP 200), `:186-199` (unsupported target, HTTP 200) | Local persist after gateway creation failed (H-2 class), order deleted/superseded, wrong environment, manual Razorpay order | Capture is invisible to any `payment_orders`-anchored reconciler; no refund; silent | **Confirmed** | Persist to `payment_webhook_events` before acking; alert; add optional payment-list sweep + manual review | K.2 #20 |
| **R1-4** | Medium | `razorpay-webhook` | No event persistence or delivery ledger, and no local retry after provider retry exhaustion; DB failures rely solely on Razorpay re-delivery | no `%webhook%`/`%event%` table in `information_schema`; `:228-240` returns 500 on RPC error | RPC/PostgREST outage longer than provider retry window | Loss indistinguishable from "never captured"; no evidence for support or finance | **Confirmed** | Add event ledger (idempotency key = `provider_event_id`) as part of R1-3 work | K.2 #20 |
| **R1-5** | Medium | `razorpay-webhook` | Currency is never validated against the stored order | `:157` selects `currency`; the only comparison is paise amount at `:201-212` | Capture in a non-INR currency whose numeric amount matches | Wrong-currency capture recorded as a valid INR settlement | **Confirmed** | Compare `paymentEntity.currency` to `payment_orders.currency`; reject + alert. Worker must do the same | K.2 #16 |
| **R1-6** | Medium | Worker design (future) | The customer checkout lease cannot be reused as worker ownership | `checkout_lease_token`/`checkout_lease_expires_at` (`074:25-26`), `DEFAULT_LEASE_SECONDS = 180` (`verify-payment-order:49`), `:770-830` | Implementer reuses the existing lease for the worker | Worker blocks real checkouts; customer retry steals worker claim; claim expires mid-call | **Confirmed (structural)** | Separate `reconcile_lease_*` + attempt counter; read the checkout lease only for eligibility | K.2 #4, #17 |
| **R1-7** | Medium | `confirm_booking_payment` | Permanent business-state errors roll back the entire transaction, including a would-be refund, and would make a naive retry loop spin forever | RPC `:476-480` (strict amount), `:680-684` (status), `:972-973` (booking state), `:1386-1388` (kundli state), `:1498-1501` (`22000`) | Kundli order no longer `payment_pending`; balance capture on a non-active booking; unsupported purpose | Capture remains unrecorded while the worker retries indefinitely; refund never queued | **Confirmed** | Classify SQLSTATE/business errors as permanent → stop, alert, expose for manual recovery; never retry `22000` | K.2 #7, #18, #19 |
| **R1-8** | Low | `verify-payment-order` | Provider payment list is fetched once, unpaginated, and "no capture" is concluded from one page | `:250-262` single GET, no `count`/`skip`; `:283-302` iterates `items` as the full set | More attempts on one order than the provider's default page size, capture on a later page | A real capture could be reported as `no_payment`, unblocking a second payment | **Suspected** (depends on provider page size; no API calls made) | Request an explicit large `count`; if `items.length == count`, treat as incomplete → `unknown`, not `no_payment` | K.2 #5 |
| **R1-9** | Medium | Admin operations | No admin manual recovery exists for a capture that failed auto-confirmation (refunds have one, captures do not) | `execute-razorpay-refund/index.ts:113-133` admin path exists; no equivalent caller of `confirm_booking_payment` outside webhook | Worker marks `permanent_failure`; customer support has no tool | Manual SQL by an engineer, or money stranded | **Confirmed** | Admin-only endpoint + `admin_audit_logs`, same locked RPC | K.2 #17 |
| **R1-10** | Medium | Purpose coverage | Three enum purposes exist with no confirmation branch and no known creator | `confirm_booking_payment:1498-1501` (`22000`); no `samagri`/`live_service` order creation in `src/` or `supabase/functions/`; live data has none | Anyone creates a provider order for these purposes | Capture can be taken but never fulfilled; webhook 500-retry storm | **Confirmed** | Exclude from auto-confirm; alert if ever seen; consider removing or implementing the purposes before use | K.2 #18 |

---

## M. Final Recommendation

**Is the current webhook-only approach sufficient?**
No. It is a single point of failure with no backstop and no local record of delivery. It is correct *when it works* — signature verification, exact amount equality, idempotent RPC, and purpose-aware late-capture handling are all sound — but correctness of the handler cannot compensate for the event never arriving.

**Can captured payments remain unrecorded indefinitely?**
Yes, today. Three distinct mechanisms: (a) webhook never delivered → nothing retries; (b) webhook delivered for an unknown `provider_order_id` → HTTP 200 and dropped; (c) webhook delivered but the RPC raises a permanent error → 500 retries exhaust and nothing is recorded. `verify-payment-order` *observes* (a)/(c) for balance payments but explicitly cannot repair them.

**Which payment purposes need reconciliation?**
The five the RPC can fulfil: `booking_advance`, `booking_balance`, `prepone_fee`, `kundli`, `subscription`. `samagri`, `live_service`, and `other` must be excluded from auto-confirmation and alerted, because `confirm_booking_payment` raises `22000` for them.

**Can the existing confirmation RPC safely be reused?**
Yes — and it should be the *only* writer. It already enforces provider-payment uniqueness, cross-order rejection, booking→order lock ordering, exact amount equality, idempotent `already_confirmed`/`refund_already_queued`/`already_refunded` results, and all late-capture refund rules. No new financial RPC is needed.

**Does reconciliation require a separate lease?**
Yes. The checkout lease is a customer-facing mutex (180 s, blocks checkouts, claimable by the client path). The worker needs its own claim with a longer TTL, an attempt counter, and a backoff timestamp.

**What execution frequency?**
Every 5 minutes, batch 10, with per-order exponential backoff (5 m → 30 m → 2 h → 6 h → 24 h → 48 h, max 8 attempts). Zero cost when the system is healthy because `paid` orders are excluded.

**How should late captures be handled?**
Never discard them, never reopen a cancelled booking. Pass the provider payment's `created_at` as `p_raw_response.created_at` so overdue evaluation uses the real event time, then let the RPC decide: confirm if legitimately confirmable; otherwise queue a full or excess refund. `payment_timeout` recovery remains the only sanctioned un-cancel.

**How should failed provider lookups be retried?**
Defer, never conclude "unpaid". Timeout (8 s), network error, non-2xx, malformed body, amount/currency mismatch, or an incomplete page are all `unknown` → keep the order eligible and back off. Only an authenticated, complete, order-id-matched, amount-matched response may produce a `captured`/`no_payment` conclusion.

**How should duplicate webhook/reconciliation processing be prevented?**
Layers, not one mechanism: DB claim with `SKIP LOCKED` (worker-vs-worker), the RPC's booking→order row locks (worker-vs-webhook), `UNIQUE(provider_payment_id)` (final safety net), the `already_confirmed` branch (idempotent replay), the refund-exists check plus deferred overpayment trigger (duplicate refunds), and — recommended — a unique `provider_event_id` in an event ledger (duplicate webhook delivery).

**What should be implemented first?**
1. Persist unknown-capture webhook events + alert (smallest change that closes the only invisible class). 2. The reconciliation worker on the existing cron/pg_net/secret pattern, advance + balance enabled first, using `confirm_booking_payment` unchanged. 3. Currency validation in webhook and worker. 4. Admin manual recovery + audit. 5. Optional daily payment-list sweep.

---

## N. Implementation Roadmap

Nothing below was implemented. Ordered by dependency; each phase is independently shippable and reversible.

### Phase 0 — Instrumentation prerequisites (no behaviour change)
1. Add `payment_reconciliation_attempts` (audit) and, if Phase 1 lands first, `payment_webhook_events`.
2. Add `reconcile_lease_token`, `reconcile_lease_until`, `reconcile_attempts`, `reconcile_next_at`, `reconcile_last_outcome` (columns on `payment_orders`, or a dedicated queue table) + partial index on unresolved provider-linked orders.
3. Read-only health view `payment_reconciliation_health` (counts, oldest age, outcomes).
**Depends on:** nothing. **Touchpoints:** one migration; no existing object altered.

### Phase 1 — Make unknown captures durable (closes R1-3, R1-4)
4. Add `payment_webhook_events` (`provider_event_id` unique, type, order id, payment id, received_at, processing status, raw payload — payload retention subject to a stated privacy policy).
5. In `razorpay-webhook`, insert the event row before dispatch, update status after (`confirmed`, `order_not_found`, `unsupported_target`, `rpc_error`). Keep HTTP semantics: 500 only for retryable DB/provider failures; 200 for terminal drops — but now durable.
**Depends on:** 4. **Touchpoints:** `supabase/functions/razorpay-webhook/index.ts` (`:150-260`), tests `payment_edge_functions.test.ts`.

### Phase 2 — Reconciliation worker core (closes R1-1, R1-2, R1-6, R1-7)
6. `claim_payment_reconciliation_batch(p_batch_size)` — `SECURITY DEFINER`, `FOR UPDATE SKIP LOCKED`, stamps lease + attempt, returns candidates (order id, amount, currency, purpose, provider order id, attempts).
7. `release_payment_reconciliation_claim(...)` / completion RPC that writes the attempt row, sets `reconcile_next_at` from the backoff table, and classifies outcome.
8. `supabase/functions/reconcile-payment-orders/index.ts` — worker-secret auth (mirror refund worker), provider GETs with 8 s abort, classification exactly as Section F/G, `confirm_booking_payment` call with stored amount and provider `created_at`, per-order isolation, structured logs, summary JSON.
9. `reconcile_payment_orders_dispatch()` + `pg_cron */5` using Vault secrets (clone of `cron_dispatch_queued_refunds`).
**Depends on:** Phase 0. **Touchpoints:** 1–2 migrations, 1 new function, `supabase/config.toml` (`[functions.reconcile-payment-orders] verify_jwt = false`), new tests.

### Phase 3 — Hardening (closes R1-5, R1-8, R1-9, R1-10)
10. Currency comparison in webhook and worker.
11. Pagination safety in the payments list (worker, and the same fix in `verify-payment-order`).
12. Admin-only manual confirmation endpoint + `admin_audit_logs`.
13. Alerting rules (Section J.3) and a runbook: what to do for `permanent_failure`, `22000`, currency mismatch, capture-not-confirmable.
**Depends on:** Phase 2.

### Phase 4 — Optional completeness
14. Daily Razorpay payments-by-date sweep with persisted checkpoint; hits without a matching local order go to manual review only, never auto-confirm.
15. Decide the fate of `samagri`/`live_service`/`other` (implement branches or remove from the enum/flow).

### Test and rollout requirements per phase
- Unit/Edge tests for classification and auth (K.2 #6–#9, #16–#18, #20).
- PostgreSQL integration on a **disposable** database for late-capture branches (K.2 #10–#15, #19) — the existing `supabase/tests/*.sql`/`*.sh` harnesses already require exactly that; they must not be pointed at the shared dev project.
- Concurrency tests for worker-vs-webhook and worker-vs-worker (K.2 #3, #4, #15).
- Shadow mode first: run the worker for 48 h with confirmation disabled (classify + log only) to size the real unresolved population before enabling writes.

---

## Appendix — Read-only verification commands used

```
supabase projects list                                  # linked ref + project name/region
cat supabase/.temp/project-ref
supabase db query --linked "select jobid, schedule, command, active from cron.job order by jobid;"
supabase db query --linked "select unnest(enum_range(null::public.payment_order_purpose))::text;"
supabase db query --linked "select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid='public.payment_transactions'::regclass;"
supabase db query --linked "select indexname, indexdef from pg_indexes where schemaname='public' and tablename in ('payment_transactions','payment_orders','refunds');"
supabase db query --linked "select pg_get_functiondef('public.expire_stale_payment_orders(integer)'::regprocedure);"
supabase db query --linked "select pg_get_functiondef('public.cron_dispatch_queued_refunds()'::regprocedure);"
supabase db query --linked "select table_name from information_schema.tables where table_schema='public' and (table_name ilike '%webhook%' or ...);"
supabase db query --linked "select po.status, po.purpose, count(*), count(*) filter (where pt.id is null) ... where po.provider_order_id is not null group by 1,2;"
```

No `INSERT`, `UPDATE`, `DELETE`, DDL, `pg_net` call, Edge Function deploy, or Razorpay request was issued at any point.
