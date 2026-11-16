# KashiVeda — R-1 Final Implementation Readiness Review & Technical Plan

**Document Version:** 1.0 (Final Implementation-Ready Specification)  
**Date:** 2026-11-14  
**Authoritative Environment Inspected:** `main` @ `0945b79`, linked project `wfovneedmwetxnzhhobh` (`kashi-veda-dev`)  
**Status:** READ-ONLY Architectural Review & Implementation Plan. No code or database objects have been mutated.

---

## A. Executive Summary

This document establishes the final, production-grade technical specification for **R-1 Gateway Payment Reconciliation** in KashiVeda. It incorporates and unifies the findings from:
1. `KASHIVEDA_R1_GATEWAY_RECONCILIATION_ANALYSIS.md` (hybrid webhook + scheduled reconciler architecture)
2. `KASHIVEDA_R1_TIMESTAMP_AND_ORPHAN_RECOVERY_ADDENDUM.md` (authoritative capture-event timestamp semantics and receipt-based lookup)
3. **The Critical Order-Creation Correction:** Under no circumstances should `create-razorpay-order` or any background process blindly reset a local payment order to `status = 'created'` and retry `POST /v1/orders` upon an ambiguous provider response, timeout, or failed local persistence. Instead, the system must first query Razorpay using `GET /v1/orders?receipt={payment_order_id}` to establish whether a provider order already exists for that local obligation.

### Core Discoveries & Invariants
- **No Idempotency Header on Orders API:** Unlike Razorpay Payouts (`X-Payout-Idempotency`) or Transfers, Razorpay's Orders API (`POST /v1/orders`) has **no HTTP idempotency key header**. Idempotency is enforced solely via the body parameter `receipt` (max 40 chars). If a request with an existing `receipt` is repeated, Razorpay returns HTTP `400 Bad Request` with description `"An order with the same receipt value has already been created on this account."` It does **not** return the existing order. Thus, the client must explicitly query `GET /v1/orders?receipt={id}`.
- **Flawed Existing Error Handling:** `supabase/functions/create-razorpay-order/index.ts` currently handles fetch timeouts (lines 412–432), non-2xx responses (lines 437–456), JSON parse failures (lines 458–473), and invalid IDs (lines 476–493) by executing an unconditional database update: `status = 'created'` where `status = 'pending' AND provider_order_id IS NULL`. When a network timeout occurs after Razorpay has already created the order, this reset leaves an orphan order on Razorpay and allows subsequent retries to attempt creating a duplicate order (which then fails with HTTP 400). When local persistence fails (lines 499–521), it leaves `status = 'pending'` indefinitely until the sweeper expires it.
- **Authoritative Timestamp Semantics:** `confirm_booking_payment(...)` in Migration 072/074 evaluates `due_at` deadlines against the top-level `created_at` timestamp of the Razorpay webhook event envelope (`p_raw_response->>'created_at'`), which represents epoch seconds at capture event generation. The dangerous fallback to `now()` (`COALESCE(v_gateway_event_at, now())`) in `072_...sql:493` must be eliminated. Missing or malformed capture timestamps must never silently default to `now()`.
- **Purpose Routing Boundary:** `confirm_booking_payment` explicitly routes exactly 5 payment purposes: `booking_advance`, `booking_balance`, `prepone_fee`, `kundli`, and `subscription`. The enum values `samagri`, `live_service`, and `other` hit line 1497: `RAISE EXCEPTION 'Unsupported or unhandled payment order purpose... USING ERRCODE = ''22000''`. The reconciler must never pass these unrouted purposes to `confirm_booking_payment`.

---

## B. Current Order-Creation Failure Analysis

Inspection of `supabase/functions/create-razorpay-order/index.ts` reveals the exact operational sequence and where it breaks down:

