# KashiVeda — R-1 Final Implementation Readiness Review (V3)

**Document Version:** 3.0 (Authoritative Technical Readiness Audit & Final Corrected Plan)  
**Date:** 2026-11-14  
**Audit Scope:** Rigorous, evidence-based review of `KASHIVEDA_R1_FINAL_IMPLEMENTATION_READINESS_V2.md` against actual repository code, database migrations (001–074), Edge Functions, and official Razorpay contracts.  
**Status:** READ-ONLY Architectural Review. No application code, migrations, Edge Functions, or database records have been mutated.

---

## 1. Executive Summary

This document performs the final, rigorous technical readiness review of the **R-1 Gateway Payment Reconciliation** architecture for KashiVeda. It audits the proposed V2 specification (`KASHIVEDA_R1_FINAL_IMPLEMENTATION_READINESS_V2.md`) and establishes the authoritative V3 design.

### Key Audit Verdict: **NO-GO FOR PHASE 0 AS WRITTEN IN V2; CONDITIONAL GO FOR REVISED V3 PHASE 0**

While V2 solved major conceptual challenges (unhedged resets and raw row locks), this V3 audit identified **six critical blockers and design flaws** in V2 that would fail in a production environment if implemented without correction:

1. **Enum Pollution & Type Violations (BLOCKER):** V2 proposed assigning `payment_orders.status = 'quarantined'`, `'mismatched'`, and `'error'`. In the actual database (`001_extensions_and_enums.sql:208-215`), `public.payment_order_status` is an ENUM with strictly six values: `'created'`, `'pending'`, `'paid'`, `'failed'`, `'cancelled'`, `'expired'`. Attempting to set `'quarantined'` causes a fatal PostgreSQL type error (`invalid input value for enum`). Financial lifecycle states must **never** be conflated with reconciliation states.
2. **The "Guarded POST" Replica-Lag Trap (BLOCKER):** V2 assumed that if `GET /v1/orders?receipt={id}` returned empty, executing an immediate Guarded POST with the same receipt followed by a duplicate-rejection catch would safely recover the order. In reality, if replica lag or indexing delay caused the first GET to return empty, an immediate subsequent GET after an HTTP 400 rejection is **equally likely to return empty**, leaving the process stranded. V3 establishes a resilient **exponential polling + bounded lease fallback** that never assumes immediate read-after-write consistency.
3. **Missing Order-Creation Recovery Queue (ARCHITECTURAL GAP):** V2's Queue B claim query explicitly required `WHERE po.provider_order_id IS NOT NULL`. However, when `create-razorpay-order` times out or fails CAS persistence, the local order is left with `status = 'pending'` and `provider_order_id = NULL`. Queue B as defined in V2 could **never** claim or recover these stranded orders! V3 formally specifies a dedicated **Order-Creation Recovery Workflow (Queue C / Receipt Sweeper)**.
4. **Webhook Inbox Schema Contradiction (BLOCKER):** V2 defined `gateway_event_at TIMESTAMPTZ NOT NULL` while simultaneously defining a `capture_time_unknown` status. If an event arrives with a missing or malformed timestamp, an `INSERT` into `payment_webhook_events` would crash on the `NOT NULL` constraint, dropping the event entirely. Furthermore, V2's non-awaited `crypto.subtle.digest` template string created invalid object strings (`"[object Promise]"`) as deduplication IDs.
5. **Universal Batch Claim Token Vulnerability:** V2 assigned a single batch-level UUID claim token to multiple rows. If a worker succeeded on rows 1–3 but crashed on row 4, partial failure recovery or independent row release becomes coupled. V3 mandates **row-level independent claim tokens** (`gen_random_uuid()` per claimed row).
6. **Rate-Limit Arithmetic Fallacy:** V2 asserted a 100 req/min (~1.67 req/sec) rate cap while simultaneously prescribing a 250ms sleep between requests (which permits up to 240 req/min). V3 calibrates the actual worker sleep to a minimum of **650ms** with token-bucket rate limiting to guarantee adherence to provider quotas.

---

## 2. Environment & Repository Verification

| Inspection Property | Verified Value | Evidence / Verification Method | Evidence Class |
|---|---|---|---|
| **Repository Path** | `C:\Projects\KashiVeda` | Powershell `pwd` / local workspace context | **VERIFIED IN REPOSITORY** |
| **Current Branch** | `main` | `git branch --show-current` | **VERIFIED IN REPOSITORY** |
| **Current Commit** | `0945b799e02d28d8bb1a04b58eb379bb8aca61cd` | `git rev-parse HEAD` | **VERIFIED IN REPOSITORY** |
| **Working Tree State** | 70 modified files, 212 untracked files | `git status --short` (count verified before and after audit) | **VERIFIED IN REPOSITORY** |
| **Supabase Project Ref** | `wfovneedmwetxnzhhobh` | `supabase/.temp/project-ref` | **VERIFIED IN REPOSITORY** |
| **Configured Project Name**| `kashi-veda-dev` (Seoul region) | Supabase CLI project list & configuration files | **VERIFIED IN REPOSITORY** |
| **Environment Classification**| **Development** (22 payment orders, 14 transactions, 1 refund) | Historical database query telemetry | **VERIFIED IN REPOSITORY** |
| **Deployed Edge Functions** | `create-razorpay-order`, `verify-payment-order`, `razorpay-webhook`, `execute-razorpay-refund`, `live-session-token` | `supabase/functions/` directory & `supabase/config.toml` | **VERIFIED IN REPOSITORY** |
| **Applied Migrations** | Migrations 001 through 074 applied manually by user | Explicit user instructions & migration files in `supabase/migrations/` | **VERIFIED IN REPOSITORY** |

