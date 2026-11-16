// supabase/functions/create-razorpay-order/index.ts
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders, jsonResponse } from "../_shared/response.ts";
import { getEnv, getSupabaseAdminClient } from "../_shared/supabase.ts";
import { logger } from "../_shared/logger.ts";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Equality check for two monetary values as returned by PostgREST.
 *
 * Used ONLY to explain a zero-row CAS ("amount changed" vs "already claimed"), never to
 * build a query filter: the CAS compares the value read from the database verbatim, so no
 * rounding or float re-encoding can ever widen or narrow the match.
 */
function isSameAmount(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  const left = typeof a === "number" ? a : Number(a);
  const right = typeof b === "number" ? b : Number(b);
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return String(a).trim() === String(b).trim();
  }
  return left === right;
}

export interface CreateOrderDependencies {
  adminClient?: any;
  fetchFn?: typeof fetch;
  getEnvFn?: (key: string) => string | undefined;
  staleThresholdMs?: number;
  maxOperationDurationMs?: number;
  pollingDelaysMs?: number[];
  sleepFn?: (ms: number) => Promise<void>;
  secondLookupDelayMs?: number;
}

export interface RazorpayCandidateOrder {
  id: string;
  receipt?: string;
  amount: number;
  currency: string;
  notes?: Record<string, any>;
  status?: string;
}

export interface ReceiptLookupResult {
  status: "found" | "not_found" | "ambiguous" | "mismatch" | "error" | "timeout" | "paid" | "rate_limited";
  candidate?: RazorpayCandidateOrder;
  error?: string;
  statusCode?: number;
}

/**
 * Authoritative lookup of an existing Razorpay order by local payment_orders.id (receipt).
 *
 * Enforces:
 * 1. Receipt matches paymentOrderId.
 * 2. notes.payment_order_id matches paymentOrderId.
 * 3. notes.purpose matches expectedPurpose.
 * 4. amount matches expectedAmountPaise exactly.
 * 5. currency matches expectedCurrency.
 * 6. Exactly 1 matching order candidate (multiple candidates fail closed).
 * 7. Bounded by remaining operation deadline including response parsing.
 */