```text
[Client Request]
       │
       ▼
1. Fetch payment_orders row (status = 'created', provider_order_id IS NULL)
       │
       ▼
2. CAS Claim: UPDATE status = 'pending' WHERE id = order.id AND status = 'created'
       │  (Guards against concurrent claims; ensures exact amount matching)
       ▼
3. Call Razorpay: POST https://api.razorpay.com/v1/orders
   Payload: { amount, currency, receipt: order.id, notes: { payment_order_id: order.id, purpose } }
       │
       ├─── TIMEOUT (10s abort) / Network Error (lines 412-432)
       │         └── CURRENT BUG: Reverts status = 'created'. If Razorpay actually created 
       │             the order, it is now an untracked orphan. Retrying causes HTTP 400.
       │
       ├─── HTTP 5xx / 502 / Gateway Rejection (lines 437-456)
       │         └── CURRENT BUG: Same unconditional revert to 'created'.
       │
       ├─── Response JSON Parse / ID Validation Failure (lines 458-493)
       │         └── CURRENT BUG: Reverts status = 'created' despite successful 200 creation!
       │
       ▼ (HTTP 200 with valid razorpayOrderId)
4. Local CAS Persistence (lines 499-521):
   UPDATE payment_orders 
   SET provider_order_id = razorpayOrderId 
   WHERE id = order.id AND status = 'pending' AND amount = order.amount AND provider_order_id IS NULL
       │
       └─── FAILURE (DB error or 0 rows updated) (lines 511-521)
                 └── CURRENT BUG: Returns 500 without clearing claim or storing provider_order_id.
                     Row remains status = 'pending' forever until expire_stale_payment_orders runs.
```

### Detailed Failure Mode Catalog

1. **Failure Mode 1: Provider Order Created, DB Persistence Fails (lines 499–521)**
   - *Current State:* Razorpay returned `order_xxxx`. Database CAS update fails (e.g. transient Postgres connection blip or lock contention). Function logs error and returns HTTP 500. `payment_orders` remains `status = 'pending'`, `provider_order_id = NULL`.
   - *Risk:* The client retries. In the retry, lines 371–376 return HTTP 409 `"Payment order creation is currently in progress"`. The order is stuck until the 30-minute sweeper marks it `expired`. If the customer pays via any out-of-band link or cached session, the capture webhook will report `order_not_found` and drop it.
2. **Failure Mode 2: Request Times Out In Flight (lines 400–435)**
   - *Current State:* Client aborts after 10,000 ms. Function catches `AbortError`, executes `UPDATE payment_orders SET status = 'created' WHERE id = order.id AND status = 'pending' AND provider_order_id IS NULL`, and returns HTTP 502.
   - *Risk:* If Razorpay processed the request at second 9 and created `order_yyyy` with `receipt = order.id`, KashiVeda has wiped its own in-flight lock. When the client retries, `create-razorpay-order` claims the row and executes `POST /v1/orders` again with the same `receipt`. Razorpay rejects it with HTTP 400 (`duplicate receipt`). The checkout completely breaks for this customer.
3. **Failure Mode 3: Provider Returns Ambiguous 5xx**
   - *Current State:* Razorpay edge proxy returns 502/504 or internal 500 after the core order service committed the order. Function reverts to `status = 'created'`.
   - *Risk:* Identical to Failure Mode 2: a subsequent retry encounters duplicate receipt rejection.
4. **Failure Mode 4: Local Amount Changed During In-Flight Provider Creation**
   - *Current State:* Handled correctly at line 507 (`AND amount = order.amount`), but if zero rows are updated, it exits at line 520 leaving `provider_order_id` unlinked.
   - *Risk:* Razorpay order exists for the *old* amount. It must never be attached to a modified local obligation.

---

## C. Receipt Lookup and Provider Behavior Specification

### C.1 Official Razorpay Contract
- **Endpoint:** `GET https://api.razorpay.com/v1/orders`
- **Query Parameter:** `receipt` (string, max 40 chars). Filters orders by the exact receipt string.
- **Pagination Parameters:** `count` (default 10, max 100), `skip` (default 0), `authorized` (optional).
- **Authentication:** HTTP Basic Auth (`Key_Id:Key_Secret`).
- **Response Format:**
  ```json
  {
    "entity": "collection",
    "count": 1,
    "items": [
      {
        "id": "order_EKwxwAgIt4Oi72",
        "entity": "order",
        "amount": 5015000,
        "amount_paid": 0,
        "amount_due": 5015000,
        "currency": "INR",
        "receipt": "7b99c750-f823-4e4b-97e3-0d306b3fa206",
        "status": "created",
        "attempts": 0,
        "notes": {
          "payment_order_id": "7b99c750-f823-4e4b-97e3-0d306b3fa206",
          "purpose": "booking_advance"
        },
        "created_at": 1731580000
      }
    ]
  }
  ```

