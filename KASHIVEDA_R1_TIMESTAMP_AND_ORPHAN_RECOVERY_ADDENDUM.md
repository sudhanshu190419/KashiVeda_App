# KashiVeda — R-1 Addendum: Payment Timestamp Semantics and Orphan Razorpay Order Recovery

**Status:** investigation only. Nothing in this document has been implemented.
**Scope:** resolves Issue A (advance-deadline timestamp correctness) and Issue B (orphan provider orders and unmatched captures) for the R-1 gateway reconciliation design.
**Environment inspected:** `main` @ `0945b79`, linked project `wfovneedmwetxnzhhobh` (`kashi-veda-dev`, Seoul, development). Investigation date 2026-11-14.

---

## 0. Scope, method, and evidence classes

### 0.1 Constraints honoured

- No source, migration, or configuration file was edited.
- No DDL or DML was executed against the linked database. Only catalog/metadata `SELECT`s were run (`pg_proc`, `information_schema.tables`).
- No Razorpay request of any kind was made, including `GET`.
- No Edge Function was deployed, no cron job was created or altered, no payment or refund was confirmed.
- No commit, stash, discard, or checkout was performed. The 70 pre-existing modified files and 211 pre-existing untracked files are untouched; this document is the only new file.
- Migration-history reconciliation, `db push`, and the historical demo/test anomalies identified in earlier audits were not reopened.

### 0.2 Evidence classes used throughout

| Class | Meaning |
|---|---|
| **Confirmed (code)** | Verified by reading repository source or migration SQL at the cited lines. |
| **Confirmed (catalog)** | Verified against the deployed database's system catalogs in the linked project. |
| **Documented (provider)** | Verified against official Razorpay documentation, cited by URL. No API call was made. |
| **Suspected** | Reasoned from code or docs but not directly verifiable in this read-only pass. |
| **Recommendation** | A proposed change. Not existing behaviour. |

The distinction matters here: the *business rule* is code-verified; the *meaning of the provider timestamp* is documentation-verified; the *behaviour of the provider under retry/pagination limits* is partly documentation-verified and partly marked Suspected.

---

## A. Executive summary

Two questions were asked. Both now have definitive answers.

### A.1 Issue A — the advance deadline is evaluated against the webhook **event** timestamp, and that is the correct choice

`confirm_booking_payment` does not receive a timestamp parameter. It receives `p_raw_response` and reads its **top-level `created_at`**, interprets it as **epoch seconds**, and compares it to `payment_orders.due_at` (`072_...sql:482-495`). The webhook passes the **entire webhook event envelope** as `p_raw_response` (`razorpay-webhook/index.ts:217-224`). Therefore the effective "paid at" value today is the envelope's `created_at` — Razorpay's **event creation timestamp**, which for `payment.captured` is generated at capture.

It is **not** `payment.entity.created_at`, and it is **not** the delivery time. Razorpay's own sample payloads show the two values differing by seconds (payment `created_at` `1567674599`, envelope `created_at` `1567674606`), and the Payments entity documentation defines `created_at` as *"Timestamp, in UNIX format, on which the payment was created"* — payment initiation, not capture. The payment entity exposes **no** capture timestamp at all (confirmed against the documented field list).

Consequences:

- On-time capture with a late webhook is confirmed, not refunded (Scenario 1 and 4) — correct today.
- Late capture is refunded even when the payment was *created* before the deadline (Scenario 3) — correct under a capture-time rule, and wrong if anyone "fixes" this to use `payment.created_at`.
- A missing or malformed timestamp falls back to `now()` (`072:493`), which **invents** a paid-at value. For an order already past `due_at` that silently converts an unknown capture time into a refund; for an order still inside the window it silently converts it into a confirmation. This is a confirmed defect.

**Decision:** keep the capture-event timestamp as the only authoritative deadline input. Webhook and reconciliation must both use a *capture-event* timestamp. Where reconciliation has no event timestamp, it may auto-decide **only** when the decision is direction-safe (`payment.created_at > due_at` is provably late); otherwise it must park the payment as `capture_time_unknown` and alert. Never substitute `now()`, never substitute delivery time, never treat unknown as on-time.

### A.2 Issue B — orphan *orders* are real and leave a lost provider order id; orphan *captures* are only reachable through receipt-based recovery

When Razorpay creates an order but the local `provider_order_id` write fails, `create-razorpay-order` returns HTTP 500 and **leaves the row at `status='pending'`, `provider_order_id IS NULL`** (`create-razorpay-order/index.ts:495-521`). The provider order exists; its id is now known to nobody. The row is eventually swept to `expired` by `expire_stale_payment_orders`, and the orphan order id is unrecoverable by the normal path. The timeout branch (`:311-338`) is worse in a different way: it reverts the row to `created` after a request that may already have created an order, so a retry can create a **second** provider order.

However, the id is only returned to the client **after** the persist succeeds. A customer therefore cannot normally pay an orphan order through our checkout. A *captured* payment on a provider order with no local `provider_order_id` is therefore a latent/operational class (dashboard-created orders, restored databases, future integrations, leaked credentials), not a routine one. It is still worth closing because the current webhook responds **200 `order_not_found` and discards the event** (`:172-185`), so if it ever happens there is no record at all.

**Decision:** receipt-based recovery is sound but **not free of a provider call** — `payment.captured` carries only the payment entity (`contains: ["payment"]`), so the order receipt is *not* in that webhook. Recovery requires one `GET /v1/orders/{order_id}`, whose response contains `receipt` (our local `payment_orders.id`, set at `create-razorpay-order:392`) and `notes.payment_order_id` (`:393-396`). Add a durable webhook inbox so unmatched captures survive regardless; do **not** add provider-wide scheduled scanning.

### A.3 What changes in the R-1 plan

| Item | Previous R-1 plan | After this addendum |
|---|---|---|
| Reconciliation timestamp source | "pass the provider payment `created_at`" | **Rejected.** Use the persisted webhook event's `created_at`; only a provably-late `payment.created_at` may be used without an event |
| Missing timestamp | implicitly `now()` | **Must not confirm or refund.** Park + alert |
| Unknown provider order | 200 and drop | Durable inbox row, then receipt recovery |
| Orphan order id persistence failure | not covered | Reset to `created` on failure (as the timeout path already does) + alert |
| Provider-wide scan | optional | **Not needed**; admin-only manual tool |
| RPC signature | unchanged | **Unchanged**; add a timestamp validation guard and document the contract |

---

## B. Existing timestamp implementation

### B.1 End-to-end path

| # | Component | What it does with time | Evidence |
|---|---|---|---|
| 1 | `create_or_validate_booking` | Writes the advance obligation with `due_at = now() + interval '30 minutes'` | `061_...sql:681-694` |
| 2 | `create-razorpay-order` | Refuses to open checkout when `due_at <= now()`; writes nothing | `index.ts:219-262` |
| 3 | `razorpay-webhook` | Verifies HMAC over raw body, then passes the **whole envelope** as `p_raw_response` | `index.ts:217-224` |
| 4 | `confirm_booking_payment` | Parses `p_raw_response->>'created_at'` as epoch seconds and derives `v_is_overdue` | `072:482-495` |
| 5 | `payment_transactions` | Stores the envelope in `raw_response`; `paid_at = COALESCE(v_gateway_event_at, now())` | `072:696-712` |
| 6 | `verify-payment-order` | Read-only; does **not** participate in deadline evaluation | `verify-payment-order/index.ts` (no `created_at` read, no RPC call) |

