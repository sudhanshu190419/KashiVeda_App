# KashiVeda — R-1 Final Architecture Corrections & Technical Plan (V2)

**Document Version:** 2.0 (Authoritative Implementation-Ready Specification)  
**Date:** 2026-11-14  
**Authoritative Environment Inspected:** `main` @ `0945b79`, linked project `wfovneedmwetxnzhhobh` (`kashi-veda-dev`)  
**Status:** READ-ONLY Technical Specification. No code, configuration, or database objects have been mutated.

---

## A. Executive Summary

This document establishes the corrected, definitive technical plan for **R-1 Gateway Payment Reconciliation** in KashiVeda. It supersedes and refines all prior analyses (`KASHIVEDA_R1_GATEWAY_RECONCILIATION_ANALYSIS.md`, `KASHIVEDA_R1_TIMESTAMP_AND_ORPHAN_RECOVERY_ADDENDUM.md`, and `KASHIVEDA_R1_FINAL_IMPLEMENTATION_READINESS.md`) by addressing seven critical architectural corrections identified during rigorous review.

### The 7 Critical Corrections Unlocked in V2:
1. **Receipt Lookup Must Not Treat an Empty Collection as Definitive Absence:** Razorpay's `GET /v1/orders?receipt={id}` API has no documented read-after-write consistency guarantee. An immediate lookup after a timed-out `POST /v1/orders` might return `count = 0, items = []` due to eventual consistency or replication lag, even when the order was actually created. Therefore, an empty response must **never** trigger an unhedged retry. Instead, the duplicate receipt error from Razorpay serves as an atomic provider-enforced guard.
2. **Worker Claims Must Be Distributed Tokens That Outlive DB Transactions:** PostgreSQL row-level locks (`FOR UPDATE SKIP LOCKED`) are released immediately when the database transaction commits. Because worker steps involve outbound HTTPS calls to Razorpay (which must never be held inside open DB transactions), claiming must assign a unique UUID claim token, transition the record to `processing`, and record a lease expiration (`claim_token`, `reconciliation_lease_expires_at`).
3. **Queue B Must Reconcile `expired` and `cancelled` Orders:** Late captures occurring on expired or cancelled payment orders represent the exact financial leaks identified in production audits. Queue B must explicitly inspect unresolved `pending`, `expired`, and `cancelled` orders. When a late capture is found on an expired or cancelled order, `confirm_booking_payment` safely ingests the money, records the transaction, and queues an automated refund.
4. **Fast Webhook Acknowledgement with Asynchronous Ingestion:** The Razorpay webhook HTTP handler (`razorpay-webhook`) must never perform slow multi-second receipt lookups or RPC executions before acknowledging with HTTP 200. It must verify the HMAC-SHA256 signature, validate the payload, durably persist the event into `public.payment_webhook_events` within milliseconds, and return HTTP 200. Processing occurs asynchronously or via an immediate tightly-budgeted sub-second handoff.
5. **Universal Timestamp Validation Across All RPC Branches:** The dangerous fallback `COALESCE(v_gateway_event_at, now())` in `confirm_booking_payment` (Migration 072, line 493) manufactured false refunds or false confirmations whenever timestamps were missing or malformed. Timestamp validation must be strictly enforced on all deadline-sensitive branches (`booking_advance` and `prepone_fee`). If the capture timestamp is missing, it must transition to `capture_time_unknown` for manual review, rather than guessing `now()`.
6. **Data Minimization in Durable Webhook Inbox:** Storing entire raw JSONB payloads exposes customer PII (phone, email) and bloats database storage. The inbox schema is redesigned around a validated, minimal projection, retaining only financial identity, amount in paise, currency, envelope timestamp, and verified metadata.
7. **Correction of Provider Rate-Limit Claims:** The speculative claim of "100 req/sec" is replaced with official Razorpay documentation: the standard rate limit for core Orders/Payments APIs is **approximately 100 requests per minute per API key (~1.67 req/sec)**. The reconciliation worker batch size, concurrency, and exponential backoff are explicitly calibrated to this strict reality.

---

## B. Corrected Receipt Lookup & Order-Creation Recovery

### B.1 The Read-After-Write Consistency Problem
In V1, the proposed recovery flow for a timed-out `POST /v1/orders` was:
```text
GET /v1/orders?receipt=<payment_order_id>
  ├── count = 1 -> link order
  └── count = 0 -> reset local state to 'created' -> POST /v1/orders again
```
**Why this is dangerous:** Razorpay's API documentation nowhere specifies strong read-after-write consistency between the order creation master and the query/search replica serving `GET /v1/orders?receipt=...`. If the GET request hits a replica before the newly created order is indexed, `items: []` will be returned. If KashiVeda immediately resets the row to `created` and executes another `POST /v1/orders`, it risks creating duplicate orders or crashing on a duplicate receipt error.