### C.2 Distinguishing Rejection, Idempotency, and Lookup
| Dimension | Razorpay Orders API Behavior | Documented Contract vs Assumption |
|---|---|---|
| **Idempotency Key Header** | **None.** Headers like `Idempotency-Key` or `X-Order-Idempotency` are **not supported**. | Confirmed by official docs. |
| **Duplicate POST with same `receipt`** | Returns HTTP 400 Bad Request: `"An order with the same receipt value has already been created on this account."` | Confirmed by official docs. |
| **Automatic Replay on Duplicate POST** | **Does NOT return existing order.** Fails immediately with HTTP 400. | Confirmed. Must never rely on POST to recover an order. |
| **Lookup by Receipt (`GET /v1/orders?receipt=...`)** | Supported. Returns a collection of items matching the receipt filter. | Confirmed by official Orders API reference. |
| **Receipt Uniqueness Guarantee** | Razorpay enforces receipt uniqueness across active orders per merchant account. | Confirmed. |

---

## D. Corrected Order-Recovery State Machine & Resolution Flow

### D.1 The Mandatory Recovery Sequence
Whenever an ambiguous provider response occurs, or before retrying `POST /v1/orders`, `create-razorpay-order` and the reconciliation worker must execute the following recovery protocol:

```text
                     [Ambiguous Outcome or Retry Request]
                                      │
                                      ▼
                        Execute Receipt Lookup:
                   GET /v1/orders?receipt={payment_order.id}
                                      │
               ┌──────────────────────┴──────────────────────┐
               ▼                                             ▼
       [Network / 5xx Error]                       [Response 200 OK]
               │                                             │
               ▼                                             ▼
      Keep Local State                                Inspect Collection
    `status = 'pending'`                                     │
    Do NOT revert to 'created'                               │
    Return HTTP 504 / Retry Later                            │
                                      ┌──────────────────────┼──────────────────────┐
                                      ▼                      ▼                      ▼
                               [items.length = 0]     [items.length = 1]     [items.length > 1]
                                      │                      │                      │
                                      ▼                      ▼                      ▼
                            Conclusive Absence?         Validate Order:        QUARANTINE / ALERT
                         - If lookup is conclusive:    1. receipt === id      Flag for manual review
                           Safe to POST /v1/orders     2. notes.payment_order_id Multiple provider orders
                         - If ambiguous: Keep pending  3. amount === expected  found for single receipt
                                                       4. currency === 'INR'
                                                       5. purpose matches
                                                             │
                                              ┌──────────────┴──────────────┐
                                              ▼                             ▼
                                        [Checks Pass]                 [Checks Fail]
                                              │                             │
                                              ▼                             ▼
                                    CAS-Persist to Local DB:          Amount Mismatch or
                                    UPDATE payment_orders             Tampered Notes:
                                    SET provider_order_id = item.id   Do NOT attach.
                                    WHERE id = order.id               Quarantine local row.
                                      AND status = 'pending'
                                      AND amount = order.amount
                                      AND provider_order_id IS NULL
                                              │
                               ┌──────────────┴──────────────┐
                               ▼                             ▼
                         [CAS Success]                 [CAS 0 Rows]
                               │                             │
                               ▼                             ▼
                      Return Valid Gateway          Amount changed or status
                      Params to Customer            moved concurrently.
                                                    Fail closed safely.
```

### D.2 Comprehensive Failure & Recovery Transition Matrix

