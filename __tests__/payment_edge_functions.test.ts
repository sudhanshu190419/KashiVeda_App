// __tests__/payment_edge_functions.test.ts
import { handleCreateRazorpayOrder } from "../supabase/functions/create-razorpay-order/index.ts";
import { handleRazorpayWebhook } from "../supabase/functions/razorpay-webhook/index.ts";
import {
  computeHmacSha256Hex,
  timingSafeEqual,
  verifyRazorpayWebhookSignature,
} from "../supabase/functions/_shared/crypto.ts";
import { getSupabaseAdminClient } from "../supabase/functions/_shared/supabase.ts";

// Helper to create mock Request
function createMockRequest(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: any;
  } = {}
): Request {
  const { method = "POST", headers = {}, body } = options;
  const init: RequestInit = {
    method,
    headers: new Headers(headers),
  };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request(url, init);
}

describe("Crypto Utilities", () => {
  const secret = "test_webhook_secret_key_12345";
  const payload = JSON.stringify({ event: "payment.captured", id: "pay_123" });

  it("computes correct HMAC-SHA256 hex digest", async () => {
    const hex = await computeHmacSha256Hex(secret, payload);
    expect(typeof hex).toBe("string");
    expect(hex.length).toBe(64);
  });

  it("timingSafeEqual correctly identifies identical and different strings", () => {
    expect(timingSafeEqual("abcdef", "abcdef")).toBe(true);
    expect(timingSafeEqual("abcdef", "abcdeg")).toBe(false);
    expect(timingSafeEqual("abcdef", "abcde")).toBe(false);
  });

  it("verifies matching webhook signature", async () => {
    const signature = await computeHmacSha256Hex(secret, payload);
    const isValid = await verifyRazorpayWebhookSignature(payload, signature, secret);
    expect(isValid).toBe(true);
  });

  it("rejects invalid webhook signature or missing secret", async () => {
    const isValidBadSig = await verifyRazorpayWebhookSignature(payload, "invalid_sig_hex", secret);
    expect(isValidBadSig).toBe(false);

    const isValidNoSecret = await verifyRazorpayWebhookSignature(payload, "some_sig", "");
    expect(isValidNoSecret).toBe(false);
  });
});