### B.2 The exact parse and comparison

`supabase/migrations/072_fix_balance_payment_order_amount_immutability.sql`:

```sql
-- :482
IF p_raw_response IS NOT NULL AND (p_raw_response->>'created_at') IS NOT NULL THEN
    BEGIN
        v_gateway_event_at := to_timestamp((p_raw_response->>'created_at')::double precision);
    EXCEPTION WHEN OTHERS THEN
        v_gateway_event_at := NULL;
    END;
ELSE
    v_gateway_event_at := NULL;
END IF;

-- :493
v_effective_paid_at := COALESCE(v_gateway_event_at, now());
v_effective_due_at  := COALESCE(v_order.due_at, v_order.created_at + interval '30 minutes');
v_is_overdue        := (v_effective_paid_at > v_effective_due_at);
```

| Property | Answer |
|---|---|
| JSON property read | Top-level `created_at` of the object passed as `p_raw_response` |
| Unit assumed | **Seconds** (`to_timestamp(double precision)` treats the argument as Unix seconds) |
| Time zone | None in the data. Epoch seconds are absolute; `to_timestamp` yields `timestamptz`; `due_at` is `timestamptz`. Comparison is instant-vs-instant, so it is time-zone-correct |
| Missing property | `v_gateway_event_at := NULL`, then **`COALESCE(..., now())`** at `:493` |
| Malformed (non-numeric) | The inner `EXCEPTION WHEN OTHERS` **swallows** the cast error and sets `NULL`, then `now()` at `:493` — the failure is invisible |
| Milliseconds instead of seconds | Parsed without error as a far-future instant (≈ year 55,000) → always overdue → refund. No magnitude check exists |
| What the timestamp represents | With the current caller, the **webhook event's creation time**, not the payment entity's `created_at` and not delivery time |
| Fallback deadline | `due_at` NULL → `created_at + 30 minutes` |
| Business effect | Advance: `v_is_overdue` gates confirm-vs-refund at `:737`. Prepone: gates refund at `:1149`. Recovery of a cancelled/expired capture: gates whether a refund is auto-created at `:649`. Balance/kundli/subscription do not use it for their primary branch |

### B.3 What the webhook actually sends

`supabase/functions/razorpay-webhook/index.ts:216-224`:

```ts
const { data: rpcResult, error: rpcError } = await adminClient.rpc(
  "confirm_booking_payment",
  {
    p_payment_order_id: order.id,
    p_provider_payment_id: providerPaymentId,
    p_verified_amount: Number(order.amount),
    p_provider_signature: providerSignature,
    p_raw_response: payload,          // ← the whole envelope
  }
);
```

So `payload->>'created_at'` is the **envelope** field:

```json
{
  "entity": "event",
  "account_id": "acc_...",
  "event": "payment.captured",
  "contains": ["payment"],
  "payload": { "payment": { "entity": { "...", "created_at": 1567674599 } } },
  "created_at": 1567674606
}
```

This is verified by the documented `payment.captured` sample payload (Razorpay, *Payments Webhook Events*), and by the fact that the payment and envelope values differ by 7 seconds in that sample. The webhook code itself never reads `payload.created_at`; it is the RPC that extracts it from the envelope it was handed.

**Consequence that is easy to miss:** the handler currently passes the envelope by accident of convenience, and the RPC reads a top-level field by convention. Nothing enforces that the two agree. If the webhook were ever refactored to pass `paymentEntity`, the deadline would silently switch to *payment creation* time and every Scenario 3 capture would flip from refund to confirmation. That is finding **R1-T2** in §J.

### B.4 Which callers can reach the RPC

| Caller | Path | Timestamp supplied |
|---|---|---|
| `razorpay-webhook` (`payment.captured`) | `:217-224` | Full envelope → event `created_at` |
| Scheduled reconciliation (planned) | — | Must be defined here; not yet implemented |
| Any customer client | **Impossible** | RPC ACL is `{postgres=X, service_role=X}` in the deployed catalog |

Verified in the linked project:

```
confirm_booking_payment(uuid,text,numeric,text,jsonb) | security_definer=true | {postgres=X/postgres,service_role=X/postgres}
```

`verify-payment-order` never calls it, so there is no second writing caller today. This matters for §H: adding the worker does not create a second financial writer, it adds a second *invoker* of the same writer.

---

## C. Razorpay timestamp semantics

### C.1 Comparison table

| Timestamp | Source | Meaning | Trustworthiness | Suitable for the advance deadline? |
|---|---|---|---|---|
| **Webhook event `created_at`** | Envelope top level, epoch **seconds** | When Razorpay created the event. For `payment.captured` that is the capture event, generated at/after capture | **High.** Provider-asserted, preserved across retries ("retry ... for 24 hours after event creation timestamp"), HMAC-covered by the signed body | **Yes — authoritative.** This is what the code uses today |
| Payment entity `created_at` | `payload.payment.entity.created_at` and `GET /v1/payments/{id}` | "Timestamp, in UNIX format, on which the payment was created" — payment/attempt initiation | High, but **wrong quantity**: precedes authorization and capture by an unbounded amount (seconds in auto-capture, minutes if a customer sits on the UPI/card step, arbitrarily long for manual capture) | **No.** Using it would confirm some late captures (Scenario 3) |
| Payment authorization timestamp | Not a distinct field. `payment.authorized` **event** `created_at` is the closest evidence | When authorization occurred | High for that event, but it is a different event from `payment.captured` and the code does not subscribe to it | No. Authorization ≠ capture, and using it would invert the risk |
| Capture timestamp (`captured_at`) | **Does not exist** in the documented Payments entity | — | — | **Unavailable.** This is the core limitation |
| Webhook delivery / receipt time | Server clock at our handler | When our endpoint received the POST | Low for this purpose: retries and delivery lag make it later than capture | **No.** Would refund valid on-time payments (Scenario 1/4) |
| `payment_transactions.paid_at` | Written by the RPC as `COALESCE(v_gateway_event_at, now())` (`072:710`) | Our stored view of capture time | Derived; inherits the `now()` fallback defect | It is a record of the decision, not an input to it |

### C.2 What this means

A capture timestamp in the strict sense is **not exposed** by Razorpay's Payments API or payment entity. The provider does expose the *event* that asserts the capture, timestamped when it was generated. That is the finest-grained, provider-signed evidence of "when the money was taken" available to us, and it is exactly what `payment.captured` is for.

Two honest caveats:

1. **Event generation lag.** `event.created_at` is when Razorpay emitted the event, which may trail the acquirer's capture instant by seconds. This can only move the timestamp *later*, i.e. it can make an on-time payment at the margin look late. In practice the window is seconds against a 30-minute deadline; the residual risk is a capture inside the last few seconds of the window. A tolerance is a policy decision, not a data one — see §D.5.
2. **Retry semantics help us.** Because retries are scheduled relative to the *original* event creation time, a redelivered event keeps its original `created_at`. Processing a retried event therefore yields the same overdue verdict as the first delivery. This is what makes webhook and reconciliation outcomes reproducible.

### C.3 Documented vs code-verified

