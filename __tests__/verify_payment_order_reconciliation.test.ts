// __tests__/verify_payment_order_reconciliation.test.ts
//
// UNIT TESTS WITH MOCKED DEPENDENCIES ONLY.
//
// The Edge Function is executed for real, but its database client, HTTP client and environment are
// injected fakes. Nothing here proves how Razorpay actually answers, how Supabase behaves, or how
// PostgreSQL executes migration 074. The assertions lock down the *decision rules* that must hold
// for every possible provider answer, including the unsafe ones.
import { handleVerifyPaymentOrder } from "../supabase/functions/verify-payment-order/index.ts";

type Row = Record<string, any>;

function request(body: any, headers: Record<string, string> = {}) {
  return new Request("https://example.test/verify-payment-order", {
    method: "POST",
    headers: new Headers({
      Authorization: "Bearer test-jwt",
      "Content-Type": "application/json",
      ...headers,
    }),
    body: JSON.stringify(body),
  });
}

/** Chainable, table-aware fake PostgREST client. */
function fakeAdmin(config: {
  user?: { id: string } | null;
  booking?: Row | null;
  bookingStatus?: string;
  bookingError?: any;
  orders?: Row[];
  ordersError?: any;
  transactions?: Row[];
  transactionsError?: any;
  refunds?: Row[];
  outstanding?: number;
  leaseClaimed?: boolean;
  leaseError?: any;
}) {
  const result = (data: any, error: any = null) => ({ data, error });

  const from = (table: string) => {
    const query: any = {
      select: () => query,
      eq: (_column: string, _value: any) => query,
      in: (_column: string, _values: any[]) => query,
      order: () => query,
      limit: () => query,
      maybeSingle: () => {
        if (table === "bookings") {
          return Promise.resolve(
            result(
              config.booking === undefined
                ? { id: "11111111-1111-4111-8111-111111111111", customer_id: "user-1", status: config.bookingStatus ?? "confirmed" }
                : config.booking,
              config.bookingError ?? null
            )
          );
        }
        if (table === "payment_orders") {
          return Promise.resolve(result((config.orders ?? [])[0] ?? null, config.ordersError ?? null));
        }
        return Promise.resolve(result(null));
      },
      then: (onFulfilled: any, onRejected: any) => {
        let data: any = [];
        let error: any = null;
        if (table === "payment_orders") {
          data = config.orders ?? [];
          error = config.ordersError ?? null;
        } else if (table === "payment_transactions") {
          data = config.transactions ?? [];
          error = config.transactionsError ?? null;
        } else if (table === "refunds") {
          data = config.refunds ?? [];
        }
        return Promise.resolve(result(data, error)).then(onFulfilled, onRejected);
      },
    };
    return query;
  };

  return {
    auth: {
      getUser: async () => {
        const user = config.user === undefined ? { id: "user-1" } : config.user;
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "bad jwt" } };
      },
    },
    from,
    rpc: async (name: string) => {
      if (name === "calculate_booking_balance") {
        return result({ outstanding_balance: config.outstanding ?? 755.5 });
      }
      if (name === "claim_balance_checkout_lease") {
        return result(
          {
            claimed: config.leaseClaimed !== false,
            lease_token: "11111111-1111-4111-8111-111111111111",
            retry_after_seconds: 180,
          },
          config.leaseError ?? null
        );
      }
      return result(null);
    },
  };
}

function jsonFetch(handler: (url: string) => any) {
  return jest.fn(async (url: any) => {
    const payload = handler(String(url));
    if (payload instanceof Error) throw payload;
    if (payload === "TIMEOUT") {
      const error: any = new Error("aborted");
      error.name = "AbortError";
      throw error;
    }
    return {
      ok: true,
      status: 200,
      json: async () => payload,
    } as any;
  }) as any;
}

const env = (key: string) =>
  key === "RAZORPAY_KEY_ID"
    ? "rzp_test_key"
    : key === "RAZORPAY_KEY_SECRET"
      ? "rzp_test_secret"
      : undefined;

const providerOrder = (status = "created", amount = 75550, id = "order_balance_1") => ({
  id,
  status,
  amount,
  currency: "INR",
});

const providerPayments = (items: any[]) => ({ entity: "collection", count: items.length, items });

const baseOrder = {
  id: "22222222-2222-4222-8222-222222222222",
  amount: 755.5,
  currency: "INR",
  status: "pending",
  provider_order_id: "order_balance_1",
  created_at: "2026-11-13T10:00:00Z",
};

async function call(
  deps: { adminClient: any; fetchFn?: any; getEnvFn?: any },
  body: any = { booking_id: "11111111-1111-4111-8111-111111111111", payment_order_id: "22222222-2222-4222-8222-222222222222" }
) {
  const response = await handleVerifyPaymentOrder(request(body), {
    adminClient: deps.adminClient,
    fetchFn: deps.fetchFn,
    getEnvFn: deps.getEnvFn ?? env,
  });
  return { status: response.status, body: await response.json() };
}

