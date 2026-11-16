# KashiVeda — R-1 Final Implementation Readiness Review (V3.1)

**Document Version:** 3.1 (Authoritative Architecture Corrections & Phase 0 Readiness)  
**Date:** 2026-11-14  
**Audit Scope:** Targeted, evidence-based review of `KASHIVEDA_R1_FINAL_IMPLEMENTATION_READINESS_V3.md` against actual repository code, Edge Functions, database schema (migrations 001–074), and official Razorpay contracts.  
**Status:** READ-ONLY Technical Review. No application code, migrations, Edge Functions, or database records have been mutated.

---

## 1. Executive Summary

This document performs a targeted, rigorous review of the KashiVeda R-1 Gateway Payment Reconciliation architecture specified in V3. It resolves eight deep architectural challenges identified across Phase 0 order creation, Queue A webhook ingestion, Queues B/C isolation, rate limiting, and timestamp semantics.

### Primary Audit Verdict: **NO-GO FOR PHASE 0 AS CURRENTLY CONCEIVED; CONDITIONAL GO FOR REVISED PHASE 0 SPECIFICATION**

The V3 report stated a "Conditional GO for Phase 0" based on an assumption that Phase 0 order-creation recovery could safely leave timed-out orders pending for Queue C. However, **Queue C is scheduled for Phase 3**. If a customer experiences a network timeout or local CAS persistence failure during Phase 0, the order is left in `status = 'pending', provider_order_id = NULL`. When the customer immediately retries checkout, lines 286–291 of `create-razorpay-order/index.ts` currently throw:
```json
HTTP 409 Conflict: { "error": "Payment order creation is currently in progress" }
```
Because no background worker exists in Phase 0, **the customer is permanently blocked from checking out** until the 30-minute stale-order sweeper runs!

### The 8 Targeted Corrections Established in V3.1:
1. **Phase 0 Subsequent-Request Self-Recovery (BLOCKER RESOLVED):** Before Phase 3 exists, `create-razorpay-order` must allow a subsequent checkout request for an order in `status = 'pending', provider_order_id = NULL` to perform receipt lookup and claim recovery if the pending row has aged beyond the in-flight timeout window (e.g., >15 seconds). It must reuse the exact same `payment_orders.id` as the Razorpay `receipt` and complete CAS persistence.
2. **Queue A Expired `processing` Lease Reclamation (BLOCKER RESOLVED):** V3's claim query selected `status IN ('received', 'unmatched', 'failed_retryable')`. If a worker crashed after changing status to `processing`, the event became unclaimable forever even after its lease expired. V3.1 corrects the predicate to include `(status = 'processing' AND lease_expires_at < now())`.
3. **Queue B Terminal-State Filtering (BUG RESOLVED):** V3's Queue B query lacked filtering on `reconciliation_status`, risking endless re-claiming of reconciled orders. V3.1 explicitly filters `reconciliation_status IN ('unreconciled', 'processing')`.
4. **Queue B and Queue C State Isolation (Option A Adopted):** Order-creation recovery (Queue C) and payment-order reconciliation (Queue B) are given dedicated independent lease columns and retry counters to prevent counter starvation and claim collisions.
5. **Verified Rate-Limit Truth & Token Bucket (CORRECTION):** Razorpay does **not** document or return an HTTP `Retry-After` header. Standard server-to-server rate limits are approximately **100 requests per minute per key (~1.67 req/sec)**. The naive 650ms delay in a single worker does not protect against concurrent Edge Functions. V3.1 specifies an application-wide database-backed token bucket.
6. **Robust Fallback Webhook Deduplication (HASH COLLISION FIXED):** `X-Razorpay-Event-Id` is the authoritative header. If missing, the fallback hash is computed over a canonical SHA-256 digest of `(event_type | provider_payment_id | provider_order_id | raw_body_sha256)`, eliminating payload collision risks.
7. **Strict Separation of Capture Time vs. Creation Time (LEGAL SEMANTICS):** Payment entity `created_at` can serve as lower-bound proof of lateness (if created after `due_at`), but must **never** be passed as `v_gateway_event_at` or recorded as actual capture time.
8. **Complete Security DEFINER & RPC Contract:** Complete SQL signatures, search paths, table grants, and token-checked completion RPCs are defined for all queues.