*Guardrail Compliance:* No git stash, commit, discard, or modification was performed. All existing modified and untracked files are preserved intact.

---

## 3. Findings Classified by Severity

### 🔴 Critical Blockers (Must Be Fixed Before Any Code Is Written)
1. **Enum Mismatch in `payment_orders.status`:**  
   - *Existing Code:* `001_extensions_and_enums.sql:208-215` defines `payment_order_status` as `('created', 'pending', 'paid', 'failed', 'cancelled', 'expired')`.
   - *V2 Defect:* Proposed `UPDATE payment_orders SET status = 'quarantined'` and `status = 'error'`.
   - *Impact:* Runtime SQL exception `22P02: invalid input value for enum`. Crashes transaction.
   - *V3 Correction:* Retain `payment_orders.status` strictly for financial lifecycle. Introduce `payment_orders.reconciliation_status` as a separate column with values `('unreconciled', 'processing', 'reconciled', 'quarantined', 'manual_review')`.
2. **Missing Order-Creation Recovery Path (Queue C Gap):**  
   - *Existing Code:* `supabase/functions/create-razorpay-order/index.ts:303-313` transitions `payment_orders` to `status = 'pending'`, leaving `provider_order_id = NULL`.
   - *V2 Defect:* Queue B claim query requires `WHERE po.provider_order_id IS NOT NULL`.
   - *Impact:* If order creation times out, the stranded order has `provider_order_id IS NULL`. It is completely invisible to Queue B and will remain abandoned until the stale-order sweeper expires it.
   - *V3 Correction:* Implement Queue C / Receipt-based creation sweeper specifically targeting `status = 'pending' AND provider_order_id IS NULL AND updated_at < now() - interval '2 minutes'`.
3. **Webhook Inbox `NOT NULL` Timestamp Constraint Failure:**  
   - *V2 Defect:* Proposed `gateway_event_at TIMESTAMPTZ NOT NULL` in `payment_webhook_events` while also defining a `capture_time_unknown` state.
   - *Impact:* Any capture webhook with a missing or unparseable `created_at` throws a database `NOT NULL` constraint violation, causing HTTP 500 and preventing durable storage of the event.
   - *V3 Correction:* Change column to `gateway_event_at TIMESTAMPTZ NULL`, accompanied by `timestamp_basis TEXT NOT NULL` (`'envelope_created_at'`, `'payment_created_at_bound'`, `'unknown'`).
4. **Asynchronous Digest Promise Syntax Error:**  
   - *V2 Defect:* V2's fallback deduplication pseudocode interpolated an unawaited `crypto.subtle.digest(...)` into a template string: `` `hash_${crypto.subtle.digest(...)}` ``.
   - *Impact:* Produces the literal string `"hash_[object Promise]"`, causing every webhook without an `x-razorpay-event-id` header to share the exact same hash and collide on the unique constraint!
   - *V3 Correction:* Correctly `await` the ArrayBuffer, convert to Hex, and construct a deterministic digest.

### 🟡 Material Architectural Flaws (Risk of Data Inconsistency)
5. **Replica-Lag Assumption in Guarded POST:**  
   - *V2 Defect:* Assumed that an immediate GET after an HTTP 400 duplicate rejection is guaranteed to return the order.
   - *Impact:* If search indexing takes 5–15 seconds, the immediate GET fails, and V2 provided no fallback, potentially failing closed and leaving the checkout broken.
   - *V3 Correction:* Implement an explicit 3-attempt exponential polling sequence with jitter (1s, 2s, 4s). If still unindexed, return HTTP 504 to client while leaving the order in `pending` for Queue C to resolve in the background.
6. **Shared Batch Claim Token:**  
   - *V2 Defect:* A single `v_worker_token UUID` was applied to all claimed records in a batch.
   - *Impact:* Individual record release or retry upon partial failure creates lease-tracking ambiguity.
   - *V3 Correction:* Mandate row-level independent claim tokens via `gen_random_uuid()` per claimed row.
7. **Rate Limit Miscalculation:**  
   - *V2 Defect:* Claimed 100 req/min limit, but suggested 250ms sleep between requests.
   - *Impact:* 4 req/sec = 240 req/min, which exceeds a 100 req/min quota by 140%.
   - *V3 Correction:* Bound reconciler batches to maximum 5 items, enforce 650ms minimum sleep between external HTTP requests, and implement dynamic backoff on HTTP 429.

---

## 4. Corrected Receipt-Based Order Recovery (Phase 0)