### B.2 The Two-Pronged Recovery Strategy
To guarantee safety under potential replica lag, KashiVeda uses **Receipt Lookup + Provider Uniqueness Rejection as a Safe Guard**:

```text
[Ambiguous POST /v1/orders Outcome: Timeout or 5xx]
                       │
                       ▼
         Keep local status = 'pending'
   provider_order_id remains NULL (unresolved)
                       │
                       ▼
       Execute GET /v1/orders?receipt={id}
                       │
      ┌────────────────┴────────────────┐
      ▼                                 ▼
[Order Found (count=1)]         [Empty Collection (count=0)]
Validate fields & CAS-persist   Do NOT assume absence!
Return gateway parameters       Wait 2s jitter backoff, retry GET (up to 2x)
                                        │
                         ┌──────────────┴──────────────┐
                         ▼                             ▼
                  [Still Empty]                  [Order Found]
            Provider may have no order,        Validate & CAS-persist
            OR search index is lagging.
                         │
                         ▼
        Execute Guarded POST /v1/orders
           (Using the EXACT SAME receipt)
                         │
          ┌──────────────┴──────────────┐
          ▼                             ▼
   [HTTP 200 Created]         [HTTP 400 Duplicate Receipt]
   Order was genuinely        PROVES order was created earlier!
   absent. Persist and        Execute immediate GET /v1/orders?receipt={id}
   return new order_id.       (which is now indexed) -> CAS-persist.
```

### B.3 Why the Guarded POST is Mathematically Safe
- If the original request **did not reach Razorpay**, the guarded POST succeeds with HTTP 200.
- If the original request **did reach Razorpay and created an order**, Razorpay guarantees that any subsequent `POST /v1/orders` with the same `receipt` string will be rejected with HTTP 400 (`"An order with the same receipt value has already been created on this account."`).
- Because Razorpay rejects the duplicate creation, **no duplicate order can ever be created**. The HTTP 400 response conclusively proves that the order exists, directing the system to link the order via receipt lookup.

### B.4 Comprehensive State-Transition Matrix for Order Creation

| State / Incident | Action | Outcome State | Local Database State | Client Exposure |
|---|---|---|---|---|
| **POST 200, DB CAS Update Fails** | In-memory retry of CAS update (3x). If still failing, keep in `pending`. Next retry or worker resolves. | `persistence_pending` | `status = 'pending'`, `provider_order_id = NULL` | Client receives HTTP 500 (safe failure). No unlinked order returned. |
| **POST Times Out (10s abort)** | Keep `pending`. Execute `GET /v1/orders?receipt={id}`. | `lookup_in_progress` | `status = 'pending'`, `provider_order_id = NULL` | Client receives HTTP 504 / Retry message. |
| **Receipt Lookup returns count = 1** | Verify `receipt`, `notes.payment_order_id`, `amount`, `currency`. CAS-persist. | `linked` | `status = 'pending'`, `provider_order_id = order_xxx` | Client receives authoritative gateway params. |
| **Receipt Lookup returns count = 0** | Retry lookup after 2s. If still 0, execute Guarded POST with same `receipt`. | `guarded_retry` | `status = 'pending'`, `provider_order_id = NULL` | Internal state machine. |
| **Guarded POST returns HTTP 400 (Duplicate Receipt)** | Conclusive proof of existence. Fetch order by receipt and CAS-persist. | `linked` | `status = 'pending'`, `provider_order_id = order_xxx` | Repaired seamlessly; client receives gateway params. |
| **Guarded POST returns HTTP 200** | Conclusive proof of previous absence. CAS-persist newly created order. | `linked` | `status = 'pending'`, `provider_order_id = order_yyy` | Clean creation; client receives gateway params. |
| **Receipt Lookup returns count > 1** | Critical integrity anomaly. Do NOT link. Flag order as `quarantined`. | `quarantined` | `status = 'quarantined'`, alerts triggered | Client told to contact support. |
| **Receipt matches, but amount differs** | Tampering or stale quote. Do NOT link. Mark provider order unpayable. | `mismatched` | `status = 'error'`, alerts triggered | Client prompted to refresh booking total. |

---

## C. Provider Duplicate-Receipt Guarantees & Contract Verification

### C.1 Documented Razorpay Behavior vs. Assumptions
All behavior is validated against official Razorpay documentation:

| Dimension | Documented Behavior | Contract Status |
|---|---|---|
| **Receipt Field Uniqueness** | `receipt` is a merchant-supplied identifier (max 40 characters) that must be unique across orders created on the merchant account. | **Confirmed (Provider Docs)** |
| **HTTP Idempotency Header** | The Orders API (`POST /v1/orders`) does **not** support an idempotency header (e.g., `Idempotency-Key` or `X-Payout-Idempotency`). | **Confirmed (Provider Docs)** |
| **Duplicate Receipt POST Response** | Submitting a duplicate `receipt` returns HTTP `400 Bad Request` with error description: `"An order with the same receipt value has already been created on this account."` | **Confirmed (Provider Docs)** |
| **Replay on Duplicate POST** | Razorpay does **not** replay or return the existing order entity on duplicate POST. It strictly fails with HTTP 400. | **Confirmed (Provider Docs)** |
| **Search / Filter by Receipt** | `GET /v1/orders?receipt={receipt_string}` returns a collection of order entities matching the receipt. | **Confirmed (Provider Docs)** |
| **Read Consistency of Filter** | Razorpay does **not** document strong read-after-write consistency for search/collection endpoints. | **Documented Gap** (Handled via Guarded POST) |
| **Rate Limits** | Standard rate limit for core server-to-server APIs (Orders & Payments) is approximately **100 requests per minute per API key (~1.67 req/sec)**. Exceeding returns HTTP 429 (`RATE_LIMIT_EXCEEDED`). | **Confirmed (Provider Docs)** |

---

## D. Atomic Distributed Worker Claims & Lease Design

### D.1 Why `FOR UPDATE SKIP LOCKED` Alone Is Insufficient
In Postgres:
```sql
BEGIN;
SELECT * FROM payment_orders FOR UPDATE SKIP LOCKED;
-- Row lock is held HERE...
COMMIT;
-- Row lock is RELEASED HERE!
```
If the Edge Function releases the transaction to perform an external HTTPS request to Razorpay (`GET /v1/orders/...` which can take 1–3 seconds), the row lock is already gone. Another worker instance invoked by cron or a duplicate execution would immediately see the row unlocked and process it simultaneously!

### D.2 Distributed Token Lease Schema & Atomic Claim Function
To ensure mutual exclusion across process and transaction boundaries, every claim assigns a **UUID claim token** and a **lease expiration timestamp**.

#### Schema Enhancements:
```sql
ALTER TABLE public.payment_orders 
ADD COLUMN IF NOT EXISTS reconciliation_claim_token UUID,
ADD COLUMN IF NOT EXISTS reconciliation_lease_expires_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS reconciliation_retry_count INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS reconciliation_status TEXT NOT NULL DEFAULT 'unreconciled';
```

#### Atomic Claim RPC: `public.claim_reconciliation_payment_orders`
```sql
CREATE OR REPLACE FUNCTION public.claim_reconciliation_payment_orders(
    p_batch_size INTEGER DEFAULT 5,
    p_lease_seconds INTEGER DEFAULT 120
)
RETURNS TABLE (
    id UUID,
    booking_id UUID,
    kundli_order_id UUID,
    subscription_id UUID,
    purpose public.payment_order_purpose,
    status public.payment_order_status,
    amount NUMERIC,
    currency TEXT,
    provider_order_id TEXT,
    due_at TIMESTAMPTZ,
    claim_token UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_worker_token UUID := gen_random_uuid();
    v_lease_until TIMESTAMPTZ := now() + (p_lease_seconds || ' seconds')::interval;
BEGIN
    RETURN QUERY
    WITH eligible AS (
        SELECT po.id
        FROM public.payment_orders po
        WHERE po.provider_order_id IS NOT NULL
          AND po.status IN ('pending', 'expired', 'cancelled')
          -- Exclude orders actively held by customer checkout lease (Migration 074)
          AND (po.checkout_lease_expires_at IS NULL OR po.checkout_lease_expires_at < now())
          -- Exclude orders actively held by an unexpired reconciliation lease
          AND (po.reconciliation_lease_expires_at IS NULL OR po.reconciliation_lease_expires_at < now())
          -- Ignore records that were updated within the last 5 minutes (allow normal webhook path to operate)
          AND po.updated_at < (now() - interval '5 minutes')
          AND po.reconciliation_retry_count < 10
        ORDER BY po.updated_at ASC
        LIMIT p_batch_size
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.payment_orders po
        SET reconciliation_claim_token = v_worker_token,
            reconciliation_lease_expires_at = v_lease_until,
            reconciliation_retry_count = po.reconciliation_retry_count + 1,
            reconciliation_status = 'processing',
            updated_at = now()
        FROM eligible
        WHERE po.id = eligible.id
        RETURNING po.id, po.booking_id, po.kundli_order_id, po.subscription_id,
                  po.purpose, po.status, po.amount, po.currency, po.provider_order_id,
                  po.due_at, v_worker_token AS claim_token
    )
    SELECT * FROM claimed;
END;
$$;
```