describe("create-razorpay-order Edge Function", () => {
  const validPaymentOrderId = "11111111-1111-4111-8111-111111111111";
  const validBookingId = "22222222-2222-4222-8222-222222222222";
  const validKundliId = "33333333-3333-4333-8333-333333333333";
  const validSubscriptionId = "44444444-4444-4444-8444-444444444444";
  const validUserId = "user-uuid-12345";

  const mockEnv: Record<string, string> = {
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "mock_service_role_key",
    RAZORPAY_KEY_ID: "rzp_test_mockKeyId123",
    RAZORPAY_KEY_SECRET: "mockSecretKey456",
  };

  const getEnvFn = (key: string) => mockEnv[key];

  function buildMockSupabase(overrides: {
    user?: any;
    authError?: any;
    order?: any;
    orderError?: any;
    booking?: any;
    bookingError?: any;
    kundli?: any;
    kundliError?: any;
    subscription?: any;
    subscriptionError?: any;
    casRows?: any[];
    casError?: any;
    freshOrder?: any;
    finalUpdateRows?: any[];
    finalUpdateError?: any;
    /** Amount currently stored in the database, when it differs from the value that was read. */
    dbAmount?: any;
    /** Updated_at currently stored in the database, for testing CAS fencing tokens. */
    dbUpdatedAt?: any;
    /** Shared mutable row representing authoritative PostgreSQL row state across multiple concurrent clients. */
    sharedRow?: any;
  } = {}) {
    // Every payment_orders UPDATE is recorded so tests can assert on the exact filters
    // (especially the amount predicate) that were sent to PostgreSQL.
    const updateCalls: Array<{ updates: any; filters: Record<string, any> }> = [];

    // Counts reads of payment_orders so the post-CAS re-read can return freshOrder.
    let paymentOrderReads = 0;

    const initialOrder =
      overrides.order !== undefined
        ? (overrides.order === null ? null : { ...overrides.order })
        : {
            id: validPaymentOrderId,
            booking_id: validBookingId,
            kundli_order_id: null,
            subscription_id: null,
            purpose: "booking_advance",
            amount: "501.00",
            currency: "INR",
            status: "created",
            provider: "razorpay",
            provider_order_id: null,
            checkout_lease_expires_at: null,
            checkout_lease_token: null,
            updated_at: new Date().toISOString(),
          };

    const row: any = overrides.sharedRow ?? initialOrder;

    const client: any = {
      __updateCalls: updateCalls,
      auth: {
        getUser: jest.fn().mockResolvedValue(
          overrides.authError
            ? { data: { user: null }, error: overrides.authError }
            : {
                data: {
                  user:
                    overrides.user !== undefined
                      ? overrides.user
                      : { id: validUserId },
                },
                error: null,
              }
        ),
      },
      from: jest.fn((table: string) => {
        if (table === "payment_orders") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn((_field: string, _val: any) => ({
                maybeSingle: jest.fn(async () => {
                  if (overrides.orderError) {
                    return { data: null, error: overrides.orderError };
                  }
                  const firstRead = paymentOrderReads === 0;
                  paymentOrderReads += 1;
                  if (!firstRead && overrides.freshOrder !== undefined) {
                    return { data: overrides.freshOrder, error: null };
                  }
                  if (!firstRead && overrides.dbAmount !== undefined) {
                    // The re-read sees whatever the concurrent writer stored.
                    return {
                      data: { ...row, amount: overrides.dbAmount },
                      error: null,
                    };
                  }
                  return {
                    data: row ? { ...row } : null,
                    error: null,
                  };
                }),
              })),
            })),
            update: jest.fn((updates: any) => {
              const filters: Record<string, any> = {};
              updateCalls.push({ updates, filters });

              const resolveUpdate = async () => {
                const storedAmount =
                  overrides.dbAmount !== undefined
                    ? overrides.dbAmount
                    : row.amount ?? "501.00";
                const amountPinned = Object.prototype.hasOwnProperty.call(filters, "amount");
                const amountMatches =
                  !amountPinned || String(filters.amount) === String(storedAmount);

                const currentUpdatedAt =
                  overrides.dbUpdatedAt !== undefined
                    ? overrides.dbUpdatedAt
                    : row.updated_at;
                const updatedAtPinned = Object.prototype.hasOwnProperty.call(filters, "updated_at");
                const updatedAtMatches =
                  !updatedAtPinned ||
                  currentUpdatedAt === undefined ||
                  String(filters.updated_at) === String(currentUpdatedAt);

                const statusPinned = Object.prototype.hasOwnProperty.call(filters, "status");
                const statusMatches = !statusPinned || filters.status === row.status;

                // Final persist of the gateway order id
                if (updates.provider_order_id) {
                  if (overrides.finalUpdateError) {
                    return { data: null, error: overrides.finalUpdateError };
                  }
                  if (!amountMatches || !updatedAtMatches || !statusMatches) {
                    return { data: [], error: null };
                  }
                  row.provider_order_id = updates.provider_order_id;
                  if (updates.updated_at) {
                    row.updated_at = updates.updated_at;
                  }
                  return {
                    data:
                      overrides.finalUpdateRows !== undefined
                        ? overrides.finalUpdateRows
                        : [
                            {
                              id: row.id,
                              provider_order_id: updates.provider_order_id,
                            },
                          ],
                    error: null,
                  };
                }

                // Error revert (pending -> created) - kept if legacy callers invoke it
                if (updates.status === "created") {
                  return { data: [], error: null };
                }

                // CAS claim (created -> pending) or recovery CAS (pending -> pending with new updated_at)
                if (overrides.casError) {
                  return { data: null, error: overrides.casError };
                }
                if (!amountMatches || !updatedAtMatches || !statusMatches) {
                  return { data: [], error: null };
                }

                if (updates.status) {
                  row.status = updates.status;
                }
                if (updates.updated_at) {
                  row.updated_at = updates.updated_at;
                }

                return {
                  data:
                    overrides.casRows !== undefined
                      ? overrides.casRows
                      : [
                          {
                            id: row.id,
                            status: row.status,
                            provider_order_id: row.provider_order_id,
                            updated_at: row.updated_at,
                          },
                        ],
                  error: null,
                };
              };

              const builder: any = {
                eq: jest.fn((field: string, value: any) => {
                  filters[field] = value;
                  return builder;
                }),
                is: jest.fn((field: string, value: any) => {
                  filters[field] = value;
                  return builder;
                }),
                select: jest.fn(() => resolveUpdate()),
              };

              return builder;
            }),
          };
        }

        if (table === "bookings") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn((_field: string, _val: any) => ({
                maybeSingle: jest.fn().mockResolvedValue(
                  overrides.bookingError
                    ? { data: null, error: overrides.bookingError }
                    : {
                        data:
                          overrides.booking !== undefined
                            ? overrides.booking
                            : {
                                id: validBookingId,
                                customer_id: validUserId,
                              },
                        error: null,
                      }
                ),
              })),
            })),
          };
        }

        if (table === "kundli_orders") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn((_field: string, _val: any) => ({
                maybeSingle: jest.fn().mockResolvedValue(
                  overrides.kundliError
                    ? { data: null, error: overrides.kundliError }
                    : {
                        data:
                          overrides.kundli !== undefined
                            ? overrides.kundli
                            : {
                                id: validKundliId,
                                customer_id: validUserId,
                              },
                        error: null,
                      }
                ),
              })),
            })),
          };
        }

        if (table === "astrology_subscriptions") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn((_field: string, _val: any) => ({
                maybeSingle: jest.fn().mockResolvedValue(
                  overrides.subscriptionError
                    ? { data: null, error: overrides.subscriptionError }
                    : {
                        data:
                          overrides.subscription !== undefined
                            ? overrides.subscription
                            : {
                                id: validSubscriptionId,
                                customer_id: validUserId,
                              },
                        error: null,
                      }
                ),
              })),
            })),
          };
        }

        return {} as any;
      }),
    };

    return client;
  }

  it("reliably initializes Supabase admin client via getSupabaseAdminClient using npm:@supabase/supabase-js@2", async () => {
    const client = await getSupabaseAdminClient(getEnvFn);
    expect(client).toBeDefined();
    expect(typeof client.from).toBe("function");
    expect(typeof client.auth?.getUser).toBe("function");
  });

  it("throws clear error when SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing", async () => {
    await expect(getSupabaseAdminClient(() => undefined)).rejects.toThrow(
      "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable"
    );
  });

  it("handles OPTIONS request for CORS", async () => {
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      method: "OPTIONS",
    });
    const res = await handleCreateRazorpayOrder(req, { getEnvFn });
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("rejects non-POST methods with 405", async () => {
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      method: "GET",
    });
    const res = await handleCreateRazorpayOrder(req, { getEnvFn });
    expect(res.status).toBe(405);
  });

  it("returns 401 when Authorization header is missing", async () => {
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { getEnvFn });
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toMatch(/authorization header/i);
  });

  it("returns 401 when JWT token is invalid", async () => {
    const adminClient = buildMockSupabase({
      authError: { message: "Invalid JWT token" },
    });
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer invalid_token" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(401);
  });

  it("returns 400 when body is malformed JSON", async () => {
    const adminClient = buildMockSupabase();
    const req = new Request("http://localhost/create-razorpay-order", {
      method: "POST",
      headers: new Headers({
        Authorization: "Bearer valid_jwt",
        "Content-Type": "application/json",
      }),
      body: "not-json-content",
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(400);
  });

  it("returns 400 when payment_order_id is not a valid UUID", async () => {
    const adminClient = buildMockSupabase();
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: "not-a-uuid" },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(400);
  });

  it("returns 404 when payment order is not found in database", async () => {
    const adminClient = buildMockSupabase({ order: null });
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(404);
  });

  it("returns 404 when booking is owned by a different user (unauthorized)", async () => {
    const adminClient = buildMockSupabase({
      booking: { id: validBookingId, customer_id: "other-user-uuid" },
    });
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(404);
  });

  it("successfully creates Razorpay order for purpose=subscription", async () => {
    const adminClient = buildMockSupabase({
      order: {
        id: validPaymentOrderId,
        booking_id: null,
        kundli_order_id: null,
        subscription_id: validSubscriptionId,
        purpose: "subscription",
        amount: "999.00",
        currency: "INR",
        status: "created",
        provider: "razorpay",
        provider_order_id: null,
      },
      subscription: {
        id: validSubscriptionId,
        customer_id: validUserId,
      },
    });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ id: "order_rzp_sub_12345" }),
    } as any);

    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, fetchFn, getEnvFn });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.razorpay_order_id).toBe("order_rzp_sub_12345");
    expect(json.amount).toBe(99900);
  });

  it("returns 404 when subscription is owned by a different user (unauthorized)", async () => {
    const adminClient = buildMockSupabase({
      order: {
        id: validPaymentOrderId,
        booking_id: null,
        kundli_order_id: null,
        subscription_id: validSubscriptionId,
        purpose: "subscription",
        amount: "999.00",
        currency: "INR",
        status: "created",
        provider: "razorpay",
        provider_order_id: null,
      },
      subscription: {
        id: validSubscriptionId,
        customer_id: "other-customer-id",
      },
    });
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.error).toMatch(/unauthorized|not found/i);
  });

  it("returns 400 when order status is already 'paid'", async () => {
    const adminClient = buildMockSupabase({
      order: {
        id: validPaymentOrderId,
        booking_id: validBookingId,
        kundli_order_id: null,
        subscription_id: null,
        purpose: "booking_advance",
        amount: "501.00",
        currency: "INR",
        status: "paid",
        provider: "razorpay",
        provider_order_id: "order_existing123",
      },
    });
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/already paid/i);
  });

  it("returns 400 when order status is in terminal non-payable state ('failed', 'cancelled', 'expired')", async () => {
    for (const st of ["failed", "cancelled", "expired"]) {
      const adminClient = buildMockSupabase({
        order: {
          id: validPaymentOrderId,
          booking_id: validBookingId,
          kundli_order_id: null,
          subscription_id: null,
          purpose: "booking_advance",
          amount: "501.00",
          currency: "INR",
          status: st,
          provider: "razorpay",
          provider_order_id: null,
        },
      });
      const req = createMockRequest("http://localhost/create-razorpay-order", {
        headers: { Authorization: "Bearer valid_jwt" },
        body: { payment_order_id: validPaymentOrderId },
      });
      const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
      expect(res.status).toBe(400);
    }
  });

  it("returns 400 when provider is not 'razorpay'", async () => {
    const adminClient = buildMockSupabase({
      order: {
        id: validPaymentOrderId,
        booking_id: validBookingId,
        kundli_order_id: null,
        subscription_id: null,
        purpose: "booking_advance",
        amount: "501.00",
        currency: "INR",
        status: "created",
        provider: "stripe",
        provider_order_id: null,
      },
    });
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/unsupported payment provider/i);
  });

  it("returns existing Razorpay order ID idempotently if provider_order_id already exists", async () => {
    const adminClient = buildMockSupabase({
      order: {
        id: validPaymentOrderId,
        booking_id: validBookingId,
        kundli_order_id: null,
        subscription_id: null,
        purpose: "booking_advance",
        amount: "501.00",
        currency: "INR",
        status: "pending",
        provider: "razorpay",
        provider_order_id: "order_existing999",
      },
    });
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.razorpay_order_id).toBe("order_existing999");
    expect(json.amount).toBe(50100);
    expect(json.key_id).toBe("rzp_test_mockKeyId123");
  });

  it("returns 409 when order creation is currently in progress (status: pending, provider_order_id: null)", async () => {
    const adminClient = buildMockSupabase({
      order: {
        id: validPaymentOrderId,
        booking_id: validBookingId,
        kundli_order_id: null,
        subscription_id: null,
        purpose: "booking_advance",
        amount: "501.00",
        currency: "INR",
        status: "pending",
        provider: "razorpay",
        provider_order_id: null,
      },
    });
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    expect(res.status).toBe(409);
  });

  it("handles concurrent CAS race loser by returning 409 if in progress", async () => {
    // Simulate CAS returning 0 rows updated
    const adminClient = buildMockSupabase({
      casRows: [],
      order: {
        id: validPaymentOrderId,
        booking_id: validBookingId,
        kundli_order_id: null,
        subscription_id: null,
        purpose: "booking_advance",
        amount: "501.00",
        currency: "INR",
        status: "created",
        provider: "razorpay",
        provider_order_id: null,
      },
    });
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const res = await handleCreateRazorpayOrder(req, { adminClient, getEnvFn });
    // In re-read fallback: if fresh read is pending & no provider_order_id -> 409
    expect(res.status).toBe(409);
  });

  // ---------------------------------------------------------------------
  // Amount-pinned CAS regression suite
  // ---------------------------------------------------------------------
  const standardOrder = {
    id: validPaymentOrderId,
    booking_id: validBookingId,
    kundli_order_id: null,
    subscription_id: null,
    purpose: "booking_advance",
    amount: "501.00",
    currency: "INR",
    status: "created",
    provider: "razorpay",
    provider_order_id: null,
  };

  const gatewayOk = () =>
    jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: "order_amount_ok", amount: 50100, currency: "INR" }),
    });

  const post = (adminClient: any, fetchFn: any = jest.fn()) =>
    handleCreateRazorpayOrder(
      createMockRequest("http://localhost/create-razorpay-order", {
        headers: { Authorization: "Bearer valid_jwt" },
        body: { payment_order_id: validPaymentOrderId },
      }),
      { adminClient, fetchFn, getEnvFn }
    );

  it("A. claims with the exact stored amount and creates the gateway order when the amount is unchanged", async () => {
    const adminClient = buildMockSupabase({ order: standardOrder });
    const fetchFn = gatewayOk();

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.razorpay_order_id).toBe("order_amount_ok");
    expect(json.amount).toBe(50100);

    // The CAS carried the amount exactly as the database returned it (no float re-encoding).
    const cas = adminClient.__updateCalls.find(
      (c: any) => c.updates.status === "pending" && !c.updates.provider_order_id
    );
    expect(cas).toBeDefined();
    expect(cas.filters).toEqual({
      id: validPaymentOrderId,
      status: "created",
      amount: "501.00",
      provider_order_id: null,
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const sentBody = JSON.parse(fetchFn.mock.calls[0][1].body);
    expect(sentBody.amount).toBe(50100);
  });

  it("B. refuses to call the gateway and returns 409 when the amount changed before the claim", async () => {
    // Read sees 501.00; by the time the CAS runs the row holds 400.00.
    const adminClient = buildMockSupabase({ order: standardOrder, dbAmount: "400.00" });
    const fetchFn = jest.fn();

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe("payment_order_amount_changed");
    expect(json.error).toMatch(/amount changed/i);

    // Razorpay was never contacted and no provider order id was ever written.
    expect(fetchFn).not.toHaveBeenCalled();
    expect(
      adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)
    ).toBe(false);

    const cas = adminClient.__updateCalls.find(
      (c: any) => c.updates.status === "pending" && !c.updates.provider_order_id
    );
    expect(cas.filters.amount).toBe("501.00");
  });

  it("B2. does not treat an amount change as an idempotent replay", async () => {
    // Zero-row CAS with an unchanged amount and no provider id stays the existing
    // controlled retry path; an amount change must not be reported as a success.
    const adminClient = buildMockSupabase({
      order: standardOrder,
      dbAmount: "400.00",
      freshOrder: { id: validPaymentOrderId, status: "created", provider_order_id: null, amount: "400.00", currency: "INR" },
    });
    const fetchFn = jest.fn();

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(409);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("A2. refuses a stale provider order id when the provider-linked row now holds a different amount", async () => {
    // The lost CAS is followed by a re-read that finds a row some other request already linked
    // to a gateway order, but at a NEW amount. That order was created for a different
    // obligation, so returning its id would make the client pay a figure this request never
    // quoted; the amount check must therefore run before the idempotent provider-id return.
    const adminClient = buildMockSupabase({
      order: standardOrder,
      casRows: [],
      freshOrder: {
        id: validPaymentOrderId,
        status: "pending",
        provider_order_id: "order_other_obligation",
        amount: "400.00",
        currency: "INR",
      },
    });
    const fetchFn = jest.fn();

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe("payment_order_amount_changed");
    expect(json.razorpay_order_id).toBeUndefined();
    expect(json.success).toBeUndefined();

    // No second gateway call and nothing attached to the row.
    expect(fetchFn).not.toHaveBeenCalled();
    expect(
      adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)
    ).toBe(false);
  });

  it("B3. attaches nothing and reports failure when the amount moves between the claim and the final persist", async () => {
    // The claim wins with 501.00, a gateway order is created for it, and then a balance
    // recalculation rewrites payment_orders.amount before the id can be stored. The final
    // persist is pinned to the claimed amount, so it matches zero rows: the provider id must
    // not be bound to the newer obligation and no success may be reported.
    const adminClient = buildMockSupabase({ order: standardOrder, finalUpdateRows: [] });
    const fetchFn = gatewayOk();

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.success).toBeUndefined();
    expect(json.razorpay_order_id).toBeUndefined();

    // The gateway call happened, but its id was pinned to the claimed amount.
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const persist = adminClient.__updateCalls.find(
      (c: any) => c.updates.provider_order_id
    );
    expect(persist).toBeDefined();
    expect(persist.filters).toEqual({
      id: validPaymentOrderId,
      status: "pending",
      amount: "501.00",
      updated_at: expect.any(String),
      provider_order_id: null,
    });

    // No blind revert either: a pending -> created write here would clobber the newer row
    // state that won the race. The unlinked pending row is left to the abandoned-attempt
    // sweeper, which is the documented recovery path.
    expect(
      adminClient.__updateCalls.some((c: any) => c.updates.status === "created")
    ).toBe(false);
  });

  it("C. does not create a second gateway order when another request already claimed the order", async () => {
    // Initial read still shows 'created', but the re-read after the lost CAS shows the claim.
    const adminClient = buildMockSupabase({
      order: standardOrder,
      casRows: [],
      freshOrder: {
        id: validPaymentOrderId,
        status: "pending",
        provider_order_id: null,
        amount: "501.00",
        currency: "INR",
      },
    });
    const fetchFn = jest.fn();

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toMatch(/in progress/i);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("C2. returns the already-created gateway order instead of creating a duplicate", async () => {
    const adminClient = buildMockSupabase({
      order: standardOrder,
      casRows: [],
      freshOrder: {
        id: validPaymentOrderId,
        status: "pending",
        provider_order_id: "order_already_created",
        amount: "501.00",
        currency: "INR",
      },
    });
    const fetchFn = jest.fn();

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.razorpay_order_id).toBe("order_already_created");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("D. leaves the claim pending and returns 504 when gateway creation times out", async () => {
    const adminClient = buildMockSupabase({ order: standardOrder });
    const fetchFn = jest.fn().mockRejectedValue(new Error("Network timeout"));

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(504);

    const revert = adminClient.__updateCalls.find((c: any) => c.updates.status === "created");
    expect(revert).toBeUndefined();
    expect(
      adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)
    ).toBe(false);
  });

  it("successfully creates Razorpay order for booking payment and persists it", async () => {
    const adminClient = buildMockSupabase();
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: "order_rzpCreated123", amount: 50100, currency: "INR" }),
    });

    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });

    const res = await handleCreateRazorpayOrder(req, {
      adminClient,
      fetchFn: fetchFn as any,
      getEnvFn,
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.razorpay_order_id).toBe("order_rzpCreated123");
    expect(json.amount).toBe(50100);
    expect(json.currency).toBe("INR");
    expect(json.key_id).toBe("rzp_test_mockKeyId123");
  });

  it("successfully creates Razorpay order for Kundli payment", async () => {
    const adminClient = buildMockSupabase({
      order: {
        id: validPaymentOrderId,
        booking_id: null,
        kundli_order_id: validKundliId,
        subscription_id: null,
        purpose: "kundli",
        amount: "251.00",
        currency: "INR",
        status: "created",
        provider: "razorpay",
        provider_order_id: null,
      },
    });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: "order_kundli123", amount: 25100, currency: "INR" }),
    });

    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });

    const res = await handleCreateRazorpayOrder(req, {
      adminClient,
      fetchFn: fetchFn as any,
      getEnvFn,
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.razorpay_order_id).toBe("order_kundli123");
    expect(json.amount).toBe(25100);
  });

  it("leaves status pending without blind revert on Razorpay 4xx rejection", async () => {
    const adminClient = buildMockSupabase();
    const fetchFn = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: { description: "Invalid amount" } }),
    });

    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });

    const res = await handleCreateRazorpayOrder(req, {
      adminClient,
      fetchFn: fetchFn as any,
      getEnvFn,
    });

    expect(res.status).toBe(400);
    const revert = adminClient.__updateCalls.find((c: any) => c.updates.status === "created");
    expect(revert).toBeUndefined();
  });

  it("leaves status pending without blind revert on network failure / timeout", async () => {
    const adminClient = buildMockSupabase();
    const fetchFn = jest.fn().mockRejectedValue(new Error("Network timeout"));

    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });

    const res = await handleCreateRazorpayOrder(req, {
      adminClient,
      fetchFn: fetchFn as any,
      getEnvFn,
    });

    expect(res.status).toBe(504);
    const revert = adminClient.__updateCalls.find((c: any) => c.updates.status === "created");
    expect(revert).toBeUndefined();
  });

  it("returns 500 if DB write fails after Razorpay order is created", async () => {
    const adminClient = buildMockSupabase({
      finalUpdateRows: [],
    });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: "order_rzpCreated123" }),
    });

    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });

    const res = await handleCreateRazorpayOrder(req, {
      adminClient,
      fetchFn: fetchFn as any,
      getEnvFn,
    });

    expect(res.status).toBe(500);
  });

  // ---------------------------------------------------------------------
  // Phase 0: Atomic recovery ownership and safe receipt recovery
  // ---------------------------------------------------------------------

  it("1. Two concurrent requests observe the same stale timestamp; exactly one wins the recovery claim (shared state)", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const sharedRow = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClientA = buildMockSupabase({ sharedRow });
    const adminClientB = buildMockSupabase({ sharedRow });

    const fetchFnA = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_recovered_winner",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });
    const fetchFnB = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_recovered_winner",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const [resA, resB] = await Promise.all([
      post(adminClientA, fetchFnA),
      post(adminClientB, fetchFnB),
    ]);

    const statuses = [resA.status, resB.status];
    expect(statuses).toContain(200);
    expect(statuses).toContain(409);

    const winnerRes = resA.status === 200 ? resA : resB;
    const loserRes = resA.status === 409 ? resA : resB;
    const winnerFetch = resA.status === 200 ? fetchFnA : fetchFnB;
    const loserFetch = resA.status === 409 ? fetchFnA : fetchFnB;
    const winnerClient = resA.status === 200 ? adminClientA : adminClientB;

    const winnerJson = await winnerRes.json();
    expect(winnerJson.success).toBe(true);
    expect(winnerJson.razorpay_order_id).toBe("order_recovered_winner");
    expect(winnerFetch).toHaveBeenCalledTimes(1);

    const loserJson = await loserRes.json();
    expect(loserJson.error).toMatch(/in progress/i);
    expect(loserFetch).not.toHaveBeenCalled();

    // Assert exact update filters sent to PostgreSQL
    const winnerCas = winnerClient.__updateCalls.find(
      (c: any) => c.updates.updated_at && !c.updates.provider_order_id
    );
    expect(winnerCas).toBeDefined();
    expect(winnerCas.filters).toEqual({
      id: validPaymentOrderId,
      status: "pending",
      amount: "501.00",
      updated_at: staleTime,
      provider_order_id: null,
    });
  });

  it("2. A later retry recovers the existing Razorpay order through receipt lookup", async () => {
    const staleTime = new Date(Date.now() - 45_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({
      order: stalePendingOrder,
    });

    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_recovered_lookup",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: {
              payment_order_id: validPaymentOrderId,
              purpose: "booking_advance",
            },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.razorpay_order_id).toBe("order_recovered_lookup");
    expect(json.amount).toBe(50100);

    // Only GET receipt was called, POST /v1/orders was NOT called
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [callUrl, callOptions] = fetchFn.mock.calls[0];
    expect(callUrl).toContain("/v1/orders?receipt=");
    expect(callOptions.method).toBe("GET");

    // DB update persisted the recovered order ID
    const persist = adminClient.__updateCalls.find((c: any) => c.updates.provider_order_id === "order_recovered_lookup");
    expect(persist).toBeDefined();
    expect(persist.filters.id).toBe(validPaymentOrderId);
  });

  it("3. Empty receipt lookup followed by duplicate-receipt POST response successfully recovers through polling", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({
      order: stalePendingOrder,
    });

    let callCount = 0;
    const fetchFn = jest.fn(async (url: string, opts: any) => {
      callCount++;
      // 1st call: initial receipt lookup -> empty
      if (callCount === 1) {
        expect(url).toContain("/v1/orders?receipt=");
        return {
          ok: true,
          status: 200,
          json: async () => ({ entity: "collection", count: 0, items: [] }),
        };
      }
      // 2nd call: second receipt lookup before POST -> empty
      if (callCount === 2) {
        expect(url).toContain("/v1/orders?receipt=");
        return {
          ok: true,
          status: 200,
          json: async () => ({ entity: "collection", count: 0, items: [] }),
        };
      }
      // 3rd call: POST /v1/orders -> returns 400 duplicate receipt
      if (callCount === 3) {
        expect(opts.method).toBe("POST");
        return {
          ok: false,
          status: 400,
          text: async () =>
            JSON.stringify({
              error: {
                description: "An order with the same receipt value has already been created on this account.",
              },
            }),
        };
      }
      // 4th call: bounded polling GET -> returns discovered order
      return {
        ok: true,
        status: 200,
        json: async () => ({
          entity: "collection",
          count: 1,
          items: [
            {
              id: "order_polled_success",
              receipt: validPaymentOrderId,
              amount: 50100,
              currency: "INR",
              status: "created",
              notes: {
                payment_order_id: validPaymentOrderId,
                purpose: "booking_advance",
              },
            },
          ],
        }),
      };
    });

    const sleepFn = jest.fn().mockResolvedValue(undefined);
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });

    const res = await handleCreateRazorpayOrder(req, {
      adminClient,
      fetchFn: fetchFn as any,
      getEnvFn,
      pollingDelaysMs: [0],
      secondLookupDelayMs: 0,
      sleepFn,
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.razorpay_order_id).toBe("order_polled_success");
    expect(callCount).toBe(4);

    const persist = adminClient.__updateCalls.find((c: any) => c.updates.provider_order_id === "order_polled_success");
    expect(persist).toBeDefined();
  });

  it("4. A non-duplicate HTTP 400 fails closed without retrying or linking", async () => {
    const adminClient = buildMockSupabase({ order: standardOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({
          error: {
            description: "Invalid currency passed",
          },
        }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/rejected|failed/i);

    // Only 1 call was made (no polling retries)
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // No provider_order_id was persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
    // No revert to 'created'
    expect(adminClient.__updateCalls.some((c: any) => c.updates.status === "created")).toBe(false);
  });

  it("5. An initial POST timeout leaves the local row pending and unlinked", async () => {
    const adminClient = buildMockSupabase({ order: standardOrder });
    const fetchFn = jest.fn().mockRejectedValue(new Error("Network timeout while calling Razorpay"));

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(504);

    // No revert to 'created'
    expect(adminClient.__updateCalls.some((c: any) => c.updates.status === "created")).toBe(false);
    // No provider_order_id persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("6. Receipt lookup network rejection: no new provider POST is issued", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockRejectedValue(new Error("Network connection refused"));

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(502);

    // Only 1 call was made (the receipt lookup GET)
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][0]).toContain("/v1/orders?receipt=");
    expect(fetchFn.mock.calls[0][1].method).toBe("GET");

    // No POST /v1/orders was issued
    expect(fetchFn.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
    // No provider_order_id was persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("7. Receipt lookup HTTP 5xx: no new provider POST is issued", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => "Service Unavailable",
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(502);

    // Only 1 call was made (the receipt lookup GET)
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][0]).toContain("/v1/orders?receipt=");
    expect(fetchFn.mock.calls[0][1].method).toBe("GET");

    // No POST /v1/orders was issued
    expect(fetchFn.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
    // No provider_order_id was persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("8. Receipt lookup candidate with mismatched amount: no provider ID is attached", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_mismatched_amount",
            receipt: validPaymentOrderId,
            amount: 99900,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(502);

    // No POST was issued
    expect(fetchFn.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
    // No provider_order_id was persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("9. Receipt lookup candidate with mismatched currency: no provider ID is attached", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_mismatched_currency",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "USD",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(502);

    // No POST was issued
    expect(fetchFn.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
    // No provider_order_id was persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("10. Receipt lookup candidate with mismatched payment_order_id notes: no provider ID is attached", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_mismatched_payment_order_id_note",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: "other-payment-order-uuid", purpose: "booking_advance" },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(502);

    // No POST was issued
    expect(fetchFn.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
    // No provider_order_id was persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("11. Receipt lookup candidate with mismatched purpose notes: no provider ID is attached", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_mismatched_purpose",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "kundli" },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(502);

    // No POST was issued
    expect(fetchFn.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
    // No provider_order_id was persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("12. Multiple matching receipt candidates fail closed: no provider ID is attached", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 2,
        items: [
          {
            id: "order_candidate_1",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
          {
            id: "order_candidate_2",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(502);

    // No POST was issued
    expect(fetchFn.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
    // No provider_order_id was persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("13. Duplicate receipt followed by polling that never discovers the order exhausts budget and returns 504", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });

    let callCount = 0;
    const fetchFn = jest.fn(async (url: string, opts: any) => {
      callCount++;
      // 1st call: initial receipt lookup -> empty
      if (callCount === 1) {
        expect(url).toContain("/v1/orders?receipt=");
        return {
          ok: true,
          status: 200,
          json: async () => ({ entity: "collection", count: 0, items: [] }),
        };
      }
      // 2nd call: second receipt lookup before POST -> empty
      if (callCount === 2) {
        expect(url).toContain("/v1/orders?receipt=");
        return {
          ok: true,
          status: 200,
          json: async () => ({ entity: "collection", count: 0, items: [] }),
        };
      }
      // 3rd call: POST /v1/orders -> returns 400 duplicate receipt
      if (callCount === 3) {
        expect(opts.method).toBe("POST");
        return {
          ok: false,
          status: 400,
          text: async () =>
            JSON.stringify({
              error: {
                description: "An order with the same receipt value has already been created on this account.",
              },
            }),
        };
      }
      // Polling GET calls continue returning empty collection
      return {
        ok: true,
        status: 200,
        json: async () => ({ entity: "collection", count: 0, items: [] }),
      };
    });

    const sleepFn = jest.fn().mockResolvedValue(undefined);
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });

    const res = await handleCreateRazorpayOrder(req, {
      adminClient,
      fetchFn: fetchFn as any,
      getEnvFn,
      pollingDelaysMs: [0, 0],
      secondLookupDelayMs: 0,
      sleepFn,
    });

    expect(res.status).toBe(504);
    const json = await res.json();
    expect(json.error).toMatch(/completing|timed out|delayed/i);

    // Row was never linked and remains pending
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("14. Operation deadline expiring before another provider request can begin returns 504", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn();

    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });

    // maxOperationDurationMs: 10ms -> getRemainingBudgetMs() < MIN_REQUEST_BUDGET_MS (500ms) immediately
    const res = await handleCreateRazorpayOrder(req, {
      adminClient,
      fetchFn: fetchFn as any,
      getEnvFn,
      maxOperationDurationMs: 10,
    });

    expect(res.status).toBe(504);
    const json = await res.json();
    expect(json.error).toMatch(/deadline exceeded/i);

    // No network requests to Razorpay were issued because time budget was insufficient
    expect(fetchFn).not.toHaveBeenCalled();
    // No provider_order_id was persisted
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("15. A request whose recovery claim has been superseded cannot persist its provider order ID (shared state)", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const sharedRow = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ sharedRow });

    // While gateway call is in-flight, another writer/owner mutates updated_at on the shared row
    const fetchFn = jest.fn().mockImplementation(async () => {
      // Simulate another recovery owner updating the row while fetch is in flight
      sharedRow.updated_at = new Date(Date.now() + 10_000).toISOString();

      return {
        ok: true,
        status: 200,
        json: async () => ({
          entity: "collection",
          count: 1,
          items: [
            {
              id: "order_superseded_in_flight",
              receipt: validPaymentOrderId,
              amount: 50100,
              currency: "INR",
              status: "created",
              notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
            },
          ],
        }),
      };
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toMatch(/persist gateway order/i);

    // Final update failed fencing check (0 rows updated)
    // Assert provider_order_id is never persisted on the payment order
    expect(sharedRow.provider_order_id).toBeNull();
    const persistCall = adminClient.__updateCalls.find(
      (c: any) => c.updates.provider_order_id === "order_superseded_in_flight"
    );
    expect(persistCall).toBeDefined();
    expect(persistCall.filters.updated_at).toBeDefined();
    expect(persistCall.filters.id).toBe(validPaymentOrderId);
  });

  it("16. A recovered 'created' order is accepted and returned to checkout client", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_recovered_status_created",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.razorpay_order_id).toBe("order_recovered_status_created");
    expect(json.amount).toBe(50100);

    // Linked in DB
    const persist = adminClient.__updateCalls.find(
      (c: any) => c.updates.provider_order_id === "order_recovered_status_created"
    );
    expect(persist).toBeDefined();
  });

  it("17. A recovered 'attempted' order is accepted and returned to checkout client", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_recovered_status_attempted",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "attempted",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.razorpay_order_id).toBe("order_recovered_status_attempted");
    expect(json.amount).toBe(50100);

    // Linked in DB
    const persist = adminClient.__updateCalls.find(
      (c: any) => c.updates.provider_order_id === "order_recovered_status_attempted"
    );
    expect(persist).toBeDefined();
  });

  it("18. A recovered 'paid' order is not linked or returned to the checkout client, requiring payment reconciliation", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_recovered_status_paid",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "paid",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe("payment_reconciliation_required");
    expect(json.error).toMatch(/reconciliation/i);
    expect(json.razorpay_order_id).toBeUndefined();

    // Provider ID is NOT attached to the payment order
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);

    // Local payment order is NOT marked as paid based solely on gateway order status
    expect(adminClient.__updateCalls.some((c: any) => c.updates.status === "paid")).toBe(false);

    // No new provider POST was issued
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
  });

  it("19. A candidate with missing or unknown status fails closed without linking or retrying", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    // Sub-case A: Unknown status (e.g. "unknown_status_val")
    const adminClientUnknown = buildMockSupabase({ order: stalePendingOrder });
    const fetchFnUnknown = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_status_unknown",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "unknown_status_val",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const resUnknown = await post(adminClientUnknown, fetchFnUnknown);
    expect(resUnknown.status).toBe(502);
    expect(adminClientUnknown.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
    expect(fetchFnUnknown.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);

    // Sub-case B: Missing status (undefined)
    const adminClientMissing = buildMockSupabase({ order: stalePendingOrder });
    const fetchFnMissing = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_status_missing",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const resMissing = await post(adminClientMissing, fetchFnMissing);
    expect(resMissing.status).toBe(502);
    expect(adminClientMissing.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
    expect(fetchFnMissing.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
  });

  it("20. T03: Customer retries after 20 seconds -> recovery succeeds without premature HTTP 409", async () => {
    // 20 seconds ago is >= 15s stale threshold
    const staleTime = new Date(Date.now() - 20_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "order_recovered_20s",
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.razorpay_order_id).toBe("order_recovered_20s");

    const persist = adminClient.__updateCalls.find(
      (c: any) => c.updates.provider_order_id === "order_recovered_20s"
    );
    expect(persist).toBeDefined();
  });

  it("21. T04: Order updated within 5s (e.g. 2s ago) is protected and returns HTTP 409", async () => {
    // 2 seconds ago is strictly within 15s stale window
    const recentTime = new Date(Date.now() - 2_000).toISOString();
    const recentPendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: recentTime,
    };

    const adminClient = buildMockSupabase({ order: recentPendingOrder });
    const fetchFn = jest.fn();

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe("payment_order_in_progress");
    expect(json.retry_after_seconds).toBe(15);

    // Gateway was not contacted and DB was untouched
    expect(fetchFn).not.toHaveBeenCalled();
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("22. T06: Checkout lease protection blocks conflicting leases and permits matching/expired leases", async () => {
    const activeLeaseToken = "55555555-5555-4555-8555-555555555555";
    const myLeaseToken = "66666666-6666-4666-8666-666666666666";

    // Sub-case A: Active lease held by another lease token -> 409
    const orderWithActiveOtherLease = {
      ...standardOrder,
      checkout_lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
      checkout_lease_token: activeLeaseToken,
    };
    const adminClientA = buildMockSupabase({ order: orderWithActiveOtherLease });
    const fetchFnA = jest.fn();

    const reqA = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId, lease_token: myLeaseToken },
    });
    const resA = await handleCreateRazorpayOrder(reqA, { adminClient: adminClientA, fetchFn: fetchFnA, getEnvFn });
    expect(resA.status).toBe(409);
    const jsonA = await resA.json();
    expect(jsonA.code).toBe("concurrent_checkout_lease");
    expect(fetchFnA).not.toHaveBeenCalled();

    // Sub-case B: Active lease held by matching lease token -> 200
    const adminClientB = buildMockSupabase({ order: orderWithActiveOtherLease });
    const fetchFnB = gatewayOk();

    const reqB = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId, lease_token: activeLeaseToken },
    });
    const resB = await handleCreateRazorpayOrder(reqB, { adminClient: adminClientB, fetchFn: fetchFnB, getEnvFn });
    expect(resB.status).toBe(200);
    const jsonB = await resB.json();
    expect(jsonB.razorpay_order_id).toBe("order_amount_ok");

    // Sub-case C: Expired lease -> 200
    const orderWithExpiredLease = {
      ...standardOrder,
      checkout_lease_expires_at: new Date(Date.now() - 10_000).toISOString(),
      checkout_lease_token: activeLeaseToken,
    };
    const adminClientC = buildMockSupabase({ order: orderWithExpiredLease });
    const fetchFnC = gatewayOk();

    const reqC = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId, lease_token: myLeaseToken },
    });
    const resC = await handleCreateRazorpayOrder(reqC, { adminClient: adminClientC, fetchFn: fetchFnC, getEnvFn });
    expect(resC.status).toBe(200);
    const jsonC = await resC.json();
    expect(jsonC.razorpay_order_id).toBe("order_amount_ok");
  });

  it("23. T08: Customer abandons checkout after timeout leaves row pending and unlinked", async () => {
    const adminClient = buildMockSupabase({ order: standardOrder });
    const fetchFn = jest.fn().mockRejectedValue(new Error("Gateway connection timed out"));

    const res = await post(adminClient, fetchFn);
    expect(res.status).toBe(504);
    const json = await res.json();
    expect(json.error).toMatch(/timeout/i);

    // Authoritative row state remains 'pending' without blind revert to 'created'
    expect(adminClient.__updateCalls.some((c: any) => c.updates.status === "created")).toBe(false);
    expect(adminClient.__updateCalls.some((c: any) => c.updates.provider_order_id)).toBe(false);
  });

  it("24. Rate limit (HTTP 429) handling on receipt lookup, order POST, and duplicate polling", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    // Sub-case A: 429 during receipt lookup
    const adminClientA = buildMockSupabase({ order: stalePendingOrder });
    const fetchFnA = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => JSON.stringify({ error: { description: "Rate limit exceeded" } }),
    });

    const resA = await post(adminClientA, fetchFnA);
    expect(resA.status).toBe(429);
    const jsonA = await resA.json();
    expect(jsonA.code).toBe("gateway_rate_limited");
    expect(jsonA.retry_after_seconds).toBe(15);
    expect(fetchFnA.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);

    // Sub-case B: 429 during order creation POST
    const adminClientB = buildMockSupabase({ order: standardOrder });
    const fetchFnB = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => JSON.stringify({ error: { description: "Too many requests" } }),
    });

    const resB = await post(adminClientB, fetchFnB);
    expect(resB.status).toBe(429);
    const jsonB = await resB.json();
    expect(jsonB.code).toBe("gateway_rate_limited");
    expect(jsonB.retry_after_seconds).toBe(15);

    // Sub-case C: 429 during duplicate receipt polling
    const adminClientC = buildMockSupabase({ order: stalePendingOrder });
    let callCount = 0;
    const fetchFnC = jest.fn(async (_url: string, opts: any) => {
      callCount++;
      // Call 1 & 2: empty receipt lookups
      if (callCount <= 2) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ entity: "collection", count: 0, items: [] }),
        };
      }
      // Call 3: POST returns duplicate receipt error
      if (callCount === 3) {
        expect(opts.method).toBe("POST");
        return {
          ok: false,
          status: 400,
          text: async () =>
            JSON.stringify({
              error: {
                description: "An order with the same receipt value has already been created on this account.",
              },
            }),
        };
      }
      // Call 4: duplicate polling encounters 429
      return {
        ok: false,
        status: 429,
        text: async () => JSON.stringify({ error: { description: "Rate limited" } }),
      };
    });

    const reqC = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });
    const resC = await handleCreateRazorpayOrder(reqC, {
      adminClient: adminClientC,
      fetchFn: fetchFnC as any,
      getEnvFn,
      pollingDelaysMs: [0],
      secondLookupDelayMs: 0,
    });

    expect(resC.status).toBe(429);
    const jsonC = await resC.json();
    expect(jsonC.code).toBe("gateway_rate_limited");
  });

  it("25. Gateway response structure hardening fails closed with 502 for unparseable items or candidates", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    // Sub-case A: Missing items property
    const adminClientA = buildMockSupabase({ order: stalePendingOrder });
    const fetchFnA = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ entity: "collection", count: 1 }), // missing items
    });
    const resA = await post(adminClientA, fetchFnA);
    expect(resA.status).toBe(502);

    // Sub-case B: items property is not an array
    const adminClientB = buildMockSupabase({ order: stalePendingOrder });
    const fetchFnB = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ entity: "collection", items: "not_an_array" }),
    });
    const resB = await post(adminClientB, fetchFnB);
    expect(resB.status).toBe(502);

    // Sub-case C: candidate id is empty string or non-string
    const adminClientC = buildMockSupabase({ order: stalePendingOrder });
    const fetchFnC = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "", // invalid empty ID
            receipt: validPaymentOrderId,
            amount: 50100,
            currency: "INR",
            status: "created",
            notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
          },
        ],
      }),
    });
    const resC = await post(adminClientC, fetchFnC);
    expect(resC.status).toBe(502);
  });

  it("26. Second receipt lookup recovers order if it appears after initial empty lookup", async () => {
    const staleTime = new Date(Date.now() - 40_000).toISOString();
    const stalePendingOrder = {
      ...standardOrder,
      status: "pending",
      provider_order_id: null,
      updated_at: staleTime,
    };

    const adminClient = buildMockSupabase({ order: stalePendingOrder });
    let callCount = 0;
    const fetchFn = jest.fn(async (url: string, _opts: any) => {
      callCount++;
      expect(url).toContain("/v1/orders?receipt=");
      // Call 1: empty
      if (callCount === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ entity: "collection", count: 0, items: [] }),
        };
      }
      // Call 2: second lookup finds the order
      return {
        ok: true,
        status: 200,
        json: async () => ({
          entity: "collection",
          count: 1,
          items: [
            {
              id: "order_recovered_on_second_lookup",
              receipt: validPaymentOrderId,
              amount: 50100,
              currency: "INR",
              status: "created",
              notes: { payment_order_id: validPaymentOrderId, purpose: "booking_advance" },
            },
          ],
        }),
      };
    });

    const sleepFn = jest.fn().mockResolvedValue(undefined);
    const req = createMockRequest("http://localhost/create-razorpay-order", {
      headers: { Authorization: "Bearer valid_jwt" },
      body: { payment_order_id: validPaymentOrderId },
    });

    const res = await handleCreateRazorpayOrder(req, {
      adminClient,
      fetchFn: fetchFn as any,
      getEnvFn,
      secondLookupDelayMs: 100,
      sleepFn,
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.razorpay_order_id).toBe("order_recovered_on_second_lookup");
    expect(callCount).toBe(2);
    expect(sleepFn).toHaveBeenCalledWith(100);

    // No POST was issued
    expect(fetchFn.mock.calls.some((c: any) => c[1]?.method === "POST")).toBe(false);
  });
});