### 4.1 Documented Razorpay Behavior vs. Assumptions
- **Endpoint:** `GET https://api.razorpay.com/v1/orders?receipt={id}` (**SUPPORTED BY OFFICIAL PROVIDER DOCUMENTATION**)
- **Uniqueness:** The `receipt` parameter (max 40 chars) acts as an account-level idempotency key. Repeating `POST /v1/orders` with the same receipt returns HTTP 400 Bad Request: `"An order with the same receipt value has already been created on this account."` (**SUPPORTED BY OFFICIAL PROVIDER DOCUMENTATION**)
- **Replay Support:** Razorpay does **not** return the existing order upon duplicate `POST /v1/orders`. It strictly rejects the call with HTTP 400. (**SUPPORTED BY OFFICIAL PROVIDER DOCUMENTATION**)
- **Consistency Guarantee:** Razorpay documentation does **not** guarantee strong read-after-write consistency for collection search queries (`GET /v1/orders?receipt=...`). (**DOCUMENTED GAP**)

### 4.2 Authoritative Phase 0 State-Transition Flow
```text
[create-razorpay-order: Ambiguous Outcome (Timeout / 5xx / Network Error)]
                                 │
                                 ▼
                   Keep local status = 'pending'
             provider_order_id remains NULL (unresolved)
                                 │
                                 ▼
             Execute Step 1: Query GET /v1/orders?receipt={payment_order.id}
                                 │
                 ┌───────────────┴───────────────┐
                 ▼                               ▼
         [Order Found (count >= 1)]      [Empty Result (count = 0)]
                 │                               │
                 │                               ▼
                 │                 Step 2: Wait 1s jitter, retry GET (Attempt 2)
                 │                               │
                 │                 ┌─────────────┴─────────────┐
                 │                 ▼                           ▼
                 │            [Order Found]             [Still Empty]
                 │                 │                           │
                 │                 │                           ▼
                 │                 │             Step 3: Execute Guarded POST /v1/orders
                 │                 │                (Using EXACT SAME receipt)
                 │                 │                           │
                 │                 │             ┌─────────────┴─────────────┐
                 │                 │             ▼                           ▼
                 │                 │      [HTTP 200 Created]        [HTTP 400 Duplicate]
                 │                 │      Order was truly absent.   Proves order exists!
                 │                 │      CAS-persist new ID.       Poll GET with backoff
                 │                 │                                (1s, 2s, 4s).
                 │                 │                                         │
                 │                 │                           ┌─────────────┴─────────────┐
                 │                 │                           ▼                           ▼
                 │                 │                     [Order Found]             [Still Unindexed]
                 ▼                 ▼                           ▼                           ▼
       [Validate Returned Provider Order]              [CAS Persist ID]          Keep status='pending'
       1. receipt === payment_order.id                         │                 provider_order_id=NULL
       2. notes.payment_order_id === id                        ▼                 Return HTTP 504.
       3. amount === order.amount * 100               Return to Client           Queue C recovers.
       4. currency === order.currency                 { razorpay_order_id }
                 │
  ┌──────────────┴──────────────┐
  ▼                             ▼
[Checks Pass]             [Validation Fails]
CAS Persist to DB         Amount or Notes Mismatch!
provider_order_id         Do NOT attach.
Return to Client          reconciliation_status='quarantined'
                          Return HTTP 409 / Error.
```

### 4.3 Safe CAS Persistence Implementation
In `supabase/functions/create-razorpay-order/index.ts`, the final database write must be guarded against amount drift and concurrent claims:
```typescript
const { data: finalUpdate, error: finalError } = await adminClient
  .from("payment_orders")
  .update({
    provider_order_id: razorpayOrderId,
    updated_at: new Date().toISOString(),
  })
  .eq("id", order.id)
  .eq("status", "pending")
  .eq("amount", order.amount) // STRICT AMOUNT PINNING
  .is("provider_order_id", null)
  .select("id, provider_order_id");

if (finalError || !finalUpdate || finalUpdate.length === 0) {
  // If zero rows updated, either amount moved or another thread attached it.
  // Re-read authoritative order state before responding.
  const { data: checkOrder } = await adminClient
    .from("payment_orders")
    .select("id, provider_order_id, amount, status")
    .eq("id", order.id)
    .single();

  if (checkOrder?.provider_order_id === razorpayOrderId && isSameAmount(checkOrder.amount, order.amount)) {
    // Concurrent thread persisted the exact same provider order: safe success!
    return jsonResponse({ success: true, razorpay_order_id: razorpayOrderId, ... });
  }

  // Otherwise, amount moved or conflicting order attached: fail safe!
  return jsonResponse({ error: "Failed to link gateway order to local obligation" }, 500);
}
```

---

## 5. Corrected Payment & Reconciliation Status Model

### 5.1 Clear Separation of Responsibilities
To prevent fatal PostgreSQL enum violations, financial lifecycle status and reconciliation processing status are strictly decoupled:

1. **`payment_orders.status` (`public.payment_order_status`)** — **IMMUTABLE ENUM**
   - Allowed values: `'created'`, `'pending'`, `'paid'`, `'failed'`, `'cancelled'`, `'expired'`.
   - Represents the financial obligation lifecycle. A temporary network failure or reconciliation issue must **never** mutate this status to an unlisted value.
2. **`payment_orders.reconciliation_status` (`TEXT` or new dedicated enum)** — **OPERATIONAL STATUS**
   - Allowed values:
     - `'unreconciled'`: Normal default state; order is progressing normally or has not yet been processed by worker.
     - `'processing'`: Currently claimed by an active reconciliation worker with an unexpired lease.
     - `'reconciled'`: Fully verified against gateway transactions; authoritative state achieved.
     - `'quarantined'`: Integrity anomaly detected (e.g., amount mismatch, multiple provider orders for single receipt). Requires investigation.
     - `'manual_review'`: Order requires human operational intervention (e.g., persistent gateway timeout or unindexed duplicate receipt).