| Claim | Class | Basis |
|---|---|---|
| Envelope has a top-level epoch-seconds `created_at` | Documented | *Payments Webhook Events* sample payloads |
| `payment.captured` payload contains only the payment entity | Documented | `contains: ["payment"]` and the explicit comparison table on *Payments Webhook Events* ("This payload only contains the payment entity") |
| Payment `created_at` is creation, not capture | Documented | *Payments Entity* field description |
| No `captured_at` field exists | Documented | Full documented Payments entity field list |
| Retries for 24 h after event creation, exponential backoff, 5-second response budget | Documented | *Webhooks — Best Practices* |
| `x-razorpay-event-id` is unique per event | Documented | *Webhooks — Best Practices* |
| Order `receipt` is returned by the Orders API and is max 40 chars, unique | Documented | *Orders — Fetch All* / *Orders Entity* |
| Our webhook passes the envelope, and the RPC reads top-level `created_at` | Confirmed (code) | `razorpay-webhook:223`, `072:482-490` |
| Our webhook ignores `x-razorpay-event-id` | Confirmed (code) | No occurrence of `event-id`/`event_id` anywhere in `supabase/functions` |

---

## D. Advance deadline decision

### D.1 The rule, stated precisely

> A captured advance payment is **on time** if and only if the provider's **capture event timestamp** is less than or equal to `payment_orders.due_at`. Capture time is evidenced by the `payment.captured` webhook event's `created_at` (epoch seconds). Payment-entity creation time, webhook delivery time, and any database clock are not acceptable substitutes.

This is not a new rule — it is the rule the code already implements. This addendum fixes the *enforcement* and the *fallback*, and forbids the worker from drifting away from it.

### D.2 Scenarios

All scenarios use `due_at = 10:30`.

| # | Timeline | Current code outcome | Correct? | Why |
|---|---|---|---|---|
| **1** | Captured 10:28, webhook delivered 10:36, recon 10:40 | Confirm (event `created_at` 10:28 ≤ 10:30) | **Yes** | Delivery time never enters the decision |
| **2** | Captured 10:34, webhook 10:35, recon 10:40 | Refund (10:34 > 10:30) | **Yes** | Late capture is refunded (`072:737` false → `:838` refund) |
| **3** | Created 10:28, captured 10:34, webhook 10:35 | Refund (event 10:34 > 10:30) | **Yes under a capture rule** | Payment *creation* before the deadline does not make a late capture on time. A worker that used `payment.created_at` would wrongly confirm here |
| **4** | Captured 10:29, webhook delivered 11:30, recon 11:35 | Confirm (event 10:29 ≤ 10:30) | **Yes** | Prevents wrongful refund of a valid on-time capture |
| **5a** | Event has no `created_at` | `now()` substituted (`:493`) → overdue → **refund** | **No** | Invents a timestamp; destroys a possibly on-time payment |
| **5b** | `created_at` malformed (string) | Cast error swallowed (`:486-489`) → `now()` → same as 5a | **No** | Failure is silent |
| **5c** | `created_at` in milliseconds | Parsed as year ~55,000 → always overdue → **refund** | **No** | No magnitude validation |
| **6** | Reconciliation has no event, but provider `payment.created_at > due_at` | (not implemented) | **Safe to auto-refund** | `created_at ≤ capture time`, so `created_at > due_at` proves capture > due_at |
| **7** | Reconciliation has no event and `payment.created_at ≤ due_at` | (not implemented) | **Must not auto-decide** | Capture could be before or after `due_at`; both auto-confirm and auto-refund are wrong for some sub-case |

Scenario 7 is the crux. It is the only situation where the correct answer is "we do not know", and the design must be allowed to say so.

### D.3 Missing or unreliable timestamp

Recommended treatment, in priority order:

1. **Event timestamp present and plausible** → use it.
2. **No event, but provider `payment.created_at` > `due_at`** → provably late. Confirm-path call is allowed with `created_at` = provider `payment.created_at` and an explicit basis marker in the response object. The refund is correct; `paid_at` is stored as a lower bound and the marker makes that legible.
3. **No event and provider `payment.created_at` ≤ `due_at`** → **do not call the RPC.** Write an inbox row with `processing_status='capture_time_unknown'`, record provider payment id, order id, amount, currency, and the known bounds, and raise an alert. A human decides.
4. **Timestamp present but implausible** (outside `2001-01-01 … now + 5 min`, or magnitude ≥ 10¹¹) → treat as case 3 and alert. Do not clamp it to a "reasonable" value; clamping is inventing data.

For purposes where `v_is_overdue` has no effect (kundli, subscription, and the balance main branch), the timestamp guard must not block confirmation — otherwise a payment with an unusual payload would be stuck for no financial reason. The guard is scoped to `booking_advance`, `prepone_fee`, and the cancelled/expired recovery path at `072:649`.

### D.4 Should the RPC signature change?

**No.** The five-argument signature is sufficient and is already the single source of truth for the decision. Two things should change *inside* it, without changing the signature:

1. Replace the silent `COALESCE(v_gateway_event_at, now())` with an explicit failure when the timestamp is required by purpose (advance/prepone) and absent/invalid: raise a distinguishable SQLSTATE (e.g. `22007`-class or a custom `P0R1T`) so the caller can park the event rather than confirm/refund. Keep `now()` **only** for purposes that do not consult `v_is_overdue`.
2. Validate the parsed instant: reject magnitudes ≥ 10¹¹ (milliseconds), reject instants before 2001-01-01 or more than 5 minutes in the future. These are bounded sanity checks, not business tolerances.

Reasons not to change the signature: adding a `p_paid_at TIMESTAMPTZ DEFAULT NULL` argument with `CREATE OR REPLACE` creates a **new overload**, leaving the old five-argument function in place and making PostgREST resolution ambiguous (the deployed catalog shows exactly one overload today). A second writer-shaped parameter would also invite callers to pass arbitrary times, which is precisely the trust boundary we want to keep narrow: only an HMAC-verified event (or a service-role worker) may supply it.

### D.5 Tolerance: a policy choice, not a default

Do **not** add a grace period silently. If the business wants one (e.g. 60 seconds to absorb provider event lag), it must be a named constant applied in **one** place — ideally `v_effective_due_at := v_order.due_at + <tolerance>` inside the RPC — so webhook and worker inherit it identically. Applying it in the worker only would create exactly the divergence this addendum exists to prevent.

### D.6 Parity requirement (normative)

> Given the same captured payment, webhook processing and scheduled reconciliation must reach the same confirm/refund verdict.

That is achieved by making the timestamp source a *property of the payment event*, not of the code path:

- Webhook: use envelope `created_at` (already true).
- Reconciliation: reuse the **stored envelope** from the inbox. If the inbox row exists, the worker passes the same JSON the webhook would have passed — byte-identical semantics, no re-derivation.
- Only when no event was ever received may the worker fall back to provider `payment.created_at`, and only in the direction-safe case (§D.3 step 2).

---

## E. Orphan order creation failure analysis

### E.1 Trace of `create-razorpay-order`

| Step | Line | Behaviour |
|---|---|---|
| Fetch obligation | `:126-140` | Reads `amount, currency, status, provider, provider_order_id, due_at` |
| Ownership | `:150-207` | Booking/kundli/subscription owner must equal JWT user |
| Deadline gate | `:219-262` | Advance only; refuses when `due_at` missing or passed |
| Idempotent return | `:264-283` | Existing `provider_order_id` returned as-is |
| In-progress guard | `:285-291` | `pending` + no provider id → **409** |
| CAS claim | `:303-317` | `created → pending` AND `amount` unchanged AND `provider_order_id IS NULL` |
| Provider call | `:320-410` | `POST /v1/orders` with **`receipt: order.id`** (`:392`) and `notes: {payment_order_id, purpose}` (`:393-396`), 10 s abort |
| Persist | `:495-521` | CAS: `pending` AND same `amount` AND `provider_order_id IS NULL` → set `provider_order_id` |
| Failure | `:512-521` | Log + **HTTP 500 `Failed to persist gateway order`**; **no state revert** |

