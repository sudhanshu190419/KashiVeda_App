# KASHIVEDA — Complete End-to-End Payment Module Audit

**Audit type:** read-only investigation. No source, migration, configuration, database row, Edge Function, RLS policy, trigger or cron job was created, modified, repaired or deployed. No Razorpay order, payment, refund or payout was initiated.
**Date:** 2026-11-14
**Repository:** `main` @ `0945b79` ("Visual rehaul of the user section")
**Linked Supabase project:** `wfovneedmwetxnzhhobh` — `kashi-veda-dev`, region Seoul
**Method:** local source inspection, deployed-catalog queries through `supabase db query --linked` (SELECT only), deployed Edge Function bundle download and byte comparison in a throw-away scratch directory (deleted afterwards), and local Jest runs.

> Working-tree state was preserved exactly: `git status` reported 280 entries (70 modified, 210 untracked) before and after the audit. No file was staged, committed, stashed or reverted.

---

## A. Executive Summary

The payment module is a server-authoritative two-stage system: a Razorpay order is created by an Edge Function from a database-stored obligation, capture is recorded only by the signed webhook through a `SECURITY DEFINER` RPC restricted to `service_role`, and every client-side "success" is a poll of persisted state. The amount that is charged is always read from `payment_orders`, never from the client, and both the claim and the persist step of gateway-order creation are pinned to that stored amount.

**What is solid**
- No client-writable path to `payment_orders`, `payment_transactions`, `refunds` or `pandit_payouts` (RLS SELECT-only; `authenticated` has no INSERT/UPDATE/DELETE; `anon` has none at all).
- `confirm_booking_payment(uuid,text,numeric,text,jsonb)` is executable **only** by `service_role`, and it is the **only** function in the schema that sets `bookings.status = 'confirmed'`.
- Webhook: raw-body HMAC-SHA256, constant-time comparison, exact integer-paise amount check, DB-unique `provider_payment_id`, RPC-level idempotency (`already_confirmed` / `already_refunded` / `refund_already_queued`).
- Balance payments: provider-linked order amounts are immutable in the deployed RPC (supersede + fresh row instead of `UPDATE amount`), checkout leases prevent two concurrent sheets, overpayment is detected against the outstanding balance recomputed at capture time and queued for refund by a deferred constraint trigger.
- Refunds: queued → cron every 2 min → `execute-razorpay-refund` (worker secret or admin JWT) → claim with `execution_attempt_id` → `refund.processed` webhook → `reconcile_processed_refund`. Cancellation math is capped by net captured funds and per-transaction capacity.
- Remote LiveKit access is gated server-side by `calculate_booking_balance()`; an unpaid remote booking cannot obtain a token.
- 18 payment-related Jest suites (480 tests) pass locally.

**Most important findings**
1. **Deployment drift (High, operational):** the migration ledger stops at `062`; migrations `063`–`074` are deployed (their functions are byte-identical to local files) but **not recorded**. A future `supabase db push` would attempt to replay them.
2. **Deployed Edge Function is behind the working tree (High, operational):** `create-razorpay-order` v12 lacks the booking-advance `due_at` checkout deadline gate that exists locally. Overdue advance orders can still open checkout during the ≤10-minute sweeper window, and such captures are then auto-refunded.
3. **Refund failure is silent and not auto-retried (Medium):** one demo refund of ₹200 is `failed`, `provider_refund_id` is NULL, the `refunds` table stores no error code/description/attempt count, no audit-log entry exists for it, and the dispatcher only picks up `requested` refunds. Recovery requires an administrator.
4. **One captured charge on a cancelled balance order has no refund row (Medium, data-level, demo):** ₹500 captured, order `cancelled`, no refund obligation. The deployed RPC has a recovery branch for exactly this shape, so the row cannot be produced by the current code path — it is most likely a hand-inserted fixture. It remains an unreconciled demo artefact.
5. **No gateway reconciliation job (Medium):** nothing periodically reconciles `payment_orders` in `pending`/provider-linked state against Razorpay. Recovery depends on webhook delivery plus the customer-initiated `verify-payment-order` (balance only).
6. **No DB-level immutability trigger (Low, defense-in-depth):** provider-linked `amount`/`currency`/target columns are protected only by procedural logic.
7. **Currency is never compared (Low):** neither the webhook nor `confirm_booking_payment` verifies `currency`; `verify-payment-order` checks amount only.

**Overall classification: Ready with minor hardening.** Core money movement is correct, idempotent and authorization-safe; the remaining items are deployment hygiene, refund-failure operability and defense-in-depth.

---

## B. Payment Architecture

### B.1 Component chain