describe("razorpay-webhook Edge Function", () => {
  const webhookSecret = "webhook_secret_for_tests_12345";
  const validPaymentOrderId = "11111111-1111-4111-8111-111111111111";
  const razorpayOrderId = "order_rzp12345";
  const providerPaymentId = "pay_rzp99999";

  const getEnvFn = (key: string) => {
    if (key === "RAZORPAY_WEBHOOK_SECRET") return webhookSecret;
    if (key === "SUPABASE_URL") return "https://mock.supabase.co";
    if (key === "SUPABASE_SERVICE_ROLE_KEY") return "mock_service_role_key";
    return undefined;
  };

  async function createSignedWebhookRequest(payloadObj: any, secret = webhookSecret): Promise<Request> {
    const rawBody = JSON.stringify(payloadObj);
    const signature = await computeHmacSha256Hex(secret, rawBody);
    return new Request("http://localhost/razorpay-webhook", {
      method: "POST",
      headers: new Headers({
        "Content-Type": "application/json",
        "X-Razorpay-Signature": signature,
      }),
      body: rawBody,
    });
  }

  function buildMockSupabase(overrides: {
    order?: any;
    orderLookupErr?: any;
    rpcResult?: any;
    rpcError?: any;
  } = {}) {
    return {
      from: jest.fn((table: string) => {
        if (table === "payment_orders") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn((_field: string, _val: any) => ({
                maybeSingle: jest.fn().mockResolvedValue(
                  overrides.orderLookupErr
                    ? { data: null, error: overrides.orderLookupErr }
                    : {
                        data:
                          overrides.order !== undefined
                            ? overrides.order
                            : {
                                id: validPaymentOrderId,
                                amount: "501.00",
                                currency: "INR",
                                status: "pending",
                                purpose: "booking_advance",
                                booking_id: "b1111111-1111-1111-1111-111111111111",
                                kundli_order_id: null,
                                subscription_id: null,
                              },
                        error: null,
                      }
                ),
              })),
            })),
          };
        }
        return {} as any;
      }),
      rpc: jest.fn().mockResolvedValue(
        overrides.rpcError
          ? { data: null, error: overrides.rpcError }
          : {
              data:
                overrides.rpcResult !== undefined
                  ? overrides.rpcResult
                  : {
                      status: "confirmed",
                      purpose: "booking_advance",
                      booking_id: "b1111111-1111-1111-1111-111111111111",
                      booking_number: "BK-2026-0001",
                      payment_transaction_id: "tx-12345",
                    },
              error: null,
            }
      ),
    };
  }

  it("reliably initializes Supabase admin client via resolveAdminClient in webhook without runtime library error", async () => {
    // When deps.adminClient is omitted, resolveAdminClient uses the real getSupabaseAdminClient (which uses npm:@supabase/supabase-js@2)
    const req = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: providerPaymentId,
            order_id: razorpayOrderId,
            amount: 50100,
          },
        },
      },
    });

    // Calling with getEnvFn provides real SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
    // The client will be created via createClient without throwing "Supabase JS library not found"
    const res = await handleRazorpayWebhook(req, { getEnvFn });
    // It proceeds past client initialization into database query; it will return 200 or 500 depending on network, but NEVER "Internal configuration error" from missing JS library!
    expect(res.status).not.toBe(400);
    const text = await res.text();
    expect(text).not.toContain("Supabase JS library not found");
  });

  it("returns 500 when SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing during client initialization", async () => {
    const badEnvGetter = (key: string) => {
      if (key === "RAZORPAY_WEBHOOK_SECRET") return webhookSecret;
      return undefined; // Missing Supabase envs
    };
    const req = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: providerPaymentId,
            order_id: razorpayOrderId,
            amount: 50100,
          },
        },
      },
    });

    const res = await handleRazorpayWebhook(req, { getEnvFn: badEnvGetter });
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toBe("Internal configuration error");
    expect(JSON.stringify(json)).not.toContain(webhookSecret);
  });

  it("ensures webhook secrets and service role keys are never leaked in response bodies", async () => {
    const req = new Request("http://localhost/razorpay-webhook", {
      method: "POST",
      headers: new Headers({
        "Content-Type": "application/json",
        "X-Razorpay-Signature": "invalid",
      }),
      body: JSON.stringify({ event: "payment.captured" }),
    });
    const res = await handleRazorpayWebhook(req, { getEnvFn });
    const text = await res.text();
    expect(text).not.toContain(webhookSecret);
    expect(text).not.toContain("mock_service_role_key");
  });

  it("handles OPTIONS request for CORS", async () => {
    const req = new Request("http://localhost/razorpay-webhook", {
      method: "OPTIONS",
    });
    const res = await handleRazorpayWebhook(req, { getEnvFn });
    expect(res.status).toBe(200);
  });

  it("rejects request missing X-Razorpay-Signature header with 400", async () => {
    const req = new Request("http://localhost/razorpay-webhook", {
      method: "POST",
      headers: new Headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ event: "payment.captured" }),
    });
    const res = await handleRazorpayWebhook(req, { getEnvFn });
    expect(res.status).toBe(400);
  });

  it("rejects request with invalid signature with 400", async () => {
    const req = new Request("http://localhost/razorpay-webhook", {
      method: "POST",
      headers: new Headers({
        "Content-Type": "application/json",
        "X-Razorpay-Signature": "invalid_signature_hex",
      }),
      body: JSON.stringify({ event: "payment.captured" }),
    });
    const res = await handleRazorpayWebhook(req, { getEnvFn });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/invalid webhook signature/i);
  });

  it("handles malformed JSON payload after signature verification with 400", async () => {
    const rawBody = "{ not_valid_json: ";
    const signature = await computeHmacSha256Hex(webhookSecret, rawBody);
    const req = new Request("http://localhost/razorpay-webhook", {
      method: "POST",
      headers: new Headers({
        "Content-Type": "application/json",
        "X-Razorpay-Signature": signature,
      }),
      body: rawBody,
    });
    const res = await handleRazorpayWebhook(req, { getEnvFn });
    expect(res.status).toBe(400);
  });

  it("safely ignores unhandled events with HTTP 200 without mutations", async () => {
    const req = await createSignedWebhookRequest({
      event: "order.paid",
      payload: {},
    });
    const res = await handleRazorpayWebhook(req, { getEnvFn });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ignored).toBe(true);
    expect(json.event).toBe("order.paid");
  });

  it("returns 200 when payment.captured received for unknown/untracked order", async () => {
    const adminClient = buildMockSupabase({ order: null });
    const req = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: providerPaymentId,
            order_id: razorpayOrderId,
            amount: 50100,
          },
        },
      },
    });

    const res = await handleRazorpayWebhook(req, { adminClient, getEnvFn });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("order_not_found");
  });

  it("returns 400 when captured amount does not match local payment order amount", async () => {
    const adminClient = buildMockSupabase({
      order: {
        id: validPaymentOrderId,
        amount: "501.00", // 50100 paise
        currency: "INR",
        booking_id: "b111",
      },
    });
    const req = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: providerPaymentId,
            order_id: razorpayOrderId,
            amount: 40000, // mismatch: 400.00
          },
        },
      },
    });

    const res = await handleRazorpayWebhook(req, { adminClient, getEnvFn });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/amount mismatch/i);
  });

  it("successfully processes valid payment.captured event via RPC", async () => {
    const adminClient = buildMockSupabase();
    const req = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: providerPaymentId,
            order_id: razorpayOrderId,
            amount: 50100,
            signature: "sig_audit_123",
          },
        },
      },
    });

    const res = await handleRazorpayWebhook(req, { adminClient, getEnvFn });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.status).toBe("confirmed");
    expect(adminClient.rpc).toHaveBeenCalledWith(
      "confirm_booking_payment",
      expect.objectContaining({
        p_payment_order_id: validPaymentOrderId,
        p_provider_payment_id: providerPaymentId,
        p_verified_amount: 501.0,
      })
    );
  });

  it("handles duplicate payment.captured idempotently (status: already_confirmed)", async () => {
    const adminClient = buildMockSupabase({
      rpcResult: {
        status: "already_confirmed",
        purpose: "booking_advance",
        payment_order_id: validPaymentOrderId,
      },
    });
    const req = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: providerPaymentId,
            order_id: razorpayOrderId,
            amount: 50100,
          },
        },
      },
    });

    const res = await handleRazorpayWebhook(req, { adminClient, getEnvFn });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.status).toBe("already_confirmed");
  });

  it("returns 500 when RPC confirm_booking_payment encounters genuine database error", async () => {
    const adminClient = buildMockSupabase({
      rpcError: { message: "Serialization failure deadlock" },
    });
    const req = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: providerPaymentId,
            order_id: razorpayOrderId,
            amount: 50100,
          },
        },
      },
    });

    const res = await handleRazorpayWebhook(req, { adminClient, getEnvFn });
    expect(res.status).toBe(500);
  });

  it("handles payment.failed event as a logged attempt without modifying order state or canceling booking", async () => {
    const adminClient = buildMockSupabase();
    const req = await createSignedWebhookRequest({
      event: "payment.failed",
      payload: {
        payment: {
          entity: {
            id: "pay_failed_111",
            order_id: razorpayOrderId,
            error_code: "BAD_REQUEST_ERROR",
            error_description: "Payment failed by bank",
          },
        },
      },
    });

    const res = await handleRazorpayWebhook(req, { adminClient, getEnvFn });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("failed_attempt_logged");
    expect(json.provider_payment_id).toBe("pay_failed_111");
    // Ensure no mutations / RPC calls were triggered
    expect(adminClient.rpc).not.toHaveBeenCalled();
  });

  it("handles payment.failed followed by payment.captured correctly", async () => {
    const adminClient = buildMockSupabase();

    // 1. First attempt fails
    const failedReq = await createSignedWebhookRequest({
      event: "payment.failed",
      payload: {
        payment: {
          entity: {
            id: "pay_failed_111",
            order_id: razorpayOrderId,
            error_code: "GATEWAY_ERROR",
          },
        },
      },
    });
    const failedRes = await handleRazorpayWebhook(failedReq, { adminClient, getEnvFn });
    expect(failedRes.status).toBe(200);

    // 2. Second attempt succeeds and captures
    const captureReq = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_success_222",
            order_id: razorpayOrderId,
            amount: 50100,
          },
        },
      },
    });
    const captureRes = await handleRazorpayWebhook(captureReq, { adminClient, getEnvFn });
    expect(captureRes.status).toBe(200);
    const captureJson = await captureRes.json();
    expect(captureJson.success).toBe(true);
  });

  it("handles payment.captured followed by stale duplicate payment.failed without downgrading", async () => {
    const adminClient = buildMockSupabase();

    // 1. Capture succeeds
    const captureReq = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_success_222",
            order_id: razorpayOrderId,
            amount: 50100,
          },
        },
      },
    });
    const captureRes = await handleRazorpayWebhook(captureReq, { adminClient, getEnvFn });
    expect(captureRes.status).toBe(200);

    // 2. Stale failed webhook arrives late
    const staleFailedReq = await createSignedWebhookRequest({
      event: "payment.failed",
      payload: {
        payment: {
          entity: {
            id: "pay_failed_111",
            order_id: razorpayOrderId,
          },
        },
      },
    });
    const staleFailedRes = await handleRazorpayWebhook(staleFailedReq, { adminClient, getEnvFn });
    expect(staleFailedRes.status).toBe(200);
    const staleJson = await staleFailedRes.json();
    expect(staleJson.status).toBe("failed_attempt_logged");
  });

  it("successfully processes valid payment.captured event for subscription order", async () => {
    const subOrderId = "55555555-5555-4555-8555-555555555555";
    const subId = "66666666-6666-4666-8666-666666666666";
    const adminClient = buildMockSupabase({
      order: {
        id: subOrderId,
        amount: "999.00",
        currency: "INR",
        status: "pending",
        purpose: "subscription",
        booking_id: null,
        kundli_order_id: null,
        subscription_id: subId,
      },
      rpcResult: {
        status: "active",
        purpose: "subscription",
        subscription_id: subId,
        amount_paid: 999.0,
        starts_at: "2026-10-06T00:00:00Z",
        ends_at: "2026-11-05T00:00:00Z",
        payment_transaction_id: "tx-sub-12345",
      },
    });

    const req = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_sub_captured_999",
            order_id: razorpayOrderId,
            amount: 99900,
            signature: "sig_sub_verified",
          },
        },
      },
    });

    const res = await handleRazorpayWebhook(req, { adminClient, getEnvFn });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.status).toBe("active");
    expect(adminClient.rpc).toHaveBeenCalledWith(
      "confirm_booking_payment",
      expect.objectContaining({
        p_payment_order_id: subOrderId,
        p_provider_payment_id: "pay_sub_captured_999",
        p_verified_amount: 999.0,
      })
    );
  });

  it("acknowledges with unsupported_order_target if payment order has no booking, kundli, or subscription target", async () => {
    const adminClient = buildMockSupabase({
      order: {
        id: "77777777-7777-4777-8777-777777777777",
        amount: "100.00",
        currency: "INR",
        status: "pending",
        purpose: "other",
        booking_id: null,
        kundli_order_id: null,
        subscription_id: null,
      },
    });

    const req = await createSignedWebhookRequest({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_unsupported_111",
            order_id: razorpayOrderId,
            amount: 10000,
          },
        },
      },
    });

    const res = await handleRazorpayWebhook(req, { adminClient, getEnvFn });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("unsupported_order_target");
  });
});
