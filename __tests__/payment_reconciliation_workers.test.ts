// __tests__/payment_reconciliation_workers.test.ts
import {
  processWebhookEvents,
  handleProcessWebhookEvents,
} from "../supabase/functions/process-webhook-events/index.ts";
import {
  reconcilePaymentOrders,
  handleReconcilePaymentOrders,
} from "../supabase/functions/reconcile-payment-orders/index.ts";

describe("Queue A Worker: process-webhook-events", () => {
  const validEventId = "11111111-2222-3333-4444-555555555555";
  const validLeaseToken = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const validPaymentOrderId = "66666666-7777-8888-9999-000000000000";
  const providerOrderId = "order_rzp_test_123";
  const providerPaymentId = "pay_rzp_test_456";

  function buildMockSupabaseForQueueA(overrides: {
    claimedRows?: any[];
    claimErr?: any;
    order?: any;
    orderLookupErr?: any;
    confirmRes?: any;
    confirmErr?: any;
  } = {}) {
    const rpcCalls: Array<{ fnName: string; params: any }> = [];

    return {
      rpcCalls,
      rpc: jest.fn(async (fnName: string, params: any) => {
        rpcCalls.push({ fnName, params });
        if (fnName === "claim_payment_webhook_events") {
          if (overrides.claimErr) {
            return { data: null, error: overrides.claimErr };
          }
          return {
            data:
              overrides.claimedRows !== undefined
                ? overrides.claimedRows
                : [
                    {
                      id: validEventId,
                      lease_token: validLeaseToken,
                      event_type: "payment.captured",
                      provider_order_id: providerOrderId,
                      provider_payment_id: providerPaymentId,
                      amount_paise: 50100,
                      raw_payload: {
                        event: "payment.captured",
                        payload: {
                          payment: {
                            entity: {
                              id: providerPaymentId,
                              order_id: providerOrderId,
                              amount: 50100,
                              currency: "INR",
                            },
                          },
                        },
                      },
                    },
                  ],
            error: null,
          };
        }
        if (fnName === "confirm_booking_payment") {
          if (overrides.confirmErr) {
            return { data: null, error: overrides.confirmErr };
          }
          return {
            data: overrides.confirmRes || { status: "confirmed" },
            error: null,
          };
        }
        if (fnName === "complete_payment_webhook_event") {
          return { data: true, error: null };
        }
        if (fnName === "fail_payment_webhook_event") {
          return { data: [{ event_id: validEventId, new_status: "failed" }], error: null };
        }
        return { data: null, error: null };
      }),
      from: jest.fn((table: string) => {
        if (table === "payment_orders") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn(() => ({
                maybeSingle: jest.fn().mockResolvedValue({
                  data:
                    overrides.order !== undefined
                      ? overrides.order
                      : {
                          id: validPaymentOrderId,
                          amount: "501.00",
                          currency: "INR",
                          status: "pending",
                          purpose: "booking_advance",
                        },
                  error: overrides.orderLookupErr || null,
                }),
              })),
            })),
          };
        }
        return {} as any;
      }),
    };
  }

  it("claims and successfully processes valid payment.captured event through confirm_booking_payment", async () => {
    const adminClient = buildMockSupabaseForQueueA();
    const result = await processWebhookEvents(adminClient);

    expect(result.claimed).toBe(1);
    expect(result.processed).toBe(1);
    expect(result.failed).toBe(0);

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "confirm_booking_payment",
      expect.objectContaining({
        p_payment_order_id: validPaymentOrderId,
        p_provider_payment_id: providerPaymentId,
        p_verified_amount: 501.0,
      })
    );

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "complete_payment_webhook_event",
      expect.objectContaining({
        p_event_id: validEventId,
        p_lease_token: validLeaseToken,
        p_final_status: "processed",
      })
    );
  });

  it("fails event with fail_payment_webhook_event when captured amount mismatches database order", async () => {
    const adminClient = buildMockSupabaseForQueueA({
      claimedRows: [
        {
          id: validEventId,
          lease_token: validLeaseToken,
          event_type: "payment.captured",
          provider_order_id: providerOrderId,
          provider_payment_id: providerPaymentId,
          amount_paise: 99900, // Mismatch (order is 50100 paise)
          raw_payload: {},
        },
      ],
    });

    const result = await processWebhookEvents(adminClient);
    expect(result.claimed).toBe(1);
    expect(result.processed).toBe(0);
    expect(result.failed).toBe(1);

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "fail_payment_webhook_event",
      expect.objectContaining({
        p_event_id: validEventId,
        p_lease_token: validLeaseToken,
        p_error_category: "amount_mismatch",
      })
    );
  });

  it("handles empty queue cleanly with 0 claimed", async () => {
    const adminClient = buildMockSupabaseForQueueA({ claimedRows: [] });
    const result = await processWebhookEvents(adminClient);

    expect(result.claimed).toBe(0);
    expect(result.processed).toBe(0);
    expect(result.failed).toBe(0);
  });

  it("safely completes unhandled or failed payment events as ignored without mutating ledger", async () => {
    const adminClient = buildMockSupabaseForQueueA({
      claimedRows: [
        {
          id: validEventId,
          lease_token: validLeaseToken,
          event_type: "payment.failed",
          provider_order_id: providerOrderId,
          provider_payment_id: providerPaymentId,
          amount_paise: 50100,
          raw_payload: {},
        },
      ],
    });

    const result = await processWebhookEvents(adminClient);
    expect(result.claimed).toBe(1);
    expect(result.processed).toBe(1);

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "complete_payment_webhook_event",
      expect.objectContaining({
        p_event_id: validEventId,
        p_lease_token: validLeaseToken,
        p_final_status: "ignored",
      })
    );
  });

  it("handleProcessWebhookEvents respects x-worker-secret when configured", async () => {
    const adminClient = buildMockSupabaseForQueueA({ claimedRows: [] });
    const getEnvFn = (key: string) => {
      if (key === "INTERNAL_WORKER_SECRET") return "secret_token_123";
      return undefined;
    };

    // Missing/incorrect secret
    const unauthorizedReq = new Request("http://localhost/process-webhook-events", {
      method: "POST",
      headers: { "x-worker-secret": "wrong_secret" },
    });
    const unauthRes = await handleProcessWebhookEvents(unauthorizedReq, {
      adminClient,
      getEnvFn,
    });
    expect(unauthRes.status).toBe(401);

    // Matching secret
    const authorizedReq = new Request("http://localhost/process-webhook-events", {
      method: "POST",
      headers: { "x-worker-secret": "secret_token_123" },
    });
    const authRes = await handleProcessWebhookEvents(authorizedReq, {
      adminClient,
      getEnvFn,
    });
    expect(authRes.status).toBe(200);
  });
});