```mermaid
flowchart TD
  subgraph Client["React Native app"]
    A1[BookingWizard / BookingPaymentScreen]
    A2[BookingDetailsScreen]
    A3[PanditBookingDetailsScreen]
    A4[Kundli & Astrology screens]
  end

  subgraph Edge["Supabase Edge Functions"]
    E1[create-razorpay-order v12]
    E2[verify-payment-order v3]
    E3[razorpay-webhook v12]
    E4[execute-razorpay-refund v12]
    E5[live-session-token v17]
  end

  subgraph DB["PostgreSQL (service_role RPCs)"]
    D1[create_or_validate_booking]
    D2[create_booking_balance_payment_order]
    D3[confirm_booking_payment]
    D4[claim_balance_checkout_lease]
    D5[expire_stale_payment_orders]
    D6[queue_balance_overpayment_refund]
    D7[cancel_booking_and_calculate_refund]
    D8[claim_refund_for_execution / reconcile_processed_refund]
    D9[calculate_booking_balance]
    D10[mark_booking_completed]
  end

  R[(Razorpay Orders / Payments / Refunds)]
  CRON[[pg_cron]]

  A1 -->|create_or_validate_booking| D1
  A1 --> E1
  E1 -->|orders API| R
  A1 -->|Checkout SDK| R
  R -->|payment.captured| E3
  E3 -->|confirm_booking_payment| D3
  A2 -->|create_booking_balance_payment_order| D2
  A2 --> E2
  E2 -->|claim lease| D4
  E2 -->|orders + payments lookup| R
  A2 --> E1
  CRON -->|*/10 min| D5
  D5 --> D6
  D6 -->|refund requested| D7
  CRON -->|*/2 min| E4
  E4 -->|claim_refund_for_execution| D8
  E4 -->|refunds API| R
  R -->|refund.processed / refund.failed| E3
  E3 --> D8
  A3 --> D9
  A3 --> D10
  A2 --> E5
  E5 --> D9
```

### B.2 Operation trace

| Operation | Initiator | Client service | Edge Function | DB RPC / trigger | Tables written | Provider call |
|---|---|---|---|---|---|---|
| Create booking + advance obligation | Booking wizard | `bookingService.createOrValidateBooking` | — | `create_or_validate_booking` (069) | `bookings`, `booking_line_items`, `payment_orders` (`booking_advance`, `due_at` 30 min) | — |
| Advance gateway order | Booking payment screen | `bookingPaymentService.createRazorpayOrder` (`:258-300`) | `create-razorpay-order` | direct table CAS via service role | `payment_orders` (`created→pending`, `provider_order_id`) | `POST /v1/orders` |
| Advance capture | Razorpay | — | `razorpay-webhook` (`payment.captured`) | `confirm_booking_payment` | `payment_orders` (`paid`), `payment_transactions` (`captured`), `bookings` (`confirmed`) | — |
| Balance obligation | Booking details | `createBookingBalancePaymentOrder` (`:240-256`) | — | `create_booking_balance_payment_order` (072) | `payment_orders` (expire + insert / reuse) | — |
| Balance pre-checkout gate | Balance screen | `assertBalanceCheckoutAllowed` (`:500-560`) | `verify-payment-order` | `claim_balance_checkout_lease` (074) | `payment_orders` (lease columns) | `GET /orders/{id}`, `GET /orders/{id}/payments` |
| Balance capture | Razorpay | — | `razorpay-webhook` | `confirm_booking_payment` (balance branch) | `payment_orders` (`paid`), `payment_transactions`, `refunds` (excess) | — |
| Overpayment refund queue | DB trigger | — | — | `queue_balance_overpayment_refund` (074, deferred) | `refunds` (`requested`) | — |
| Cancellation refund | Customer / admin | `cancel_booking_and_calculate_refund` | — | `cancel_booking_and_calculate_refund` | `booking_cancellations`, `bookings`, `payment_orders`, `refunds` | — |
| Refund execution | pg_cron → pg_net | — | `execute-razorpay-refund` | `claim_refund_for_execution`, `reconcile_failed_refund` | `refunds`, `admin_audit_logs` | `POST /v1/payments/{id}/refund` |
| Ritual completion + payout accrual | Pandit | `completeRitual` | — | `mark_booking_completed` (071) | `bookings`, `payment_orders` (expire dangling), `pandit_payouts` (`pending`) | — |
| Manual payout | Admin | `panditPayoutService` | — | `record_manual_pandit_payout` | `pandit_payouts`, `pandit_payout_batches` | — |
| Live session | Customer / Pandit | `fetchLiveRoomToken` | `live-session-token` | `calculate_booking_balance` | — | LiveKit token |

No operation bypasses the authoritative path: the only writes reachable from the app are through `SECURITY DEFINER` RPCs or Edge Functions holding the service-role key.

---

## C. Payment Flow Matrix

| Booking mode | Stage | Expected behaviour | Actual behaviour (evidence) | Result |
|---|---|---|---|---|
| Home | Advance | Payment confirms booking | `create_or_validate_booking` creates `booking_advance` order with `due_at`; `confirm_booking_payment` is the only `confirmed` writer; deployed RPC identical to 072 | Pass (deployed gate for `due_at` missing — see K-2) |
| Home | Balance | Collect after ritual, never auto-complete | Balance order created only for confirmed booking; capture applied to order, booking status untouched; completion stays manual (`mark_booking_completed`, pandit/admin only) | Pass |
| Temple | Advance | Payment confirms booking | Same path; 069 applies temple-specific pricing snapshot | Pass |
| Temple | Balance | Collect after ritual | Same balance path | Pass |
| Remote | Advance | Payment confirms booking | Same path | Pass |
| Remote | Balance | Settle before LiveKit entry | `live-session-token:279` rejects non-remote; `:406-470` calls `calculate_booking_balance`, returns 403 while `outstanding > 0` | Pass |
| All | Ritual completion | Manual Pandit completion | `mark_booking_completed` requires caller = assigned pandit (or admin), blocks on outstanding balance, requires a verified default bank account, then accrues a `pending` payout | Pass (bank-verification dependency flagged, L-6) |
| All | Cancellation | Policy-based refund ≤ captured | `cancel_booking_and_calculate_refund`: net captured, policy %, `LEAST` cap, per-transaction capacity, invariant `refund + deduction = base` | Pass |