describe("verify-payment-order: request validation and ownership", () => {
  test("rejects a request without a bearer token", async () => {
    const response = await handleVerifyPaymentOrder(
      new Request("https://example.test/verify-payment-order", {
        method: "POST",
        body: JSON.stringify({ booking_id: "11111111-1111-4111-8111-111111111111" }),
      }),
      { adminClient: fakeAdmin({}) }
    );
    expect(response.status).toBe(401);
  });

  test("returns 404 for a booking owned by another customer", async () => {
    const { status } = await call({
      adminClient: fakeAdmin({
        booking: { id: "11111111-1111-4111-8111-111111111111", customer_id: "someone-else", status: "confirmed" },
      }),
    });
    expect(status).toBe(404);
  });

  test("never reports 'no payment' when the orders query failed", async () => {
    const { status } = await call({
      adminClient: fakeAdmin({ ordersError: { message: "db down" } }),
    });
    expect(status).toBe(500);
  });

  test("refuses a payment order that does not belong to the booking", async () => {
    const { status } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch(() => providerPayments([])),
    }, { booking_id: "11111111-1111-4111-8111-111111111111", payment_order_id: "55555555-5555-4555-8555-555555555555" });
    expect(status).toBe(404);
  });

  test("blocks when the booking has no outstanding balance", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder], outstanding: 0 }),
    });
    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("no_outstanding_balance");
  });
});

describe("verify-payment-order: provider reconciliation outcomes", () => {
  test("permits a retry when the provider shows no payment attempt", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments") ? providerPayments([]) : providerOrder("created")
      ),
    });

    expect(body.decision).toBe("retry_allowed");
    expect(body.outcome).toBe("no_payment");
    expect(body.reuse_existing_checkout).toBe(true);
    expect(body.payment_order_id).toBe("22222222-2222-4222-8222-222222222222");
  });

  test("permits a retry when only failed attempts exist", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([{ id: "pay_1", status: "failed", amount: 75550 }])
          : providerOrder("attempted")
      ),
    });

    expect(body.decision).toBe("retry_allowed");
    expect(body.outcome).toBe("no_payment");
  });

  test("blocks while a payment attempt is still pending/processing", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([{ id: "pay_1", status: "created", amount: 75550 }])
          : providerOrder("attempted")
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("payment_pending");
    expect(body.outcome).toBe("pending");
  });

  test("blocks while a payment is authorized but not captured", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([{ id: "pay_1", status: "authorized", amount: 75550 }])
          : providerOrder("attempted")
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("payment_authorized");
    expect(body.outcome).toBe("authorized");
  });

  test("blocks a capture that the webhook has not recorded yet", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder], transactions: [], refunds: [] }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([{ id: "pay_1", status: "captured", amount: 75550, captured: true }])
          : providerOrder("paid")
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("payment_captured");
    expect(body.outcome).toBe("captured");
    expect(body.captured_amount).toBe(755.5);
  });

  test("permits a retry once the captured charge was fully refunded", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({
        orders: [baseOrder],
        transactions: [{ id: "tx-1", status: "captured", amount: 755.5 }],
        refunds: [{ payment_transaction_id: "tx-1", amount: 755.5, status: "processed" }],
      }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([
              { id: "pay_1", status: "captured", amount: 75550, captured: true, amount_refunded: 75550 },
            ])
          : providerOrder("paid")
      ),
    });

    expect(body.decision).toBe("retry_allowed");
    expect(body.outcome).toBe("no_payment");
  });

  test("blocks with a support path when the refund failed", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({
        orders: [baseOrder],
        transactions: [{ id: "tx-1", status: "captured", amount: 755.5 }],
        refunds: [{ payment_transaction_id: "tx-1", amount: 755.5, status: "failed" }],
      }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([{ id: "pay_1", status: "captured", amount: 75550, captured: true }])
          : providerOrder("paid")
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("refund_failed");
    expect(body.message).toContain("support");
  });

  test("blocks while a refund is still requested", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({
        orders: [baseOrder],
        transactions: [{ id: "tx-1", status: "captured", amount: 755.5 }],
        refunds: [{ payment_transaction_id: "tx-1", amount: 755.5, status: "requested" }],
      }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([{ id: "pay_1", status: "captured", amount: 75550, captured: true }])
          : providerOrder("paid")
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("refund_pending");
  });
});