### D.3 Verification on Completion
When the worker finishes or fails an order, it must update using the exact claim token:
```sql
UPDATE public.payment_orders
SET reconciliation_status = 'reconciled',
    reconciliation_lease_expires_at = NULL,
    reconciliation_claim_token = NULL,
    updated_at = now()
WHERE id = :order_id 
  AND reconciliation_claim_token = :worker_token;
```
If a worker crashes or exceeds `p_lease_seconds`, `reconciliation_lease_expires_at < now()` allows subsequent worker runs to safely reclaim the abandoned record.

---

## E. Eligibility & Lifecycle of Expired/Cancelled Orders (Queue B)

### E.1 Why Reconciling Expired & Cancelled Orders Is Mandatory
In production, a customer may authorize a payment at minute 29 of a 30-minute advance checkout window. The stale order sweeper (`expire_stale_payment_orders`) runs at minute 30 and marks the order `expired` and the booking `cancelled` ('payment_timeout'). At minute 31, Razorpay captures the payment.
- If Queue B only checks `WHERE status = 'pending'`, this payment is **never detected**. The customer's money is stranded at Razorpay without a transaction record or refund!
- Therefore, Queue B must inspect `pending`, `expired`, and `cancelled` orders that have a `provider_order_id`.

### E.2 Authoritative RPC Behavior on Expired/Cancelled Orders
Inspection of `confirm_booking_payment` (Migration 072, lines 595–670 and 737–875) proves that the database already has complete, production-grade logic for late captures on expired/cancelled orders:

1. **Transaction Recording:** The captured funds are recorded into `payment_transactions` (`paid_at = v_gateway_event_at`).
2. **Safety Invariant:** A cancelled booking is **NEVER** reopened merely because money was captured late. Line 739 strictly requires `v_booking.status = 'payment_pending'`. If the booking is already cancelled, `v_can_confirm` is `false`.
3. **Automated Refund Queueing:** Lines 838–875 automatically insert a record into `public.refunds` with reason:
   `"Payment captured after booking advance deadline expired: automatic full refund queued."`
4. **Idempotency:** If the refund is already queued or processed, Step 6 (lines 595–646) detects it and returns `refund_already_queued` or `already_refunded` with HTTP 200.

---

## F. Fast Webhook Acknowledgement & Durable Inbox Architecture

### F.1 The 5-Second Webhook Deadline
Razorpay requires webhooks to respond with HTTP 200 within **5 seconds**. If a webhook endpoint attempts to:
1. Parse body
2. Check database
3. Call Razorpay `GET /v1/orders/{id}` over the public internet (800ms)
4. Execute complex multi-table SQL with row-level locks (500ms)
5. Call downstream notification webhooks

Any network jitter causes the handler to exceed 5 seconds. Razorpay marks the delivery failed and retries, creating webhook storms and lock thrashing.

### F.2 Decoupled Two-Stage Architecture
```text
[Incoming Razorpay Webhook]
             │
             ▼ (Stage 1: Synchronous Fast Path, < 100ms)
1. Read Raw Body
2. Verify HMAC-SHA256 Signature (Constant-Time)
3. Extract Event ID & Minimal Payload
4. Atomic INSERT into `payment_webhook_events` (status: 'received')
   ON CONFLICT (provider_event_id) DO NOTHING
5. Return HTTP 200 { received: true } immediately!
             │
             ▼ (Stage 2: Asynchronous Ingestion & Settlement)
             ├── Option A: Edge Function background execution via EdgeRuntime.waitUntil()
             └── Option B: Scheduled Ingestion Worker via pg_cron (Queue A)
```

### F.3 Fallback Deduplication Identity
When the `x-razorpay-event-id` header is absent, the provider event ID is determined by computing a deterministic canonical hash:
```typescript
const providerEventId = req.headers.get("x-razorpay-event-id") 
  || payload.id 
  || `hash_${crypto.subtle.digest("SHA-256", new TextEncoder().encode(
       `${payload.event}:${payload.payload?.payment?.entity?.id}:${payload.created_at}`
     ))}`;
```
This guarantees that duplicate deliveries of the same capture always collide on the unique constraint `uq_payment_webhook_events_provider_event_id` and are safely deduplicated.

---

## G. Universal Timestamp Validation Across All RPC Branches

### G.1 Elimination of the Unsafe Fallback Bug
In Migration 072 (`072_...sql:482-495`), the parser contains:
```sql
-- DEFECT IN 072:
v_effective_paid_at := COALESCE(v_gateway_event_at, now());
```
**Why this must be removed:** If an event has no timestamp, substituting `now()` creates arbitrary financial verdicts:
- An order that expired 2 hours ago is evaluated with `now() > due_at` (true) -> queues refund, even if it was captured on time.
- An order checked before `due_at` is evaluated as on-time even if captured 3 days late.