---

## D. Component Inventory

### D.1 Frontend

| Component | Purpose |
|---|---|
| `src/features/booking/hooks/useBookingPayment.ts` | State machine for advance/balance checkout; balance guard, double-tap lock, amount-changed / in-progress / expired handling |
| `src/features/booking/services/bookingPaymentService.ts` | RPC + Edge Function calls, polling, Razorpay Checkout options, error-code mapping |
| `src/features/booking/services/balanceCheckoutAttemptStore.ts` | Local audit marker, explicitly non-authoritative |
| `src/shared/utils/paymentCheckout.ts` | Error-code surface (`payment_order_amount_changed`, `payment_order_expired`, `payment_order_in_progress`) |
| `src/features/booking/screens/BookingPaymentScreen.tsx`, `BookingDetailsScreen.tsx`, `BookingSuccessScreen.tsx` | Checkout, balance summary, success summary (authoritative only) |
| `src/features/pandit/screens/PanditBookingDetailsScreen.tsx`, `hooks/usePanditBookingDetail.ts`, `PanditEarningsScreen.tsx`, `PanditPayoutSetupScreen.tsx` | Pandit financial view, completion, earnings, bank setup |
| `src/features/pandit/services/panditPayoutService.ts`, `hooks/usePanditEarnings.ts` | Payout RPCs and earnings |
| `src/features/kundli/services/kundliPaymentService.ts`, `src/features/astrology/services/astrologyPaymentService.ts` | Kundli / subscription checkout via the same Edge Function |
| `src/features/booking/services/bookingService.ts` | Booking creation, balance fetch, `live-session-token` invocation |

### D.2 Edge Functions (deployed)

| Function | Version | Deployed (UTC) | Local vs deployed |
|---|---|---|---|
| `create-razorpay-order` | 12 | 2026-11-12 18:25:31 | **Differs** (advance `due_at` gate only) |
| `verify-payment-order` | 3 | 2026-11-13 19:02:44 | Identical (31 187 B) |
| `razorpay-webhook` | 12 | 2026-10-17 15:02:15 | Identical (25 059 B) |
| `execute-razorpay-refund` | 12 | 2026-10-18 07:06:45 | Identical (41 031 B) |
| `live-session-token` | 17 | 2026-10-09 10:19:59 | Identical (21 112 B) |
| `calculate-free-kundli` | 13 | 2026-10-06 17:01:22 | Not audited (no payment path) |

### D.3 Database objects

**Tables:** `payment_orders` (16 cols incl. `purpose`, `amount`, `currency char(3)`, `status`, `provider`, `provider_order_id`, `due_at`, `duration_days`, `checkout_lease_expires_at`, `checkout_lease_token`), `payment_transactions` (`provider_payment_id` **UNIQUE**, `provider_signature`, `amount`, `status`, `paid_at`, `raw_response`), `refunds` (`amount`, `reason`, `status`, `provider_refund_id` **UNIQUE**, `execution_attempt_id`), `pandit_payouts` (`gross_amount`, `platform_fee`, `net_amount` with check constraints, `provider_payout_id` **UNIQUE**), `pandit_bank_accounts`, `booking_cancellations`, `admin_audit_logs`.

**Enums:** `payment_order_status` (created, pending, paid, failed, cancelled, expired) · `payment_transaction_status` (created, authorized, captured, failed, refunded, partially_refunded) · `refund_status` (requested, processing, processed, failed, cancelled) · `payout_status` (pending, approved, processing, paid, failed, cancelled) · `booking_status` (draft, payment_pending, confirmed, upcoming, in_progress, completed, rescheduled, cancelled, disputed, resolved) · `payment_order_purpose` (booking_advance, booking_balance, samagri, kundli, subscription, prepone_fee, live_service, other).

**Functions (financial):** `create_or_validate_booking`, `create_booking_balance_payment_order`, `confirm_booking_payment`, `claim_balance_checkout_lease`, `expire_stale_payment_orders`, `queue_balance_overpayment_refund`, `calculate_booking_balance`, `cancel_booking_and_calculate_refund`, `preview_cancellation_refund`, `mark_booking_completed`, `claim_refund_for_execution`, `reconcile_processed_refund`, `reconcile_failed_refund`, `record_refund_recovery_authorization`, `admin_unlock_stuck_refund`, `cron_dispatch_queued_refunds`, `trg_dispatch_requested_refund`, `submit_pandit_bank_account` (2 overloads), `confirm_pandit_bank_account`, `admin_verify_pandit_bank_account`, `record_manual_pandit_payout`, `calculate_pandit_earnings`, `get_pandit_payout_account`, `get_pandit_payout_summaries`, `get_pandit_individual_payout_history`, `get_pending_requested_refunds`, `confirm_kundli_and_enable_payout`.

All financial `SECURITY DEFINER` functions carry `SET search_path = public, extensions` (the pg_net dispatchers add `net`).

**Triggers:** `trg_payment_orders_updated_at` (only trigger on `payment_orders`); `trg_queue_balance_overpayment_refund` (`AFTER INSERT OR UPDATE OF status, amount ON payment_transactions`, `DEFERRABLE INITIALLY DEFERRED`, enabled); refund-dispatch trigger on `refunds`.

**Cron:** `stale_payment_order_housekeeping` `*/10 * * * *` → `expire_stale_payment_orders(100)`; `queued_refund_dispatch_sweeper` `*/2 * * * *` → `cron_dispatch_queued_refunds()`; plus two astrology jobs.