### E.2 State left behind when persistence fails

| Artifact | State |
|---|---|
| Razorpay order | **Exists**, with `receipt = <local payment_order_id>` and `notes.payment_order_id = <same>`, `amount` in paise, `currency`, `status=created` |
| `payment_orders` row | `status='pending'`, `provider_order_id IS NULL`, `amount` unchanged, `due_at` unchanged |
| Client | Receives **500**; never receives the Razorpay order id |
| Retry of the same `payment_order_id` | **409 "Payment order creation is currently in progress"** (`:285-291`) until the sweeper resolves the row |
| Sweeper | `expire_stale_payment_orders` excludes `pending`+NULL-provider rows only while `updated_at > now() - 10 minutes` (`072:1560-1566`), then expires them once `due_at` has passed. So the row self-heals into `expired` (advance: also cancels the `payment_pending` booking) — but the provider order id is **gone forever** |

**Confirmed:** a successful provider order can exist with no local pointer, permanently. Its receipt and notes still carry the local UUID, but nothing in our system knows the Razorpay `order_id` to ask about.

### E.3 Additional orphan/duplicate paths in the same function

| Path | Line | Effect |
|---|---|---|
| Network error / 10 s abort | `:331-359` | Reverts to `created` **even if Razorpay created the order before the abort**. A retry then creates a **second** provider order; the first is orphaned at the provider |
| Non-2xx / malformed JSON / missing `id` | `:361-465` | Same revert. Safe for genuine failures, but a provider 5xx after order creation would also be reverted |
| CAS claim lost to a concurrent request | `:317-380` | Handled: returns the winner's id only when the amount matches; otherwise 409 |
| Persist zero rows because `amount` moved | `:495-521` | Provider order exists for the **old** amount, row has a new amount and no provider id, client gets 500. Same orphan class |
| Nulling `provider_order_id` | — | **No code path does this** (grep across `src` and `supabase` returns nothing). Rows are never detached once linked, and `payment_orders` rows are never deleted |

### E.4 Can an orphan order be captured?

This deserves a precise answer rather than an assumption.

| Route to a captured orphan | Reachable? | Reasoning |
|---|---|---|
| Normal client checkout | **No** | The order id is only returned after the persist CAS succeeds (`:495-521` precedes the 200 at `:523-536`). A failed persist yields a 500 with no id |
| Client retry after failure | **No** | 409 while `pending`+NULL, then `expired`; the client can never obtain the orphan's id |
| Timeout-then-retry duplicate | **No capture on the orphan** | The first order's id was never released; only the retry's order is payable and it is persisted |
| Razorpay dashboard / manual test payment on the orphan order id | **Yes** | Requires someone to open the order in the dashboard and pay/authorize it |
| Restored database (PITR) taken before the persist write | **Yes** | Locally the row regresses to `pending`+NULL while the provider order (and any capture) survives |
| Future integration / another service using the same keys | **Yes** | Not present today |
| Leaked key id + order id | **Yes** | Out of scope for R-1 but the inbox makes it detectable |

So: **orphan order creation is a confirmed, reachable defect; orphan capture is a latent class, currently reachable only off the normal path.** That distinction sets the priority: fix the persistence-failure handling (cheap, prevents the class), add the inbox (cheap, makes any occurrence recoverable), and keep receipt recovery as the resolver rather than building a provider-wide scanner for a scenario our own flow cannot produce.

### E.5 Is the receipt sufficient proof?

Documented facts (Orders — Fetch All / Orders Entity): `receipt` is a string of **max 40 characters** that **has to be unique**; it is returned by `GET /v1/orders/{id}` and by the orders list endpoint, and can be used as a list filter (`?receipt=...`).

Our usage: `receipt = payment_orders.id` (`:392`), a 36-character UUID. So the receipt *is* the local primary key, and provider-side uniqueness plus our PK make the mapping unambiguous.

It is **not**, by itself, sufficient proof to confirm a payment. Before confirming, the worker must verify, in this order:

1. `order.receipt` parses as a UUID and resolves to exactly one `payment_orders` row.
2. `order.notes.payment_order_id` (if present) equals the same id; a disagreement is a hard alert, never a guess.
3. Provider `order.amount` (paise) equals `round(local.amount * 100)`; provider `order.currency` equals `local.currency`.
4. The local row is not already linked to a *different* `provider_order_id`.
5. The local row's `purpose` routes to a confirmation branch (`booking_advance`, `booking_balance`, `prepone_fee`, `kundli`, `subscription`); anything else is `unsupported`, not retried.
6. The capturing payment's `order_id` equals the order just fetched (prevents attaching a payment from another order).
7. Only then CAS-attach `provider_order_id` under the same guards the create path uses, and invoke the RPC with the **event timestamp** from the inbox row.

Amount similarity alone, customer identity, email, or contact must never be used to associate a payment. The receipt is a strong *identifier*; the amount/currency/order checks are what make it a safe *authorization*.

---

## F. Unknown webhook event analysis

### F.1 Response and persistence matrix

`supabase/functions/razorpay-webhook/index.ts`:

| Situation | Line | HTTP | Persisted anywhere? | Provider retries? |
|---|---|---|---|---|
| Missing/invalid signature | `:62-99` | 400 | No | Yes (24 h, then the webhook is disabled) |
| Malformed JSON after signature | `:101-111` | 400 | No | Yes |
| Missing `event` field | `:113-118` | 400 | No | Yes |
| `payment.captured` missing id/order/amount | `:131-152` | 400 | No | Yes |
| **Unknown `provider_order_id`** | `:172-185` | **200 `order_not_found`** | **No** | **No — dropped permanently** |
| Local order has no booking/kundli/subscription target | `:187-199` | **200 `unsupported_order_target`** | **No** | **No** |
| Captured amount ≠ local amount | `:201-213` | 400 | No | Yes, until disabled |
| RPC raises (business or DB error) | `:226-239` | 500 | No (transaction rolled back) | Yes, until disabled |
| Duplicate captured (already confirmed/refunded) | `:241-262` | 200 | No new row | No (idempotent) |
| `payment.failed` | `:270-300` | 200 | **No** (log only) | No |
| `refund.processed` for unknown payment | `:330-345` | 200 `transaction_not_found` | No | No |
| `refund.processed` with no matching refund row | `:404-416` | 200 `untracked_refund` | No | No |
| Any unhandled event | `:519-533` | 200 `ignored` | No | No |

### F.2 The two silent-loss rows

The `order_not_found` branch is the dangerous one, for two independent reasons:

1. It is the *only* way a genuine capture can arrive and be acknowledged without a durable trace. The return value `200` tells Razorpay "consumed"; the event is never redelivered.
2. It fires for both "no local row at all" and "local row exists but `provider_order_id` was never persisted" (the §E.2 state). The second case is the one our own code can create.

`unsupported_order_target` has the same shape but is essentially unreachable given the FK/target invariants; it is listed for completeness.

### F.3 Is there a webhook ledger?

**No.**

- Deployed catalog (linked project): the only payment-related tables are `payment_orders` and `payment_transactions`. No `%webhook%`, `%event%`, or `%reconcil%` table exists.
- Repository migrations contain no webhook-event table; mentions of "webhook" are comments or unrelated columns.
- `admin_audit_logs` is **not** a webhook ledger: it is an admin-action trail, not an at-least-once event inbox, and the webhook does not write to it.
- The webhook never reads `x-razorpay-event-id`, so even the provider's own dedupe key is discarded.