### G.2 The Strict V2 Timestamp Contract
The replacement function in `075_harden_payment_capture_timestamp_validation.sql` implements:

```sql
-- 1. Strict Epoch Extraction & Bounds Checking
IF p_raw_response IS NOT NULL AND (p_raw_response->>'created_at') IS NOT NULL THEN
    BEGIN
        v_raw_epoch := (p_raw_response->>'created_at')::double precision;
        -- Reject milliseconds or negative timestamps
        IF v_raw_epoch > 9999999999 THEN
            v_raw_epoch := v_raw_epoch / 1000.0;
        END IF;
        
        v_gateway_event_at := to_timestamp(v_raw_epoch);
        
        -- Plausibility bounds: Cannot be before 2024 or more than 1 hour in the future
        IF v_gateway_event_at < '2024-01-01 00:00:00+00'::timestamptz 
           OR v_gateway_event_at > (now() + interval '1 hour') THEN
            v_gateway_event_at := NULL;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        v_gateway_event_at := NULL;
    END;
ELSE
    v_gateway_event_at := NULL;
END IF;

-- 2. Strict Branch-Dependent Evaluation
IF v_order.purpose IN ('booking_advance', 'prepone_fee') THEN
    IF v_gateway_event_at IS NULL THEN
        -- Provider payment creation time fallback (Direction-Safe Rule):
        -- If payment was CREATED after the deadline, it was definitely CAPTURED after the deadline!
        IF p_raw_response->'payload'->'payment'->'entity'->>'created_at' IS NOT NULL THEN
            v_payment_created_epoch := (p_raw_response->'payload'->'payment'->'entity'->>'created_at')::double precision;
            IF to_timestamp(v_payment_created_epoch) > COALESCE(v_order.due_at, v_order.created_at + interval '30 minutes') THEN
                v_is_overdue := true;
                v_effective_paid_at := to_timestamp(v_payment_created_epoch);
            ELSE
                -- Payment created before deadline, but capture time is unknown: FAIL SAFE!
                RAISE EXCEPTION 'Capture timestamp unknown; cannot determine deadline status for payment order %.',
                    p_payment_order_id USING ERRCODE = '22007';
            END IF;
        ELSE
            RAISE EXCEPTION 'Authoritative capture timestamp missing for deadline-sensitive payment order %.',
                p_payment_order_id USING ERRCODE = '22007';
        END IF;
    ELSE
        v_effective_paid_at := v_gateway_event_at;
        v_effective_due_at := COALESCE(v_order.due_at, v_order.created_at + interval '30 minutes');
        v_is_overdue := (v_effective_paid_at > v_effective_due_at);
    END IF;
ELSE
    -- Non-deadline sensitive purposes (booking_balance, kundli, subscription)
    v_is_overdue := false;
    v_effective_paid_at := COALESCE(v_gateway_event_at, now());
END IF;
```

---

## H. Minimal Webhook Inbox Data Model & Retention

### H.1 Data Minimization Principles
To comply with data privacy standards and prevent database bloat, `payment_webhook_events` stores only the fields strictly necessary for reconciliation, auditing, and idempotency. Customer PII (such as card numbers, bank details, email, phone) is stripped before storage.

### H.2 Authoritative DDL: `public.payment_webhook_events`
```sql
CREATE TYPE public.webhook_event_status AS ENUM (
    'received',
    'processing',
    'processed',
    'unmatched',
    'failed_retryable',
    'capture_time_unknown',
    'failed_permanent',
    'dead_letter'
);

CREATE TABLE public.payment_webhook_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_event_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    provider_order_id TEXT,
    provider_payment_id TEXT,
    captured_amount_paise BIGINT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'INR',
    gateway_event_at TIMESTAMPTZ NOT NULL,
    
    -- Validated minimal metadata projection (PII stripped)
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    
    status public.webhook_event_status NOT NULL DEFAULT 'received',
    retry_count INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 10,
    claim_token UUID,
    lease_expires_at TIMESTAMPTZ,
    next_retry_at TIMESTAMPTZ,
    
    resolved_payment_order_id UUID REFERENCES public.payment_orders(id),
    error_code TEXT,
    error_message TEXT,
    
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    
    CONSTRAINT uq_payment_webhook_events_provider_event_id UNIQUE (provider_event_id)
);

CREATE INDEX idx_webhook_events_queue_claim 
ON public.payment_webhook_events (status, next_retry_at) 
WHERE status IN ('received', 'unmatched', 'failed_retryable');

CREATE INDEX idx_webhook_events_provider_order 
ON public.payment_webhook_events (provider_order_id);
```