**Policies:** SELECT-only for customers/pandits/admins on all four payment tables; no write policies.

**Migrations (payment-relevant):** 007 (payments schema), 012 (RLS/grants), 020 (subscription payments), 021 (booking financial lifecycle), 024 (financial hardening), 026/027 (admin ops), 048 (serialize subscription payments), 053 (freeze duration), 054 (reconcile cancelled subscriptions), 056 (RPC remediation), 059/060 (refund dispatch), 061 (24 h full payment), 062 (pandit-controlled completion), 070 (balance confirmation fix), 071 (completion arithmetic), 072 (B-2 immutability), 073 (pandit identity), 074 (lease + overpayment).

---

## E. Financial Correctness

- **Amount source of truth:** `create-razorpay-order:206` computes `Math.round(Number(order.amount) * 100)` from the row, not from the request (`body` carries only `payment_order_id`). The same figure is sent to Razorpay (`:390`) and returned to the client.
- **Balance formula** (deployed `calculate_booking_balance`): total from `booking_line_items` with fallback to `bookings.total_amount`; paid = sum of transactions in `('captured','refunded','partially_refunded')`; refunded = sum of `refunds` in `('processed')`; `net = paid − refunded`; `outstanding = GREATEST(total − net, 0)`. Negative balances are impossible; pending refunds do not reduce the balance until processed.
- **Excess capture** (072:976-1107): outstanding is recomputed at capture time; `excess = GREATEST(verified_amount − outstanding_before_capture, 0)`; full excess → `refund_queued`; partial excess → obligation settled and excess queued (status `balance_paid_excess_refund_queued`). 074 adds a deferred trigger as a second net.
- **Cancellation:** refund base is net captured, `LEAST(refundable_line_items, net_captured)`, per-transaction capacity `GREATEST(amount − already_refunded, 0)`, invariant enforced by `chk_booking_cancellations_amount_math`. A refund can never exceed captured funds.
- **Live data (deployed project):** 22 payment orders, 14 transactions, 1 refund. No paid order without a captured transaction, no duplicate `provider_payment_id`, no refund exceeding its capture, no negative amounts, no orphan transactions, no booking confirmed without a capture, no open orders older than a day, no open refund older than an hour.
- **Two data anomalies** (demo-scale, see findings D-1/D-2): two captured balance transactions sit on `cancelled` orders — ₹500 with no refund, ₹700 with a ₹200 refund in `failed`.

---

## F. Razorpay Integration

- **Order creation:** server-side only, authenticated JWT → ownership check against booking/kundli/subscription → state machine (`paid`/`failed`/`cancelled`/`expired` rejected) → provider must be `razorpay` → 10 s `AbortController` timeout → `receipt = payment_order_id`, `notes = {payment_order_id, purpose}`.
- **Atomicity:** CAS claim `status created→pending ∧ amount = <read value> ∧ provider_order_id IS NULL` (`:293-330`), then a final persist with the **same** amount predicate (`:497`). If the amount moved mid-flight the persist matches zero rows → HTTP 500, no mismatched binding.
- **Idempotency:** an already-linked order returns its id (`:266-291`); a losing racer re-reads and either returns the same provider id (amount still equal) or **409 `payment_order_amount_changed`** (amount differs, checked before any provider id is returned); concurrent claim → **409 in-progress**.
- **Client Checkout:** `bookingPaymentService.openRazorpayCheckout` (`:540-590`) uses server `order_id`, server `amount`, server `currency`, server `key_id`; description distinguishes "Ritual Booking Advance" vs "Ritual Booking Balance" (F-4). SDK errors are treated as ambiguous, never as proof of non-payment.
- **Signature verification:** only in the webhook, over the exact raw body (`razorpay-webhook:57-92`), HMAC-SHA256 hex, `timingSafeEqual` (`_shared/crypto.ts`). No client-side signature check exists, and none is needed — confirmation happens exclusively server-side.
- **Provider verification:** `verify-payment-order:187-330` fetches the stored order and its payments with server credentials, requires `order.id === provider_order_id`, compares `amount` to `expectedAmountPaise`, maps `created/attempted/paid` and payment `created/authorized/captured/failed`, and returns `providerOrderUsable:false` on mismatch, timeout, non-2xx or malformed body.
- **Currency:** passed through at order creation; **never compared** by `verify-payment-order`, the webhook, or `confirm_booking_payment` (finding L-2).
- **Secrets:** `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` are read only inside Edge Functions; nothing matching `rzp_` or `RAZORPAY` exists in `src/`, `app.json` or `.env.example`.

---

## G. Concurrency and Reliability