**Confirmed:** there is no table capturing event id, provider order id, provider payment id, event type, receipt, processing status, error, or first-seen/last-attempt timestamps.

### F.4 What a durable inbox must guarantee

1. **Verify first, then persist.** Only HMAC-verified bodies are stored; unauthenticated bodies must not be written (storage-amplification DoS).
2. **Persist before business logic.** Insert the event, then process. Return 2xx only after the insert commits — otherwise the provider's 5-second response budget (`documented`) makes the retry path the primary path.
3. **Idempotency by provider event id.** `x-razorpay-event-id` is unique per event (`documented`); a unique index on it turns duplicate deliveries into no-ops. Events without the header (older providers, replays) fall back to a content hash.
4. **Never drop an unmatched capture.** `order_not_found` becomes `processing_status='unmatched'`, not a 200-and-forget.
5. **Minimal payload.** Store only: provider order id, provider payment id, amount paise, currency, event `created_at`, event type, and a small `notes`/`receipt` projection if present. Do **not** store email, contact, card last4, VPA, or the raw envelope. `payment_transactions.raw_response` already holds the full envelope for confirmed payments (`072:712`), which is itself a PII-retention question to review separately — the inbox must not double it.
6. **Bounded retention.** Processed rows: purge after ~90 days (a cron job, following the existing `pg_cron` pattern). Unresolved (`unmatched`, `capture_time_unknown`, `dead_letter`) rows: retain until resolved, then purge.

---

## G. Recovery strategy comparison

### G.1 Option A — receipt-based recovery

| Question | Finding |
|---|---|
| Does the webhook payload contain the receipt? | **No.** `payment.captured` contains only the payment entity (`documented`). It yields `order_id` and `payment_id`, nothing more |
| Is a provider GET required? | **Yes** — one `GET /v1/orders/{order_id}` to read `receipt` (and `notes`). This is a *read*; it creates no money movement |
| Is the receipt reliable? | Yes for us: it is our PK, 36 chars (limit 40), and provider uniqueness is documented. `GET /v1/orders?receipt=<uuid>` also works as a filter if the order id is unknown |
| Is local uniqueness enforced? | Yes — `receipt` is `payment_orders.id`, the primary key (`007:19`) |
| Can a capture be safely associated? | Yes, under the seven checks in §E.5 |
| How are amount/currency/purpose validated? | Provider `order.amount` (paise) vs `local.amount*100`; provider `order.currency` vs `local.currency`; `local.purpose` must be routable; mismatch → alert, never confirm |

**Verdict: necessary and sufficient as the resolver.** It is the only mechanism that can turn an unknown `order_id` into a local obligation without a scan.

### G.2 Option B — durable webhook inbox / dead-letter queue

| Question | Finding |
|---|---|
| Should every valid, relevant event be stored before ack? | **Yes.** This is the single highest-value change for the unknown-order class, and it is also what makes webhook/reconciliation timestamp parity achievable (§D.6) |
| Duplicate delivery | Unique `provider_event_id` (from `x-razorpay-event-id`) + insert-on-conflict-do-nothing |
| Return 200 only after durable storage? | Yes for verified events, with processing decoupled: insert → attempt inline → if it fails or is unmatched, leave the row for the worker. Never ack before the insert commits |
| Unknown provider order | `unmatched`; retains provider order id, payment id, amount, currency, event `created_at`; the worker resolves via receipt |
| Data minimization | Minimal projection only; no customer PII; no raw body. See §F.4.5 |
| Retention | Processed ~90 days; unresolved until resolved |

**Verdict: required.** It is the only durable answer to "the capture happened, the local link does not exist, and the provider will not redeliver".

### G.3 Option C — provider-wide orphan-order scan

| Question | Finding |
|---|---|
| Does the required API exist? | `GET /v1/orders` supports `from`, `to`, `count` (max 100), `skip`, `receipt`, `authorized`, and `expand[]=payments` (`documented`) |
| Efficient and safe? | Workable but wasteful. Pagination is `skip`-based, so a busy period costs O(n) requests; each request returns full order entities |
| Rate limits / cost | Not verified in this pass — **Suspected**. Razorpay publishes per-endpoint limits, but I did not confirm the current orders-list allowance. Cost is API calls only; no per-call fee documented for the Orders API |
| What it would add | Detection of captures whose webhook *never arrived at all* for an order we never linked |
| Is that reachable? | Essentially only via the off-path routes in §E.4 (dashboard, PITR, future integration, key leak) |
| Late captures / retention | A scan window must be chosen; anything older than the window becomes permanently invisible, which reintroduces the same blind spot at a different boundary |

**Verdict: not needed as a scheduled job.** The cost is real (pagination, PII exposure, another moving part), while the scenario it uniquely covers is one our own checkout cannot produce. Keep the endpoint as a **manual, admin-triggered, read-only lookup by `receipt` or order id** for support cases.

### G.4 Option D — combined (recommended)

```
verified webhook → durable inbox (always)
                        │
        ┌───────────────┴────────────────┐
        │ matched (provider_order_id)     │ unmatched
        ▼                                 ▼
  confirm_booking_payment          GET /v1/orders/{order_id}
  (event timestamp)                       │
        │                         receipt → payment_orders.id
        │                                 │
        │                     amount/currency/purpose checks
        │                                 │
        │                     CAS-attach provider_order_id
        │                                 │
        └────────────► confirm_booking_payment (event timestamp)

provider-linked reconciliation worker (R-1 base) fills the "no webhook at all" gap
admin manual lookup (receipt / order id) handles the residue
```

This is the smallest architecture that covers: missing webhook (reconciliation), unmatched webhook (inbox + receipt), failed persistence (create-path fix), and permanent errors (dead letter + alert). It adds one table, one cron job, one Edge Function, and three small fixes to existing code.

---

## H. Concurrent confirmation safety

### H.1 The race, step by step

Reconciliation observes a capture; Razorpay delivers the original webhook; both call the RPC nearly simultaneously.

| Question | Answer | Evidence |
|---|---|---|
| Do row locks serialize them? | **Yes.** Both calls pass the same `p_payment_order_id`; step 2b takes `SELECT ... FOR UPDATE` on that row, so the second blocks until the first commits | `072:454-458` |
| Is the lock order safe? | Yes. Booking row first, then payment order, then transactions; the same order used by `create_booking_balance_payment_order`, `cancel_booking_and_calculate_refund`, `mark_booking_completed`, and the sweeper. The 072 header documents the ABBA cycles this fixed | `072:412-452` |
| Does `provider_payment_id` uniqueness protect the transaction? | **Yes.** `payment_transactions.provider_payment_id` is `UNIQUE` (`007:55`). Cross-order reuse raises before insert (`072:523-527`) | migration + catalog |
| Does the second call get an idempotent result? | **Yes.** After the first commits, the order is `paid` and the tx exists → `already_confirmed` (`072:528-547`). If it arrives before the first commits, it waits on the row lock, then takes the same path | `072:528-...` |
| Can a refund be queued twice? | **No, not for the same capture.** A refund is inserted inside the same transaction as the state transition, and only one branch executes per call. Duplicate calls hit `already_confirmed` / `refund_already_queued` / `already_refunded` before any insert (`072:550-620`). The 074 overpayment trigger additionally dedupes by existing refund for the transaction (`074:345-350`) | `072`, `074` |
| Can an exception roll back the transaction record *and* the refund? | **Yes — by design.** That is correct for atomicity, and it is why permanent errors must be classified, not retried. On `22000` (unsupported purpose) or a business-state `RAISE`, nothing is written — including a refund that the caller might have expected | `072:1498-1501`, `:972-973`, `:1386-1388` |
| Two reconciliation workers on the same candidate | Prevented by a worker lease (§H.2); the RPC lock is the second line of defence | recommendation |