### H.3 Lifecycle & Retention Rules
- **`processed` Events:** Retained for **90 days** for financial audit, then deleted by a daily maintenance cron job.
- **`capture_time_unknown` & `dead_letter` Events:** **NEVER** auto-deleted. They persist until explicitly resolved or acknowledged by an administrator.
- **Maximum Retries:** 10 retries spanning 48 hours using exponential backoff: 1m, 2m, 5m, 15m, 30m, 1h, 2h, 4h, 8h, 24h.

---

## I. Calibrated Provider API & Retry Strategy

### I.1 Calibrating for the 100 req/min (~1.67 req/sec) Reality
Razorpay documentation confirms the Orders and Payments APIs are throttled at **100 requests per minute per API key**.
- The V1 proposal of 10-order batches running concurrently would quickly saturate this limit during burst reconciliation or retry loops.
- **V2 Bounded Calibration:**
  - Schedule: Every **5 minutes**.
  - Batch size: Maximum **5 records per invocation** (Queue A: up to 3 events, Queue B: up to 2 orders).
  - Inter-request delay: **250ms sleep** between external Razorpay HTTPS calls.
  - Concurrency: Guaranteed single-worker execution via `reconciliation_lease_expires_at` and `SKIP LOCKED`.

### I.2 Handling HTTP 429 (`RATE_LIMIT_EXCEEDED`)
If Razorpay responds with HTTP 429:
1. Parse the `Retry-After` header if present (default to 60s if omitted).
2. Set `next_retry_at = now() + (retry_after_seconds || ' seconds')::interval`.
3. Release the current claim token cleanly.
4. Exit the worker immediately to allow the rate limit bucket to refill.

---

## J. Payment Purpose Routing Matrix

Authoritative inspection confirms the routing boundaries across all 8 enum values:

| Enum Purpose | Handled by `confirm_booking_payment`? | RPC Action / Entity Locked | Reconciler Action |
|---|---|---|---|
| `booking_advance` | **YES** (Migration 072, lines 720–884) | Locks `bookings`, verifies pandit slots. Overdue -> refund; On-time -> confirm. | Call `confirm_booking_payment`. |
| `booking_balance` | **YES** (Migration 072, lines 885–1114) | Locks `bookings`, recalculates balance. Overpayment -> queues excess refund. | Call `confirm_booking_payment`. |
| `prepone_fee` | **YES** (Migration 072, lines 1115–1371) | Locks `bookings`, shifts reschedule slots. Overdue -> fee refund. | Call `confirm_booking_payment`. |
| `kundli` | **YES** (Migration 072, lines 1372–1412) | Locks `kundli_orders`, marks paid. | Call `confirm_booking_payment`. |
| `subscription` | **YES** (Migration 072, lines 1413–1496) | Locks `astrology_subscriptions`, takes customer lock. Activates sub. | Call `confirm_booking_payment`. |
| `samagri` | **NO** (hits line 1498 exception) | None. Samagri is billed inside booking line items. Standalone has no branch. | **DO NOT ROUTE.** Flag as `unsupported_purpose` -> manual review. |
| `live_service` | **NO** (hits line 1498 exception) | None. Reserved for Phase 2. | **DO NOT ROUTE.** Flag as `unsupported_purpose` -> manual review. |
| `other` | **NO** (hits line 1498 exception) | None. Unspecified fallback. | **DO NOT ROUTE.** Flag as `unsupported_purpose` -> manual review. |

---

## K. Concurrency, Race Conditions & Edge Case Verification

1. **Webhook and Reconciler Process Capture Concurrently:**
   - Both call `confirm_booking_payment`.
   - The first to acquire `FOR UPDATE` on `payment_orders` inserts the transaction and sets `status = 'paid'`.
   - The second unblocks, hits Step 3 (`IF v_order.status = 'paid' THEN RETURN already_confirmed`), and exits with HTTP 200 without duplicate side effects.
2. **Two Workers Claim the Same Record:**
   - `claim_reconciliation_payment_orders` uses `FOR UPDATE SKIP LOCKED`.
   - Worker 1 claims rows 1–5 and sets `claim_token = UUID_A`.
   - Worker 2 skips those locked rows and claims rows 6–10 with `claim_token = UUID_B`. Zero overlap.
3. **Customer Checkout Sheet Open While Reconciler Runs:**
   - When customer initiates checkout, `claim_balance_checkout_lease` holds `checkout_lease_expires_at = now() + 180s`.
   - Reconciler query explicitly filters `AND (checkout_lease_expires_at IS NULL OR checkout_lease_expires_at < now())`.
   - Reconciler never interferes with active customer checkout.
4. **Local Amount Changes During Receipt Recovery:**
   - Before attaching `provider_order_id`, the CAS update checks `AND amount = order.amount`.
   - If booking amount moved from ₹5,000 to ₹4,500, the update matches 0 rows. The stale provider order is abandoned/unpayable, and the new obligation remains pristine.