describe("Queue B Reconciliation Worker: reconcile-payment-orders", () => {
  const validJobId = "job-1111-2222-3333-444444444444";
  const validPaymentOrderId = "ord-5555-6666-7777-888888888888";
  const validLeaseToken = "lease-9999-0000-aaaa-bbbbbbbbbbbb";
  const providerOrderId = "order_rzp_reconcile_123";
  const providerPaymentId = "pay_rzp_reconcile_456";

  const defaultEnv: Record<string, string> = {
    RAZORPAY_KEY_ID: "rzp_test_key",
    RAZORPAY_KEY_SECRET: "rzp_test_secret",
  };
  const getEnvFn = (k: string) => defaultEnv[k];

  function buildMockSupabaseForQueueB(overrides: {
    claimedJobs?: any[];
    rateLimitAllowed?: boolean;
    order?: any;
    queueAEvent?: any;
  } = {}) {
    const rpcCalls: Array<{ fnName: string; params: any }> = [];

    return {
      rpcCalls,
      rpc: jest.fn(async (fnName: string, params: any) => {
        rpcCalls.push({ fnName, params });
        if (fnName === "sync_payment_reconciliation_queue") {
          return { data: 1, error: null };
        }
        if (fnName === "claim_payment_reconciliation_jobs") {
          return {
            data:
              overrides.claimedJobs !== undefined
                ? overrides.claimedJobs
                : [
                    {
                      job_id: validJobId,
                      payment_order_id: validPaymentOrderId,
                      provider_order_id: providerOrderId,
                      lease_token: validLeaseToken,
                    },
                  ],
            error: null,
          };
        }
        if (fnName === "acquire_gateway_tokens") {
          return {
            data: [
              {
                allowed: overrides.rateLimitAllowed !== undefined ? overrides.rateLimitAllowed : true,
                available_tokens: 49.0,
                wait_time_ms: 0,
              },
            ],
            error: null,
          };
        }
        if (fnName === "reschedule_payment_reconciliation_poll") {
          return { data: [{ job_id: validJobId, new_status: "pending" }], error: null };
        }
        if (fnName === "escalate_reconciliation_to_manual_review") {
          return { data: true, error: null };
        }
        if (fnName === "complete_payment_reconciliation_job") {
          return { data: true, error: null };
        }
        if (fnName === "fail_payment_reconciliation_job") {
          return { data: [{ job_id: validJobId, new_status: "failed" }], error: null };
        }
        if (fnName === "confirm_booking_payment") {
          return { data: { status: "confirmed" }, error: null };
        }
        return { data: null, error: null };
      }),
      from: jest.fn((table: string) => {
        if (table === "payment_orders") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn(() => ({
                maybeSingle: jest.fn().mockResolvedValue({
                  data:
                    overrides.order !== undefined
                      ? overrides.order
                      : {
                          id: validPaymentOrderId,
                          amount: "501.00",
                          currency: "INR",
                          status: "pending",
                          provider_order_id: providerOrderId,
                        },
                  error: null,
                }),
              })),
            })),
          };
        }
        if (table === "payment_webhook_events") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn(() => ({
                eq: jest.fn(() => ({
                  eq: jest.fn(() => ({
                    maybeSingle: jest.fn().mockResolvedValue({
                      data: overrides.queueAEvent !== undefined ? overrides.queueAEvent : null,
                      error: null,
                    }),
                  })),
                })),
              })),
            })),
          };
        }
        return {} as any;
      }),
    };
  }

  it("handles rate-limit exhaustion gracefully without polling gateway", async () => {
    const adminClient = buildMockSupabaseForQueueB({ rateLimitAllowed: false });
    const fetchFn = jest.fn();

    const result = await reconcilePaymentOrders(adminClient, { getEnvFn, fetchFn: fetchFn as any });
    expect(result.claimed).toBe(1);
    expect(result.failed).toBe(1);
    expect(fetchFn).not.toHaveBeenCalled();

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "fail_payment_reconciliation_job",
      expect.objectContaining({
        p_job_id: validJobId,
        p_error_category: "rate_limited",
      })
    );
  });

  it("reschedules poll when gateway returns no captured payment (unpaid / attempt in progress)", async () => {
    const adminClient = buildMockSupabaseForQueueB();
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: "pay_attempt_failed",
            order_id: providerOrderId,
            amount: 50100,
            currency: "INR",
            status: "failed",
          },
        ],
      }),
    });

    const result = await reconcilePaymentOrders(adminClient, { getEnvFn, fetchFn: fetchFn as any });
    expect(result.claimed).toBe(1);
    expect(result.rescheduled).toBe(1);

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "reschedule_payment_reconciliation_poll",
      expect.objectContaining({
        p_job_id: validJobId,
        p_lease_token: validLeaseToken,
      })
    );
  });

  it("escalates to manual review when captured payment is discovered via polling WITHOUT verified Queue A event", async () => {
    const adminClient = buildMockSupabaseForQueueB({ queueAEvent: null }); // No Queue A event
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: providerPaymentId,
            order_id: providerOrderId,
            amount: 50100,
            currency: "INR",
            status: "captured",
            created_at: 1731600000,
          },
        ],
      }),
    });

    const result = await reconcilePaymentOrders(adminClient, { getEnvFn, fetchFn: fetchFn as any });
    expect(result.claimed).toBe(1);
    expect(result.escalated).toBe(1);

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "escalate_reconciliation_to_manual_review",
      expect.objectContaining({
        p_job_id: validJobId,
        p_lease_token: validLeaseToken,
        p_reason: expect.stringContaining("without verified Queue A webhook event"),
        p_error_category: "missing_webhook_evidence",
        p_webhook_event_id: null,
      })
    );
  });

  it("settles and completes reconciliation when captured payment matches verified Queue A event", async () => {
    const adminClient = buildMockSupabaseForQueueB({
      queueAEvent: {
        id: "webhook-event-uuid-777",
        raw_payload: { event: "payment.captured" },
      },
    });

    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: providerPaymentId,
            order_id: providerOrderId,
            amount: 50100,
            currency: "INR",
            status: "captured",
            created_at: 1731600000,
          },
        ],
      }),
    });

    const result = await reconcilePaymentOrders(adminClient, { getEnvFn, fetchFn: fetchFn as any });
    expect(result.claimed).toBe(1);
    expect(result.completed).toBe(1);

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "confirm_booking_payment",
      expect.objectContaining({
        p_payment_order_id: validPaymentOrderId,
        p_provider_payment_id: providerPaymentId,
        p_verified_amount: 501.0,
      })
    );

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "complete_payment_reconciliation_job",
      expect.objectContaining({
        p_job_id: validJobId,
        p_lease_token: validLeaseToken,
      })
    );
  });

  it("escalates to manual review on financial amount mismatch from gateway", async () => {
    const adminClient = buildMockSupabaseForQueueB();
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        entity: "collection",
        count: 1,
        items: [
          {
            id: providerPaymentId,
            order_id: providerOrderId,
            amount: 99900, // Mismatched amount
            currency: "INR",
            status: "captured",
          },
        ],
      }),
    });

    const result = await reconcilePaymentOrders(adminClient, { getEnvFn, fetchFn: fetchFn as any });
    expect(result.claimed).toBe(1);
    expect(result.escalated).toBe(1);

    expect(adminClient.rpc).toHaveBeenCalledWith(
      "escalate_reconciliation_to_manual_review",
      expect.objectContaining({
        p_job_id: validJobId,
        p_error_category: "financial_mismatch",
      })
    );
  });
});