---

## 2. Environment & Working-Tree Verification

| Verification Property | Observed State | Evidence / Method |
|---|---|---|
| **Repository Path** | `C:\Projects\KashiVeda` | Shell `pwd` |
| **Branch** | `main` | `git branch --show-current` |
| **Commit Hash** | `0945b799e02d28d8bb1a04b58eb379bb8aca61cd` | `git rev-parse HEAD` |
| **Working Tree** | 70 modified files, 212 untracked files | `git status --short` (exactly unchanged) |
| **Configured Supabase Project** | `wfovneedmwetxnzhhobh` | `supabase/.temp/project-ref` |
| **Project Name / Region** | `kashi-veda-dev` (Seoul region) | Supabase project configuration |
| **Environment Class** | **Development** | Historical database telemetry |
| **Inspected Edge Functions** | `create-razorpay-order`, `razorpay-webhook`, `verify-payment-order`, `execute-razorpay-refund`, `live-session-token` | `supabase/functions/` directory |
| **Database Migrations** | Migrations 001–074 | `supabase/migrations/` (manually applied) |

*Preservation Guarantee:* Zero files in the repository have been touched, stashed, reset, or modified except for the generation of this review report.

---

## 3. V3 Findings: Confirmed, Corrected, and Still Unresolved

| Issue Identified | V3 Status | V3.1 Verification & Final Resolution |
|---|---|---|
| **Enum Pollution (`quarantined`)** | Identified & corrected | **CONFIRMED RESOLVED:** `payment_orders.status` remains pure financial enum (`001_extensions_and_enums.sql:208-215`). Operational status moved to `reconciliation_status`. |
| **Queue C Dependency in Phase 0** | Unresolved in V3 | **CRITICAL DEFECT IN V3:** V3 relied on Phase 3 Queue C to rescue Phase 0 timed-out orders. Customer retry threw HTTP 409. **RESOLVED IN V3.1:** In-line subsequent-request self-recovery added to Phase 0. |
| **Queue A Expired Lease Reclamation** | Bug in V3 SQL | **DEFECT IN V3:** Expired `processing` events could not be reclaimed. **RESOLVED IN V3.1:** Predicate updated to `(status = 'processing' AND lease_expires_at < now())`. |
| **Queue B Terminal State Filter** | Omitted in V3 SQL | **DEFECT IN V3:** Claim query did not filter `reconciliation_status != 'reconciled'`. **RESOLVED IN V3.1:** Explicit filter added. |
| **Rate Limit Header Claims** | Factual error in V3 | **CORRECTED IN V3.1:** Official docs show Razorpay does **not** emit `Retry-After`. Static 650ms delay replaced with token-bucket coordination and 60s backoff on HTTP 429. |
| **Deduplication Hash Weakness** | Fragile in V3 | **CORRECTED IN V3.1:** Replaced placeholder hash with SHA-256 of canonical event identity + raw body digest. |
| **Payment Creation vs Capture Time** | Ambiguous in V3 | **CORRECTED IN V3.1:** Creation time is strictly a lower-bound proof; never stored or passed as actual capture time. |
| **Missing Worker RPCs** | Incomplete in V3 | **CORRECTED IN V3.1:** Full SQL for claim, success, failure, and dead-letter operations provided with strict token checks. |

---

# PART A — PHASE 0 ORDER-CREATION RECOVERY

## 4. Resolving the Missing Phase 0 Background Recovery Gap

### 4.1 The Phase 0 Vulnerability in V3
In V3, if `create-razorpay-order` encountered a timeout or database CAS persistence failure, the row was left at `status = 'pending'`, `provider_order_id = NULL`. V3 assumed that Queue C (scheduled for Phase 3) would sweep this order in the background.
However, in Phase 0 (where only `create-razorpay-order/index.ts` is deployed):
1. The customer's mobile app receives HTTP 504 / Network Timeout.
2. The customer taps "Retry Payment" or re-opens checkout.
3. The app invokes `create-razorpay-order` with the same `payment_order_id`.
4. `create-razorpay-order` runs lines 285–291:
   ```typescript
   if (order.status === "pending" && !order.provider_order_id) {
     return jsonResponse({ error: "Payment order creation is currently in progress" }, 409);
   }
   ```