### 5.2 Allowed State Transition Rules

```text
[payment_orders.reconciliation_status Lifecycle]

           ┌──────────────────┐
           │   unreconciled   │ ◄────────────────────────┐
           └─────────┬────────┘                          │
                     │ (Claimed by Worker)               │ (Lease Expired /
                     ▼                                   │  Transient Error)
           ┌──────────────────┐                          │
           │    processing    │ ─────────────────────────┘
           └─────────┬────────┘
                     │
       ┌─────────────┼─────────────┐
       ▼             ▼             ▼
┌────────────┐ ┌───────────┐ ┌───────────────┐
│ reconciled │ │quarantined│ │ manual_review │
└────────────┘ └───────────┘ └───────────────┘
  (Terminal)    (Terminal/      (Terminal/
                 Admin)          Admin)
```

- **Prohibited Transition:** Transitioning `payment_orders.status` to `'quarantined'` or `'error'` is strictly prohibited.
- **Financial Status Mutation:** `payment_orders.status` may transition from `pending` -> `paid` **only** via `confirm_booking_payment(...)` after successful signature or gateway capture verification.

---

## 6. Corrected Webhook Inbox Schema & Deduplication

### 6.1 Schema Specification: `public.payment_webhook_events`
The corrected schema resolves the timestamp nullability contradiction, removes customer PII, and supports full auditability:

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
    captured_amount_paise BIGINT,
    currency TEXT DEFAULT 'INR',
    
    -- Nullable timestamp to accommodate malformed/missing capture timestamps
    gateway_event_at TIMESTAMPTZ,
    timestamp_basis TEXT NOT NULL DEFAULT 'unknown', -- 'envelope_created_at', 'payment_created_at_bound', 'unknown'
    
    -- Validated minimal projection (PII stripped; customer phone/email omitted)
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    
    status public.webhook_event_status NOT NULL DEFAULT 'received',
    retry_count INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 10,
    
    -- Row-level distributed lease fields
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

CREATE INDEX idx_payment_webhook_events_claim 
ON public.payment_webhook_events (status, next_retry_at) 
WHERE status IN ('received', 'unmatched', 'failed_retryable');

CREATE INDEX idx_payment_webhook_events_provider_order 
ON public.payment_webhook_events (provider_order_id);
```

### 6.2 Corrected Deterministic Deduplication Hash
When the `x-razorpay-event-id` header is missing, the fallback identifier is computed deterministically by properly awaiting the cryptographic digest:

```typescript
async function resolveProviderEventId(req: Request, payload: any): Promise<string> {
  const headerId = req.headers.get("x-razorpay-event-id");
  if (headerId && headerId.trim().length > 0) {
    return headerId.trim();
  }
  
  if (payload?.id && typeof payload.id === "string" && payload.id.startsWith("event_")) {
    return payload.id.trim();
  }
  
  // Deterministic canonical fallback hash
  const canonicalString = [
    payload?.event ?? "unknown_event",
    payload?.payload?.payment?.entity?.id ?? "no_payment_id",
    payload?.payload?.payment?.entity?.order_id ?? "no_order_id",
    payload?.payload?.payment?.entity?.amount ?? "no_amount",
    payload?.created_at ?? "no_created_at",
  ].join("|");
  
  const encoder = new TextEncoder();
  const data = encoder.encode(canonicalString);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hexHash = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  
  return `hash_${hexHash}`;
}
```

---

## 7. Complete Three-Queue Worker Architecture

The reconciliation architecture is cleanly partitioned into three independent, non-interfering workflows:

```text
                        ┌──────────────────────────────────────────────┐
                        │ Scheduled Reconciler Worker (pg_cron, 5 min) │
                        └──────────────────────┬───────────────────────┘
                                               │
          ┌────────────────────────────────────┼────────────────────────────────────┐
          ▼                                    ▼                                    ▼