| Failure / Scenario | Intermediate State | Required Recovery Action | Final Authoritative State |
|---|---|---|---|
| **POST returns 200, DB persistence fails** | `pending`, `provider_order_id = NULL` | Immediate in-process retry of CAS update (up to 3x with jitter). If all fail, preserve `pending` and alert. Next caller or reconciler fetches by receipt and finishes CAS. | `pending`, `provider_order_id = order_xxx` |
| **POST times out (10s abort)** | `pending`, `provider_order_id = NULL` | **DO NOT reset to `created`**. Query `GET /v1/orders?receipt={id}`. If found, CAS-persist. If definitively not found (items=0), reset to `created` or create anew. | `pending` (linked) OR `created` (clean) |
| **POST returns provider 5xx** | `pending`, `provider_order_id = NULL` | **DO NOT reset to `created`**. Execute receipt lookup. If provider is unreachable, leave in `pending` with lease timestamp. Reconciler handles. | `pending` (linked) OR awaiting reconciler |
| **Receipt lookup returns exactly 1 order** | In validation | Verify `receipt === order.id`, `amount === order.amount * 100`, `currency === order.currency`. CAS-persist to DB. | `pending`, `provider_order_id = order_xxx` |
| **Receipt lookup returns 0 orders** | Absence verified | If GET returned HTTP 200 with `count: 0, items: []`, provider definitively has no order. Reset local row to `created` and proceed with `POST /v1/orders`. | `pending`, new `provider_order_id` |
| **Receipt lookup times out** | `pending`, `provider_order_id = NULL` | Return HTTP 504 / error to client: `"Gateway status check timed out. Please retry shortly."` Keep row in `pending`. | `pending` (awaiting retry or reconciler) |
| **Receipt lookup returns >1 orders** | Severe anomaly | Do not attach any order. Transition local order to quarantine/flagged state. Raise critical alert. | `disputed` / `quarantined` |
| **Receipt matches, but provider amount differs** | Integrity violation | Provider order has different amount (e.g. from an old stale quote). Do NOT link. Mark provider order unpayable, keep local order unlinked. | `error` / `manual_review` |
| **Local amount changed during request** | Obligation changed | Provider order was created for ₹5,000, but booking line items shifted to ₹4,500. CAS update matches 0 rows. Old provider order left orphan/unpayable; fresh local order created. | Old order expired; new order created for ₹4,500 |
| **Provider order discovered to be already `paid`** | Paid at gateway | Provider order was paid (e.g. via direct webhook or parallel thread). Route directly to verified capture recovery via `confirm_booking_payment`. | `paid` |
| **Provider order exists but status is `cancelled` / `expired`** | Dead provider order | Cannot be paid by customer. Mark local order `expired` and generate a fresh payment order if obligation is still active. | `expired` |

---

## E. Timestamp Semantics & Validation Rules

### E.1 Authoritative Timestamp Source
As established in `KASHIVEDA_R1_TIMESTAMP_AND_ORPHAN_RECOVERY_ADDENDUM.md`:
1. In the Razorpay webhook, the only field reflecting **capture event generation** is the top-level envelope timestamp:
   ```json
   {
     "entity": "event",
     "account_id": "acc_xxxx",
     "event": "payment.captured",
     "contains": ["payment"],
     "payload": { "payment": { "entity": { "id": "pay_xxxx", "created_at": 1731580000, ... } } },
     "created_at": 1731580006
   }
   ```
2. `payment.entity.created_at` (`1731580000`) is the **payment initiation timestamp** (when the user opened checkout/entered OTP), not the capture timestamp. Using `payment.entity.created_at` would incorrectly mark captures on-time even if capture completed 2 hours later.
3. Envelope `created_at` (`1731580006`) is epoch seconds at the moment Razorpay captured the funds and emitted the event. This is the **authoritative evidence of capture time**.

### E.2 Correcting the Unsafe Fallback Bug in Database Functions
In Migration 072 (`072_...sql:482-495`), the parser contains:
```sql
IF p_raw_response IS NOT NULL AND (p_raw_response->>'created_at') IS NOT NULL THEN
    BEGIN
        v_gateway_event_at := to_timestamp((p_raw_response->>'created_at')::double precision);
    EXCEPTION WHEN OTHERS THEN
        v_gateway_event_at := NULL;
    END;
ELSE
    v_gateway_event_at := NULL;
END IF;

-- LINE 493 DEFECT:
v_effective_paid_at := COALESCE(v_gateway_event_at, now());
```

**The Vulnerability:** If `p_raw_response` is missing, malformed, or lacks `created_at`, `v_gateway_event_at` becomes `NULL`, and `COALESCE` silently substitutes server `now()`.
- If the booking advance deadline was 30 minutes ago, substituting `now()` **artificially manufactures an overdue condition**, auto-cancelling the booking and refunding a payment that may have been captured on time!
- Conversely, if an order is evaluated before `due_at`, `now()` makes it appear on-time even if captured much later.

**The Production Correction:**
```sql
-- STRICT TIMESTAMP EVALUATION CONTRACT:
IF v_order.purpose IN ('booking_advance', 'prepone_fee') THEN
    IF v_gateway_event_at IS NULL THEN
        -- Missing capture timestamp on deadline-sensitive obligations cannot be guessed.
        -- Must fail safe: park in payment_webhook_events as 'capture_time_unknown' for review.
        RAISE EXCEPTION 'Authoritative capture timestamp is required for deadline-sensitive payment order %.',
            p_payment_order_id USING ERRCODE = '22007';
    END IF;
    v_is_overdue := (v_gateway_event_at > v_order.due_at);
ELSE
    -- For booking_balance, kundli, and subscription, deadlines do not trigger cancellation/refund.
    v_is_overdue := false;
END IF;
```