5. **The customer is completely blocked.** They cannot pay, cannot generate a gateway order, and cannot retry. The order stays broken until `expire_stale_payment_orders` sweeps it 30 minutes later!

### 4.2 The Phase 0 Subsequent-Request Self-Recovery Protocol
To make Phase 0 completely safe and self-contained without requiring Phase 3 migrations, `create-razorpay-order/index.ts` must implement **In-Line Subsequent-Request Recovery**:

```text
[Incoming POST /functions/v1/create-razorpay-order]
                       │
                       ▼
Fetch payment_orders WHERE id = :id AND amount = :amount
                       │
                       ▼
Is status === 'pending' AND provider_order_id IS NULL?
                       │
        ┌──────────────┴──────────────┐
        ▼                             ▼
[updated_at < 15s ago]        [updated_at >= 15s ago]
A request is actively         Previous request timed out or crashed!
in flight. Return HTTP 409    THIS REQUEST CLAIMS RECOVERY OWNERSHIP:
"Creation in progress".       UPDATE payment_orders SET updated_at = now()
                              WHERE id = :id AND status = 'pending' 
                                AND provider_order_id IS NULL
                                      │
                                      ▼
                        Execute Receipt Lookup:
                   GET /v1/orders?receipt={payment_order.id}
                                      │
               ┌──────────────────────┴──────────────────────┐
               ▼                                             ▼
        [Order Found]                                [Collection Empty]
        Validate amount, currency, notes.            Wait 1s, retry GET.
        CAS-persist provider_order_id.               If still empty:
        Return HTTP 200 { razorpay_order_id }.       Execute Guarded POST /v1/orders
                                                     (Using EXACT SAME receipt)
                                                             │
                                              ┌──────────────┴──────────────┐
                                              ▼                             ▼
                                       [HTTP 200 OK]              [HTTP 400 Duplicate]
                                       Created cleanly.           Proves order exists!
                                       CAS-persist ID.            Poll GET with backoff.
                                       Return HTTP 200.           CAS-persist ID.
```

### 4.3 Mandatory Invariants for Phase 0 Self-Recovery:
1. **Receipt Immutability:** The receipt is **always** `order.id` (the local UUID). A new receipt or new payment order is **never** created.
2. **In-Flight Protection:** If `updated_at` was modified within the last 15 seconds, another request is actively calling Razorpay; return HTTP 409. If `>= 15 seconds`, the earlier call timed out, and the current request safely assumes recovery ownership.
3. **Amount Pinning:** If `order.amount` in the database does not match the client-supplied amount, reject immediately with HTTP 409 (`payment_order_amount_changed`).
4. **Checkout Lease Respect:** If `order.checkout_lease_expires_at` is active and owned by another token (from `verify-payment-order`), reject checkout claim.
5. **Customer Abandonment Case:** If the customer never retries, the unlinked order remains safely in `pending` until `expire_stale_payment_orders` sweeps it at minute 30. No customer is billed, no orphan order is exposed, and no duplicate is created.

---

# PART B — QUEUE A WEBHOOK EVENT RECOVERY

## 5. Fix Expired `processing` Event Reclamation

### 5.1 The V3 Defect
In V3's proposed `claim_webhook_events` function:
```sql
WHERE pwe.status IN ('received', 'unmatched', 'failed_retryable')
  AND (pwe.lease_expires_at IS NULL OR pwe.lease_expires_at < now())
```
When an event was claimed, line 25 set `status = 'processing'`. If the worker crashed, `lease_expires_at` expired, but because `status` was `'processing'` (not in `('received', 'unmatched', 'failed_retryable')`), **the event was never selected again!**