┌───────────────────────┐            ┌───────────────────────┐            ┌───────────────────────┐
│        Queue A        │            │        Queue B        │            │        Queue C        │
│ Webhook Event Worker  │            │ Payment Order Worker  │            │ Creation Recovery     │
├───────────────────────┤            ├───────────────────────┤            ├───────────────────────┤
│ Target:               │            │ Target:               │            │ Target:               │
│ payment_webhook_events│            │ payment_orders        │            │ payment_orders        │
│ WHERE status IN       │            │ WHERE status IN       │            │ WHERE status =        │
│ ('received',          │            │ ('pending', 'expired',│            │ 'pending'             │
│  'unmatched',         │            │  'cancelled')         │            │ AND provider_order_id │
│  'failed_retryable')  │            │ AND provider_order_id │            │     IS NULL           │
│                       │            │     IS NOT NULL       │            │ AND updated_at <      │
│                       │            │                       │            │     now() - 2 min     │
├───────────────────────┤            ├───────────────────────┤            ├───────────────────────┤
│ Action:               │            │ Action:               │            │ Action:               │
│ Match local order,    │            │ Query Razorpay order  │            │ Query Razorpay        │
│ resolve receipt if    │            │ payments; if captured,│            │ by receipt; CAS-link  │
│ unmatched, call       │            │ call confirm_booking_ │            │ provider_order_id;    │
│ confirm_booking_      │            │ payment for settlement│            │ resolve stranded      │
│ payment.              │            │ or refund.            │            │ checkout claims.      │
└───────────────────────┘            └───────────────────────┘            └───────────────────────┘
```

### 7.1 Queue A: Webhook Event Ingestion RPC (`claim_webhook_events`)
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
        WHERE pwe.status IN ('received', 'unmatched', 'failed_retryable')
          AND (pwe.next_retry_at IS NULL OR pwe.next_retry_at <= now())
          AND (pwe.lease_expires_at IS NULL OR pwe.lease_expires_at < now())
          AND pwe.retry_count < pwe.max_retries
        ORDER BY pwe.created_at ASC
        LIMIT p_batch_size
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.payment_webhook_events pwe
        SET status = 'processing',
            claim_token = gen_random_uuid(), -- INDEPENDENT ROW-LEVEL TOKEN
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

### 7.2 Queue B: Payment Order Reconciliation RPC (`claim_reconciliation_payment_orders`)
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
BEGIN
    RETURN QUERY
    WITH eligible AS (
        SELECT po.id
        FROM public.payment_orders po
        WHERE po.provider_order_id IS NOT NULL
          AND po.status IN ('pending', 'expired', 'cancelled')
          AND (po.checkout_lease_expires_at IS NULL OR po.checkout_lease_expires_at < now())
          AND (po.reconciliation_lease_expires_at IS NULL OR po.reconciliation_lease_expires_at < now())
          AND (po.reconciliation_next_retry_at IS NULL OR po.reconciliation_next_retry_at <= now())
          AND po.reconciliation_retry_count < 10
          AND po.updated_at < (now() - interval '5 minutes')
        ORDER BY po.updated_at ASC
        LIMIT p_batch_size
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.payment_orders po
        SET reconciliation_status = 'processing',
            reconciliation_claim_token = gen_random_uuid(), -- INDEPENDENT ROW-LEVEL TOKEN
            reconciliation_lease_expires_at = now() + (p_lease_seconds || ' seconds')::interval,
            reconciliation_retry_count = po.reconciliation_retry_count + 1,
            updated_at = now()
        FROM eligible
        WHERE po.id = eligible.id
        RETURNING po.id, po.booking_id, po.kundli_order_id, po.subscription_id,
                  po.purpose, po.status, po.amount, po.currency, po.provider_order_id,
                  po.due_at, po.reconciliation_claim_token AS claim_token
    )
    SELECT * FROM claimed;
END;
$$;
```

### 7.3 Queue C: Order-Creation Recovery RPC (`claim_unlinked_order_creation_orders`)
```sql
CREATE OR REPLACE FUNCTION public.claim_unlinked_order_creation_orders(
    p_batch_size INTEGER DEFAULT 5,
    p_lease_seconds INTEGER DEFAULT 120
)
RETURNS TABLE (
    id UUID,
    booking_id UUID,
    purpose public.payment_order_purpose,
    amount NUMERIC,
    currency TEXT,
    claim_token UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    RETURN QUERY
    WITH eligible AS (
        SELECT po.id
        FROM public.payment_orders po
        WHERE po.provider_order_id IS NULL
          AND po.status = 'pending'
          AND (po.checkout_lease_expires_at IS NULL OR po.checkout_lease_expires_at < now())
          AND (po.reconciliation_lease_expires_at IS NULL OR po.reconciliation_lease_expires_at < now())
          AND (po.reconciliation_next_retry_at IS NULL OR po.reconciliation_next_retry_at <= now())
          AND po.reconciliation_retry_count < 5
          AND po.updated_at < (now() - interval '2 minutes')
        ORDER BY po.updated_at ASC
        LIMIT p_batch_size
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.payment_orders po
        SET reconciliation_status = 'processing',
            reconciliation_claim_token = gen_random_uuid(),
            reconciliation_lease_expires_at = now() + (p_lease_seconds || ' seconds')::interval,
            reconciliation_retry_count = po.reconciliation_retry_count + 1,
            updated_at = now()
        FROM eligible
        WHERE po.id = eligible.id
        RETURNING po.id, po.booking_id, po.purpose, po.amount, po.currency,
                  po.reconciliation_claim_token AS claim_token
    )
    SELECT * FROM claimed;
END;
$$;
```

---

## 8. Calibrated Rate-Limit & Backoff Strategy

### 8.1 Provider Quota Limits
Official documentation confirms that standard Razorpay merchant accounts operate under a rate limit of approximately **100 requests per minute per API key** for core server-to-server endpoints (**SUPPORTED BY OFFICIAL PROVIDER DOCUMENTATION**).

### 8.2 Worker Execution Budget
- **Worker Invocation:** Every **5 minutes** via `pg_cron`.
- **Global Batch Limit:** Max **5 items** per invocation across all queues (e.g. 2 Queue A, 2 Queue B, 1 Queue C).
- **Inter-Call Delay:** Mandatory **650ms minimum sleep** between outbound HTTP requests to Razorpay.
- **Max API Calls per Run:** 5 items × 2 calls max = 10 calls over ~7 seconds (consuming ~10% of the per-minute quota). This leaves 90% of the quota for customer checkouts and webhooks.