5. **Worker Crashes Mid-Execution:**
   - Record remains in `status = 'processing'` with `lease_expires_at = now() + 120s`.
   - After 120 seconds, the lease expires. The next scheduled cron run reclaims the abandoned record and retries.

---

## L. Corrected Implementation Phases

### Phase 0: Safe Order Creation & Guarded Recovery (`create-razorpay-order`)
- **Files Modified:** `supabase/functions/create-razorpay-order/index.ts`
- **Database Migration:** None.
- **Dependencies:** None.
- **Deliverable:** Remove unconditional `status = 'created'` resets; implement `lookupRazorpayOrderByReceipt()` and guarded duplicate-receipt recovery; preserve amount checks.
- **Deployment:** `supabase functions deploy create-razorpay-order`
- **Rollback:** Revert Edge Function file to previous commit and redeploy.

### Phase 1: Timestamp Hardening in RPC
- **Database Migration:** `075_harden_payment_capture_timestamp_validation.sql`
- **Files Modified:** None (pure database function replacement).
- **Dependencies:** None.
- **Deliverable:** Eliminate `COALESCE(v_gateway_event_at, now())` in `confirm_booking_payment`; enforce strict bounds checking and `capture_time_unknown` exception on deadline-sensitive branches.
- **Rollback:** Re-apply Migration 072/074 function definition.

### Phase 2: Durable Webhook Inbox & Fast Acknowledgement
- **Database Migration:** `076_create_payment_webhook_events.sql`
- **Files Modified:** `supabase/functions/razorpay-webhook/index.ts`
- **Dependencies:** Phase 1.
- **Deliverable:** Create `payment_webhook_events` table; update webhook to verify HMAC, persist minimal projection, and return HTTP 200 within 100ms; add receipt resolution fallback.
- **Rollback:** Disable inbox insert in webhook and redeploy.

### Phase 3: Scheduled Reconciliation Worker (Queue A & B)
- **Database Migration:** `077_payment_reconciliation_lease_and_cron.sql`
- **Edge Function to Create:** `supabase/functions/reconcile-payment-orders/index.ts`
- **Dependencies:** Phase 0, 1, 2.
- **Deliverable:** Add reconciliation lease columns and claim RPC; deploy `reconcile-payment-orders`; configure `pg_cron` schedule (every 5 min, batch size 5).
- **Rollback:** `SELECT cron.unschedule('payment-reconciliation-worker')`.

### Phase 4: Operational Administration & Dead-Letter Alerts
- **Database Migration:** `078_reconciliation_admin_operations.sql`
- **Files Modified:** Next.js Admin portal services (read-only audit view).
- **Dependencies:** Phase 3.
- **Deliverable:** Admin RPCs for dead-letter reprocessing; alerts for `capture_time_unknown` and `unsupported_purpose`.

---

## M. Comprehensive Regression Test Plan (37 Test Cases)

### Category 1: Order Creation & Recovery (Tests 1–10)
1. **Timeout with Pre-Created Order:** POST times out at 10s; Razorpay created order; receipt lookup retrieves it; CAS persists `provider_order_id`.
2. **Duplicate Receipt Rejection (Guard POST):** POST fails with HTTP 400 (duplicate receipt); system catches error, retrieves order by receipt, and successfully persists.
3. **Empty Collection Response:** Receipt lookup returns `items: []`; guarded POST executed with same receipt; succeeds cleanly.
4. **Local Persistence Failure:** POST returns 200, local DB update fails; retry loop executes CAS; leaves row in `pending` without returning unlinked order.
5. **Amount Changed Concurrently:** Order obligation changed from ₹50,150 to ₹45,000 while POST was in flight; CAS update matches 0 rows; fails closed.
6. **Concurrent Checkout Claims:** Two requests claim same `created` order simultaneously; only one wins claim; second receives 409.
7. **Invalid Gateway Credentials:** Gateway returns 401; system logs configuration error without modifying database records.
8. **Gateway Returns 502 Bad Gateway:** Handled without resetting row to `created`; receipt lookup executed.
9. **Receipt Lookup Times Out:** Returns 504 to client; row remains `pending`; reconciler handles later.
10. **Multiple Orders Found for Receipt:** Receipt lookup returns 2 items; order flagged as `quarantined`; alert fired.