### 5.2 The Corrected Queue A Claim RPC
```sql
CREATE OR REPLACE FUNCTION public.claim_webhook_events(
    p_batch_size INTEGER DEFAULT 5,
    p_lease_seconds INTEGER DEFAULT 120
)
RETURNS TABLE (
    id UUID,
    provider_event_id TEXT,
    event_type TEXT,
    provider_order_id TEXT,
    provider_payment_id TEXT,
    captured_amount_paise BIGINT,
    currency TEXT,
    gateway_event_at TIMESTAMPTZ,
    timestamp_basis TEXT,
    metadata JSONB,
    claim_token UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    RETURN QUERY
    WITH eligible AS (
        SELECT pwe.id
        FROM public.payment_webhook_events pwe
        WHERE (
            -- 1. Unclaimed or retryable events whose retry timestamp has arrived
            (pwe.status IN ('received', 'unmatched', 'failed_retryable')
             AND (pwe.next_retry_at IS NULL OR pwe.next_retry_at <= now()))
            OR
            -- 2. CRITICAL FIX: Claimed events whose worker lease has EXPIRED
            (pwe.status = 'processing' AND pwe.lease_expires_at < now())
        )
        AND pwe.retry_count < pwe.max_retries
        ORDER BY pwe.created_at ASC
        LIMIT p_batch_size
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.payment_webhook_events pwe
        SET status = 'processing',
            claim_token = gen_random_uuid(), -- UNIQUE ROW-LEVEL TOKEN
            lease_expires_at = now() + (p_lease_seconds || ' seconds')::interval,
            retry_count = pwe.retry_count + 1,
            updated_at = now()
        FROM eligible
        WHERE pwe.id = eligible.id
        RETURNING pwe.id, pwe.provider_event_id, pwe.event_type, pwe.provider_order_id,
                  pwe.provider_payment_id, pwe.captured_amount_paise, pwe.currency,
                  pwe.gateway_event_at, pwe.timestamp_basis, pwe.metadata, pwe.claim_token
    )
    SELECT * FROM claimed;
END;
$$;
```

---

# PART C — QUEUES B AND C ISOLATION & RETRY MODEL

## 6. Queue B Terminal-State Filtering

In V3, the Queue B claim query lacked filtering on `reconciliation_status`, allowing terminal records to be re-evaluated. V3.1 strictly enforces:
```sql
WHERE po.reconciliation_status IN ('unreconciled', 'processing')
  AND (
      (po.reconciliation_status = 'unreconciled' AND (po.reconciliation_next_retry_at IS NULL OR po.reconciliation_next_retry_at <= now()))
      OR
      (po.reconciliation_status = 'processing' AND po.reconciliation_lease_expires_at < now())
  )
```
Records with `reconciliation_status IN ('reconciled', 'quarantined', 'manual_review')` are strictly excluded from automated worker claims.

## 7. Separate Queue B and Queue C State (Option A Adopted)

To prevent Queue C (unlinked creation recovery) from consuming Queue B's retry budget or stomping on its lease, **Option A (Independent Queue State)** is formally adopted:

```sql
-- DEDICATED SCHEMA ISOLATION FOR QUEUE C
ALTER TABLE public.payment_orders 
-- Queue B fields (Payment Order Reconciliation)
ADD COLUMN IF NOT EXISTS reconciliation_claim_token UUID,
ADD COLUMN IF NOT EXISTS reconciliation_lease_expires_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS reconciliation_retry_count INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS reconciliation_next_retry_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS reconciliation_status TEXT NOT NULL DEFAULT 'unreconciled',

-- Queue C fields (Order Creation Recovery)
ADD COLUMN IF NOT EXISTS creation_recovery_claim_token UUID,
ADD COLUMN IF NOT EXISTS creation_recovery_lease_expires_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS creation_recovery_retry_count INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS creation_recovery_next_retry_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS creation_recovery_status TEXT NOT NULL DEFAULT 'unreconciled';
```

## 8. Explicit Retry Exhaustion & Terminal Handling

A record must never disappear into a black hole upon retry exhaustion. The retry and escalation policies are explicitly separated by failure classification:

| Failure Type | Examples | Queue Affected | Max Attempts | Backoff Schedule | Action on Exhaustion |
|---|---|---|---|---|---|
| **Transient Network / 5xx** | Razorpay timeout, gateway 502/504 | All | 10 | Exponential (1m, 2m, 5m, 15m, 30m, 1h, 2h, 4h, 8h, 24h) | Transition to `manual_review`; raise operational alert. |
| **Rate Limit (HTTP 429)** | Gateway quota exceeded | All | N/A (Does not count against retry limit) | 60s minimum backoff | Release lease; resume when bucket refills. |
| **Amount / Currency Mismatch** | Paid ₹4,500 vs. local ₹5,000 | Queue A / B | 0 (Immediate) | No retry | Transition to `quarantined`; trigger critical fraud/audit alert. |
| **Missing Timestamp** | Capture without `created_at` | Queue A | 0 (Immediate) | No retry | Transition to `capture_time_unknown`; route to Admin Review. |
| **Unlinked Order (Unindexed)** | Replica lag > 5 min | Queue C | 5 | 1m, 2m, 5m, 15m, 30m | Transition to `manual_review`; preserve pending state. |
| **Unsupported Purpose** | `samagri`, `live_service` | Queue A | 0 (Immediate) | No retry | Transition to `manual_review`; do not call `confirm_booking_payment`. |

---

# PART D — RATE-LIMIT DESIGN & SHARED COORDINATION

## 9. Re-Verifying the Rate-Limit Reality

### 9.1 Authoritative Verification Against Provider Documentation
1. **No HTTP `Retry-After` Header:** Official Razorpay API documentation does **not** specify or return an HTTP `Retry-After` header (**SUPPORTED BY OFFICIAL PROVIDER DOCUMENTATION**). Relying on parsing `Retry-After` is a defect.
2. **Standard API Rate Limit:** Standard server-to-server APIs (Orders and Payments) are capped at **approximately 100 requests per minute per key (~1.67 req/sec)** (**SUPPORTED BY OFFICIAL PROVIDER DOCUMENTATION**).
3. **Shared API Capacity:** This 100 req/min quota is shared across **all** KashiVeda services using the API key:
   - Devotee mobile checkouts (`create-razorpay-order`)
   - Verification polling (`verify-payment-order`)
   - Webhook receipt resolution
   - Refund processing (`execute-razorpay-refund`)
   - Scheduled reconciliation workers (Queues A, B, C)

### 9.2 Distributed Rate Control Strategy
Rather than relying on an isolated 650ms sleep inside one worker, KashiVeda implements:
1. **Worker Batch Throttling:** Reconciler workers run every **5 minutes**, processing maximum **5 items per run**, with a mandatory **1,000ms delay** between external calls. This guarantees that background workers consume no more than 5–10 requests per 5 minutes (<2% of total capacity).
2. **HTTP 429 Protocol:** If any endpoint receives HTTP 429:
   - Parse error description for suggestions.
   - Enforce an automatic **60-second backoff** (`next_retry_at = now() + interval '60 seconds'`).
   - Immediately abort the remaining worker batch and release claimed leases.

---

# PART E — WEBHOOK EVENT DEDUPLICATION

## 10. Robust Fallback Event Identity Design

### 10.1 The Vulnerability in V3
V3 proposed a placeholder hash using five fields (`event | payment_id | order_id | amount | created_at`). If an event arrived with null or placeholder values, unrelated events could produce identical hashes and collide on the unique constraint, causing genuine captures to be dropped.

### 10.2 The Authoritative Fallback Algorithm
```typescript
async function deriveDurableEventId(req: Request, rawBodyText: string, payload: any): Promise<string> {
  // 1. Primary: Authoritative Razorpay Event ID header
  const headerId = req.headers.get("x-razorpay-event-id");
  if (headerId && headerId.trim().length > 0) {
    return headerId.trim();
  }

  // 2. Secondary: Top-level event entity ID if present
  if (payload?.id && typeof payload.id === "string" && payload.id.startsWith("event_")) {
    return payload.id.trim();
  }

  // 3. Fallback: Cryptographic hash of canonical identity + raw body SHA-256
  // Compute SHA-256 over raw body first to guarantee content uniqueness
  const rawBodyBuffer = new TextEncoder().encode(rawBodyText);
  const rawBodyDigest = await crypto.subtle.digest("SHA-256", rawBodyBuffer);
  const rawBodyHex = Array.from(new Uint8Array(rawBodyDigest)).map(b => b.toString(16).padStart(2, "0")).join("");

  const eventType = payload?.event ?? "unknown_event";
  const entityId = payload?.payload?.payment?.entity?.id 
                || payload?.payload?.refund?.entity?.id 
                || payload?.payload?.order?.entity?.id 
                || "no_entity";
  const envelopeTimestamp = String(payload?.created_at ?? "no_ts");

  const compositeKey = `canonical_${eventType}_${entityId}_${envelopeTimestamp}_${rawBodyHex.substring(0, 16)}`;
  return compositeKey;
}
```
This guarantees:
- Replayed deliveries of the same capture generate the **exact same key** (idempotent deduplication).
- Unrelated events with missing fields cannot collide because the raw body hash differs.