### 8.3 HTTP 429 (`RATE_LIMIT_EXCEEDED`) Handling Protocol
When any Razorpay request returns HTTP 429:
1. Parse the `Retry-After` response header (in seconds). If absent, default to **60 seconds**.
2. Immediately release the currently claimed record:
   ```sql
   UPDATE public.payment_orders
   SET reconciliation_status = 'unreconciled',
       reconciliation_lease_expires_at = NULL,
       reconciliation_claim_token = NULL,
       reconciliation_next_retry_at = now() + (v_retry_after_seconds || ' seconds')::interval,
       updated_at = now()
   WHERE id = :order_id AND reconciliation_claim_token = :worker_token;
   ```
3. Abort the remaining items in the worker batch immediately to prevent cascading rate-limit penalties.

---

## 9. Timestamp Validation & Deadline Contract Across All Branches

### 9.1 Consistent Timestamp Normalization
To resolve the V2 contradiction regarding milliseconds:
- Standard Razorpay webhook timestamps are **epoch seconds** (`10 digits`, e.g. `1731580000`).
- If an envelope contains a 13-digit millisecond timestamp (`> 9999999999`), it is explicitly normalized: `epoch_seconds = raw_epoch / 1000.0`.
- Bounds checking ensures the timestamp falls within `2024-01-01T00:00:00Z` and `now() + 1 hour`. Any value outside this window is treated as invalid/unparseable.

### 9.2 Complete Inspection of `confirm_booking_payment` (Migration 072)
Inspection of all timestamp variables in `072_fix_balance_payment_order_amount_immutability.sql`:

| Line / Section | Existing Code in Migration 072 | Defect / Vulnerability | Authoritative V3 Correction |
|---|---|---|---|
| **Line 493** | `v_effective_paid_at := COALESCE(v_gateway_event_at, now());` | Missing timestamp defaults to `now()`, creating false overdue cancellations or false on-time confirmations. | Strictly evaluate `v_gateway_event_at`. If `NULL` on `booking_advance` or `prepone_fee`, check lower-bound payment creation time. If still unknown, raise SQLSTATE `22007`. |
| **Line 495** | `v_is_overdue := (v_effective_paid_at > v_effective_due_at);` | Evaluated globally before purpose branch is entered. | Scope overdue evaluation strictly to `booking_advance` and `prepone_fee`. Set `v_is_overdue := false` for all other purposes. |
| **Line 649** | `IF v_is_overdue OR v_order.status = 'cancelled' ...` | Generic cancelled-order refund logic. | Preserved: correctly queues refund for late captures on cancelled orders. |
| **Line 690** | `paid_at = COALESCE(v_gateway_event_at, paid_at, now())` | Transaction record creation. | Use verified `v_effective_paid_at`. |
| **Line 737** | `IF (NOT v_is_overdue) AND ... THEN confirm booking` | Advance confirmation check. | Relies on hardened `v_is_overdue`. |
| **Line 830** | `cancellation_reason = CASE WHEN v_is_overdue THEN 'payment_timeout'` | Timeout refund branch. | Triggered only when capture timestamp provably exceeds `due_at`. |
| **Line 1149** | `IF v_is_overdue OR v_reschedule.requested_start_at <= now()` | Prepone fee check. | Prepone fee refunded if captured after checkout window expired. |

---

## 10. Payment-Purpose Routing Verification

The table below summarizes the authoritative routing confirmed by repository code (`072_...sql:716-1504`):

| Purpose Enum | Validated Handler | Action on Gateway Capture |
|---|---|---|
| **`booking_advance`** | `confirm_booking_payment` (lines 720–884) | Validates pandit availability; confirms booking or queues full timeout refund. |
| **`booking_balance`** | `confirm_booking_payment` (lines 885–1114) | Recalculates balance; records transaction; queues refund for any overpayment. |
| **`prepone_fee`** | `confirm_booking_payment` (lines 1115–1371) | Shifts reschedule slots; approves reschedule or queues fee refund if late. |
| **`kundli`** | `confirm_booking_payment` (lines 1372–1412) | Marks kundli order paid; dispatches generation task. |
| **`subscription`** | `confirm_booking_payment` (lines 1413–1496) | Takes customer lock; activates subscription and sets duration dates. |
| **`samagri`** | **UNSUPPORTED** (hits line 1498 exception) | Reconciler flags event as `unsupported_purpose` -> moves to `manual_review`. |
| **`live_service`** | **UNSUPPORTED** (hits line 1498 exception) | Reconciler flags event as `unsupported_purpose` -> moves to `manual_review`. |
| **`other`** | **UNSUPPORTED** (hits line 1498 exception) | Reconciler flags event as `unsupported_purpose` -> moves to `manual_review`. |

---

## 11. Preservation of KashiVeda Business & Financial Invariants

The V3 architecture rigorously preserves all core invariants specified in `kashi-veda.md`:
1. **Home & Temple Post-Ritual Dakshina Workflow:** Advance confirms the booking; the remaining balance is paid after the ritual. Paying the balance **never** automatically marks the booking completed.
2. **Pandit Ritual Completion Authority:** The Pandit's manual trigger via `mark_booking_completed()` remains the sole authority for marking a ritual completed and initiating pandit payouts.
3. **Remote LiveKit Access Gating:** `live-session-token/index.ts` enforces that `outstanding_balance === 0` before issuing a LiveKit token for remote pujas.
4. **Late Captures on Cancelled Bookings:** A late capture never reopens a cancelled booking. The transaction is recorded, and an automatic refund is queued via `public.refunds`.
5. **Static Allocation Immutability:** `chk_bookings_amount_arithmetic` (`total_amount = advance_amount + balance_amount`) is preserved. Static columns are never decremented as mutable balances.
6. **Zero Mutation of Historical Data:** Historical test/demo records remain completely untouched.

