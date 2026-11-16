// __tests__/queue_b_scheduled_success.test.ts
/**
 * KashiVeda R-1 — Queue B Scheduled Gateway Reconciliation Success Test
 * 
 * Verifies end-to-end execution of:
 *   pg_cron dispatch -> pg_net -> HTTP worker -> mock gateway adapter ->
 *   Queue A timestamp evidence validation -> canonical confirm_booking_payment() ->
 *   terminal 'reconciled' state.
 */

import http from "http";
import { execSync } from "child_process";
import { createClient } from "@supabase/supabase-js";
import { reconcilePaymentOrders } from "../supabase/functions/reconcile-payment-orders/index.ts";

const SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const LOCAL_SUPABASE_URL = "http://127.0.0.1:54321";
const TEST_PORT = 54328;

describe("Queue B Scheduled Gateway Reconciliation: End-to-End Success", () => {
  let server: http.Server;
  let synthData: {
    booking_id: string;
    order_id: string;
    provider_order_id: string;
    provider_payment_id: string;
    queue_a_event_uuid: string;
    job_uuid: string;
    amount: number;
    amount_paise: number;
    currency: string;
  };
  let requestHandled = false;
  let workerResult: any = null;

  beforeAll(async () => {
    // 1. Setup synthetic data and configure Vault URL to point to test port
    const setupOutput = execSync(`python scratch/queue_b_test_helpers.py setup ${TEST_PORT}`, {
      encoding: "utf-8",
    });
    synthData = JSON.parse(setupOutput.trim());

    // 2. Start HTTP Listener with Injectable Fetch Adapter and strict local guard
    server = http.createServer(async (req, res) => {
      if (req.url === "/functions/v1/reconcile-payment-orders" && req.method === "POST") {
        requestHandled = true;

        // Verify headers sent by pg_net
        const workerSecret = req.headers["x-worker-secret"];
        const apiKey = req.headers["apikey"];

        if (workerSecret !== "worker_secret_sched_test") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Unauthorized worker secret" }));
          return;
        }

        // Mock Fetch Adapter with strict local-only guard
        const mockFetchAdapter: typeof fetch = async (url: any, init?: any): Promise<Response> => {
          const urlStr = String(url);
          // Strict Guard: Must match local mock target, never external
          if (!urlStr.startsWith("https://api.razorpay.com/v1/orders/")) {
            throw new Error(`Security Violation: forbidden outbound call in test: ${urlStr}`);
          }

          const auth = init?.headers?.Authorization;
          if (!auth || !auth.startsWith("Basic ")) {
            return new Response(JSON.stringify({ error: "Missing Basic Auth" }), { status: 401 });
          }

          // Return mock captured payment matching our synthetic unpaid order
          const payload = {
            entity: "collection",
            count: 1,
            items: [
              {
                id: synthData.provider_payment_id,
                entity: "payment",
                amount: synthData.amount_paise,
                currency: "INR",
                status: "captured",
                order_id: synthData.provider_order_id,
                international: false,
                method: "upi",
                captured: true,
                created_at: 1731610000,
              },
            ],
          };

          return new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        };

        try {
          const adminClient = createClient(LOCAL_SUPABASE_URL, SERVICE_ROLE_KEY, {
            auth: { persistSession: false, autoRefreshToken: false },
          });

          // Execute reconcilePaymentOrders with mock adapter
          workerResult = await reconcilePaymentOrders(
            adminClient,
            {
              fetchFn: mockFetchAdapter,
              getEnvFn: (k: string) => {
                if (k === "RAZORPAY_KEY_ID") return "rzp_test_mock123";
                if (k === "RAZORPAY_KEY_SECRET") return "mock_secret_xyz";
                if (k === "INTERNAL_WORKER_SECRET") return "worker_secret_sched_test";
                return process.env[k];
              },
            },
            10,
            60
          );

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true, data: workerResult }));
        } catch (err: any) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: err?.message }));
        }
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    await new Promise<void>((resolve) => {
      server.listen(TEST_PORT, "0.0.0.0", () => {
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    // Restore Vault configuration back to kong
    execSync("python scratch/queue_b_test_helpers.py teardown");
  });

  test("dispatches via pg_net and completes scheduled reconciliation to terminal 'reconciled' state", async () => {
    // 3. Trigger actual database dispatch function
    const dispatchOut = execSync("python scratch/queue_b_test_helpers.py dispatch", {
      encoding: "utf-8",
    });
    const dispatchRes = JSON.parse(dispatchOut.trim());
    expect(dispatchRes.dispatched).toBe(1);

    // 4. Poll for pg_net execution and completion (up to 10 seconds)
    let verifyRes: any = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const verifyOut = execSync(
        `python scratch/queue_b_test_helpers.py verify ${synthData.order_id} ${synthData.job_uuid} ${synthData.booking_id}`,
        { encoding: "utf-8" }
      );
      verifyRes = JSON.parse(verifyOut.trim());
      if (verifyRes.job && verifyRes.job.status === "reconciled") {
        break;
      }
    }

    // 5. Assertions:
    expect(requestHandled).toBe(true);
    expect(workerResult).toBeDefined();
    expect(workerResult.claimed).toBe(1);
    expect(workerResult.completed).toBe(1);
    expect(workerResult.failed).toBe(0);
    expect(workerResult.details[0].status).toBe("completed");
    expect(workerResult.details[0].reason).toBe("settled_with_queue_a");

    // Database Authoritative State:
    // 5.1 Payment Order is 'paid'
    expect(verifyRes.order.status).toBe("paid");
    expect(verifyRes.order.provider_order_id).toBe(synthData.provider_order_id);

    // 5.2 Exactly 1 Payment Transaction is 'captured'
    expect(verifyRes.transactions.length).toBe(1);
    expect(verifyRes.transactions[0].status).toBe("captured");
    expect(Number(verifyRes.transactions[0].amount)).toBe(501.0);
    expect(verifyRes.transactions[0].provider_payment_id).toBe(synthData.provider_payment_id);

    // 5.3 Booking is 'confirmed'
    expect(verifyRes.booking.status).toBe("confirmed");

    // 5.4 Queue B Job is 'reconciled' with cleared lease
    expect(verifyRes.job.status).toBe("reconciled");
    expect(verifyRes.job.lease_token).toBeNull();
    expect(verifyRes.job.lease_expires_at).toBeNull();
    expect(verifyRes.job.next_poll_at).toBeNull();

    // 5.5 Zero Side Effects
    expect(verifyRes.refund_count).toBe(0);
    expect(verifyRes.payout_count).toBe(0);

    // 5.6 pg_net response record
    expect(verifyRes.net_response.status_code).toBe(200);
    expect(verifyRes.net_response.timed_out).toBe(false);
    expect(verifyRes.net_response.error_msg).toBeNull();
  }, 30000);
});

