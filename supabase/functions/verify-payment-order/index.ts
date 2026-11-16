// supabase/functions/verify-payment-order/index.ts
//
// Authoritative balance-payment reconciliation.
//
// The mobile app must never decide on its own that an earlier balance checkout ended without a
// charge. This function is the only source of that decision:
//
//   1. The caller is authenticated and must own the booking.
//   2. The payment order must belong to that booking and have purpose 'booking_balance'.
//   3. The real Razorpay order and its payment attempts are read server-side with the merchant
//      credentials (never exposed to the client).
//   4. The provider order id and amount are matched against the stored payment order.
//   5. Captured charges are combined with the database refund rows for the same payment order.
//
// Contract (HTTP 200 unless the request itself is invalid/unauthorized):
// {
//   decision: "retry_allowed" | "blocked",
//   reason: "allowed" | "payment_pending" | "payment_authorized" | "payment_captured"
//         | "refund_pending" | "refund_failed" | "provider_unknown" | "provider_mismatch"
//         | "provider_unavailable" | "booking_not_payable" | "no_outstanding_balance"
//         | "concurrent_attempt",
//   outcome: "no_payment" | "pending" | "authorized" | "captured" | "refund_pending"
//          | "refunded" | "unknown",
//   payment_order_id, amount, currency, order_status, provider_order_id,
//   provider_order_status, captured_amount, refund_state, reuse_existing_checkout,
//   degraded, checked_at, message
// }
//
// Decision rules:
//   - retry_allowed ONLY when the provider shows no payment attempt that can still charge
//     (no captured/authorized/pending attempt, or a captured charge that was fully refunded)
//     AND the booking still has an outstanding balance AND no concurrent checkout lease is held.
//   - A provider timeout, network failure, non-2xx response, malformed body or order mismatch is
//     "unknown" and therefore blocked. An empty database read is never treated as "no payment".
//   - When the provider order is unpaid and still usable, reuse_existing_checkout is true so the
//     client keeps paying the same Razorpay order instead of creating a replacement one.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders, jsonResponse } from "../_shared/response.ts";
import { getEnv, getSupabaseAdminClient } from "../_shared/supabase.ts";
import { logger } from "../_shared/logger.ts";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const PROVIDER_TIMEOUT_MS = 8000;
/** How many provider-linked balance orders are reconciled per request. */
const MAX_RECONCILED_ORDERS = 5;
/** Checkout lease lifetime; prevents two concurrent checkouts for one payment order. */
const DEFAULT_LEASE_SECONDS = 180;

const PAYABLE_BOOKING_STATUSES = ["confirmed", "upcoming", "in_progress", "rescheduled"];

type Outcome =
  | "no_payment"
  | "pending"
  | "authorized"
  | "captured"
  | "refund_pending"
  | "refunded"
  | "unknown";

type RefundState = "requested" | "processing" | "processed" | "failed" | null;

interface ProviderVerdict {
  outcome: Outcome;
  capturedAmount: number | null;
  refundState: RefundState;
  /** Captured money exists that has not been (fully) refunded yet. */
  chargeOutstanding: boolean;
  /** The provider answered completely and consistently. */
  known: boolean;
  providerOrderStatus: string | null;
  /** The provider order exists and could still take a new payment. */
  providerOrderUsable: boolean;
}

export interface VerifyPaymentOrderDependencies {
  adminClient?: any;
  fetchFn?: typeof fetch;
  getEnvFn?: (key: string) => string | undefined;
}

class ProviderUnavailable extends Error {}

function base64(input: string): string {
  const btoaFn = (globalThis as any).btoa;
  if (btoaFn) return btoaFn(input);
  return (globalThis as any).Buffer.from(input).toString("base64");
}

function normalizeStatus(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase().trim() : "";
}