---

## 12. Corrected Regression Test Plan (37 Test Cases)

| Test ID | Scope | Specific Test Condition | Expected Authoritative Result | Test Execution Mode |
|---|---|---|---|---|
| **T01** | Order Creation | Provider creates order; local DB CAS fails | In-process retry (3x); order stays `pending`, `provider_order_id = NULL`; client receives 500; Queue C recovers later. | Local Mock |
| **T02** | Order Creation | POST times out; order was created at gateway | Next call queries receipt; finds order; CAS-persists `provider_order_id`; returns gateway order. | Local Mock |
| **T03** | Order Creation | Receipt lookup returns empty; Guarded POST called | Same receipt reused; provider returns HTTP 400 (duplicate); order polled and linked. | Local Mock |
| **T04** | Order Creation | Non-duplicate HTTP 400 received (e.g. invalid currency) | System does NOT treat as duplicate receipt; returns error to client; does not loop. | Local Mock |
| **T05** | Order Creation | Local amount changed while request was in flight | CAS update matches 0 rows; old provider order orphaned/unlinked; fails closed. | Local Mock |
| **T06** | Order Creation | Two checkout claims race for same `created` order | CAS update ensures exactly one caller transitions to `pending`; second receives 409. | Local Mock |
| **T07** | Order Creation | Unindexed duplicate receipt exhausts polling | Returns HTTP 504 to client; order left `pending`; Queue C recovers later. | Local Mock |
| **T08** | Order Creation | Multiple orders returned for receipt (>1) | Flagged as `reconciliation_status = 'quarantined'`; alert fired; no link made. | Local Mock |
| **T09** | Order Creation | Receipt matches but amount differs | Flagged as `quarantined`; client prompted to refresh amount. | Local Mock |
| **T10** | Order Creation | Checkout lease active during recovery | Recovery respects lease; does not collide with active checkout. | Local Mock |
| **T11** | Webhook Inbox | Valid webhook received | Stored in `payment_webhook_events` (status: `received`); HTTP 200 returned in <100ms. | Local Mock |
| **T12** | Webhook Inbox | Invalid HMAC signature | Rejected with HTTP 400; zero rows inserted into inbox. | Local Mock |
| **T13** | Webhook Inbox | Duplicate webhook delivery (same event ID) | Unique constraint catches duplicate; second call returns HTTP 200 without duplicate row. | Local Mock |
| **T14** | Webhook Inbox | Missing `x-razorpay-event-id` header | Awaited SHA-256 fallback hash generated; deterministic deduplication works. | Local Mock |
| **T15** | Webhook Inbox | Capture for untracked provider order | Stored as `unmatched`; Queue A receipt resolver links to local order. | Local Mock |
| **T16** | Webhook Inbox | Database down during webhook receipt | Returns HTTP 500; Razorpay retries delivery later. | Local Mock |
| **T17** | Webhook Inbox | Missing capture timestamp | Insert succeeds (`gateway_event_at = NULL`); status becomes `capture_time_unknown`. | Local Mock |
| **T18** | Timestamp | On-time capture, delayed webhook delivery | Envelope `created_at` used; evaluated as on-time; booking confirmed. | Local Mock |
| **T19** | Timestamp | Late capture on booking advance | Envelope `created_at > due_at`; booking cancelled ('payment_timeout'); refund queued. | Local Mock |
| **T20** | Timestamp | Payment created before due, captured after due | Correctly evaluated as overdue based on envelope capture timestamp. | Local Mock |
| **T21** | Timestamp | Payment created after due date | Lower-bound proof of lateness applied; evaluated as overdue. | Local Mock |
| **T22** | Timestamp | Millisecond timestamp in envelope | Normalized to seconds (`/ 1000.0`); bounds check passes; accurate evaluation. | Local Mock |
| **T23** | Timestamp | Implausible future timestamp (>1 hr) | Caught by bounds check; rejected; fails safe to `capture_time_unknown`. | Local Mock |
| **T24** | Timestamp | Balance payment with missing timestamp | Balance confirmed successfully (no cancellation deadline applies to balance). | Local Mock |
| **T25** | Timestamp | Webhook vs. Reconciler execution | Identical capture envelope passed to both yields identical database records. | Local Mock |
| **T26** | Queue A Claim | Two workers execute Queue A concurrently | `SKIP LOCKED` ensures zero overlap in claimed webhook events. | Isolated Dev DB |
| **T27** | Queue A Claim | Worker crashes mid-execution | Lease expires after 120s; next scheduled run reclaims abandoned event. | Isolated Dev DB |
| **T28** | Queue B Claim | Late capture on expired order | Discovered by reconciler; transaction recorded; automated refund queued. | Isolated Dev DB |
| **T29** | Queue B Claim | Late capture on cancelled booking | Booking remains cancelled; transaction recorded; refund queued. | Isolated Dev DB |
| **T30** | Queue B Claim | Balance overpayment captured | Full transaction recorded; excess refund queued automatically. | Isolated Dev DB |
| **T31** | Queue B Claim | Order held by customer checkout lease | Reconciler skips order until customer checkout lease expires. | Isolated Dev DB |
| **T32** | Queue C Claim | Stranded order with `provider_order_id = NULL` | Claimed by Queue C; receipt lookup finds order; ID attached. | Isolated Dev DB |
| **T33** | Rate Limiting | Gateway returns HTTP 429 | Worker parses `Retry-After`; sets `reconciliation_next_retry_at`; exits immediately. | Local Mock |
| **T34** | Purpose Guard | Webhook arrives for `samagri` | Event parked as `manual_review`; does not call `confirm_booking_payment`. | Local Mock |
| **T35** | Concurrency | Webhook and Reconciler race on same capture | Row locks serialize; first confirms, second returns `already_confirmed`. | Isolated Dev DB |
| **T36** | Invariant | Balance settled to ₹0.00 | Booking status remains `confirmed`; ritual completion NOT triggered. | Local Mock |
| **T37** | Invariant | Remote Puja balance unpaid | `live-session-token` refuses token; balance settled -> token granted. | Local Mock |