---

## F. Durable Webhook Inbox Specification

### F.1 Architectural Lifecycle
A webhook must never be acknowledged with HTTP 200 and discarded if its target order cannot be found locally. The durable inbox ensures zero event loss:

```text
Razorpay POST /functions/v1/razorpay-webhook
       │
       ▼
1. Raw Body HMAC-SHA256 Signature Verification
   (Rejects invalid signatures with 400 immediately; nothing unauthenticated is ever stored)
       │
       ▼
2. Extract provider event ID (`x-razorpay-event-id` header or payload.id)
       │
       ▼
3. Atomic Insert into `public.payment_webhook_events`
   - provider_event_id (UNIQUE)
   - event_type ('payment.captured', etc.)
   - provider_order_id
   - provider_payment_id
   - raw_payload (JSONB)
   - status: 'received'
       │
       ├─── ON CONFLICT (provider_event_id) DO NOTHING (idempotent duplicate delivery)
       │
       ▼
4. Attempt Real-Time Confirmation:
   Look up payment_orders WHERE provider_order_id = :razorpayOrderId
       │
       ├─── FOUND:
       │      Call confirm_booking_payment(...)
       │      On Success: UPDATE webhook status = 'processed', error = NULL
       │      Return HTTP 200 { received: true, status: "confirmed" }
       │
       └─── NOT FOUND (Unmatched Order):
              Attempt Immediate In-Line Receipt Resolution:
              GET /v1/orders/:razorpayOrderId -> extract receipt -> look up payment_orders
              │
              ├─── RESOLVED & PERSISTED:
              │      Call confirm_booking_payment(...)
              │      UPDATE webhook status = 'processed'
              │      Return HTTP 200
              │
              └─── UNABLE TO RESOLVE (Transient failure / truly unknown order):
                     UPDATE webhook status = 'unmatched', next_retry_at = now() + interval '1 minute'
                     Return HTTP 200 (Event safely preserved in inbox; reconciler worker will process)
```

### F.2 Schema Specification: `public.payment_webhook_events`
```sql
CREATE TYPE public.webhook_event_status AS ENUM (
    'received',
    'processing',
    'processed',
    'unmatched',
    'failed_retryable',
    'failed_permanent',
    'dead_letter'
);

CREATE TABLE public.payment_webhook_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_event_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    provider_order_id TEXT,
    provider_payment_id TEXT,
    captured_amount_paise BIGINT,
    currency TEXT DEFAULT 'INR',
    raw_payload JSONB NOT NULL,
    status public.webhook_event_status NOT NULL DEFAULT 'received',
    retry_count INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 10,
    next_retry_at TIMESTAMPTZ,
    error_message TEXT,
    error_code TEXT,
    resolved_payment_order_id UUID REFERENCES public.payment_orders(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    
    CONSTRAINT uq_payment_webhook_events_provider_event_id UNIQUE (provider_event_id)
);

CREATE INDEX idx_payment_webhook_events_unprocessed 
ON public.payment_webhook_events (status, next_retry_at) 
WHERE status IN ('received', 'unmatched', 'failed_retryable');

CREATE INDEX idx_payment_webhook_events_provider_order 
ON public.payment_webhook_events (provider_order_id);
```

### F.3 Retention & Dead-Letter Policy
- Events in `processed` status retained for **90 days** for financial audit, then pruned via cron partition/cleaner.
- Maximum retry count: **10 attempts** over 48 hours with exponential backoff:
  - Intervals: 1m, 2m, 5m, 15m, 30m, 1h, 2h, 4h, 8h, 24h.
- Events reaching `retry_count >= 10` transition to `dead_letter`, triggering an alert for admin dashboard review.

---

## G. Scheduled Reconciliation Worker Architecture