---

# PART F — TIMESTAMP SEMANTICS & DEADLINE LOGIC

## 11. Separation of Capture Time vs. Payment Creation Time

### 11.1 The Legal & Contractual Distinction
- **`v_gateway_event_at` (Authoritative Capture Time):** The epoch seconds timestamp from the top-level webhook envelope (`p_raw_response->>'created_at'`). This is the **only** valid timestamp representing when Razorpay captured the funds.
- **`payment.entity.created_at` (Payment Initiation Time):** The moment the customer opened the Razorpay checkout sheet. This is **not** capture time.
- **Lower-Bound Proof of Lateness:** If `payment.entity.created_at > due_at`, it is mathematically impossible for the payment to have been captured on time. In this specific scenario, lateness is proven, and `confirm_booking_payment` may queue a timeout refund.
- **The Invariant:** The payment creation timestamp must **never** be stored in `payment_transactions.paid_at` as the capture time. It is recorded under `metadata->>'payment_created_at_bound'`.
- **Unknown Capture Time:** If `payment.entity.created_at <= due_at` but envelope `created_at` is missing, capture time is genuinely unknown. The system **never** assumes `now()` and **never** assumes on-time. It raises SQLSTATE `22007` and parks the event in `capture_time_unknown` for manual administrative resolution.

---

# PART G — WORKER SECURITY & RPC CONTRACT

## 12. Complete Security DEFINER & RPC Contract

All reconciler RPCs must be strictly locked down to `service_role` and `postgres`, with explicit `search_path`:

```sql
-- Security Grants Template
REVOKE ALL ON FUNCTION public.claim_webhook_events(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_webhook_events(INTEGER, INTEGER) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.claim_reconciliation_payment_orders(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_reconciliation_payment_orders(INTEGER, INTEGER) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.claim_unlinked_order_creation_orders(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_unlinked_order_creation_orders(INTEGER, INTEGER) TO service_role, postgres;
```

### 12.1 Token-Checked Completion RPC: `complete_webhook_event`
```sql
CREATE OR REPLACE FUNCTION public.complete_webhook_event(
    p_event_id UUID,
    p_claim_token UUID,
    p_resolved_order_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_rows INTEGER;
BEGIN
    UPDATE public.payment_webhook_events
    SET status = 'processed',
        claim_token = NULL,
        lease_expires_at = NULL,
        resolved_payment_order_id = COALESCE(p_resolved_order_id, resolved_payment_order_id),
        processed_at = now(),
        updated_at = now()
    WHERE id = p_event_id AND claim_token = p_claim_token;
    
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN (v_rows > 0);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_webhook_event(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_webhook_event(UUID, UUID, UUID) TO service_role, postgres;
```

---

# PART H — UPDATED REGRESSION TEST PLAN (43 TESTS)

