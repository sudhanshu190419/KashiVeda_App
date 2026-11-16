// supabase/functions/process-webhook-events/index.ts
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders, jsonResponse } from "../_shared/response.ts";
import { getEnv, getSupabaseAdminClient } from "../_shared/supabase.ts";
import { logger } from "../_shared/logger.ts";

export interface ProcessWebhookEventsDependencies {
  adminClient?: any;
  getEnvFn?: (key: string) => string | undefined;
}

async function resolveAdminClient(
  deps: ProcessWebhookEventsDependencies,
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

export async function processWebhookEvents(
  adminClient: any,
  batchSize = 10,
  leaseDurationSeconds = 60
): Promise<{
  claimed: number;
  processed: number;
  failed: number;
  details: Array<{ eventId: string; status: string; error?: string }>;
}> {
  // 1. Claim pending or lease-expired webhook events from Queue A
  const { data: claimedRows, error: claimErr } = await adminClient.rpc(
    "claim_payment_webhook_events",
    {
      p_batch_size: batchSize,
      p_lease_duration_seconds: leaseDurationSeconds,
    }
  );

  if (claimErr) {
    logger.error("Failed to claim payment webhook events from Queue A", {
      functionName: "process-webhook-events",
      error: claimErr.message,
    });
    throw new Error(`Failed to claim webhook events: ${claimErr.message}`);
  }

  const events = claimedRows || [];
  if (events.length === 0) {
    return { claimed: 0, processed: 0, failed: 0, details: [] };
  }

  logger.info(`Claimed ${events.length} webhook event(s) for processing`, {
    functionName: "process-webhook-events",
    count: events.length,
  });

  let processedCount = 0;
  let failedCount = 0;
  const details: Array<{ eventId: string; status: string; error?: string }> = [];

  for (const event of events) {
    const eventId = event.event_id || event.id;
    const leaseToken = event.lease_token;
    const eventType = event.event_type;
    const providerOrderId = event.provider_order_id;
    const providerPaymentId = event.provider_payment_id;
    const amountPaise = event.amount_paise != null ? Number(event.amount_paise) : null;
    const rawPayload = event.raw_payload;

    try {
      if (eventType === "payment.captured") {
        if (!providerOrderId || !providerPaymentId || amountPaise == null || amountPaise <= 0) {
          await adminClient.rpc("fail_payment_webhook_event", {
            p_event_id: eventId,
            p_lease_token: leaseToken,
            p_error_category: "invalid_payload",
            p_error_message: "Missing provider order/payment ID or invalid amount",
            p_retry_delay_seconds: 60,
          });
          failedCount++;
          details.push({ eventId, status: "failed", error: "invalid_payload" });
          continue;
        }

        // Look up local payment order
        const { data: order, error: orderLookupErr } = await adminClient
          .from("payment_orders")
          .select("id, amount, currency, status, purpose, booking_id, kundli_order_id, subscription_id")
          .eq("provider_order_id", providerOrderId)
          .maybeSingle();

        if (orderLookupErr || !order) {
          await adminClient.rpc("fail_payment_webhook_event", {
            p_event_id: eventId,
            p_lease_token: leaseToken,
            p_error_category: "order_not_found",
            p_error_message: orderLookupErr?.message || "Payment order not found in database",
            p_retry_delay_seconds: 30,
          });
          failedCount++;
          details.push({ eventId, status: "failed", error: "order_not_found" });
          continue;
        }

        // Validate amount in paise
        const expectedPaise = Math.round(Number(order.amount) * 100);
        if (amountPaise !== expectedPaise) {
          await adminClient.rpc("fail_payment_webhook_event", {
            p_event_id: eventId,
            p_lease_token: leaseToken,
            p_error_category: "amount_mismatch",
            p_error_message: `Captured amount ${amountPaise} paise does not match expected ${expectedPaise} paise`,
            p_retry_delay_seconds: 300,
          });
          failedCount++;
          details.push({ eventId, status: "failed", error: "amount_mismatch" });
          continue;
        }

        // Canonical atomic payment confirmation
        const providerSignature = rawPayload?.payload?.payment?.entity?.signature ?? null;
        const { data: confirmRes, error: confirmErr } = await adminClient.rpc(
          "confirm_booking_payment",
          {
            p_payment_order_id: order.id,
            p_provider_payment_id: providerPaymentId,
            p_verified_amount: Number(order.amount),
            p_provider_signature: providerSignature,
            p_raw_response: rawPayload,
          }
        );

        if (confirmErr) {
          await adminClient.rpc("fail_payment_webhook_event", {
            p_event_id: eventId,
            p_lease_token: leaseToken,
            p_error_category: "confirmation_error",
            p_error_message: confirmErr.message,
            p_retry_delay_seconds: 30,
          });
          failedCount++;
          details.push({ eventId, status: "failed", error: confirmErr.message });
          continue;
        }

        // Successfully confirmed: complete the webhook event
        await adminClient.rpc("complete_payment_webhook_event", {
          p_event_id: eventId,
          p_lease_token: leaseToken,
          p_final_status: "processed",
        });

        processedCount++;
        details.push({ eventId, status: "processed" });
      } else if (eventType === "refund.processed") {
        const refundEntity = rawPayload?.payload?.refund?.entity;
        const providerRefundId = refundEntity?.id;
        const refundAmountPaise = refundEntity?.amount;

        if (providerRefundId && refundAmountPaise) {
          // Attempt refund reconciliation via RPC if refund record exists
          const { data: tx } = await adminClient
            .from("payment_transactions")
            .select("id")
            .eq("provider_payment_id", providerPaymentId)
            .maybeSingle();

          if (tx) {
            const { data: refundRecord } = await adminClient
              .from("refunds")
              .select("id")
              .eq("payment_transaction_id", tx.id)
              .eq("provider_refund_id", providerRefundId)
              .maybeSingle();

            if (refundRecord) {
              await adminClient.rpc("reconcile_processed_refund", {
                p_refund_id: refundRecord.id,
                p_provider_refund_id: providerRefundId,
                p_amount_paise: refundAmountPaise,
                p_gateway_status: "processed",
                p_raw_response: rawPayload,
              });
            }
          }
        }

        await adminClient.rpc("complete_payment_webhook_event", {
          p_event_id: eventId,
          p_lease_token: leaseToken,
          p_final_status: "processed",
        });
        processedCount++;
        details.push({ eventId, status: "processed" });
      } else if (eventType === "payment.failed" || eventType === "payment.authorized") {
        // Safe terminal disposition without financial mutation
        await adminClient.rpc("complete_payment_webhook_event", {
          p_event_id: eventId,
          p_lease_token: leaseToken,
          p_final_status: "ignored",
        });
        processedCount++;
        details.push({ eventId, status: "ignored" });
      } else {
        // Safely complete unhandled events as ignored
        await adminClient.rpc("complete_payment_webhook_event", {
          p_event_id: eventId,
          p_lease_token: leaseToken,
          p_final_status: "ignored",
        });
        processedCount++;
        details.push({ eventId, status: "ignored" });
      }
    } catch (procErr: any) {
      logger.error("Unexpected worker error processing webhook event", {
        functionName: "process-webhook-events",
        eventId,
        error: procErr?.message,
      });

      try {
        await adminClient.rpc("fail_payment_webhook_event", {
          p_event_id: eventId,
          p_lease_token: leaseToken,
          p_error_category: "unhandled_worker_exception",
          p_error_message: procErr?.message || "Unknown error",
          p_retry_delay_seconds: 60,
        });
      } catch (failRpcErr: any) {
        logger.error("Failed to mark event failed after worker exception", {
          functionName: "process-webhook-events",
          eventId,
          error: failRpcErr?.message,
        });
      }

      failedCount++;
      details.push({ eventId, status: "failed", error: procErr?.message });
    }
  }

  return { claimed: events.length, processed: processedCount, failed: failedCount, details };
}

export async function handleProcessWebhookEvents(
  req: Request,
  deps: ProcessWebhookEventsDependencies = {}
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
    logger.error("Failed to initialize database client in process-webhook-events", {
      functionName: "process-webhook-events",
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
    const result = await processWebhookEvents(adminClient, batchSize, leaseDurationSeconds);
    return jsonResponse({ success: true, data: result }, 200);
  } catch (workerErr: any) {
    logger.error("Queue A worker execution error", {
      functionName: "process-webhook-events",
      error: workerErr?.message,
    });
    return jsonResponse({ error: workerErr?.message || "Worker execution failed" }, 500);
  }
}

// Default export / Deno server entry point
if (typeof (globalThis as any).Deno !== "undefined") {
  (globalThis as any).Deno.serve(async (req: Request) => {
    return handleProcessWebhookEvents(req);
  });
}