### G.1 Hybrid Scheduler Pipeline
```
pg_cron (every 5 min)
    │
    ▼
SELECT cron.schedule('payment-reconciliation-worker', '*/5 * * * *', 
  $$ SELECT net.http_post(
       url := 'https://<project-ref>.supabase.co/functions/v1/reconcile-payment-orders',
       headers := jsonb_build_object(
         'Content-Type', 'application/json',
         'X-Worker-Secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'reconciliation_worker_secret')
       ),
       body := '{"batch_size": 10}'::jsonb
     ) $$);
```

### G.2 Candidate Selection & Concurrency Isolation
The reconciliation worker operates on two distinct queues:
1. **Queue A: Unprocessed / Unmatched Webhook Events**
   `SELECT * FROM public.payment_webhook_events WHERE status IN ('received', 'unmatched', 'failed_retryable') AND (next_retry_at IS NULL OR next_retry_at <= now()) ORDER BY created_at ASC LIMIT 10 FOR UPDATE SKIP LOCKED;`
2. **Queue B: Stale Unresolved `payment_orders`**
   Payment orders that have been in `pending` for >5 minutes, where `provider_order_id IS NOT NULL`, but no transaction has confirmed it.
   ```sql
   SELECT * FROM public.payment_orders
   WHERE status = 'pending'
     AND provider_order_id IS NOT NULL
     AND updated_at < (now() - interval '5 minutes')
     AND (checkout_lease_expires_at IS NULL OR checkout_lease_expires_at < now())
     AND (reconciliation_lease_expires_at IS NULL OR reconciliation_lease_expires_at < now())
   ORDER BY updated_at ASC
   LIMIT 10
   FOR UPDATE SKIP LOCKED;
   ```

### G.3 Dedicated Reconciliation Lease
The customer checkout lease (`checkout_lease_expires_at`, added in Migration 074) prevents customers from colliding during checkout. The reconciliation worker **must not hijack the customer lease**. Instead, a dedicated column is required:
```sql
ALTER TABLE public.payment_orders 
ADD COLUMN IF NOT EXISTS reconciliation_lease_expires_at TIMESTAMPTZ;
```
When claimed by the worker, `reconciliation_lease_expires_at` is set to `now() + interval '2 minutes'`. If the worker crashes, the lease expires cleanly.

---

## H. Payment Purpose Routing Matrix

Authoritative inspection of `supabase/migrations/072_fix_balance_payment_order_amount_immutability.sql` lines 716–1504 confirms exact handling per purpose:

| Payment Purpose | Handled by `confirm_booking_payment`? | Target Entity & Lock Sequence | Deadline / Overdue Logic | Excess Handling / Refunds |
|---|---|---|---|---|
| **`booking_advance`** | **Yes** (lines 720–884) | Locks `bookings` row, then verifies `pandit_profiles` availability. | Evaluates `v_gateway_event_at > due_at`. If overdue, marks booking `cancelled` ('payment_timeout') and queues refund. | Confirms booking to `confirmed`. |
| **`booking_balance`** | **Yes** (lines 885–1114) | Locks `bookings` row, then recalculates `calculate_booking_balance()`. | No deadline cancellation. Overpayment detected: records full transaction, queues refund for `captured - outstanding`. | Preserves static allocation; updates balance. |
| **`prepone_fee`** | **Yes** (lines 1115–1371) | Locks `bookings`, then `booking_reschedule_requests`. | Evaluates `v_gateway_event_at > due_at` or reschedule start passed. If late, queues fee refund. | Approves reschedule, shifts slots. |
| **`kundli`** | **Yes** (lines 1372–1412) | Locks `kundli_orders` row. | No deadline cancellation. | Marks order `paid`, assigns generation queue. |
| **`subscription`** | **Yes** (lines 1413–1496) | Locks `astrology_subscriptions`, takes customer advisory lock. | If cancelled before capture, queues full refund. | Activates subscription, computes `ends_at`. |
| **`samagri`** | **NO** (hits line 1498) | None. Samagri is currently included directly in booking line items at creation; standalone orders have no RPC branch. | N/A | **DO NOT ROUTE.** Alert admin. |
| **`live_service`** | **NO** (hits line 1498) | None. Phase 2 stub. | N/A | **DO NOT ROUTE.** Alert admin. |
| **`other`** | **NO** (hits line 1498) | None. Miscellaneous fallback. | N/A | **DO NOT ROUTE.** Alert admin. |

**Reconciler Guard Rule:** If an event or order has purpose `samagri`, `live_service`, or `other`, the reconciler must **never call `confirm_booking_payment`**. It must flag the event as `unsupported_purpose` and park it in the dead-letter queue for manual administrator action.