export async function lookupRazorpayOrderByReceipt(
  paymentOrderId: string,
  expectedPurpose: string,
  expectedAmountPaise: number,
  expectedCurrency: string,
  keyId: string,
  keySecret: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = 10000
): Promise<ReceiptLookupResult> {
  if (timeoutMs <= 0) {
    return {
      status: "timeout",
      error: "Operation deadline exceeded before receipt lookup could begin",
    };
  }

  const btoaFn = (globalThis as any).btoa;
  const authCredentials = btoaFn
    ? btoaFn(`${keyId}:${keySecret}`)
    : (globalThis as any).Buffer?.from(`${keyId}:${keySecret}`).toString("base64");

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `https://api.razorpay.com/v1/orders?receipt=${encodeURIComponent(paymentOrderId)}`;
    const res = await fetchFn(url, {
      method: "GET",
      headers: {
        Authorization: `Basic ${authCredentials}`,
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      if (res.status === 429) {
        return {
          status: "rate_limited",
          statusCode: 429,
          error: "Razorpay API rate limit exceeded during receipt lookup",
        };
      }
      return {
        status: "error",
        statusCode: res.status,
        error: `Receipt lookup returned status ${res.status}`,
      };
    }

    let data: any;
    try {
      data = await res.json();
    } catch {
      return { status: "error", error: "Malformed JSON response from receipt lookup" };
    }

    // Harden response structure validation:
    // - A valid empty items array is recognized as an empty result (not_found).
    // - A missing items property is not silently interpreted as empty; it fails closed.
    // - A non-array items property fails closed.
    if (
      !data ||
      typeof data !== "object" ||
      !Object.prototype.hasOwnProperty.call(data, "items") ||
      !Array.isArray(data.items)
    ) {
      return {
        status: "mismatch",
        error: "Receipt lookup response missing valid items array",
      };
    }

    const items: any[] = data.items;
    if (items.length === 0) {
      return { status: "not_found" };
    }

    const receiptMatches = items.filter((item: any) => item?.receipt === paymentOrderId);
    if (receiptMatches.length === 0) {
      return { status: "not_found" };
    }

    if (receiptMatches.length > 1) {
      return { status: "ambiguous", error: "Multiple orders found for receipt" };
    }

    const candidate = receiptMatches[0];
    if (!candidate || typeof candidate !== "object") {
      return { status: "mismatch", error: "Candidate is not a valid object" };
    }

    const candidateId = candidate.id;
    const hasValidId = typeof candidateId === "string" && candidateId.trim().length > 0;
    const receiptMatch = candidate.receipt === paymentOrderId;
    const orderIdMatch = candidate?.notes?.payment_order_id === paymentOrderId;
    const purposeMatch = candidate?.notes?.purpose === expectedPurpose;
    const amountMatch = Number(candidate?.amount) === expectedAmountPaise;
    const currencyMatch = candidate?.currency === expectedCurrency;

    if (!hasValidId || !receiptMatch || !orderIdMatch || !purposeMatch || !amountMatch || !currencyMatch) {
      return {
        status: "mismatch",
        candidate,
        error: `Candidate mismatch or invalid: hasValidId=${hasValidId}, receiptMatch=${receiptMatch}, orderIdMatch=${orderIdMatch}, purposeMatch=${purposeMatch}, amountMatch=${amountMatch}, currencyMatch=${currencyMatch}`,
      };
    }

    // Validate recovered order status:
    // Only 'created' and 'attempted' may be recovered for checkout completion.
    // 'paid' requires reconciliation and must never be linked or returned as a usable checkout order.
    // Missing, undefined, or unrecognized status fails closed.
    const candidateStatus = candidate?.status;
    if (candidateStatus === "paid") {
      return {
        status: "paid",
        candidate,
        error: "Recovered Razorpay order is already paid; payment reconciliation is required",
      };
    }

    if (candidateStatus !== "created" && candidateStatus !== "attempted") {
      return {
        status: "mismatch",
        candidate,
        error: `Candidate status invalid or unrecognized: ${candidateStatus}`,
      };
    }

    return { status: "found", candidate };
  } catch (err: any) {
    const isTimeout =
      err?.name === "AbortError" || /timed?\s*out|timeout/i.test(err?.message ?? "");
    return {
      status: isTimeout ? "timeout" : "error",
      error: err?.message ?? "Network error",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function handleCreateRazorpayOrder(
  req: Request,
  deps: CreateOrderDependencies = {}
): Promise<Response> {
  // 1. Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const envGetter = deps.getEnvFn ?? getEnv;
  const customFetch = deps.fetchFn ?? fetch;

  // 2. Require valid Supabase JWT before accessing backend resources
  const authHeader = req.headers.get("Authorization");
  if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) {
    return jsonResponse({ error: "Missing or invalid Authorization header" }, 401);
  }

  const jwtToken = authHeader.substring(7).trim();
  if (!jwtToken) {
    return jsonResponse({ error: "Missing authentication token" }, 401);
  }

  // 3. Resolve Admin Client for authoritative database access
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
        if (supabaseUrl && serviceRoleKey) {
          adminClient = createClient(supabaseUrl, serviceRoleKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
        } else {
          throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable");
        }
      }
    }
  } catch (clientErr: any) {
    logger.error("Failed to initialize database client", {
      functionName: "create-razorpay-order",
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
      functionName: "create-razorpay-order",
      error: err?.message,
    });
    return jsonResponse({ error: "Authentication failed" }, 401);
  }

  // 4. Parse input body and validate payment_order_id
  let body: { payment_order_id?: string; lease_token?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Malformed JSON body" }, 400);
  }

  const paymentOrderId = body?.payment_order_id;
  if (!paymentOrderId || typeof paymentOrderId !== "string" || !UUID_REGEX.test(paymentOrderId)) {
    return jsonResponse(
      { error: "Valid UUID payment_order_id is strictly required" },
      400
    );
  }

  const leaseToken =
    typeof body?.lease_token === "string" && UUID_REGEX.test(body.lease_token)
      ? body.lease_token
      : undefined;

  // 5. Fetch authoritative payment order from database
  const { data: order, error: orderError } = await adminClient
    .from("payment_orders")
    .select(
      "id, booking_id, kundli_order_id, subscription_id, purpose, amount, currency, status, provider, provider_order_id, updated_at, checkout_lease_expires_at, checkout_lease_token"
    )
    .eq("id", paymentOrderId)
    .maybeSingle();

  if (orderError) {
    logger.error("Database error fetching payment order", {
      functionName: "create-razorpay-order",
      paymentOrderId,
      error: orderError.message,
    });
    return jsonResponse({ error: "Database error resolving payment order" }, 500);
  }

  // Protect against resource enumeration: identical response for not found and unauthorized
  if (!order) {
    return jsonResponse({ error: "Payment order not found or unauthorized" }, 404);
  }

  // 6. Authorize ownership from actual current schema
  if (order.booking_id) {
    const { data: booking, error: bookingErr } = await adminClient
      .from("bookings")
      .select("id, customer_id")
      .eq("id", order.booking_id)
      .maybeSingle();

    if (bookingErr || !booking || booking.customer_id !== authenticatedUserId) {
      return jsonResponse({ error: "Payment order not found or unauthorized" }, 404);
    }
  } else if (order.kundli_order_id) {
    const { data: kundli, error: kundliErr } = await adminClient
      .from("kundli_orders")
      .select("id, customer_id")
      .eq("id", order.kundli_order_id)
      .maybeSingle();

    if (kundliErr || !kundli || kundli.customer_id !== authenticatedUserId) {
      return jsonResponse({ error: "Payment order not found or unauthorized" }, 404);
    }
  } else if (order.subscription_id) {
    const { data: subscription, error: subErr } = await adminClient
      .from("astrology_subscriptions")
      .select("id, customer_id")
      .eq("id", order.subscription_id)
      .maybeSingle();

    if (subErr || !subscription || subscription.customer_id !== authenticatedUserId) {
      return jsonResponse({ error: "Payment order not found or unauthorized" }, 404);
    }
  } else {
    return jsonResponse({ error: "Invalid payment order target" }, 400);
  }

  // 6b. Checkout lease protection:
  // An active checkout lease owned by another token must not be displaced by order creation or recovery.
  const leaseExpiresAtMs = order.checkout_lease_expires_at ? Date.parse(order.checkout_lease_expires_at) : NaN;
  const hasActiveLease = !Number.isNaN(leaseExpiresAtMs) && leaseExpiresAtMs > Date.now();
  if (
    hasActiveLease &&
    order.checkout_lease_token &&
    order.checkout_lease_token !== leaseToken
  ) {
    const retryAfterSeconds = Math.max(1, Math.ceil((leaseExpiresAtMs - Date.now()) / 1000));
    logger.warn("Active checkout lease held by another client; refusing order creation", {
      functionName: "create-razorpay-order",
      paymentOrderId: order.id,
      retryAfterSeconds,
    });
    return jsonResponse(
      {
        error: "Another payment attempt for this booking is already in progress",
        code: "concurrent_checkout_lease",
        retry_after_seconds: retryAfterSeconds,
      },
      409
    );
  }

  // 7. Payment State Machine Validations
  if (order.status === "paid") {
    return jsonResponse({ error: "Payment order is already paid" }, 400);
  }

  if (["failed", "cancelled", "expired"].includes(order.status)) {
    return jsonResponse(
      { error: `Payment order is not payable (current status: ${order.status})` },
      400
    );
  }

  if (order.provider !== "razorpay") {
    return jsonResponse(
      { error: `Unsupported payment provider: ${order.provider}` },
      400
    );
  }

  const numericAmount = Number(order.amount);
  if (isNaN(numericAmount) || numericAmount <= 0) {
    return jsonResponse({ error: "Invalid payment order obligation amount" }, 400);
  }

  const amountPaise = Math.round(numericAmount * 100);
  const keyId = envGetter("RAZORPAY_KEY_ID");
  const keySecret = envGetter("RAZORPAY_KEY_SECRET");

  if (!keyId || !keySecret) {
    logger.error("Razorpay API credentials missing in environment", {
      functionName: "create-razorpay-order",
      paymentOrderId: order.id,
    });
    return jsonResponse({ error: "Payment gateway configuration error" }, 500);
  }

  // 8. Idempotency: provider_order_id already populated
  if (order.provider_order_id) {
    logger.info("Returning existing Razorpay order ID idempotently", {
      functionName: "create-razorpay-order",
      paymentOrderId: order.id,
      razorpayOrderId: order.provider_order_id,
    });
    return jsonResponse(
      {
        success: true,
        razorpay_order_id: order.provider_order_id,
        amount: amountPaise,
        currency: order.currency,
        key_id: keyId,
      },
      200
    );
  }

  // Absolute operation deadline bounding the complete recovery operation.
  // The total allowed operation time must be strictly shorter than the stale threshold.
  const operationStartTime = Date.now();
  const staleThresholdMs = deps.staleThresholdMs ?? 15_000;
  const maxOperationDurationMs =
    deps.maxOperationDurationMs ?? Math.min(staleThresholdMs - 5000, 10_000);
  const operationDeadlineMs = operationStartTime + maxOperationDurationMs;
  const getRemainingBudgetMs = (): number => operationDeadlineMs - Date.now();
  const MIN_REQUEST_BUDGET_MS = 500;

  const sleep =
    deps.sleepFn ??
    ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  let currentClaimTimestamp: string;

  // 9. Handle pending orders: atomic recovery claim and receipt verification
  if (order.status === "pending" && !order.provider_order_id) {
    const orderUpdatedAtMs = order.updated_at ? Date.parse(order.updated_at) : NaN;
    const isStale =
      !Number.isNaN(orderUpdatedAtMs) &&
      Date.now() - orderUpdatedAtMs >= staleThresholdMs;

    if (!isStale) {
      return jsonResponse(
        {
          error: "Payment order creation is currently in progress",
          code: "payment_order_in_progress",
          retry_after_seconds: 15,
        },
        409
      );
    }

    // Atomic recovery CAS claim: exact payment_order_id, status=pending, amount matches,
    // exact previously read updated_at, provider_order_id IS NULL.
    const recoveryClaimTimestamp = new Date().toISOString();
    let claimQuery = adminClient
      .from("payment_orders")
      .update({
        updated_at: recoveryClaimTimestamp,
      })
      .eq("id", order.id)
      .eq("status", "pending")
      .eq("amount", order.amount)
      .is("provider_order_id", null);

    if (order.updated_at) {
      claimQuery = claimQuery.eq("updated_at", order.updated_at);
    }

    const { data: claimedRows, error: claimErr } = await claimQuery.select("id, updated_at");

    if (claimErr) {
      logger.error("Database error during recovery CAS claim", {
        functionName: "create-razorpay-order",
        paymentOrderId: order.id,
        error: claimErr.message,
      });
      return jsonResponse({ error: "Database error claiming payment order" }, 500);
    }

    if (!claimedRows || claimedRows.length === 0) {
      // Recovery claim lost to a concurrent retry
      const { data: freshOrder } = await adminClient
        .from("payment_orders")
        .select("id, status, provider_order_id, amount, currency")
        .eq("id", order.id)
        .maybeSingle();

      if (freshOrder && !isSameAmount(freshOrder.amount, order.amount)) {
        logger.warn("Payment order amount changed before recovery claim", {
          functionName: "create-razorpay-order",
          paymentOrderId: order.id,
        });
        return jsonResponse(
          {
            error: "Payment order amount changed. Please refresh the amount and try again.",
            code: "payment_order_amount_changed",
          },
          409
        );
      }

      if (freshOrder?.provider_order_id) {
        return jsonResponse(
          {
            success: true,
            razorpay_order_id: freshOrder.provider_order_id,
            amount: Math.round(Number(freshOrder.amount) * 100),
            currency: freshOrder.currency,
            key_id: keyId,
          },
          200
        );
      }

      return jsonResponse(
        {
          error: "Payment order creation is currently in progress",
          code: "payment_order_in_progress",
          retry_after_seconds: 15,
        },
        409
      );
    }

    currentClaimTimestamp = claimedRows[0]?.updated_at ?? recoveryClaimTimestamp;

    // Helper to persist recovered order with fencing token
    const persistRecoveredOrder = async (candidate: RazorpayCandidateOrder): Promise<Response> => {
      logger.info("Recovered existing Razorpay order via receipt lookup", {
        functionName: "create-razorpay-order",
        paymentOrderId: order.id,
        razorpayOrderId: candidate.id,
      });

      const { data: finalUpdate, error: finalError } = await adminClient
        .from("payment_orders")
        .update({
          provider_order_id: candidate.id,
          updated_at: new Date().toISOString(),
        })
        .eq("id", order.id)
        .eq("status", "pending")
        .eq("amount", order.amount)
        .eq("updated_at", currentClaimTimestamp)
        .is("provider_order_id", null)
        .select("id, provider_order_id");

      if (finalError || !finalUpdate || finalUpdate.length === 0) {
        logger.error("Failed to persist recovered Razorpay order ID to database", {
          functionName: "create-razorpay-order",
          paymentOrderId: order.id,
          razorpayOrderId: candidate.id,
          error: finalError?.message ?? "Zero rows updated (claim superseded)",
        });
        return jsonResponse({ error: "Failed to persist gateway order" }, 500);
      }

      return jsonResponse(
        {
          success: true,
          razorpay_order_id: candidate.id,
          amount: amountPaise,
          currency: order.currency,
          key_id: keyId,
        },
        200
      );
    };

    // Helper to evaluate receipt lookup outcome
    const evaluateLookupResult = (lookupResult: ReceiptLookupResult): Response | null => {
      if (lookupResult.status === "paid") {
        logger.warn("Matching Razorpay order is already paid; refusing checkout and requiring reconciliation", {
          functionName: "create-razorpay-order",
          paymentOrderId: order.id,
          razorpayOrderId: lookupResult.candidate?.id,
        });
        return jsonResponse(
          {
            error: "Payment already received on gateway. Payment reconciliation is required.",
            code: "payment_reconciliation_required",
          },
          409
        );
      }

      if (lookupResult.status === "rate_limited") {
        logger.warn("Razorpay API rate limit exceeded during receipt lookup", {
          functionName: "create-razorpay-order",
          paymentOrderId: order.id,
        });
        return jsonResponse(
          {
            error: "Payment gateway rate limit exceeded. Please retry in a few moments.",
            code: "gateway_rate_limited",
            retry_after_seconds: 15,
          },
          429
        );
      }

      if (lookupResult.status === "ambiguous" || lookupResult.status === "mismatch") {
        logger.error("Receipt lookup found invalid or ambiguous order candidates", {
          functionName: "create-razorpay-order",
          paymentOrderId: order.id,
          status: lookupResult.status,
          error: lookupResult.error,
        });
        return jsonResponse({ error: "Gateway order verification failed" }, 502);
      }

      if (lookupResult.status === "error" || lookupResult.status === "timeout") {
        logger.error("Receipt lookup failed due to network error or gateway issue", {
          functionName: "create-razorpay-order",
          paymentOrderId: order.id,
          status: lookupResult.status,
          error: lookupResult.error,
        });
        return jsonResponse(
          { error: "Payment gateway error during receipt lookup" },
          lookupResult.status === "timeout" ? 504 : 502
        );
      }

      return null;
    };

    // 1st authoritative receipt lookup
    const remainingBudgetMs = getRemainingBudgetMs();
    if (remainingBudgetMs < MIN_REQUEST_BUDGET_MS) {
      logger.warn("Operation deadline expired before first receipt lookup could begin", {
        functionName: "create-razorpay-order",
        paymentOrderId: order.id,
        remainingBudgetMs,
      });
      return jsonResponse(
        {
          error: "Gateway operation deadline exceeded. Please try again.",
          retry_after_seconds: 15,
        },
        504
      );
    }

    const lookupTimeoutMs = Math.min(10000, remainingBudgetMs);
    const lookupResult1 = await lookupRazorpayOrderByReceipt(
      order.id,
      order.purpose,
      amountPaise,
      order.currency,
      keyId,
      keySecret,
      customFetch,
      lookupTimeoutMs
    );

    if (lookupResult1.status === "found" && lookupResult1.candidate) {
      return await persistRecoveredOrder(lookupResult1.candidate);
    }

    const earlyExit1 = evaluateLookupResult(lookupResult1);
    if (earlyExit1) {
      return earlyExit1;
    }

    // If first lookup is a valid empty collection ("not_found"), wait approx 1 second and do second lookup
    if (lookupResult1.status === "not_found") {
      const secondDelayMs = deps.secondLookupDelayMs ?? 1000;
      if (secondDelayMs > 0) {
        const remainingBeforeDelay = getRemainingBudgetMs();
        if (remainingBeforeDelay < secondDelayMs + MIN_REQUEST_BUDGET_MS) {
          logger.warn("Operation deadline exceeded before second receipt lookup delay", {
            functionName: "create-razorpay-order",
            paymentOrderId: order.id,
          });
          return jsonResponse(
            {
              error: "Gateway operation deadline exceeded. Please try again.",
              retry_after_seconds: 15,
            },
            504
          );
        }
        await sleep(secondDelayMs);
      }

      const budgetSecond = getRemainingBudgetMs();
      if (budgetSecond < MIN_REQUEST_BUDGET_MS) {
        logger.warn("Operation deadline exceeded before second receipt lookup", {
          functionName: "create-razorpay-order",
          paymentOrderId: order.id,
        });
        return jsonResponse(
          {
            error: "Gateway operation deadline exceeded. Please try again.",
            retry_after_seconds: 15,
          },
          504
        );
      }

      const secondTimeoutMs = Math.min(10000, budgetSecond);
      const lookupResult2 = await lookupRazorpayOrderByReceipt(
        order.id,
        order.purpose,
        amountPaise,
        order.currency,
        keyId,
        keySecret,
        customFetch,
        secondTimeoutMs
      );

      if (lookupResult2.status === "found" && lookupResult2.candidate) {
        return await persistRecoveredOrder(lookupResult2.candidate);
      }

      const earlyExit2 = evaluateLookupResult(lookupResult2);
      if (earlyExit2) {
        return earlyExit2;
      }

      // Only if lookupResult2.status === "not_found" may the handler proceed to guarded POST below!
    }
  } else if (order.status === "created") {
    // 10. Atomic CAS claim (status: 'created' -> 'pending', amount unchanged)
    const claimTimestamp = new Date().toISOString();
    const { data: claimedRows, error: claimErr } = await adminClient
      .from("payment_orders")
      .update({
        status: "pending",
        updated_at: claimTimestamp,
      })
      .eq("id", order.id)
      .eq("status", "created")
      .eq("amount", order.amount)
      .is("provider_order_id", null)
      .select("id, status, provider_order_id, updated_at");

    if (claimErr) {
      logger.error("Database error during CAS claim", {
        functionName: "create-razorpay-order",
        paymentOrderId: order.id,
        error: claimErr.message,
      });
      return jsonResponse({ error: "Database error claiming payment order" }, 500);
    }

    // If zero rows updated, another concurrent request won the claim
    if (!claimedRows || claimedRows.length === 0) {
      const { data: freshOrder } = await adminClient
        .from("payment_orders")
        .select("id, status, provider_order_id, amount, currency")
        .eq("id", order.id)
        .maybeSingle();

      if (freshOrder && !isSameAmount(freshOrder.amount, order.amount)) {
        logger.warn("Payment order amount changed before claim; refusing to create a gateway order", {
          functionName: "create-razorpay-order",
          paymentOrderId: order.id,
          providerLinked: Boolean(freshOrder.provider_order_id),
        });
        return jsonResponse(
          {
            error: "Payment order amount changed. Please refresh the amount and try again.",
            code: "payment_order_amount_changed",
          },
          409
        );
      }

      if (freshOrder?.provider_order_id) {
        return jsonResponse(
          {
            success: true,
            razorpay_order_id: freshOrder.provider_order_id,
            amount: Math.round(Number(freshOrder.amount) * 100),
            currency: freshOrder.currency,
            key_id: keyId,
          },
          200
        );
      }

      if (freshOrder?.status === "pending" && !freshOrder.provider_order_id) {
        return jsonResponse(
          { error: "Payment order creation is currently in progress" },
          409
        );
      }

      return jsonResponse(
        { error: "Payment order state changed concurrently" },
        400
      );
    }

    currentClaimTimestamp = claimedRows[0]?.updated_at ?? claimTimestamp;
  } else {
    return jsonResponse(
      { error: "Payment order state invalid for order creation" },
      400
    );
  }

  // 11. Guarded POST to Razorpay API (this request owns the claim token)
  // Verify operation deadline before initiating POST /v1/orders
  const postBudgetMs = getRemainingBudgetMs();
  if (postBudgetMs < MIN_REQUEST_BUDGET_MS) {
    logger.warn("Operation deadline expired before provider order creation could begin", {
      functionName: "create-razorpay-order",
      paymentOrderId: order.id,
      postBudgetMs,
    });
    return jsonResponse(
      {
        error:
          "Gateway operation deadline exceeded before order creation could begin. Please try again.",
        retry_after_seconds: 15,
      },
      504
    );
  }

  const btoaFn = (globalThis as any).btoa;
  const authCredentials = btoaFn
    ? btoaFn(`${keyId}:${keySecret}`)
    : (globalThis as any).Buffer?.from(`${keyId}:${keySecret}`).toString("base64");
  const rzpPayload = {
    amount: amountPaise,
    currency: order.currency,
    receipt: order.id,
    notes: {
      payment_order_id: order.id,
      purpose: order.purpose,
    },
  };

  let rzpResponse: Response;
  let rzpData: any = null;
  let errText = "";

  const postTimeoutMs = Math.min(10000, postBudgetMs);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), postTimeoutMs);
  try {
    rzpResponse = await customFetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${authCredentials}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(rzpPayload),
      signal: controller.signal,
    });

    if (rzpResponse.ok) {
      try {
        rzpData = await rzpResponse.json();
      } catch {
        rzpData = null;
      }
    } else {
      try {
        errText = await rzpResponse.text();
      } catch {
        errText = "";
      }
    }
  } catch (fetchErr: any) {
    const isTimeout =
      fetchErr?.name === "AbortError" || /timed?\s*out|timeout/i.test(fetchErr?.message ?? "");
    logger.error("Razorpay network request failed or timed out", {
      functionName: "create-razorpay-order",
      paymentOrderId: order.id,
      error: fetchErr?.message ?? "Network error",
    });

    // Leave the row in 'pending' status so subsequent retries can safely self-recover
    // via receipt lookup. Do NOT blindly reset to 'created'.
    return jsonResponse(
      { error: isTimeout ? "Payment gateway timeout" : "Payment gateway network error" },
      isTimeout ? 504 : 502
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (!rzpResponse.ok) {
    if (rzpResponse.status === 429) {
      logger.warn("Razorpay order creation returned rate limit (429)", {
        functionName: "create-razorpay-order",
        paymentOrderId: order.id,
      });
      return jsonResponse(
        {
          error: "Payment gateway rate limit exceeded. Please retry in a few moments.",
          code: "gateway_rate_limited",
          retry_after_seconds: 15,
        },
        429
      );
    }

    let errBody: any;
    try {
      errBody = errText ? JSON.parse(errText) : null;
    } catch {
      errBody = null;
    }

    const description = errBody?.error?.description || errText || "";
    const lowerDesc = description.toLowerCase();

    // Check duplicate receipt error: "An order with the same receipt value has already been created on this account."
    const isDuplicateReceipt =
      rzpResponse.status === 400 &&
      (lowerDesc.includes("same receipt") ||
        lowerDesc.includes("receipt value has already been created") ||
        lowerDesc.includes("receipt already exists"));

    if (isDuplicateReceipt) {
      logger.warn("Razorpay returned duplicate receipt error; executing bounded polling recovery", {
        functionName: "create-razorpay-order",
        paymentOrderId: order.id,
        description,
      });

      const pollingDelays = deps.pollingDelaysMs ?? [1000, 2000, 4000];
      const sleep =
        deps.sleepFn ??
        ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

      let recoveredOrder: any = null;
      for (const delay of pollingDelays) {
        const remainingBeforePoll = getRemainingBudgetMs();
        if (remainingBeforePoll < delay + MIN_REQUEST_BUDGET_MS) {
          logger.warn("Operation deadline reached; aborting duplicate receipt polling", {
            functionName: "create-razorpay-order",
            paymentOrderId: order.id,
            remainingBeforePoll,
          });
          break;
        }

        if (delay > 0) {
          await sleep(delay);
        }

        const pollBudget = getRemainingBudgetMs();
        if (pollBudget < MIN_REQUEST_BUDGET_MS) {
          break;
        }

        const pollTimeoutMs = Math.min(10000, pollBudget);
        const pollResult = await lookupRazorpayOrderByReceipt(
          order.id,
          order.purpose,
          amountPaise,
          order.currency,
          keyId,
          keySecret,
          customFetch,
          pollTimeoutMs
        );
        if (pollResult.status === "found" && pollResult.candidate) {
          recoveredOrder = pollResult.candidate;
          break;
        } else if (pollResult.status === "rate_limited") {
          logger.warn("Polling encountered gateway rate limit (429)", {
            functionName: "create-razorpay-order",
            paymentOrderId: order.id,
          });
          return jsonResponse(
            {
              error: "Payment gateway rate limit exceeded. Please retry in a few moments.",
              code: "gateway_rate_limited",
              retry_after_seconds: 15,
            },
            429
          );
        } else if (pollResult.status === "paid") {
          logger.warn("Polling discovered already-paid Razorpay order; refusing checkout and requiring reconciliation", {
            functionName: "create-razorpay-order",
            paymentOrderId: order.id,
            razorpayOrderId: pollResult.candidate?.id,
          });
          return jsonResponse(
            {
              error: "Payment already received on gateway. Payment reconciliation is required.",
              code: "payment_reconciliation_required",
            },
            409
          );
        } else if (pollResult.status === "ambiguous" || pollResult.status === "mismatch") {
          logger.error("Polling found ambiguous or mismatched order", {
            functionName: "create-razorpay-order",
            paymentOrderId: order.id,
          });
          return jsonResponse({ error: "Ambiguous or invalid gateway order found" }, 502);
        }
      }

      if (recoveredOrder) {
        const { data: finalUpdate, error: finalError } = await adminClient
          .from("payment_orders")
          .update({
            provider_order_id: recoveredOrder.id,
            updated_at: new Date().toISOString(),
          })
          .eq("id", order.id)
          .eq("status", "pending")
          .eq("amount", order.amount)
          .eq("updated_at", currentClaimTimestamp)
          .is("provider_order_id", null)
          .select("id, provider_order_id");

        if (finalError || !finalUpdate || finalUpdate.length === 0) {
          return jsonResponse({ error: "Failed to persist gateway order" }, 500);
        }

        return jsonResponse(
          {
            success: true,
            razorpay_order_id: recoveredOrder.id,
            amount: amountPaise,
            currency: order.currency,
            key_id: keyId,
          },
          200
        );
      }

      return jsonResponse(
        {
          error:
            "Gateway order initialization is completing. Please tap Pay again in a few moments.",
          retry_after_seconds: 15,
        },
        504
      );
    }

    const isConcurrentOperation =
      (rzpResponse.status === 400 || rzpResponse.status === 409) &&
      (lowerDesc.includes("concurrent") ||
        lowerDesc.includes("in progress") ||
        lowerDesc.includes("already in progress"));

    if (isConcurrentOperation) {
      return jsonResponse(
        {
          error: "Payment order creation is currently in progress",
          code: "payment_order_in_progress",
          retry_after_seconds: 15,
        },
        409
      );
    }

    logger.error("Razorpay API rejected order creation", {
      functionName: "create-razorpay-order",
      paymentOrderId: order.id,
      status: String(rzpResponse.status),
      error: description,
    });

    return jsonResponse(
      { error: "Payment gateway rejected order creation" },
      rzpResponse.status >= 500 ? 502 : 400
    );
  }

  if (!rzpData) {
    return jsonResponse(
      { error: "Malformed response received from payment gateway" },
      502
    );
  }

  const razorpayOrderId = rzpData?.id;
  if (!razorpayOrderId || typeof razorpayOrderId !== "string") {
    logger.error("Razorpay response missing order ID", {
      functionName: "create-razorpay-order",
      paymentOrderId: order.id,
    });
    return jsonResponse(
      { error: "Invalid order ID returned by payment gateway" },
      502
    );
  }

  // 12. Final DB write: persist provider_order_id with fencing token check
  const { data: finalUpdate, error: finalError } = await adminClient
    .from("payment_orders")
    .update({
      provider_order_id: razorpayOrderId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", order.id)
    .eq("status", "pending")
    .eq("amount", order.amount)
    .eq("updated_at", currentClaimTimestamp)
    .is("provider_order_id", null)
    .select("id, provider_order_id");

  if (finalError || !finalUpdate || finalUpdate.length === 0) {
    logger.error("Failed to persist Razorpay order ID to database", {
      functionName: "create-razorpay-order",
      paymentOrderId: order.id,
      razorpayOrderId,
      error: finalError?.message ?? "Zero rows updated",
    });

    return jsonResponse({ error: "Failed to persist gateway order" }, 500);
  }

  logger.info("Successfully created and persisted Razorpay order", {
    functionName: "create-razorpay-order",
    paymentOrderId: order.id,
    razorpayOrderId,
    status: "pending",
  });

  // 13. Return authoritative gateway parameters to caller
  return jsonResponse(
    {
      success: true,
      razorpay_order_id: razorpayOrderId,
      amount: amountPaise,
      currency: order.currency,
      key_id: keyId,
    },
    200
  );
}

// Default export / Deno server entry point
if (typeof (globalThis as any).Deno !== "undefined") {
  (globalThis as any).Deno.serve(async (req: Request) => {
    return handleCreateRazorpayOrder(req);
  });
}