function providerOrderIdOf(order: any): string | null {
  const id = order?.provider_order_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function num(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Reads the refund lifecycle recorded for this payment order by the webhook.
 *
 * A read failure returns `null` and the caller must treat the refund state as unknown — never as
 * "no refund", which would let a captured charge be presented as unpaid.
 */
async function readRefundState(
  adminClient: any,
  paymentOrderId: string
): Promise<{ state: RefundState; refundableKnown: boolean; hasCapturedRow: boolean }> {
  const { data: transactions, error: txError } = await adminClient
    .from("payment_transactions")
    .select("id, status, amount")
    .eq("payment_order_id", paymentOrderId);

  if (txError) {
    return { state: null, refundableKnown: false, hasCapturedRow: false };
  }

  const txIds = ((transactions as any[]) || [])
    .map((row) => row?.id)
    .filter((id): id is string => typeof id === "string");

  if (txIds.length === 0) {
    // No transaction row is recorded yet. That is a delayed webhook, not "no charge": the caller
    // combines this with the provider verdict and blocks.
    return { state: null, refundableKnown: true, hasCapturedRow: false };
  }

  const { data: refunds, error: refundError } = await adminClient
    .from("refunds")
    .select("payment_transaction_id, amount, status")
    .in("payment_transaction_id", txIds);

  if (refundError) {
    return { state: null, refundableKnown: false, hasCapturedRow: true };
  }

  const rows = (refunds as any[]) || [];
  if (rows.length === 0) {
    return { state: null, refundableKnown: true, hasCapturedRow: true };
  }

  if (rows.some((row) => normalizeStatus(row?.status) === "failed")) {
    return { state: "failed", refundableKnown: true, hasCapturedRow: true };
  }
  if (rows.some((row) => normalizeStatus(row?.status) === "processing")) {
    return { state: "processing", refundableKnown: true, hasCapturedRow: true };
  }
  if (rows.some((row) => normalizeStatus(row?.status) === "requested")) {
    return { state: "requested", refundableKnown: true, hasCapturedRow: true };
  }

  const capturedRows = ((transactions as any[]) || []).filter((row) =>
    ["captured", "partially_refunded", "refunded"].includes(normalizeStatus(row?.status))
  );
  const processedByTx = new Map<string, number>();
  for (const row of rows) {
    if (normalizeStatus(row?.status) !== "processed") continue;
    const key = row?.payment_transaction_id;
    if (typeof key !== "string") continue;
    processedByTx.set(key, (processedByTx.get(key) || 0) + Number(row?.amount || 0));
  }

  const everyCaptureRefunded = capturedRows.every((row) => {
    const refunded = processedByTx.get(row?.id) || 0;
    return refunded >= Number(row?.amount || 0);
  });

  return {
    state: everyCaptureRefunded ? "processed" : "requested",
    refundableKnown: true,
    hasCapturedRow: true,
  };
}

/**
 * Fetches the Razorpay order and all of its payment attempts.
 *
 * Any transport error, timeout, non-2xx status, missing body or id mismatch raises
 * ProviderUnavailable: an unreadable provider is NOT evidence that no money moved.
 */
async function fetchProviderVerdict(params: {
  fetchFn: typeof fetch;
  keyId: string;
  keySecret: string;
  providerOrderId: string;
  expectedAmountPaise: number | null;
}): Promise<ProviderVerdict> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  const auth = `Basic ${base64(`${params.keyId}:${params.keySecret}`)}`;
  const headers = { Authorization: auth, "Content-Type": "application/json" };

  try {
    const orderRes = await params.fetchFn(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(params.providerOrderId)}`,
      { method: "GET", headers, signal: controller.signal }
    );

    if (!orderRes.ok) {
      throw new ProviderUnavailable(`Razorpay order lookup failed (HTTP ${orderRes.status})`);
    }

    const order = await orderRes.json().catch(() => null);
    if (!order || typeof order !== "object" || order.id !== params.providerOrderId) {
      throw new ProviderUnavailable("Razorpay order response did not match the stored order id");
    }

    if (params.expectedAmountPaise !== null && Number(order.amount) !== params.expectedAmountPaise) {
      // The stored order and the gateway order describe different obligations: nothing about this
      // checkout can be trusted.
      return {
        outcome: "unknown",
        capturedAmount: null,
        refundState: null,
        chargeOutstanding: true,
        known: false,
        providerOrderStatus: normalizeStatus(order.status) || null,
        providerOrderUsable: false,
      };
    }

    const paymentsRes = await params.fetchFn(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(params.providerOrderId)}/payments`,
      { method: "GET", headers, signal: controller.signal }
    );

    if (!paymentsRes.ok) {
      throw new ProviderUnavailable(`Razorpay payments lookup failed (HTTP ${paymentsRes.status})`);
    }

    const paymentsBody = await paymentsRes.json().catch(() => null);
    if (!paymentsBody || !Array.isArray(paymentsBody.items)) {
      throw new ProviderUnavailable("Razorpay payments response was malformed");
    }

    const items: any[] = paymentsBody.items;
    const orderStatus = normalizeStatus(order.status);

    let capturedAmount = 0;
    let hasCaptured = false;
    let hasAuthorized = false;
    let hasPending = false;

    for (const item of items) {
      const status = normalizeStatus(item?.status);
      const amount = Number(item?.amount || 0) / 100;
      if (status === "captured" || item?.captured === true) {
        hasCaptured = true;
        capturedAmount += amount - Number(item?.amount_refunded || 0) / 100;
      } else if (status === "authorized") {
        hasAuthorized = true;
      } else if (status === "created" || status === "pending") {
        hasPending = true;
      }
    }

    // Razorpay reports `paid` only after a successful capture. If that contradicts the payments
    // list, the provider answer is incomplete and must not be trusted.
    if (orderStatus === "paid" && !hasCaptured) {
      return {
        outcome: "unknown",
        capturedAmount: null,
        refundState: null,
        chargeOutstanding: true,
        known: false,
        providerOrderStatus: orderStatus,
        providerOrderUsable: false,
      };
    }

    if (hasCaptured) {
      return {
        outcome: "captured",
        capturedAmount: Math.max(0, capturedAmount),
        refundState: null,
        chargeOutstanding: capturedAmount > 0,
        known: true,
        providerOrderStatus: orderStatus,
        providerOrderUsable: false,
      };
    }

    if (hasAuthorized) {
      return {
        outcome: "authorized",
        capturedAmount: null,
        refundState: null,
        chargeOutstanding: true,
        known: true,
        providerOrderStatus: orderStatus,
        providerOrderUsable: true,
      };
    }

    if (hasPending) {
      return {
        outcome: "pending",
        capturedAmount: null,
        refundState: null,
        chargeOutstanding: true,
        known: true,
        providerOrderStatus: orderStatus,
        providerOrderUsable: true,
      };
    }

    return {
      outcome: "no_payment",
      capturedAmount: null,
      refundState: null,
      chargeOutstanding: false,
      known: true,
      providerOrderStatus: orderStatus,
      providerOrderUsable: orderStatus !== "paid",
    };
  } catch (err: any) {
    if (err instanceof ProviderUnavailable) throw err;
    if (err?.name === "AbortError") {
      throw new ProviderUnavailable("Razorpay did not answer before the verification timeout");
    }
    throw new ProviderUnavailable(err?.message || "Razorpay verification failed");
  } finally {
    clearTimeout(timer);
  }
}