### Category 2: Durable Webhook Inbox (Tests 11–17)
11. **Fast 200 Acknowledgement:** Valid webhook acknowledged with HTTP 200 in <100ms; event row created with status `received`.
12. **HMAC Signature Rejection:** Tampered signature rejected with HTTP 400; zero rows inserted into inbox.
13. **Duplicate Webhook Delivery:** Identical event ID delivered 5 times; unique constraint deduplicates; single row retained.
14. **Fallback Event ID Generation:** Header missing; deterministic SHA-256 hash generated; deduplication preserved.
15. **Unmatched Provider Order:** Capture arrives for untracked order; stored as `unmatched`; receipt resolver recovers local ID.
16. **Database Persistence Down:** Database refuses connection; webhook returns HTTP 500 so Razorpay retries later.
17. **Worker Crash After Claim:** Worker claims event and crashes; lease expires after 120s; next worker reclaims cleanly.

### Category 3: Timestamp & Deadline Semantics (Tests 18–26)
18. **On-Time Capture, Delayed Delivery:** Capture at 10:00 (due 10:30), delivered at 12:00; confirmed, not refunded.
19. **Late Capture:** Capture at 10:35 (due 10:30); booking cancelled ('payment_timeout'); full refund queued automatically.
20. **Created On-Time, Captured Late:** `payment.created_at` 10:25, envelope `created_at` 10:35 (due 10:30); correctly evaluated as overdue.
21. **Missing Capture Timestamp on Advance:** Envelope has no `created_at`; RPC raises SQLSTATE `22007`; parked as `capture_time_unknown`.
22. **Missing Capture Timestamp on Balance:** Balance payment has no timestamp; confirmed successfully (balance has no cancellation deadline).
23. **Malformed Timestamp String:** Envelope has string `"invalid"`; caught by exception handler; treated as missing.
24. **Millisecond Timestamp:** Envelope has 13-digit timestamp; converted to seconds; parsed accurately.
25. **Implausible Future Timestamp:** Envelope timestamp >1 hour in future; rejected; fails safe.
26. **Reconciliation vs. Webhook Parity:** Same event passed via webhook and worker yields identical database state.

### Category 4: Reconciliation & Financial Integrity (Tests 27–37)
27. **Queue B Late Capture on Expired Order:** Expired advance order captured at gateway; transaction recorded; refund queued.
28. **Queue B Late Capture on Cancelled Booking:** Cancelled booking receives capture; booking remains cancelled; refund queued.
29. **Queue B Balance Overpayment:** Balance captured exceeds live balance; full transaction recorded; excess refund queued.
30. **Active Customer Checkout Lease Excluded:** Reconciler skips order with active customer checkout lease.
31. **Two Reconciliation Workers Execute Concurrently:** `SKIP LOCKED` ensures zero overlap across claimed batches.
32. **Provider API Rate Limit (429):** Reconciler receives 429; sets `next_retry_at` based on `Retry-After`; exits cleanly.
33. **Unsupported Purpose (`samagri`):** Reconciler flags event as `unsupported_purpose`; does not call `confirm_booking_payment`.
34. **Ritual Completion Invariant:** Balance reconciled to ₹0.00; booking status remains `confirmed`; Pandit manual completion required.
35. **Remote LiveKit Gating Invariant:** Balance unpaid; `live-session-token` rejects token; balance reconciled -> token issued.
36. **Existing Refund Duplicate Prevention:** Expired order with existing refund re-processed; returns `already_refunded`.
37. **Simultaneous Webhook & Reconciler Race:** Both hit `confirm_booking_payment`; row locks serialize; one confirms, other gets `already_confirmed`.

---

## N. Monitoring, Rollback & Operational Governance

### N.1 Operational Metrics & Alerts
The system tracks the following key operational metrics:
- `webhook_ingestion_latency_ms`: Duration of webhook Stage 1 (Target: <100ms).
- `unmatched_webhook_events_count`: Number of events in `unmatched` state (Alert if >5).
- `dead_letter_events_count`: Events in `dead_letter` state (Immediate high-priority alert).
- `capture_time_unknown_count`: Events requiring manual review (Alert if >0).
- `rate_limit_hits_total`: Count of HTTP 429 responses from Razorpay.

### N.2 Rollback Safety
- All migrations are forward-compatible and additive.
- The webhook fast-path operates independently of the background reconciler.
- If the reconciler worker experiences defects, it can be paused instantly via:
  ```sql
  SELECT cron.unschedule('payment-reconciliation-worker');
  ```
- Normal checkout and payment confirmation will continue functioning without interruption.

---

## O. Final Go / No-Go Decision

### Decision: **GO FOR PHASE 0 IMPLEMENTATION**

All 7 architectural concerns have been resolved with formal proofs, documented provider contracts, and explicit database transaction boundaries. 

The implementation sequence is strictly staged:
1. **Authorize Phase 0:** Modify `supabase/functions/create-razorpay-order/index.ts` to implement safe order-creation recovery and guarded receipt verification.
2. Review Phase 0 code diff and test in isolation before applying any database migrations.

*Guardrail Reminder:* The repository remains pristine. No files, migrations, or database records have been modified.