### H.2 Lease design for the worker

The existing `checkout_lease_token` / `checkout_lease_expires_at` (`074:25-26`, claim function `074:33-...`) are **customer-facing** and 180 seconds long. They must not be reused:

- Claiming them would make the worker look like an in-progress checkout and block the customer's own retry.
- A customer retry would overwrite the worker's claim mid-flight.
- 180 s can expire during a provider call plus a DB confirmation.

Use a separate pair on `payment_orders`: `reconcile_lease_token`, `reconcile_lease_expires_at`, plus `reconcile_attempts`, `reconcile_next_attempt_at`, `reconcile_last_error`. Claim with `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING`, the same pattern the sweeper already uses (`072:1560`), so overlapping runs never pick the same row.

Also required: the worker must **not** touch an order whose checkout lease is live (`checkout_lease_expires_at > now()`), because that genuinely is a checkout in progress. Reading the lease is fine; writing it is not.

### H.3 Error classification (the worker's most important logic)

| SQLSTATE / condition | Meaning | Action |
|---|---|---|
| `40P01`, `40001` | Deadlock / serialization | Retry with backoff |
| `23505` on `provider_payment_id` | Another path confirmed the same payment | Treat as success; re-read state |
| Connection/timeout | Unknown | Retry with backoff |
| `22000` (unsupported purpose) | Never routable | **Dead letter + alert. Never retry** |
| Business `RAISE` (amount mismatch, booking state, kundli state) | Permanent for this payment | **Dead letter + alert. Never retry** |
| Missing/invalid timestamp | Unknown | `capture_time_unknown` + alert (§D.3) |

Retrying a permanent error forever produces a hot loop against a shared database and hides the case from humans — the exact failure the current webhook has after 24 hours, when Razorpay gives up and disables the endpoint.

---

## I. Updated R-1 architecture

```mermaid
flowchart TD
    A[create_or_validate_booking<br/>writes due_at = now + 30m] --> B[create-razorpay-order]
    B -->|provider order created| C{persist provider_order_id}
    C -->|success| D[client opens Razorpay Checkout]
    C -->|failure| C1[500 + revert to 'created'<br/>alert: orphan provider order]
    D --> E[Razorpay capture]
    E --> F[payment.captured webhook]

    F --> G{signature valid?}
    G -->|no| G1[400, no storage]
    G -->|yes| H[(payment_webhook_events<br/>unique provider_event_id)]
    H --> I{local provider_order_id match?}
    I -->|yes| J[confirm_booking_payment<br/>p_raw_response = stored envelope]
    I -->|no| K[unmatched row<br/>+ alert]
    K --> L[GET /v1/orders/order_id<br/>read receipt + notes]
    L --> M{receipt = local UUID?<br/>amount + currency + purpose match?}
    M -->|no| M1[dead letter + alert]
    M -->|yes| N[CAS attach provider_order_id]
    N --> J

    O[pg_cron every 5 min] --> P[reconcile-payment-orders<br/>x-worker-secret]
    P --> Q{provider-linked order<br/>unresolved?}
    Q -->|webhook event stored| R[use event created_at]
    Q -->|no event, payment.created_at > due_at| S[provably late<br/>confirm → refund path]
    Q -->|no event, created_at <= due_at| T[capture_time_unknown<br/>+ alert, no RPC]
    R --> J
    S --> J

    J --> U{outcome}
    U -->|on time| V[booking confirmed / balance settled]
    U -->|overdue / cancelled| W[refund queued]
    U -->|permanent error| X[dead letter + alert]
    W --> Y[execute-razorpay-refund cron]
```

Architecture constraints, stated explicitly:

1. **One financial writer.** `confirm_booking_payment` remains the sole writer of `payment_transactions` and the sole decider of confirm-vs-refund. All migrations confirm this: `INSERT INTO public.payment_transactions` appears only inside successive versions of that function.
2. **Per-purpose routing.** `booking_advance`, `booking_balance`, `prepone_fee`, `kundli`, `subscription` are handled inside the RPC. `samagri`, `live_service`, `other` raise `22000` and must be flagged, never retried (§H.3).
3. **No second timestamp authority.** Only the RPC evaluates the deadline; callers only supply evidence.
4. **Reconciliation is service-role only.** `verify_jwt=false` plus `x-worker-secret`, following `execute-razorpay-refund`, and **never** exposed to `authenticated`.

---

## J. Updated findings register

| ID | Finding | Severity | Status | Evidence | Recommended design |
|---|---|---|---|---|---|
| **R1-T1** | Missing or malformed event timestamp is silently replaced by the database clock, flipping both on-time captures (→ refund) and unknown captures (→ confirm) | **High** | **Confirmed (code + catalog)** | `072:482-494` (`EXCEPTION WHEN OTHERS → NULL`, `COALESCE(..., now())`); live catalog shows the same source | Remove the `now()` fallback for advance/prepone; raise a distinct SQLSTATE and park the event |
| **R1-T2** | The deadline's meaning is implicit in the payload shape. Passing the payment entity instead of the envelope would switch from capture time to payment-creation time with no error | **High** | **Confirmed (structural)** | `razorpay-webhook:223` passes the envelope; `072:482` reads top-level `created_at`; docs define payment `created_at` as creation | Document the contract; assert the value is an event timestamp (envelope has `event`/`entity:"event"`); test both shapes |
| **R1-T3** | No epoch magnitude/plausibility validation: a millisecond payload (≈ year 55,000) always evaluates overdue and refunds | Medium | **Confirmed (code)** | `072:484` casts straight to `double precision` | Reject ≥ 10¹¹, pre-2001, and > now+5 min; park + alert |
| **R1-T4** | Reconciliation has no defined timestamp source, and the natural choice (`payment.created_at`) is wrong for Scenario 3 | **High** | **Confirmed (design gap)** | No worker exists; payment entity has no capture timestamp (`documented`) | Use the stored event envelope; fall back to `payment.created_at` only when provably late |
| **R1-T5** | `paid_at` stores a lower bound when a fallback is used, with no marker distinguishing it from a true event time | Low | **Confirmed (code)** | `072:710` `COALESCE(v_gateway_event_at, now())` | Store a `timestamp_basis` marker in `raw_response` (`event` / `payment_created_at_lower_bound` / `unknown`) |
| **R1-O1** | Failed `provider_order_id` persistence returns 500 but leaves the row `pending`+NULL; the provider order is orphaned and unrecoverable, and retries get 409 until the sweeper expires the row | **High** | **Confirmed (code)** | `create-razorpay-order:495-521` (no revert), `:285-291` (409), `072:1560-1566` (10-minute guard) | On persist failure, revert to `created` under the same CAS guards used by the timeout path, and alert with the provider order id |
| **R1-O2** | Timeout/non-2xx paths revert after a request that may have already created an order, so a retry can create a duplicate provider order | Medium | **Confirmed (code)** | `:331-359`, `:361-465` | Acceptable for genuine failures; add the alert/metric and rely on receipt recovery for any capture that arrives |
| **R1-O3** | Unknown `payment.captured` is acknowledged 200 `order_not_found` and permanently discarded; `x-razorpay-event-id` is ignored | **High** | **Confirmed (code)** | `razorpay-webhook:172-185`; no `event-id` usage anywhere in `supabase/functions` | Durable inbox; unmatched rows retained and resolved by receipt |
| **R1-O4** | No webhook ledger exists; only `payment_orders` and `payment_transactions` are present | **High** | **Confirmed (catalog)** | `information_schema.tables` query on the linked project | `payment_webhook_events` with unique provider event id, status, attempts, last error |
| **R1-O5** | `payment.captured` carries no order entity, so receipt recovery always costs one provider GET | Low | **Documented** | `contains: ["payment"]`; Payments Webhook Events comparison table | Budget the GET; cache by `provider_order_id` after first resolution |
| **R1-O6** | Provider-linked-only reconciliation cannot see an orphan provider order at all | **High** | **Confirmed (structural)** | Reconciliation would key on `payment_orders.provider_order_id` | Inbox + receipt; no provider-wide scan |
| **R1-O7** | Amount-mismatch webhooks return 400, so they retry for 24 h and can disable the endpoint, while never being persisted | Medium | **Confirmed (code + documented)** | `:201-213`; 24 h retry/disable policy | Persist the mismatch as a dead-letter row before returning a non-2xx (or return 200 after storing, once alerts exist) |
| **R1-C1** | Webhook and reconciliation can both invoke the RPC for the same payment | Low | **Confirmed (safe)** | Order row lock `072:454-458`; `provider_payment_id UNIQUE` `007:55`; idempotent branches `072:528-620` | No change needed beyond worker lease + error classification |
| **R1-C2** | The 180 s customer checkout lease cannot serve as worker ownership | Medium | **Confirmed (structural)** | `074:25-26`, `:33-...`; `verify-payment-order` `:49` | Separate `reconcile_lease_*`; read the checkout lease only for eligibility |
| **R1-C3** | Permanent RPC errors roll back the transaction row *and* any refund, so a naive retry loop never converges | Medium | **Confirmed (code)** | `072:1498-1501`, `:972-973`, `:1386-1388` | Classify SQLSTATE; dead-letter on permanent errors |