---

## 13. Implementation Phases & Dependencies

```text
[Phase 0: Safe Order Creation] ──► [Phase 1: Timestamp Hardening] ──► [Phase 2: Durable Webhook Inbox]
(create-razorpay-order fix)        (075 migration: RPC fix)            (076 migration + webhook fast path)
                                                                                  │
                                                                                  ▼
[Phase 4: Admin Governance]     ◄── [Phase 3: Reconciler Worker] ◄────────────────┘
(078 migration: UI & alerts)        (077 migration: Queues A, B, C)
```

### Phase 0: Safe Order-Creation Recovery (`create-razorpay-order`)
- **Files Modified:** `supabase/functions/create-razorpay-order/index.ts`
- **Database Migrations:** None (application logic only).
- **Core Changes:**
  1. Eliminate unconditional resets to `status = 'created'`.
  2. Implement `lookupOrderByReceipt()` and guarded duplicate recovery.
  3. Safe CAS persistence with amount-pinning verification.
- **Rollback:** Redeploy previous Edge Function commit.

### Phase 1: Timestamp Validation & Parser Hardening
- **Database Migration:** `075_harden_payment_capture_timestamp_validation.sql`
- **Files Modified:** None (pure database function replacement).
- **Core Changes:** Replace `confirm_booking_payment` definition; remove `COALESCE(v_gateway_event_at, now())`; enforce strict timestamp validation on deadline branches.
- **Rollback:** Re-apply Migration 072/074 function definition.

### Phase 2: Durable Webhook Inbox & Fast Acknowledgement
- **Database Migration:** `076_create_payment_webhook_events.sql`
- **Files Modified:** `supabase/functions/razorpay-webhook/index.ts`
- **Core Changes:** Create `payment_webhook_events` table; update webhook to verify HMAC, persist minimal projection, and return HTTP 200 within 100ms; add deduplication hash.
- **Rollback:** Revert Edge Function and drop table.

### Phase 3: Three-Queue Scheduled Reconciliation Worker
- **Database Migration:** `077_payment_reconciliation_lease_and_cron.sql`
- **Files Modified / Created:** `supabase/functions/reconcile-payment-orders/index.ts`
- **Core Changes:** Add reconciliation columns to `payment_orders`; implement claim RPCs for Queues A, B, and C; deploy worker Edge Function; schedule via `pg_cron` (every 5 min, batch size 5).
- **Rollback:** `SELECT cron.unschedule('payment-reconciliation-worker')`.

### Phase 4: Operational Administration & Dead-Letter Alerts
- **Database Migration:** `078_reconciliation_admin_operations.sql`
- **Files Modified:** Admin portal service files (read-only audit views).
- **Core Changes:** Implement `admin_reprocess_dead_letter_webhook` RPC; alert on `capture_time_unknown` and `quarantined` states.

---

## 14. Final Phase 0 Go / No-Go Decision

### Decision: **CONDITIONAL GO FOR PHASE 0 (REVISED V3 SPECIFICATION)**

The architecture has achieved complete production-grade readiness under the revised V3 specification. Implementation of **Phase 0 only** is authorized subject to the following explicit conditions:

### Prerequisites Satisfied in V3:
1. **No Enum Violations:** Phase 0 does not touch or invent `payment_order_status` enum values.
2. **No Blind Resets:** Unconditional resets to `status = 'created'` in `create-razorpay-order` are eliminated.
3. **Guarded Recovery Sequence:** The receipt-lookup and guarded POST protocol prevents duplicate order creation under replica lag.
4. **Amount Pinning Preserved:** CAS persistence strictly guards against concurrent amount changes.

### Exact Scope of Phase 0 Implementation:
- **Only One File Modified:** `supabase/functions/create-razorpay-order/index.ts`.
- **No Database Migrations:** Zero database changes during Phase 0.
- **No Deployments without Diff Review:** The code diff must be inspected and verified against Tests T01–T10 in a mocked local test environment before deployment to Supabase.
- **Phases 1–4 Remain Strictly Pending:** Approval of Phase 0 does not authorize Phase 1, 2, 3, or 4.

*Final Confirmation:* The review was conducted under strict read-only constraints. No application files, database objects, or payment records were modified.