function blocked(params: {
  reason: string;
  outcome: Outcome;
  message: string;
  paymentOrderId?: string | null;
  amount?: number | null;
  currency?: string | null;
  orderStatus?: string | null;
  providerOrderId?: string | null;
  providerOrderStatus?: string | null;
  capturedAmount?: number | null;
  refundState?: RefundState;
  degraded?: boolean;
}): Record<string, unknown> {
  return {
    decision: "blocked",
    reason: params.reason,
    outcome: params.outcome,
    payment_order_id: params.paymentOrderId ?? null,
    amount: params.amount ?? null,
    currency: params.currency ?? null,
    order_status: params.orderStatus ?? null,
    provider_order_id: params.providerOrderId ?? null,
    provider_order_status: params.providerOrderStatus ?? null,
    captured_amount: params.capturedAmount ?? null,
    refund_state: params.refundState ?? null,
    reuse_existing_checkout: false,
    degraded: params.degraded === true,
    checked_at: new Date().toISOString(),
    message: params.message,
  };
}

export async function handleVerifyPaymentOrder(
  req: Request,
  deps: VerifyPaymentOrderDependencies = {}
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const envGetter = deps.getEnvFn ?? getEnv;
  const customFetch = deps.fetchFn ?? fetch;

  // 1. Authentication
  const authHeader = req.headers.get("Authorization");
  if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) {
    return jsonResponse({ error: "Missing or invalid Authorization header" }, 401);
  }
  const jwtToken = authHeader.substring(7).trim();
  if (!jwtToken) {
    return jsonResponse({ error: "Missing authentication token" }, 401);
  }

  let adminClient: any;
  try {
    if (deps.adminClient) {
      adminClient = deps.adminClient;
    } else {
      try {
        adminClient = await getSupabaseAdminClient(envGetter);
      } catch {
        const supabaseUrl = envGetter("SUPABASE_URL");
        const serviceRoleKey = envGetter("SUPABASE_SERVICE_ROLE_KEY");
        if (!supabaseUrl || !serviceRoleKey) {
          throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable");
        }
        adminClient = createClient(supabaseUrl, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
      }
    }
  } catch (clientErr: any) {
    logger.error("Failed to initialize database client", {
      functionName: "verify-payment-order",
      error: clientErr?.message,
    });
    return jsonResponse({ error: "Internal configuration error" }, 500);
  }

  let authenticatedUserId: string;
  try {
    const {
      data: { user },
      error: authError,
    } = await adminClient.auth.getUser(jwtToken);
    if (authError || !user) {
      return jsonResponse({ error: "Invalid or expired authentication token" }, 401);
    }
    authenticatedUserId = user.id;
  } catch (err: any) {
    logger.error("Authentication verification failed", {
      functionName: "verify-payment-order",
      error: err?.message,
    });
    return jsonResponse({ error: "Authentication failed" }, 401);
  }

  // 2. Input
  let body: any;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Malformed JSON body" }, 400);
  }

  const bookingId = body?.booking_id;
  if (!bookingId || typeof bookingId !== "string" || !UUID_REGEX.test(bookingId)) {
    return jsonResponse({ error: "Valid UUID booking_id is strictly required" }, 400);
  }

  const requestedOrderId = body?.payment_order_id ?? null;
  if (
    requestedOrderId !== null &&
    (typeof requestedOrderId !== "string" || !UUID_REGEX.test(requestedOrderId))
  ) {
    return jsonResponse({ error: "payment_order_id must be a UUID when provided" }, 400);
  }

  const claimLease = body?.claim_lease === true;
  const leaseToken =
    typeof body?.lease_token === "string" && UUID_REGEX.test(body.lease_token)
      ? body.lease_token
      : null;

  // 3. Ownership: the booking must belong to the authenticated customer.
  const { data: booking, error: bookingError } = await adminClient
    .from("bookings")
    .select("id, customer_id, status")
    .eq("id", bookingId)
    .maybeSingle();

  if (bookingError) {
    logger.error("Database error fetching booking", {
      functionName: "verify-payment-order",
      bookingId,
      error: bookingError.message,
    });
    return jsonResponse({ error: "Database error resolving booking" }, 500);
  }

  if (!booking || booking.customer_id !== authenticatedUserId) {
    // Same answer for missing and foreign bookings: no resource enumeration.
    return jsonResponse({ error: "Booking not found or unauthorized" }, 404);
  }

  // 4. Authoritative outstanding balance (never inferred from an order row).
  let outstandingBalance: number | null = null;
  try {
    const { data: balanceData, error: balanceError } = await adminClient.rpc(
      "calculate_booking_balance",
      { p_booking_id: bookingId }
    );
    if (balanceError) throw new Error(balanceError.message);
    const parsed = Number(balanceData?.outstanding_balance);
    outstandingBalance = Number.isFinite(parsed) ? parsed : null;
  } catch (err: any) {
    logger.error("Balance calculation failed", {
      functionName: "verify-payment-order",
      bookingId,
      error: err?.message,
    });
    return jsonResponse({ error: "Unable to verify the booking balance" }, 500);
  }

  if (outstandingBalance === null) {
    return jsonResponse({ error: "Unable to verify the booking balance" }, 500);
  }

  // 5. Balance orders for this booking, newest first. Historical provider-linked orders are
  //    included on purpose: a late capture on an expired order must still block a retry.
  const { data: orderRows, error: ordersError } = await adminClient
    .from("payment_orders")
    .select("id, amount, currency, status, provider_order_id, created_at")
    .eq("booking_id", bookingId)
    .eq("purpose", "booking_balance")
    .order("created_at", { ascending: false })
    .limit(10);

  if (ordersError) {
    logger.error("Database error fetching balance payment orders", {
      functionName: "verify-payment-order",
      bookingId,
      error: ordersError.message,
    });
    return jsonResponse({ error: "Database error resolving balance payment orders" }, 500);
  }

  const orders: any[] = orderRows || [];

  if (requestedOrderId) {
    const requested = orders.find((row) => row?.id === requestedOrderId);
    if (!requested) {
      return jsonResponse({ error: "Payment order not found or unauthorized" }, 404);
    }
  }

  const targetOrder = requestedOrderId
    ? orders.find((row) => row?.id === requestedOrderId)!
    : orders.find(
        (row) =>
          providerOrderIdOf(row) !== null ||
          ["created", "pending"].includes(normalizeStatus(row?.status))
      ) || null;

  if (outstandingBalance <= 0) {
    return jsonResponse(
      blocked({
        reason: "no_outstanding_balance",
        outcome: "no_payment",
        message: "This booking has no outstanding balance left to pay.",
        paymentOrderId: targetOrder?.id ?? null,
        amount: targetOrder ? num(targetOrder.amount) : null,
        currency: targetOrder?.currency ?? null,
        orderStatus: targetOrder ? normalizeStatus(targetOrder.status) : null,
      })
    );
  }

  if (!PAYABLE_BOOKING_STATUSES.includes(normalizeStatus(booking.status))) {
    return jsonResponse(
      blocked({
        reason: "booking_not_payable",
        outcome: "no_payment",
        message: "This booking can no longer accept a balance payment.",
        paymentOrderId: targetOrder?.id ?? null,
        amount: targetOrder ? num(targetOrder.amount) : null,
        currency: targetOrder?.currency ?? null,
        orderStatus: targetOrder ? normalizeStatus(targetOrder.status) : null,
      })
    );
  }

  const keyId = envGetter("RAZORPAY_KEY_ID");
  const keySecret = envGetter("RAZORPAY_KEY_SECRET");

  // 6. Reconcile the target order and any other provider-linked balance order (bounded).
  const providerLinked = orders
    .filter((row) => providerOrderIdOf(row) !== null)
    .slice(0, MAX_RECONCILED_ORDERS);

  const reconciled = new Map<
    string,
    {
      verdict: ProviderVerdict | null;
      refund: { state: RefundState; refundableKnown: boolean; hasCapturedRow: boolean };
    }
  >();

  for (const row of providerLinked) {
    const refund = await readRefundState(adminClient, row.id);

    if (!keyId || !keySecret) {
      reconciled.set(row.id, { verdict: null, refund });
      continue;
    }

    try {
      const verdict = await fetchProviderVerdict({
        fetchFn: customFetch,
        keyId,
        keySecret,
        providerOrderId: providerOrderIdOf(row)!,
        expectedAmountPaise: num(row.amount) === null ? null : Math.round(num(row.amount)! * 100),
      });
      reconciled.set(row.id, { verdict, refund });
    } catch (err: any) {
      logger.warn("Provider reconciliation failed", {
        functionName: "verify-payment-order",
        paymentOrderId: row.id,
        error: err?.message,
      });
      reconciled.set(row.id, { verdict: null, refund });
    }
  }

  const describe = (row: any) => ({
    paymentOrderId: row?.id ?? null,
    amount: row ? num(row.amount) : null,
    currency: row?.currency ?? null,
    orderStatus: row ? normalizeStatus(row.status) : null,
    providerOrderId: row ? providerOrderIdOf(row) : null,
  });

  /** Same fields with the wire names the client contract uses. */
  const verdictFields = (row: any) => ({
    payment_order_id: row?.id ?? null,
    amount: row ? num(row.amount) : null,
    currency: row?.currency ?? null,
    order_status: row ? normalizeStatus(row.status) : null,
    provider_order_id: row ? providerOrderIdOf(row) : null,
  });

  // 6a. Any order whose state cannot be established blocks the retry outright.
  for (const row of providerLinked) {
    const entry = reconciled.get(row.id)!;
    if (!entry.verdict) {
      return jsonResponse(
        blocked({
          ...describe(row),
          reason: "provider_unavailable",
          outcome: "unknown",
          degraded: true,
          message:
            "We could not confirm with the payment provider whether an earlier balance payment is still pending. Please do not pay again — refresh the status in a few minutes, and contact support with your booking reference if this continues.",
        })
      );
    }
    if (!entry.verdict.known) {
      return jsonResponse(
        blocked({
          ...describe(row),
          reason: "provider_unknown",
          outcome: "unknown",
          providerOrderStatus: entry.verdict.providerOrderStatus,
          message:
            "The payment provider's answer for an earlier balance attempt was incomplete, so its outcome is not established. Please do not pay again — contact support with your booking reference.",
        })
      );
    }
  }

  // 6b. A captured (or still-capturable) charge blocks a retry.
  for (const row of providerLinked) {
    const { verdict, refund } = reconciled.get(row.id)!;
    if (!verdict) continue;

    if (verdict.outcome === "captured") {
      if (!refund.refundableKnown) {
        return jsonResponse(
          blocked({
            ...describe(row),
            reason: "provider_unknown",
            outcome: "unknown",
            degraded: true,
            providerOrderStatus: verdict.providerOrderStatus,
            capturedAmount: verdict.capturedAmount,
            message:
              "A payment was received for an earlier balance attempt, but its refund state could not be read. Please do not pay again — contact support with your booking reference.",
          })
        );
      }

      if (refund.state === "failed") {
        return jsonResponse(
          blocked({
            ...describe(row),
            reason: "refund_failed",
            outcome: "refund_pending",
            providerOrderStatus: verdict.providerOrderStatus,
            capturedAmount: verdict.capturedAmount,
            refundState: refund.state,
            message:
              "A payment was received for an earlier balance attempt and its refund could not be completed automatically. Please do not pay again — contact support with your booking reference.",
          })
        );
      }

      if (refund.state === "processed") {
        // Every captured charge on this order has been refunded: the money is back.
        continue;
      }

      if (refund.state) {
        return jsonResponse(
          blocked({
            ...describe(row),
            reason: "refund_pending",
            outcome: "refund_pending",
            providerOrderStatus: verdict.providerOrderStatus,
            capturedAmount: verdict.capturedAmount,
            refundState: refund.state,
            message:
              "A payment was received for an earlier balance attempt and a refund is in progress. Please do not pay again — check this booking again once the refund completes.",
          })
        );
      }

      // Captured with no refund obligation recorded yet: the webhook has not reconciled it. The
      // money is real, so a retry stays blocked until the server applies or refunds it.
      return jsonResponse(
        blocked({
          ...describe(row),
          reason: "payment_captured",
          outcome: "captured",
          providerOrderStatus: verdict.providerOrderStatus,
          capturedAmount: verdict.capturedAmount,
          message:
            "A payment was received for an earlier balance attempt and is still being recorded. Please do not pay again — refresh the status in a few minutes.",
        })
      );

    }

    if (verdict.outcome === "authorized") {
      return jsonResponse(
        blocked({
          ...describe(row),
          reason: "payment_authorized",
          outcome: "authorized",
          providerOrderStatus: verdict.providerOrderStatus,
          message:
            "An earlier balance payment is still authorised with the bank and may still be captured. Please do not pay again — refresh the status in a few minutes.",
        })
      );
    }

    if (verdict.outcome === "pending") {
      return jsonResponse(
        blocked({
          ...describe(row),
          reason: "payment_pending",
          outcome: "pending",
          providerOrderStatus: verdict.providerOrderStatus,
          message:
            "An earlier balance payment is still processing with the payment provider. Please do not pay again — refresh the status in a few minutes.",
        })
      );
    }
  }

  // 6c. Everything verified: no charge is outstanding. Decide whether a checkout may start.
  const reuseOrder =
    orders.find(
      (row) =>
        providerOrderIdOf(row) !== null &&
        ["created", "pending"].includes(normalizeStatus(row?.status))
    ) || null;

  const targetProviderVerdict = reuseOrder ? reconciled.get(reuseOrder.id)?.verdict : null;
  const reuseExistingCheckout = Boolean(
    reuseOrder && targetProviderVerdict?.outcome === "no_payment" && targetProviderVerdict.providerOrderUsable
  );

  // 7. Concurrency lease: only the pre-checkout gate claims one.
  if (
    claimLease &&
    targetOrder &&
    ["created", "pending"].includes(normalizeStatus(targetOrder.status))
  ) {
    const { data: lease, error: leaseError } = await adminClient.rpc(
      "claim_balance_checkout_lease",
      {
        p_payment_order_id: targetOrder.id,
        p_lease_seconds: DEFAULT_LEASE_SECONDS,
        p_lease_token: leaseToken,
      }
    );

    if (leaseError) {
      logger.error("Checkout lease claim failed", {
        functionName: "verify-payment-order",
        paymentOrderId: targetOrder.id,
        error: leaseError.message,
      });
      return jsonResponse(
        blocked({
          ...describe(targetOrder),
          reason: "provider_unavailable",
          outcome: "unknown",
          degraded: true,
          message:
            "We could not reserve this payment safely, so the checkout was not opened. Please try again in a moment.",
        })
      );
    }

    const claimed = lease?.claimed === true;
    const retryAfter = num(lease?.retry_after_seconds) ?? DEFAULT_LEASE_SECONDS;
    if (!claimed) {
      return jsonResponse(
        blocked({
          ...describe(targetOrder),
          reason: "concurrent_attempt",
          outcome: "pending",
          message: `Another payment attempt for this booking is already in progress. Please wait ${Math.ceil(
            retryAfter / 60
          )} minute(s) and refresh the status before trying again.`,
        })
      );
    }

    return jsonResponse({
      decision: "retry_allowed",
      reason: "allowed",
      outcome: "no_payment",
      ...verdictFields(targetOrder),
      provider_order_status: targetProviderVerdict?.providerOrderStatus ?? null,
      captured_amount: targetProviderVerdict?.capturedAmount ?? null,
      refund_state: null,
      reuse_existing_checkout: reuseExistingCheckout,
      degraded: false,
      checked_at: new Date().toISOString(),
      lease_token: typeof lease?.lease_token === "string" ? lease.lease_token : null,
      message:
        "No balance payment is pending or captured for this booking. You can pay the remaining balance.",
    });
  }

  return jsonResponse({
    decision: "retry_allowed",
    reason: "allowed",
    outcome: "no_payment",
    ...verdictFields(reuseOrder),
    provider_order_status: targetProviderVerdict?.providerOrderStatus ?? null,
    captured_amount: null,
    refund_state: null,
    reuse_existing_checkout: reuseExistingCheckout,
    degraded: false,
    checked_at: new Date().toISOString(),
    message:
      "No balance payment is pending or captured for this booking. You can pay the remaining balance.",
  });
}

// Default export / Deno server entry point
if (typeof (globalThis as any).Deno !== "undefined") {
  (globalThis as any).Deno.serve(async (req: Request) => {
    return handleVerifyPaymentOrder(req);
  });
}
