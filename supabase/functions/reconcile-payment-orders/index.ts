// supabase/functions/reconcile-payment-orders/index.ts
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders, jsonResponse } from "../_shared/response.ts";
import { getEnv, getSupabaseAdminClient } from "../_shared/supabase.ts";
import { logger } from "../_shared/logger.ts";

export interface ReconcilePaymentOrdersDependencies {
  adminClient?: any;
  getEnvFn?: (key: string) => string | undefined;
  fetchFn?: typeof fetch;
}

async function resolveAdminClient(
  deps: ReconcilePaymentOrdersDependencies,
  envGetter: (key: string) => string | undefined
): Promise<any> {
  if (deps.adminClient) {
    return deps.adminClient;
  }
  try {
    return await getSupabaseAdminClient(envGetter);
  } catch {
    const supabaseUrl = envGetter("SUPABASE_URL");
    const serviceRoleKey = envGetter("SUPABASE_SERVICE_ROLE_KEY");
    if (supabaseUrl && serviceRoleKey) {
      return createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable");
  }
}

export async function reconcilePaymentOrders(
  adminClient: any,
  deps: ReconcilePaymentOrdersDependencies = {},
  batchSize = 10,
  leaseDurationSeconds = 60
): Promise<{
  claimed: number;
  completed: number;
  rescheduled: number;
  escalated: number;
  failed: number;
  details: Array<{ jobId: string; status: string; reason?: string }>;
}> {
  const envGetter = deps.getEnvFn ?? getEnv;
  const customFetch = deps.fetchFn ?? fetch;

  const keyId = envGetter("RAZORPAY_KEY_ID");
  const keySecret = envGetter("RAZORPAY_KEY_SECRET");

  // 1. Sync pending orders into reconciliation queue
  try {
    await adminClient.rpc("sync_payment_reconciliation_queue", { p_batch_limit: 50 });
  } catch (syncErr: any) {
    logger.warn("Non-fatal: sync_payment_reconciliation_queue failed", {
      functionName: "reconcile-payment-orders",
      error: syncErr?.message,
    });
  }

  // 2. Claim pending/rescheduled jobs from Queue B
  const { data: claimedRows, error: claimErr } = await adminClient.rpc(
    "claim_payment_reconciliation_jobs",
    {
      p_batch_size: batchSize,
      p_lease_duration_seconds: leaseDurationSeconds,
    }
  );

  if (claimErr) {
    logger.error("Failed to claim reconciliation jobs from Queue B", {
      functionName: "reconcile-payment-orders",
      error: claimErr.message,
    });
    throw new Error(`Failed to claim reconciliation jobs: ${claimErr.message}`);
  }

  const jobs = claimedRows || [];
  if (jobs.length === 0) {
    return { claimed: 0, completed: 0, rescheduled: 0, escalated: 0, failed: 0, details: [] };
  }

  logger.info(`Claimed ${jobs.length} reconciliation job(s) from Queue B`, {
    functionName: "reconcile-payment-orders",
    count: jobs.length,
  });

  let completedCount = 0;
  let rescheduledCount = 0;
  let escalatedCount = 0;
  let failedCount = 0;
  const details: Array<{ jobId: string; status: string; reason?: string }> = [];

  const authHeader =
    keyId && keySecret
      ? `Basic ${
          typeof btoa === "function"
            ? btoa(`${keyId}:${keySecret}`)
            : (globalThis as any).Buffer?.from(`${keyId}:${keySecret}`).toString("base64")
        }`
      : null;

  for (const job of jobs) {
    const jobId = job.job_id || job.id;
    const paymentOrderId = job.payment_order_id;
    const providerOrderId = job.provider_order_id;
    const leaseToken = job.lease_token;

    try {
      // 3. Acquire rate-limiting token for gateway interaction
      const { data: tokenRes, error: tokenErr } = await adminClient.rpc(
        "acquire_gateway_tokens",
        {
          p_bucket_name: "razorpay_orders_api",
          p_tokens_requested: 1.0,
          p_priority: "normal",
        }
      );

      const tokenRow = Array.isArray(tokenRes) ? tokenRes[0] : tokenRes;
      if (tokenErr || (tokenRow && tokenRow.allowed === false)) {
        logger.warn("Gateway rate limit reached during reconciliation poll", {
          functionName: "reconcile-payment-orders",
          jobId,
          bucket: "razorpay_orders_api",
        });

        await adminClient.rpc("fail_payment_reconciliation_job", {
          p_job_id: jobId,
          p_lease_token: leaseToken,
          p_error_category: "rate_limited",
          p_error_message: "Gateway rate limit reached",
          p_retry_delay_seconds: 15,
        });

        failedCount++;
        details.push({ jobId, status: "failed", reason: "rate_limited" });
        continue;
      }

      // 4. Check local authoritative payment order state
      const { data: order, error: orderErr } = await adminClient
        .from("payment_orders")
        .select("id, amount, currency, status, provider_order_id")
        .eq("id", paymentOrderId)
        .maybeSingle();

      if (orderErr || !order) {
        await adminClient.rpc("fail_payment_reconciliation_job", {
          p_job_id: jobId,
          p_lease_token: leaseToken,
          p_error_category: "order_not_found",
          p_error_message: orderErr?.message || "Payment order not found in database",
          p_retry_delay_seconds: 60,
        });
        failedCount++;
        details.push({ jobId, status: "failed", reason: "order_not_found" });
        continue;
      }

      // If the order was already confirmed (e.g. by Queue A or admin resolution)
      if (order.status === "paid") {
        const { data: compRes, error: compErr } = await adminClient.rpc(
          "complete_payment_reconciliation_job",
          {
            p_job_id: jobId,
            p_lease_token: leaseToken,
          }
        );

        if (!compErr && compRes) {
          completedCount++;
          details.push({ jobId, status: "completed", reason: "already_paid" });
          continue;
        }
      }

      // 5. Query Razorpay API for order payments
      if (!authHeader) {
        await adminClient.rpc("fail_payment_reconciliation_job", {
          p_job_id: jobId,
          p_lease_token: leaseToken,
          p_error_category: "missing_credentials",
          p_error_message: "Missing Razorpay API credentials",
          p_retry_delay_seconds: 60,
        });
        failedCount++;
        details.push({ jobId, status: "failed", reason: "missing_credentials" });
        continue;
      }

      const paymentsUrl = `https://api.razorpay.com/v1/orders/${providerOrderId}/payments`;
      let paymentsResponse: Response;

      try {
        paymentsResponse = await customFetch(paymentsUrl, {
          method: "GET",
          headers: {
            Authorization: authHeader,
            "Content-Type": "application/json",
          },
        });
      } catch (fetchErr: any) {
        logger.error("Network error polling Razorpay payments API", {
          functionName: "reconcile-payment-orders",
          jobId,
          error: fetchErr?.message,
        });

        await adminClient.rpc("fail_payment_reconciliation_job", {
          p_job_id: jobId,
          p_lease_token: leaseToken,
          p_error_category: "gateway_network_error",
          p_error_message: fetchErr?.message || "Network error reaching gateway",
          p_retry_delay_seconds: 30,
        });

        failedCount++;
        details.push({ jobId, status: "failed", reason: "gateway_network_error" });
        continue;
      }

      if (paymentsResponse.status === 429) {
        await adminClient.rpc("fail_payment_reconciliation_job", {
          p_job_id: jobId,
          p_lease_token: leaseToken,
          p_error_category: "gateway_429",
          p_error_message: "Razorpay HTTP 429 Too Many Requests",
          p_retry_delay_seconds: 30,
        });
        failedCount++;
        details.push({ jobId, status: "failed", reason: "gateway_429" });
        continue;
      }

      if (!paymentsResponse.ok) {
        const errorText = await paymentsResponse.text().catch(() => "");
        await adminClient.rpc("fail_payment_reconciliation_job", {
          p_job_id: jobId,
          p_lease_token: leaseToken,
          p_error_category: "gateway_http_error",
          p_error_message: `Gateway HTTP ${paymentsResponse.status}: ${errorText.substring(0, 200)}`,
          p_retry_delay_seconds: 30,
        });
        failedCount++;
        details.push({ jobId, status: "failed", reason: "gateway_http_error" });
        continue;
      }

      const paymentsData: any = await paymentsResponse.json();
      const items: any[] = Array.isArray(paymentsData?.items) ? paymentsData.items : [];

      // Find captured payment in gateway items
      const capturedPayment = items.find(
        (p: any) => p && p.status === "captured" && p.order_id === providerOrderId
      );

      if (!capturedPayment) {
        // No captured payment discovered yet; reschedule poll with exponential backoff
        await adminClient.rpc("reschedule_payment_reconciliation_poll", {
          p_job_id: jobId,
          p_lease_token: leaseToken,
          p_next_poll_delay_seconds: null, // Triggers standard exponential backoff in SQL
        });

        rescheduledCount++;
        details.push({ jobId, status: "rescheduled", reason: "no_captured_payment_yet" });
        continue;
      }

      // 6. Captured payment found: Validate financial attributes
      const capturedPaise = Number(capturedPayment.amount);
      const expectedPaise = Math.round(Number(order.amount) * 100);
      const isCurrencyInr = (capturedPayment.currency || "").toUpperCase() === "INR";
      const isAmountValid = capturedPaise === expectedPaise;

      if (!isAmountValid || !isCurrencyInr || !capturedPayment.id) {
        // Discrepancy detected: Escalate to manual review with raw evidence
        await adminClient.rpc("escalate_reconciliation_to_manual_review", {
          p_job_id: jobId,
          p_lease_token: leaseToken,
          p_reason: `Payment validation mismatch: amount=${capturedPaise} expected=${expectedPaise} currency=${capturedPayment.currency}`,
          p_error_category: "financial_mismatch",
          p_provider_payment_id: capturedPayment.id || null,
          p_amount_paise: capturedPaise || null,
          p_currency: capturedPayment.currency || null,
          p_raw_evidence: capturedPayment,
          p_webhook_event_id: null,
        });

        escalatedCount++;
        details.push({ jobId, status: "escalated", reason: "financial_mismatch" });
        continue;
      }

      // 7. Verify Timestamp Provenance & Queue A Link
      // Polling evidence NEVER provides authoritative capture time
      // Search for corresponding verified Queue A webhook event
      const { data: queueAEvent } = await adminClient
        .from("payment_webhook_events")
        .select("id, raw_payload")
        .eq("provider_order_id", providerOrderId)
        .eq("provider_payment_id", capturedPayment.id)
        .eq("event_type", "payment.captured")
        .maybeSingle();

      if (queueAEvent) {
        // Queue A event verified: proceed to canonical settlement
        const { error: confirmErr } = await adminClient.rpc(
          "confirm_booking_payment",
          {
            p_payment_order_id: order.id,
            p_provider_payment_id: capturedPayment.id,
            p_verified_amount: Number(order.amount),
            p_provider_signature: null,
            p_raw_response: queueAEvent.raw_payload || capturedPayment,
          }
        );

        if (!confirmErr) {
          await adminClient.rpc("complete_payment_reconciliation_job", {
            p_job_id: jobId,
            p_lease_token: leaseToken,
          });

          completedCount++;
          details.push({ jobId, status: "completed", reason: "settled_with_queue_a" });
          continue;
        }
      }

      // If no verified Queue A event exists, timestamp cannot be proven: Escalate to Manual Review!
      await adminClient.rpc("escalate_reconciliation_to_manual_review", {
        p_job_id: jobId,
        p_lease_token: leaseToken,
        p_reason: "Captured payment discovered via polling without verified Queue A webhook event",
        p_error_category: "missing_webhook_evidence",
        p_provider_payment_id: capturedPayment.id,
        p_amount_paise: capturedPaise,
        p_currency: "INR",
        p_raw_evidence: capturedPayment,
        p_webhook_event_id: null,
      });

      escalatedCount++;
      details.push({ jobId, status: "escalated", reason: "missing_webhook_evidence" });
    } catch (jobErr: any) {
      logger.error("Unhandled error reconciling job", {
        functionName: "reconcile-payment-orders",
        jobId,
        error: jobErr?.message,
      });

      try {
        await adminClient.rpc("fail_payment_reconciliation_job", {
          p_job_id: jobId,
          p_lease_token: leaseToken,
          p_error_category: "unhandled_worker_exception",
          p_error_message: jobErr?.message || "Unknown error",
          p_retry_delay_seconds: 60,
        });
      } catch (fErr: any) {
        logger.error("Failed to mark job failed after exception", {
          functionName: "reconcile-payment-orders",
          jobId,
          error: fErr?.message,
        });
      }

      failedCount++;
      details.push({ jobId, status: "failed", reason: jobErr?.message });
    }
  }

  return {
    claimed: jobs.length,
    completed: completedCount,
    rescheduled: rescheduledCount,
    escalated: escalatedCount,
    failed: failedCount,
    details,
  };
}

export async function handleReconcilePaymentOrders(
  req: Request,
  deps: ReconcilePaymentOrdersDependencies = {}
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const envGetter = deps.getEnvFn ?? getEnv;

  // Optional worker secret check for security defense-in-depth
  const expectedWorkerSecret = envGetter("INTERNAL_WORKER_SECRET");
  const receivedWorkerSecret = req.headers.get("x-worker-secret");
  if (expectedWorkerSecret && receivedWorkerSecret && expectedWorkerSecret !== receivedWorkerSecret) {
    return jsonResponse({ error: "Unauthorized worker access" }, 401);
  }

  let adminClient: any;
  try {
    adminClient = await resolveAdminClient(deps, envGetter);
  } catch (clientErr: any) {
    logger.error("Failed to initialize database client in reconcile-payment-orders", {
      functionName: "reconcile-payment-orders",
      error: clientErr?.message,
    });
    return jsonResponse({ error: "Internal configuration error" }, 500);
  }

  let batchSize = 10;
  let leaseDurationSeconds = 60;

  if (req.method === "POST") {
    try {
      const body = await req.json();
      if (body?.batch_size && typeof body.batch_size === "number") {
        batchSize = Math.max(1, Math.min(50, body.batch_size));
      }
      if (body?.lease_duration_seconds && typeof body.lease_duration_seconds === "number") {
        leaseDurationSeconds = Math.max(10, Math.min(300, body.lease_duration_seconds));
      }
    } catch {
      // Body is optional; fallback to defaults
    }
  }

  try {
    const result = await reconcilePaymentOrders(adminClient, deps, batchSize, leaseDurationSeconds);
    return jsonResponse({ success: true, data: result }, 200);
  } catch (workerErr: any) {
    logger.error("Queue B reconciliation worker execution error", {
      functionName: "reconcile-payment-orders",
      error: workerErr?.message,
    });
    return jsonResponse({ error: workerErr?.message || "Worker execution failed" }, 500);
  }
}

// Default export / Deno server entry point
if (typeof (globalThis as any).Deno !== "undefined") {
  (globalThis as any).Deno.serve(async (req: Request) => {
    return handleReconcilePaymentOrders(req);
  });
}