| Scenario | Protection present | Evidence |
|---|---|---|
| Customer taps Pay twice | In-flight ref + disabled flow; server CAS | `useBookingPayment.ts` `attemptInFlight` |
| Two devices start checkout | `claim_balance_checkout_lease` (30–900 s), 409 `concurrent_attempt` | 074:33, `verify-payment-order:770-830` |
| Outstanding balance changes during checkout | Amount-pinned CAS on claim and persist; 409 `payment_order_amount_changed` | `create-razorpay-order:293-350, 497` |
| Old Razorpay order still open | Supersede: expire old row + insert new; linked amounts immutable | 072:150-210 |
| Two concurrent order requests | Booking row `FOR UPDATE` (072:99) then order `FOR UPDATE` (072:146); in-flight `pending` 409 | 072, deployed identical |
| Customer closes Checkout | Attempt stays unresolved until server verdict; no retry offered | `useBookingPayment` catch → `confirmation_unverified` |
| Capture arrives but webhook delayed | Order stays `pending`; `verify-payment-order` reads gateway for balance; Razorpay retries webhook | `verify-payment-order`, webhook |
| Client disconnects after capture | Webhook records independently of client | `confirm_booking_payment` |
| Webhook delivered twice | UNIQUE `provider_payment_id`; RPC returns `already_confirmed`/`already_refunded`; refund branch returns `refund_already_queued` | webhook:242-257, 072:538-618 |
| Refund request repeated | `claim_refund_for_execution` + `execution_attempt_id`; `provider_refund_id` UNIQUE | function inventory, refunds constraints |
| Provider API timeout | Revert `pending→created` guarded by `status='pending' ∧ provider_order_id IS NULL`, HTTP 502; stale `pending` swept after 15 min | `create-razorpay-order:400-430`, 072 sweeper |
| Supabase function fails after capture | Capture already persisted by webhook; webhook retried by provider; nothing lost | design + unique constraints |

Residual gaps: no scheduled reconciliation of gateway orders against the DB (finding R-1), and notification does not record `refund.failed` details beyond status (finding D-1).

---

## H. Security

**Verified controls**
- `payment_orders`, `payment_transactions`, `refunds`, `pandit_payouts`: RLS enabled; `anon` has no privileges; `authenticated` has `SELECT` only (no INSERT/UPDATE/DELETE); `service_role` has full DML.
- Customer policies restrict rows to owned bookings/kundli orders/subscriptions; pandit payout policy restricts to `get_pandit_id_for_user()`; admin policies require `is_admin()`.
- `confirm_booking_payment`: `EXECUTE` false for `anon` and `authenticated`, true for `service_role` — a user cannot self-confirm a payment.
- `create_booking_balance_payment_order`: not executable by `anon`; ownership enforced inside.
- `expire_stale_payment_orders`, `cron_dispatch_queued_refunds`, `get_pending_requested_refunds`, `reconcile_*`, `trg_dispatch_requested_refund`: `service_role` only.
- `execute-razorpay-refund`: requires `x-worker-secret` (constant-time compared) or an admin JWT (`:57-139`); the secret is read from Vault by the cron function.
- Every `SECURITY DEFINER` financial function pins `search_path`.
- No amount, status, provider id or user id from the client is trusted for financial decisions.

**Weaknesses / observations**
- `queue_balance_overpayment_refund()` is executable by `anon` (trigger function; a direct call fails with "trigger functions can only be called as triggers", so not exploitable) — privilege hygiene only (L-3).
- `record_refund_recovery_authorization` skips its super-admin check when `auth.uid()` is NULL, which is the service-role path; intentional but a fragile NULL-bypass pattern (L-4).
- Two `submit_pandit_bank_account` overloads (5-arg with 1 default, 7-arg with 3 defaults) coexist; resolution currently succeeds by exact arity, but the overload set is fragile (L-5).

---

## I. Refunds and Payouts

**Refund lifecycle:** `requested` → `processing` (claim) → `processed` (webhook) `| failed`. `refunds` stores `amount`, `reason`, `status`, `provider_refund_id`, `processed_at`, `execution_attempt_id` — **no error code, description or attempt counter**.

- Queueing: cancellation RPC, excess-capture trigger, and `confirm_booking_payment` recovery branches (cancelled/expired order without a refund obligation → insert `requested`).
- Dispatch: `queued_refund_dispatch_sweeper` every 2 min posts with `x-worker-secret` from Vault.
- Idempotency: `claim_refund_for_execution` takes a row lock and an execution attempt id; a duplicate execution can't double-refund; `provider_refund_id` is UNIQUE.
- Failure: `reconcile_failed_refund` writes `status='failed'` and `updated_at` only. The failed row observed (`b78fda2f-…`, ₹200, 2026-11-13 19:32) has no audit-log entry and no persisted reason; `provider_refund_id` is NULL. Recovery requires `admin_unlock_stuck_refund` / `record_refund_recovery_authorization`.
- Over-refund protection: cancellation caps by net captured and per-transaction capacity; DB check `refunds_amount_check`.

**Payouts:** created as `pending` by `mark_booking_completed` with `gross_amount`, `platform_fee`, `net_amount` (check constraints enforce `net = gross − fee`, fee ≤ gross). Eligibility is separation-of-concerns clean: ritual completion gates payout accrual, and completion requires a **verified default bank account** and zero outstanding balance. Manual payout recording is admin-only (`is_admin` check), with unique `provider_payout_id` and audit logging. `calculate_pandit_earnings` sums only `pending/approved/processing/paid` payouts.

**Payout-related defect:** none found in payment arithmetic. Workflow dependency flagged (L-6): a pandit with no verified bank account cannot mark a ritual complete, which blocks the booking lifecycle for a non-payment reason.

---

## J. Remote Payment Gating

- `live-session-token` v17 (deployed identical to local) rejects non-remote bookings (`:279`) and statuses outside `confirmed/upcoming/in_progress` (`:294`), verifies ownership, then calls `calculate_booking_balance()` using the caller's user-scoped client (falling back to admin only if the user client is unavailable) and returns **HTTP 403** when `outstanding > 0` (`:456-470`).
- A malformed/missing RPC result also returns 403 — fail-closed.
- The customer app calls the Edge Function (`bookingService.ts:781`); there is no client-side-only gate and no way to mint a token locally (LiveKit credentials live server-side).
- Pandit participants are not balance-gated, which is correct.