---

## I. Concurrency, Idempotency & Security Guarantees

### I.1 Simultaneous Webhook & Reconciler Execution
- If `razorpay-webhook` and `reconcile-payment-orders` process the exact same payment capture concurrently:
  1. Both call `confirm_booking_payment(...)`.
  2. The first request takes `SELECT ... FOR UPDATE` on `payment_orders` (and `bookings`).
  3. The first request successfully inserts into `payment_transactions` and updates `payment_orders.status = 'paid'`.
  4. The second request unblocks. In Step 3 (Migration 072, line 535):
     ```sql
     IF v_order.status = 'paid'::public.payment_order_status THEN
         RETURN jsonb_build_object('status', 'already_confirmed', ...);
     END IF;
     ```
  5. The second caller receives `already_confirmed` and exits cleanly with HTTP 200. Zero duplicate transactions or payouts can occur.

### I.2 Unique Provider Payment Constraint
The database enforces:
```sql
CONSTRAINT uq_payment_transactions_provider_payment_id UNIQUE (provider_payment_id)
```
Even in an unforeseen race where status checks were bypassed, the second `INSERT INTO payment_transactions` violates this unique constraint and rolls back atomically.

### I.3 Customer Checkout vs. Reconciler
- When a customer is actively on the Razorpay checkout sheet, `claim_balance_checkout_lease` holds `checkout_lease_expires_at = now() + interval '180s'`.
- The reconciliation worker query explicitly filters:
  ```sql
  AND (checkout_lease_expires_at IS NULL OR checkout_lease_expires_at < now())
  ```
- The worker will never touch or expire an order actively being paid by a customer.

---

## J. Corrected, Dependency-Aware Implementation Plan

### Phase 0: Safe Order-Creation Recovery (`create-razorpay-order`)
*Goal:* Fix the order creation Edge Function so ambiguous responses or timeouts never leave unlinked orphan orders or cause duplicate receipt errors on retry.
- **Files to Modify:** `supabase/functions/create-razorpay-order/index.ts`
- **Dependencies:** None.
- **Changes:**
  1. Remove unconditional `status = 'created'` reverts from lines 422–427, 445–450, 462–467, and 482–487.
  2. Implement helper `lookupRazorpayOrderByReceipt(receipt: string)`.
  3. In timeout, 5xx, or retry scenarios: query `GET /v1/orders?receipt={order.id}` before taking any other action.
  4. If a matching order exists with matching amount and currency, execute CAS persistence and return the existing gateway order.
  5. If receipt lookup returns 0 orders with definitive HTTP 200, only then safely revert `status = 'created'`.

### Phase 1: Timestamp Validation & Parser Hardening
*Goal:* Eliminate unsafe `COALESCE(v_gateway_event_at, now())` in `confirm_booking_payment`.
- **Database Migration:** `075_harden_payment_capture_timestamp_validation.sql`
- **Dependencies:** None (replaces function in-place).
- **Changes:**
  1. In `confirm_booking_payment`, require valid epoch timestamp for `booking_advance` and `prepone_fee`.
  2. Raise SQLSTATE `22007` (invalid datetime format) if timestamp is missing on deadline-sensitive purposes.

### Phase 2: Durable Webhook Inbox & Receipt Resolver
*Goal:* Ensure every authenticated webhook is recorded before processing; enable unmatched order resolution.
- **Database Migration:** `076_create_payment_webhook_events.sql`
- **Edge Function Modifications:** `supabase/functions/razorpay-webhook/index.ts`
- **Changes:**
  1. Add table `public.payment_webhook_events`.
  2. In `razorpay-webhook`, verify signature → insert event into `payment_webhook_events` with status `received`.
  3. If order not found locally, query `GET /v1/orders/{razorpayOrderId}` to retrieve `receipt` (`payment_orders.id`), link locally, and confirm.
  4. Only acknowledge after inbox persistence commits.

### Phase 3: Scheduled Reconciliation Worker
*Goal:* Self-healing background recovery for unmatched captures and abandoned provider-linked orders.
- **Database Migration:** `077_payment_reconciliation_lease_and_cron.sql`
- **Edge Function to Create:** `supabase/functions/reconcile-payment-orders/index.ts`
- **Changes:**
  1. Add `reconciliation_lease_expires_at` to `payment_orders`.
  2. Add `pg_cron` schedule calling `reconcile-payment-orders` every 5 minutes via `pg_net`.
  3. Implement worker logic: process `payment_webhook_events` retries, query Razorpay for unresolved `pending` orders, call `confirm_booking_payment`.