Severity rationale: R1-T1 and R1-O3 are High because each can silently produce a wrong financial outcome with no record; R1-O1 is High because it destroys the only pointer to a live provider order; R1-T3/R1-C3 are Medium because they require an unusual payload or a retry loop to manifest.

---

## K. Regression test plan

No test in this plan may target the shared/linked database. PostgreSQL cases must run against a disposable instance (Docker/local `supabase start`) or not at all.

### K.1 Timestamp tests

| # | Test | Layer | Assertion |
|---|---|---|---|
| 1 | On-time capture, webhook delivered after `due_at` | Postgres | `v_is_overdue = false`; booking confirmed; no refund row |
| 2 | Late capture | Postgres | `v_is_overdue = true`; refund `requested` for the full amount |
| 3 | Created before `due_at`, captured after | Postgres | **Refund** — proves the rule uses capture, not creation |
| 4 | Capture before `due_at`, reconciliation runs much later | Postgres | Confirmed; stored `paid_at` equals the event `created_at`, not the run time |
| 5 | Missing `created_at` on an advance order | Postgres | Raises the designated SQLSTATE; **no** transaction row, **no** refund, **no** confirmation |
| 6 | Malformed / millisecond `created_at` | Postgres | Same as #5; no `now()` substitution |
| 7 | Webhook vs worker, same payment | Edge + Postgres | Identical `v_is_overdue`, identical outcome, identical `paid_at` |

### K.2 Orphan-order tests

| # | Test | Layer | Assertion |
|---|---|---|---|
| 8 | Provider order created, persist CAS matches zero rows | Edge (mocked Supabase + fetch) | Row returns to `created`; alert emitted; no 409 lockout on retry |
| 9 | Capture arrives for a local row with NULL `provider_order_id` | Edge | Inbox row created, status `unmatched`; **not** 200-and-drop |
| 10 | Unknown provider order event | Edge | Durable row with event id, order id, payment id, amount, currency, event time |
| 11 | Duplicate unmatched delivery | Edge | One row (unique event id); no second alert |
| 12 | Orphan later mapped via receipt | Edge + Postgres | `provider_order_id` CAS-attached; RPC called with the stored event timestamp |
| 13 | Receipt resolves to no row, or notes disagree | Edge | `dead_letter`; no confirmation |
| 14 | Provider amount mismatch | Edge | Rejected before RPC; alert; no attach |
| 15 | Provider currency mismatch | Edge | Rejected before RPC; alert; no attach |
| 16 | Receipt maps to a row already linked to a different order | Edge | Rejected; alert |

### K.3 Concurrency tests

| # | Test | Layer | Assertion |
|---|---|---|---|
| 17 | Webhook and worker confirm the same payment simultaneously | Postgres (two sessions) | Exactly one `payment_transactions` row; one refund at most; second call returns `already_confirmed` |
| 18 | Two workers claim the same candidate | Postgres | `SKIP LOCKED` gives one claimant; the other skips |
| 19 | Confirmation fails with a transient error | Edge | Retried with backoff; attempt counter and `last_error` recorded |
| 20 | Confirmation fails with `22000` / business error | Edge | `dead_letter`; no retry storm; alert raised |

Existing coverage to extend rather than duplicate: `__tests__/payment_edge_functions.test.ts` (webhook unknown-order, amount mismatch, idempotency), `__tests__/verify_payment_order_reconciliation.test.ts`, `__tests__/booking_payment_rpc_remediation.test.ts`.

---

## L. Final implementation recommendations

Ordered by risk reduction per unit of change. Nothing here is implemented.

### Phase 0 — fix the two silent-loss defects (no new components)

1. **`create-razorpay-order` persist failure**: on zero-row/error at `:495-521`, revert to `created` under the identical CAS guards used by the timeout path (`:331-359`), then return 500 with the provider order id logged for ops. This stops the permanent 409 lockout and turns an unrecoverable orphan into a retryable one.
2. **Timestamp guard in the RPC** (`072` → new migration): remove `COALESCE(v_gateway_event_at, now())` for `booking_advance`/`prepone_fee`/the recovery path; validate epoch magnitude; raise a distinct SQLSTATE. Keep `now()` only where `v_is_overdue` is irrelevant.

### Phase 1 — durable inbox

3. `payment_webhook_events` with `provider_event_id UNIQUE`, `event_type`, `provider_order_id`, `provider_payment_id`, `amount_paise`, `currency`, `event_created_at`, `signature_verified`, `processing_status`, `attempts`, `last_error`, `received_at`, `processed_at`. Minimal projection; no customer PII.
4. Webhook: verify → insert → process; `order_not_found`/`unsupported_order_target` become `unmatched`; return 200 only after the row commits. Read `x-razorpay-event-id`.
5. Retention job on the existing `pg_cron` pattern.

### Phase 2 — receipt resolver

6. `reconcile-payment-orders` (or a dedicated resolver) fetches `GET /v1/orders/{order_id}` for `unmatched` rows, applies the seven checks in §E.5, CAS-attaches `provider_order_id`, then invokes the RPC with the **stored event envelope**.
7. Alerts: unmatched, ambiguous receipt, amount/currency mismatch, unsupported purpose, `capture_time_unknown`.

### Phase 3 — provider-linked reconciliation worker