**Conclusion:** remote gating is authoritative.

---

## K. Database and Deployment Consistency

### K.1 Migration ledger

```
supabase migration list   → 063 … 074 show local only (remote column empty)
supabase_migrations.schema_migrations → 62 rows, max version '062'
```

### K.2 Object-level verification (deployed vs local)

Every function created by migrations 063–074 was compared as whitespace-normalised `pg_get_functiondef()` against the local migration text:

| Function | Migration | Result |
|---|---|---|
| `approve_pandit_application(uuid)` | 065 | Identical (506 lines) |
| `get_customer_pandit_detail(uuid)` | 066 | Identical (156) |
| `get_temple_pujas(uuid)` | 067 | Identical (51) |
| `create_or_validate_booking(11 args)` | 069 | Identical (687) |
| `mark_booking_completed(uuid)` | 071 | Identical (157) |
| `create_booking_balance_payment_order(uuid)` | 072 | Identical (268) |
| `confirm_booking_payment(5 args)` | 072 | Identical (1 142) |
| `get_customer_booking_pandit_identities(uuid[])` | 073 | Identical (27) |
| `expire_stale_payment_orders(integer)` | 074 | Identical (155) |
| `claim_balance_checkout_lease(3 args)` | 074 | Identical (74) |
| `queue_balance_overpayment_refund()` | 074 | Identical (82) |

074 structures present: `checkout_lease_expires_at`, `checkout_lease_token`, `trg_queue_balance_overpayment_refund` (enabled, deferred). No overload shadows any of these functions.

### K.3 Migration classification

| Band | Classification | Note |
|---|---|---|
| 001–062 | Applied and recorded | Ledger matches |
| 063, 065, 066, 067, 069, 070, 071, 072, 073, 074 | **Applied but not recorded** | Function-level equality verified |
| 064, 068, 069 (tables/RLS/pricing rows) | Applied but not recorded — objects not individually verified | No function body to diff; pricing/temple rows not compared |
| 061 (24 h full payment) | Applied and recorded | Rule lives in `create_or_validate_booking` (069:833-842: 100 % upfront when start ≤ now + 24 h); deployed function identical |

**`db push` risk:** the CLI would treat 063–074 as unapplied and replay them. Most statements are idempotent `CREATE OR REPLACE`, but data-backfill statements (053-style, 067/069 pricing cutover, 064 storage-path uniqueness) can fail or duplicate. Do not run `db push` until the ledger is repaired.

### K.4 Edge Function drift

Only `create-razorpay-order` differs from the working tree, and only by the booking-advance `due_at` gate:

- deployed select omits `due_at`;
- deployed lacks the `:218-262` block returning 400 `payment_order_expired` when the stored deadline is missing or past.

Everything else in the 548-line file (CAS, 409s, revert predicates, persist) is identical. Financial impact: an advance order past its 30-minute window can still open Razorpay until the 10-minute sweeper expires it; if captured, `confirm_booking_payment` treats it as overdue and queues a full refund, so the customer is briefly charged and then refunded.

---

## L. Existing Fix Verification

| Item | Verdict | Evidence |
|---|---|---|
| **F-1** Balance false success | **Verified fixed** | Balance confirmation reads `payment_orders.status === 'paid'` for the exact order (`bookingPaymentService.ts:395-450`) and transaction rows for closed orders; booking status alone is never used. Guarded by `verify-payment-order` before every checkout. |
| **F-2** Pandit balance fallback | **Verified fixed** | `PanditBookingDetailsScreen.tsx:150-175` requires `outstanding_balance` from RPC and `!balance_error`; unknown stays null and blocks completion; `balance_amount` never substitutes. |
| **F-3** Success financial summary | **Verified fixed** | `BookingSuccessScreen.tsx:97-110` uses RPC `net_paid`/`outstanding_balance`; unknown renders as not verified; `balance_amount` used only to detect 100 % prepay. |
| **F-4** Checkout description | **Verified fixed** | `bookingPaymentService.ts:540-548` "Kashi Veda Ritual Booking Advance" vs "…Balance"; server also sends `purpose` in Razorpay order notes. |
| **F-5** Pandit detail refresh | **Verified fixed** | `usePanditBookingDetail.ts:127-155` refreshes on focus and on app resume; `refreshAfterMutation` after completion. |
| **F-6** Customer financial summary | **Verified fixed** | `BookingDetailsScreen.tsx:125` focus refresh; `:336-355` authoritative balance only, unknown → "Not verified", Pay offered only for a verified positive balance on a live booking. |
| **B-2** Provider-linked amount mutation | **Verified fixed (deployed), with deployment caveat** | 072 balance creator deployed identical: provider-linked branch never writes `amount`, supersede inserts a new row, unlinked-only refresh, in-flight 409; `create-razorpay-order` CAS pins amount; DB has no immutability trigger (L-1). |

---

## M. Test Results

**Executed (safe, local, non-destructive):**