### Phase 4: Monitoring, Admin Operations & Dead-Letter Alerts
*Goal:* Full visibility into unrouted purposes, dead-letter webhooks, and manual recovery tools.
- **Admin RPCs:** `public.admin_reprocess_dead_letter_webhook(uuid)`, `public.admin_quarantine_payment_order(uuid)`.
- **Alerting:** Edge Function logging structured metrics to Supabase / Datadog / Logflare on `dead_letter` transitions.

---

## K. Comprehensive Regression Test Plan

| Test Scope | Scenario | Expected Behavior |
|---|---|---|
| **Order Creation** | Razorpay POST times out, but order was created on Razorpay | Next client retry calls `GET /v1/orders?receipt=...`, finds `order_xxx`, persists to DB, and returns `order_xxx` without duplicate creation error. |
| **Order Creation** | Razorpay POST fails with 400 (duplicate receipt) | Receipt lookup automatically discovers the existing order, verifies amount/currency, and repairs local `provider_order_id`. |
| **Order Creation** | Local obligation amount changed while request was in-flight | Receipt lookup finds old order with different amount; CAS update matches 0 rows; old order is quarantined; caller prompted to refresh. |
| **Timestamp** | Capture occurred at 10:00 (due_at 10:30), webhook arrives at 11:30 | Envelope `created_at` reflects 10:00; booking confirmed; no timeout refund queued. |
| **Timestamp** | Capture occurred at 10:35 (due_at 10:30), webhook arrives at 10:40 | Envelope `created_at` reflects 10:35; booking cancelled ('payment_timeout'); refund queued automatically. |
| **Timestamp** | Webhook payload missing `created_at` for `booking_advance` | Function raises error `22007`; event parked in inbox as `failed_retryable`; never assumes `now()`. |
| **Durable Inbox** | Webhook arrives for unknown `provider_order_id` | Event stored in `payment_webhook_events` with status `unmatched`; receipt resolver queries Razorpay, resolves local ID, and confirms. |
| **Durable Inbox** | Duplicate webhook delivered 5 times | `provider_event_id` unique constraint prevents duplicate rows; idempotency return `already_confirmed`. |
| **Worker Concurrency** | Webhook and Reconciler process capture simultaneously | Row-level locks in `confirm_booking_payment` serialize execution; first confirms, second returns `already_confirmed`. |
| **Purpose Guard** | Webhook arrives with purpose `samagri` | Reconciler flags event as `unsupported_purpose`, moves to dead-letter queue; does not call `confirm_booking_payment`. |

---

## L. Risk and Rollback Considerations

1. **Risk: Provider Rate Limits on Receipt Lookup**
   - *Mitigation:* Razorpay standard rate limits are 100 req/sec. Receipt lookup is executed **only on exceptions, timeouts, or retries**, not on the happy path. The 5-minute reconciler batch is strictly bounded to 10 orders.
2. **Risk: Edge Function Execution Timeouts**
   - *Mitigation:* The reconciler processes orders sequentially with an overall function timeout guard (e.g. 50s abort for 60s max execution). Each order operates in its own independent sub-transaction.
3. **Rollback Strategy:**
   - All migrations are forward-only and additive (new tables, new columns, new non-breaking RPCs).
   - If `reconcile-payment-orders` experiences defects, simply unschedule the cron job via `SELECT cron.unschedule('payment-reconciliation-worker')`.
   - The primary webhook path remains fully operational even if the reconciler is disabled.

---

## M. Final Go / No-Go Recommendation

### Recommendation: **CONDITIONAL GO**

Proceed with implementation strictly adhering to the phased plan:
- **Phase 0 must be implemented first.** The receipt lookup in `create-razorpay-order` resolves the immediate customer-facing vulnerability of stuck `pending` checkouts and duplicate receipt crashes.
- **Phase 1 & 2 can be developed in parallel** to secure timestamp integrity and eliminate webhook event dropping.
- **Phase 3 & 4 provide the final automated safety net.**

**Strict Guardrail Reminder:** The current audit remains **read-only**. No files have been touched, no migrations applied, and no database records altered. Ready for authorization to begin Phase 0.