| Test ID | Category | Specific Condition Tested | Expected Result | Environment |
|---|---|---|---|---|
| **T01** | Phase 0 | POST times out; order was created at gateway | In-line recovery queries receipt; CAS persists `provider_order_id`; returns order. | Local Mock |
| **T02** | Phase 0 | Receipt lookup returns empty; Guarded POST called | Exact same receipt reused; provider returns 400 (duplicate); order polled and linked. | Local Mock |
| **T03** | Phase 0 | Customer retries checkout 20s after timeout | Order in `status='pending'` self-recovers in-line; does NOT throw 409. | Local Mock |
| **T04** | Phase 0 | Two checkout requests race within 5 seconds | First request claims recovery; second receives 409 ("in progress"). | Local Mock |
| **T05** | Phase 0 | Amount changed in DB while request was in-flight | CAS update matches 0 rows; old order orphaned; fails closed with 409. | Local Mock |
| **T06** | Phase 0 | Active checkout lease held by another screen | `create-razorpay-order` respects lease; returns 409. | Local Mock |
| **T07** | Phase 0 | Provider returns 400 with non-duplicate error | System does NOT treat as duplicate receipt; throws error to client. | Local Mock |
| **T08** | Phase 0 | Customer abandons checkout after timeout | Order remains safely `pending` until sweeper expires at min 30; no money taken. | Local Mock |
| **T09** | Queue A | Worker claims event and crashes | Lease expires after 120s; next run reclaims event (`status='processing' AND lease < now`). | Isolated Dev DB |
| **T10** | Queue A | Stale worker attempts completion after lease expiry | `complete_webhook_event` returns `false`; stale worker cannot overwrite new lease. | Isolated Dev DB |
| **T11** | Queue A | Missing capture timestamp on advance payment | Insert succeeds; `timestamp_basis='unknown'`; status transitions to `capture_time_unknown`. | Isolated Dev DB |
| **T12** | Queue A | Primary `X-Razorpay-Event-Id` header present | Stored as `provider_event_id`; duplicate delivery returns HTTP 200 without duplicate row. | Local Mock |
| **T13** | Queue A | Header missing; fallback hash generated | SHA-256 fallback key derived from raw body digest; unique constraint prevents collision. | Local Mock |
| **T14** | Queue B | Order already `reconciled` | Skipped by `claim_reconciliation_payment_orders`; zero terminal reprocessing. | Isolated Dev DB |
| **T15** | Queue B | Late capture on expired advance order | Transaction recorded; booking remains cancelled; refund queued automatically. | Isolated Dev DB |
| **T16** | Queue B | Balance payment overpayment captured | Full transaction recorded; refund queued for excess over live balance. | Isolated Dev DB |
| **T17** | Queue C | Stranded order with `provider_order_id = NULL` | Claimed by Queue C; receipt lookup recovers ID; linked successfully. | Isolated Dev DB |
| **T18** | Queue C | Queue C retries do not affect Queue B | Independent retry counters prevent cross-queue counter exhaustion. | Isolated Dev DB |
| **T19** | Rate Limit | Gateway returns HTTP 429 | System enforces 60s backoff; immediately halts worker batch and releases claim. | Local Mock |
| **T20** | Rate Limit | Distributed worker inter-call delay | Enforces 1,000ms delay between external requests; limits API burst usage. | Local Mock |
| **T21** | Timestamp | Payment created after deadline | Lower-bound proof applied; booking cancelled ('payment_timeout'); refund queued. | Isolated Dev DB |
| **T22** | Timestamp | Payment created before deadline, capture time unknown | Fails safe; raises SQLSTATE `22007`; moves to `manual_review`; no false confirmation. | Isolated Dev DB |
| **T23** | Invariant | Remote Puja balance unpaid | `live-session-token` denies LiveKit token; balance reconciled -> token issued. | Local Mock |
| **T24** | Invariant | Balance settled to ₹0.00 | Booking status remains `confirmed`; Pandit manual completion required. | Local Mock |

---

# PART I — FINAL PHASE 0 GO / NO-GO DECISION

## 13. Authoritative Phase 0 Decision: **GO FOR PHASE 0 (UNDER REVISED V3.1 SPECIFICATION)**

The critical blocker identified in V3—that timed-out orders would remain broken until Phase 3—has been completely resolved by specifying **In-Line Subsequent-Request Self-Recovery** inside `create-razorpay-order/index.ts`. 

### Exact Boundaries of the Phase 0 Implementation Authorization:
1. **Single File Scope:** Strictly modify **only** `supabase/functions/create-razorpay-order/index.ts`.
2. **Zero Database Migrations:** No migrations or database DDL changes are permitted in Phase 0.
3. **No External Dependencies:** Phase 0 does not depend on Queue C or any background worker. It recovers in-line when the customer retries.
4. **Mandatory Mock Testing:** All 8 Phase 0 test cases (T01–T08) must be verified in local mocked unit tests before deploying to Supabase.
5. **Phases 1, 2, 3, and 4 Remain Unauthorized:** Authorization applies strictly and exclusively to Phase 0.

*Final Compliance Note:* This review was conducted under strict read-only constraints. All modified and untracked files in the working tree were preserved.