8. `pg_cron → pg_net → reconcile-payment-orders` with `x-worker-secret`, separate `reconcile_lease_*`, backoff to 48 h, batch 10, every 5 minutes.
9. Skip orders with a live checkout lease; skip `paid`; skip unroutable purposes.
10. Use the inbox event timestamp when present; otherwise apply §D.3.

### Phase 4 — operations

11. Admin-only manual lookup by receipt/order id (no scheduled provider-wide scan).
12. Dashboards/alerts on: unmatched count, dead-letter count, `capture_time_unknown` count, webhook 4xx/5xx rate, RPC `22000` count.

---

## M. Evidence and verification limitations

1. **No Razorpay API call was made.** All provider claims are from official documentation (Payments Entity, Payments Webhook Events, Orders Fetch All, Orders Entity, Webhooks Best Practices) and from sample payloads reproduced in the docs. Real payloads from this account could differ in optional fields.
2. **No capture timestamp was observed from a live payment.** The claim "no `captured_at` exists" rests on the documented field list, not on an account-specific response.
3. **Rate limits for provider-wide scanning were not verified.** Option C is therefore assessed structurally (pagination, volume, retention) rather than numerically.
4. **Database verification was limited to read-only catalog queries** (`pg_proc`, `information_schema.tables`) on the linked development project. No rows in `payment_orders` or `payment_transactions` were read or modified during this pass beyond the earlier audit's counts.
5. **PostgreSQL integration tests were not run.** The repository harnesses (`supabase/tests/*.sql`, `*_test.sh`) require `psql`/Docker or a disposable local database, neither of which is available here; running them against the shared linked project is prohibited. Every Postgres assertion in §K is proposed, not executed.
6. **Jest suites were not re-run** for this addendum because no code changed. The last recorded baseline (18 payment suites / 480 tests passing) predates this document and is unaffected by it.
7. **The exact lag between acquirer capture and `event.created_at` is not documented** by Razorpay. The design treats it as seconds and flags it as the reason a tolerance, if desired, must be a single explicit constant (§D.5).
8. **Provider-side receipt uniqueness enforcement** is documented ("has to be unique") but was not tested by creating orders. Our mapping does not depend on it alone — the seven checks in §E.5 do the safety work.

---

## N. Final decision record

**1. Which exact timestamp should be used for advance-payment deadline evaluation?**
The `payment.captured` **webhook event's top-level `created_at`** (epoch seconds), i.e. the capture-event timestamp. Not `payment.entity.created_at`, not the delivery/receipt time, not `now()`.

**2. Can webhook and reconciliation use identical timestamp semantics?**
**Yes — and they must.** The inbox stores the verified event envelope, so the worker can pass exactly what the webhook would have passed. Without a stored event, the worker may use `payment.created_at` **only** when it is already past `due_at` (provably late); otherwise the case is not auto-decidable.

**3. How should missing or unreliable capture timestamps be treated?**
As **unknown**, never as on-time and never as `now()`. Persist an inbox row with `capture_time_unknown`, withhold both confirmation and refund, and alert for manual review. Implausible values (milliseconds, future, pre-2001) are treated the same way.

**4. Can an orphan Razorpay order be recovered using its receipt?**
**Yes**, with one provider `GET /v1/orders/{order_id}`: `receipt` is our `payment_orders.id` (36 chars, under the 40-char limit, unique), and `notes.payment_order_id` corroborates it. Recovery is only safe after verifying receipt → exactly one local row, corroborating notes, amount in paise, currency, routable purpose, and that the capturing payment belongs to that order. Confirmation then runs through the existing RPC with the stored event timestamp.

**5. Should a durable webhook inbox be introduced?**
**Yes.** It is the only mechanism that survives a 200-acknowledged unknown capture, preserves the event timestamp for parity, and gives `x-razorpay-event-id` dedupe. Minimal projection, no PII, 90-day retention for processed rows.

**6. Is provider-wide orphan-order scanning necessary?**
**No**, not as a scheduled job. The normal checkout cannot release an order id before persistence succeeds, every capture emits an event with 24-hour retries, and the inbox retains unmatched events. Keep a manual admin lookup by receipt/order id for residual cases.

**7. Can the existing `confirm_booking_payment` RPC remain the sole authoritative booking-payment writer?**
**Yes.** It is already the only writer of `payment_transactions`, is idempotent, locks in a documented order, enforces exact amount equality, and is executable only by `service_role`/`postgres` in the deployed catalog. The worker must be another *invoker*, not a second writer.

**8. What additional lease or idempotency protections are required?**
A separate `reconcile_lease_token` / `reconcile_lease_expires_at` / `reconcile_attempts` / `reconcile_next_attempt_at` on `payment_orders`, claimed with `FOR UPDATE SKIP LOCKED`; eligibility gated on the customer checkout lease being expired; idempotency by unique `provider_payment_id`, unique `provider_event_id`, and CAS-attach of `provider_order_id`; and SQLSTATE-based error classification with dead-lettering for permanent errors.

**9. What is the smallest safe implementation that closes R-1?**
Four pieces: (a) revert `create-razorpay-order` to `created` on persist failure; (b) stop substituting `now()` for a missing timestamp and validate the epoch; (c) add `payment_webhook_events` and persist before acknowledging, keeping unmatched rows; (d) run the scheduled worker using the stored event timestamp, with a separate lease and dead-lettering. Receipt resolution is a small addition on top of (c); provider-wide scanning is not part of it.

**No implementation has begun.** These decisions are documented so that implementation can proceed without re-litigating the timestamp semantics or the orphan-order recovery path.

---

## Appendix — key citations

| Ref | Location |
|---|---|
| Advance `due_at` write | `supabase/migrations/061_require_full_payment_within_24_hours.sql:681-694` |
| Checkout deadline gate | `supabase/functions/create-razorpay-order/index.ts:219-262` |
| Receipt + notes sent to provider | `supabase/functions/create-razorpay-order/index.ts:390-397` |
| Persist CAS + failure | `supabase/functions/create-razorpay-order/index.ts:495-521` |
| Timestamp parse | `supabase/migrations/072_fix_balance_payment_order_amount_immutability.sql:482-495` |
| Advance confirm/refund gate | `072:737-741`, `072:838-884` |
| Transaction record + `paid_at` | `072:685-712` |
| Idempotency | `072:517-620` |
| Unsupported purpose | `072:1498-1501` |
| Sweeper 10-minute guard | `072:1560-1566` |
| `provider_payment_id UNIQUE` | `supabase/migrations/007_payments_and_live.sql:55` |
| Checkout lease columns | `supabase/migrations/074_balance_checkout_guard_and_overpayment_reconciliation.sql:25-26`, `:33` |
| Webhook lookup / unknown / amount / RPC | `supabase/functions/razorpay-webhook/index.ts:150-170`, `:172-185`, `:201-213`, `:216-239` |
| Live ACL check | `pg_proc` for `confirm_booking_payment` → `{postgres=X, service_role=X}` |
| Live table check | `information_schema.tables` → only `payment_orders`, `payment_transactions` |
| Razorpay Payments Entity | https://razorpay.com/docs/api/payments/entity/ |
| Razorpay Payments Webhook Events | https://razorpay.com/docs/webhooks/payments/ |
| Razorpay Orders Fetch All (receipt/count/skip/from/to) | https://razorpay.com/docs/api/orders/fetch-all/ |
| Razorpay Webhooks Best Practices (retry 24 h, 5 s, event id) | https://razorpay.com/docs/webhooks/best-practices/ |