describe("verify-payment-order: unsafe provider answers fail closed", () => {
  test("a provider timeout is blocked and marked degraded", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch(() => "TIMEOUT"),
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("provider_unavailable");
    expect(body.outcome).toBe("unknown");
    expect(body.degraded).toBe(true);
  });

  test("a network failure is blocked, never treated as no payment", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch(() => new Error("socket hang up")),
    });

    expect(body.decision).toBe("blocked");
    expect(body.outcome).toBe("unknown");
    expect(body.degraded).toBe(true);
  });

  test("a mismatched provider order id is blocked", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([])
          : { id: "order_other", status: "created", amount: 75550 }
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.outcome).toBe("unknown");
  });

  test("an amount mismatch between the stored order and the gateway order is blocked", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments") ? providerPayments([]) : providerOrder("created", 50000)
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.outcome).toBe("unknown");
  });

  test("a 'paid' order with no captured payment in the list is blocked", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments") ? providerPayments([]) : providerOrder("paid")
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.outcome).toBe("unknown");
  });

  test("a malformed payments response is blocked", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch((url) => (url.endsWith("/payments") ? { items: "nope" } : providerOrder())),
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("provider_unavailable");
  });

  test("missing gateway credentials block instead of assuming no payment", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder] }),
      fetchFn: jsonFetch(() => providerPayments([])),
      getEnvFn: () => undefined,
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("provider_unavailable");
  });

  test("an unreadable refund table blocks a captured charge as unknown", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({
        orders: [baseOrder],
        transactionsError: { message: "db down" },
        refunds: [],
      }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([{ id: "pay_1", status: "captured", amount: 75550, captured: true }])
          : providerOrder("paid")
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("provider_unknown");
    expect(body.degraded).toBe(true);
  });
});

describe("verify-payment-order: expired and historical orders", () => {
  test("an expired local order with a pending provider payment still blocks", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({
        orders: [{ ...baseOrder, status: "expired" }],
      }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments")
          ? providerPayments([{ id: "pay_1", status: "created", amount: 75550 }])
          : providerOrder("attempted")
      ),
    });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("payment_pending");
  });

  test("an expired provider-linked order with no payment permits a retry", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({
        orders: [{ ...baseOrder, status: "expired" }],
      }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments") ? providerPayments([]) : providerOrder("created")
      ),
    });

    expect(body.decision).toBe("retry_allowed");
    // The expired local row is not reusable, so the client must create a new order.
    expect(body.reuse_existing_checkout).toBe(false);
  });

  test("a late capture on an older order blocks a retry on the newer one", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({
        orders: [
          { ...baseOrder, id: "33333333-3333-4333-8333-333333333333", provider_order_id: "order_new", status: "created" },
          {
            ...baseOrder,
            id: "44444444-4444-4444-8444-444444444444",
            provider_order_id: "order_old",
            status: "expired",
            created_at: "2026-11-10T10:00:00Z",
          },
        ],
        transactions: [{ id: "tx-old", status: "captured", amount: 755.5 }],
        refunds: [{ payment_transaction_id: "tx-old", amount: 755.5, status: "requested" }],
      }),
      fetchFn: jsonFetch((url) => {
        if (url.includes("order_old")) {
          return url.endsWith("/payments")
            ? providerPayments([{ id: "pay_old", status: "captured", amount: 75550, captured: true }])
            : providerOrder("paid", 75550, "order_old");
        }
        return url.endsWith("/payments")
          ? providerPayments([])
          : providerOrder("created", 75550, "order_new");
      }),
    }, { booking_id: "11111111-1111-4111-8111-111111111111", payment_order_id: "33333333-3333-4333-8333-333333333333" });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("refund_pending");
  });
});

describe("verify-payment-order: checkout lease", () => {
  test("a claimed lease allows the checkout", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder], leaseClaimed: true }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments") ? providerPayments([]) : providerOrder("created")
      ),
    }, { booking_id: "11111111-1111-4111-8111-111111111111", payment_order_id: "22222222-2222-4222-8222-222222222222", claim_lease: true });

    expect(body.decision).toBe("retry_allowed");
    expect(body.lease_token).toBeTruthy();
  });

  test("a lease already held by another attempt blocks a concurrent checkout", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({ orders: [baseOrder], leaseClaimed: false }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments") ? providerPayments([]) : providerOrder("created")
      ),
    }, { booking_id: "11111111-1111-4111-8111-111111111111", payment_order_id: "22222222-2222-4222-8222-222222222222", claim_lease: true });

    expect(body.decision).toBe("blocked");
    expect(body.reason).toBe("concurrent_attempt");
  });

  test("a lease claim failure blocks the checkout", async () => {
    const { body } = await call({
      adminClient: fakeAdmin({
        orders: [baseOrder],
        leaseError: { message: "db error" },
      }),
      fetchFn: jsonFetch((url) =>
        url.endsWith("/payments") ? providerPayments([]) : providerOrder("created")
      ),
    }, { booking_id: "11111111-1111-4111-8111-111111111111", payment_order_id: "22222222-2222-4222-8222-222222222222", claim_lease: true });

    expect(body.decision).toBe("blocked");
    expect(body.degraded).toBe(true);
  });
});