```
npx jest --runInBand \
  __tests__/advance_payment_retry.test.tsx \
  __tests__/astrology_payment_backend.test.ts \
  __tests__/astrology_subscription_payment_serialization.test.ts \
  __tests__/automatic_refund_dispatch.test.ts \
  __tests__/balance_checkout_confirmation_states.test.tsx \
  __tests__/balance_guard_migration_074.test.ts \
  __tests__/balance_payment_order_immutability.test.ts \
  __tests__/booking_24h_payment_rules.test.ts \
  __tests__/booking_balance_payment_confirmation.test.ts \
  __tests__/booking_balance_payment_confirmation.test.tsx \
  __tests__/booking_payment_rpc_remediation.test.ts \
  __tests__/live_session_token.test.ts \
  __tests__/pandit_balance_verification.test.tsx \
  __tests__/pandit_manual_payout_management.test.ts \
  __tests__/pandit_payout_setup.test.tsx \
  __tests__/payment_checkout_409_handling.test.tsx \
  __tests__/payment_edge_functions.test.ts \
  __tests__/verify_payment_order_reconciliation.test.ts

Test Suites: 18 passed, 18 total
Tests:       480 passed, 480 total
Time:        22.4 s
```

The `console.error` lines in the output are expected mocks of the "lease claim failed" path, not failures.

**Not executed — PostgreSQL harnesses (no safe environment):**

- `supabase/tests/balance_payment_order_immutability_test.sql` (729 lines, `BEGIN … ROLLBACK`, 13 scenarios): requires a disposable database and `psql`. Neither `psql` nor Docker/local Supabase exists here, and the harness's own header forbids non-disposable targets.
- `supabase/tests/balance_payment_concurrency_test.sh` (207 lines, three concurrent sessions): requires `psql` and `DATABASE_URL`; it `COMMIT`s fixtures and deletes them in an `EXIT` trap.

**Coverage assessment**

| Area | Covered by | Gap |
|---|---|---|
| Advance capture/confirm | `booking_payment_rpc_remediation`, `payment_edge_functions` | — |
| Balance order immutability | `balance_payment_order_immutability`, `balance_guard_migration_074` | live PostgreSQL scenario not run |
| Checkout concurrency/leases | `verify_payment_order_reconciliation`, `balance_checkout_confirmation_states` | no executed DB concurrency test |
| Duplicate webhook / idempotency | `payment_edge_functions`, `automatic_refund_dispatch` | — |
| Amount mismatch | `payment_edge_functions` | currency mismatch: **no test and no feature** |
| Overpayment/refund queue | `automatic_refund_dispatch`, `booking_balance_payment_confirmation` | failed-refund recovery only unit-level |
| Pandit/customer summaries | `pandit_balance_verification`, `booking_balance_payment_confirmation` | — |
| Remote LiveKit gating | `live_session_token`, `livekit_cloud_integration` | — |
| Payouts/bank | `pandit_payout_setup`, `pandit_manual_payout_management` | — |

---

## N. Findings Register

### Confirmed defects

| ID | Severity | Component | Finding | Evidence | Scenario | Financial impact | Status | Deployment | Correction | Regression test |
|---|---|---|---|---|---|---|---|---|---|---|
| K-1 | High (operational) | Migrations | 063–074 deployed but unrecorded (ledger max 062) | `migration list`; `schema_migrations` | Next `db push` replays applied migrations | Re-run failures or duplicate backfills | Confirmed | Deployed | Repair ledger / rebaseline before any push | CI check that ledger covers head |
| K-2 | High (operational) | `create-razorpay-order` | Deployed v12 lacks advance `due_at` gate | deployed vs local diff (2 hunks); local `:218-262` | Overdue advance order still chargeable within 10-min sweeper window | Temporary charge + auto-refund; user-visible confusion | Confirmed | Deployed (older) | Deploy current function | Existing `advance_payment_retry` + new expired-order test |
| D-1 | Medium | Refunds | Failed refund stores no reason and is never retried automatically | `refunds` b78fda2f… status `failed`, `provider_refund_id` NULL; no error columns; no `admin_audit_logs` entry; dispatcher selects `requested` only | Gateway rejects a refund | ₹200 held until an admin intervenes | Confirmed (demo rows) | Deployed | Persist error code/attempts; alert on `failed` | Failure-path integration test |
| D-2 | Medium | Reconciliation | Captured ₹500 on a `cancelled` balance order with no refund row | order `76ae4f83…`, tx captured, no `refunds` row | Capture lands after order closure and no webhook repeats | Customer paid for an order that can never settle | Confirmed (demo data, cause unproven) | Deployed | Investigate origin; recovery via admin refund path | Test: capture on closed order always creates an obligation |
| R-1 | Medium | Reconciliation | No scheduled DB↔gateway reconciliation job | `cron.job` has only housekeeping/dispatch jobs | Webhook never arrives / permanently fails | Captured payment unrecorded | Confirmed | Both | Add scheduled reconciliation worker | Job-level test / ops runbook |

### Hardening recommendations

| ID | Severity | Component | Finding | Evidence | Recommendation |
|---|---|---|---|---|---|
| L-1 | Low | `payment_orders` | No trigger enforcing immutability of `amount`/`currency`/targets once linked | only `trg_payment_orders_updated_at` exists | Add guarded trigger (allow status/due_at/lease/updated_at) |
| L-2 | Low | Webhook / RPC | Currency never compared | `razorpay-webhook:157` selects, never checks; `confirm_booking_payment` has no currency param | Compare captured currency to order currency; reject mismatch |
| L-3 | Low | Grants | `queue_balance_overpayment_refund()` executable by `anon` | `has_function_privilege('anon',…) = true` | Revoke; trigger functions need no public EXECUTE |
| L-4 | Low | `record_refund_recovery_authorization` | Super-admin check skipped when `auth.uid()` is NULL | function body | Replace NULL-bypass with explicit role check |
| L-5 | Low | `submit_pandit_bank_account` | Two overloads with defaults | signatures 5/7 args | Collapse to one function |
| L-6 | Low (workflow) | Completion/payout | Verified bank account required to complete ritual | `mark_booking_completed` raises | Decide product behaviour; surface clearly to pandits |
| L-7 | Low | Order creation | Orphan Razorpay orders possible when persist fails | `:497-521` returns 500 after gateway success | Optional orphan sweep by receipt id |
| L-8 | Low | Order model | No partial unique index for one open order per booking | indexes list | Add `UNIQUE (booking_id) WHERE purpose='booking_balance' AND status IN ('created','pending')` |

### Design observations (not defects)

- `confirm_booking_payment` intentionally does not set booking status for `booking_balance`; the order status is the attempt-scoped authority. Correct for F-1.
- Advance confirmation depends on webhook delivery; there is no user-triggered verification equivalent for advance orders.
- 24-hour bookings pre-pay 100 %; the success copy distinguishes "Full Amount Paid" from "Advance Paid".
- `bookings.advance_amount` / `balance_amount` remain creation-time allocations by design; no screen treats them as money received.

---

## O. Overall Assessment

| Question | Answer |
|---|---|
| Is the payment module safe for future transactions? | **Yes**, with the deployment items K-1/K-2 addressed. |
| Are advance payments reliable? | Yes: server amount, CAS pinning, webhook-only confirmation, unique provider ids. Deadline gate exists in source but not deployed (K-2). |
| Are balance payments reliable? | Yes: pre-checkout verification, lease, supersede-not-mutate, amount-pinned order creation, per-order confirmation polling. |
| Are provider captures consistently recorded? | Yes for webhook-delivered captures (unique + idempotent RPC). Weak spot: no reconciliation sweep (R-1); demo data shows two captured rows on closed orders. |
| Can payment amounts or financial records become inconsistent? | Not through the app: amounts are DB-derived and immutability is enforced procedurally. No DB-level backstop (L-1). |
| Are refunds reliable? | Queueing, idempotency and over-refund caps are sound; failure handling is not (D-1). |
| Are concurrent checkouts safe? | Yes: row locks + lease + CAS + in-flight 409. Concurrency harness unexecuted here. |
| Is authorization secure? | Yes: read-only RLS for clients, `service_role`-only confirmation, worker-secret refunds, admin checks. |
| Is Remote LiveKit gating authoritative? | Yes — 403 server-side on outstanding balance, fail-closed. |
| Are local code and deployed services consistent? | No: `create-razorpay-order` is one feature behind; all other functions identical. |
| Are there deployment or migration risks? | Yes: unrecorded 063–074 and an untracked migration set; `db push` is unsafe today. |

**Overall classification: Ready with minor hardening.**

---

## P. Prioritized Remediation Roadmap

1. **Critical financial correctness** — none open. (Verify D-2's ₹500 capture by inspecting gateway history before deciding; do not backfill demo data.)
2. **High-priority payment reliability**
   1. Deploy the current `create-razorpay-order` (advance deadline gate). *Depends on nothing; affects `create-razorpay-order` and the advance screen's `payment_order_expired` handling.*
   2. Persist refund failure details and add automatic/manual retry with alerting. *Affects `refunds`, `reconcile_failed_refund`, `execute-razorpay-refund`, `admin_unlock_stuck_refund`.*
   3. Add a scheduled reconciliation job for provider-linked orders and captured-but-unrecorded payments. *Affects a new cron function + Razorpay read API.*
3. **Security and authorization**
   1. Revoke public EXECUTE on `queue_balance_overpayment_refund()`.
   2. Replace the NULL-bypass in `record_refund_recovery_authorization` with explicit role checks.
   3. Collapse the two `submit_pandit_bank_account` overloads.
4. **Refund and reconciliation reliability**
   1. Add DB-level immutability trigger for provider-linked orders.
   2. Add partial unique index for one open balance order per booking.
   3. Ensure every capture on a closed order creates exactly one refund obligation (already coded for the webhook path; assert it in tests).
5. **Deployment and migration consistency**
   1. Commit/track 072–074 (and the rest of the untracked set) so the fix is reproducible.
   2. Reconcile `supabase_migrations.schema_migrations` so the ledger matches deployed objects **before** any `db push`.
   3. Add a deploy step that diffs deployed function bundles against the working tree.
6. **Monitoring, observability and test coverage**
   1. Alert on: `payment_orders.status='paid'` without a captured transaction; captures on closed orders; `refunds.status='failed'`; refunds open > 1 h; provider-linked orders pending > 1 h.
   2. Run the PostgreSQL immutability and concurrency harnesses in CI against a disposable database.
   3. Add a currency-mismatch test alongside the L-2 check.
7. **Optional hardening**
   1. Orphan gateway-order sweep by `receipt`.
   2. Reconciliation dashboard for admin operations (refund retry, stale orders).

---

### Verification limitations (explicit)

- No payment, refund, payout or gateway call was made, so "capture consistency" is verified by code, catalog and historical rows only — not by a live transaction.
- Razorpay account mode (test vs live) and webhook endpoint configuration could not be read with the available CLI; secrets live only in Edge Function environment.
- The two PostgreSQL test harnesses were not executed (no disposable database, no `psql`, no Docker).
- Migrations 064 and 068 (storage-path uniqueness and temple-offering RLS) were classified "applied but not recorded" from the absence of a function body to compare; their object-level state was not diffed.
