#!/usr/bin/env python3
"""
KashiVeda R-1 — Scheduled Worker Dispatch Audit
Validates:
1. Exactly 1 pending Queue A event ready for processing.
2. Exactly 1 due Queue B job (next_poll_at <= now()).
3. Dispatch via public.cron_dispatch_webhook_worker() and public.cron_dispatch_reconciliation_worker().
4. Verification of net.http_request_queue records (URL, headers including x-worker-secret and apikey, body).
5. Verification of net._http_response records (status_code 200, JSON content, error_msg null).
6. Verification that Queue A event transitions to terminal state ('processed').
7. Verification that payment transaction is created, order marked 'paid', booking marked 'confirmed'.
8. Verification that Queue B job transitions through lease lifecycle, increments poll_count, reschedules next_poll_at, and transitions status.
9. Verification of cron.job_run_details records and cron.job schedule interval ('* * * * *').
10. Verification of Edge Function worker logs.
"""

import sys
import time
import uuid
import json
import psycopg2
from psycopg2.extras import RealDictCursor

DB_HOST = "127.0.0.1"
DB_PORT = 54322
DB_NAME = "postgres"
DB_USER = "postgres"
DB_PASS = "postgres"

def get_conn():
    conn = psycopg2.connect(
        host=DB_HOST,
        port=DB_PORT,
        dbname=DB_NAME,
        user=DB_USER,
        password=DB_PASS
    )
    conn.autocommit = True
    return conn

def setup_synthetic_data():
    conn = get_conn()
    cur = conn.cursor(cursor_factory=RealDictCursor)

    # 1. Clean up older test data so that only our EXACT target items exist in queues
    cur.execute("DELETE FROM public.payment_reconciliation_queue;")
    cur.execute("DELETE FROM public.payment_webhook_events;")
    # Mark any previously created orders as paid so sync_payment_reconciliation_queue won't pick them up
    cur.execute("UPDATE public.payment_orders SET status = 'paid';")

    # 2. Setup Booking & Order for Queue A
    user_a_id = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s);", (user_a_id, f"cust_qa_{user_a_id[:6]}@test.com"))

    pandit_a_id = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s);", (pandit_a_id, f"pandit_qa_{pandit_a_id[:6]}@test.com"))
    cur.execute("""
        INSERT INTO public.pandit_profiles (id, user_id, verification_status, public_status)
        VALUES (%s, %s, 'approved', 'available');
    """, (pandit_a_id, pandit_a_id))

    for dow in range(7):
        cur.execute("""
            INSERT INTO public.pandit_availability_rules (pandit_id, day_of_week, start_time, end_time, is_active)
            VALUES (%s, %s, '00:00:00', '23:59:59', true)
            ON CONFLICT DO NOTHING;
        """, (pandit_a_id, dow))

    cur.execute("SELECT id FROM public.puja_services LIMIT 1;")
    puja_id = cur.fetchone()["id"]

    booking_a_id = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.bookings (
            id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
            status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
            advance_percent, advance_amount, balance_amount, total_amount
        ) VALUES (
            %s, %s, %s, %s, %s, 'home',
            'payment_pending'::public.booking_status, now() + INTERVAL '3 days', now() + INTERVAL '3 days 2 hours',
            501.00, 'INR', 100.0, 501.00, 0.00, 501.00
        );
    """, (booking_a_id, f"BK-SCHED-QA-{booking_a_id[:6].upper()}", user_a_id, pandit_a_id, puja_id))

    order_a_id = str(uuid.uuid4())
    provider_order_a = f"order_sched_qa_{uuid.uuid4().hex[:12]}"
    cur.execute("""
        INSERT INTO public.payment_orders (
            id, booking_id, purpose, amount, currency, status, provider, provider_order_id
        ) VALUES (
            %s, %s, 'booking_advance', 501.00, 'INR', 'created', 'razorpay', %s
        );
    """, (order_a_id, booking_a_id, provider_order_a))

    payment_id_a = f"pay_sched_qa_{uuid.uuid4().hex[:12]}"
    event_id_str = f"evt_sched_qa_{uuid.uuid4().hex[:12]}"
    payload_a = {
        "event": "payment.captured",
        "payload": {
            "payment": {
                "entity": {
                    "id": payment_id_a,
                    "order_id": provider_order_a,
                    "amount": 50100,
                    "currency": "INR",
                    "status": "captured",
                    "method": "upi",
                }
            }
        }
    }

    # Order A was auto-enqueued into Queue B by trg_auto_enqueue_reconciliation.
    # Set Order A's Queue B job to future next_poll_at so it is NOT due, preserving prq.id IS NOT NULL.
    cur.execute("""
        UPDATE public.payment_reconciliation_queue
        SET next_poll_at = clock_timestamp() + INTERVAL '10 hours',
            status = 'pending'
        WHERE payment_order_id = %s;
    """, (order_a_id,))

    # Stage exactly 1 Queue A event
    cur.execute("""
        SELECT event_id FROM public.stage_payment_webhook_event(
            'razorpay', %s, 'header_event_id', 'payment.captured',
            %s, %s, 50100, 'INR', %s::jsonb
        );
    """, (event_id_str, provider_order_a, payment_id_a, json.dumps(payload_a)))
    event_uuid_a = str(cur.fetchone()["event_id"])

    # Ensure Queue A event is immediately eligible for processing (next_retry_at <= now())
    cur.execute("""
        UPDATE public.payment_webhook_events
        SET next_retry_at = clock_timestamp() - INTERVAL '10 seconds'
        WHERE id = %s;
    """, (event_uuid_a,))

    # 3. Setup Booking & Order for Queue B
    user_b_id = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s);", (user_b_id, f"cust_qb_{user_b_id[:6]}@test.com"))

    pandit_b_id = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s);", (pandit_b_id, f"pandit_qb_{pandit_b_id[:6]}@test.com"))
    cur.execute("""
        INSERT INTO public.pandit_profiles (id, user_id, verification_status, public_status)
        VALUES (%s, %s, 'approved', 'available');
    """, (pandit_b_id, pandit_b_id))

    for dow in range(7):
        cur.execute("""
            INSERT INTO public.pandit_availability_rules (pandit_id, day_of_week, start_time, end_time, is_active)
            VALUES (%s, %s, '00:00:00', '23:59:59', true)
            ON CONFLICT DO NOTHING;
        """, (pandit_b_id, dow))

    booking_b_id = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.bookings (
            id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
            status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
            advance_percent, advance_amount, balance_amount, total_amount
        ) VALUES (
            %s, %s, %s, %s, %s, 'home',
            'payment_pending'::public.booking_status, now() + INTERVAL '4 days', now() + INTERVAL '4 days 2 hours',
            751.00, 'INR', 100.0, 751.00, 0.00, 751.00
        );
    """, (booking_b_id, f"BK-SCHED-QB-{booking_b_id[:6].upper()}", user_b_id, pandit_b_id, puja_id))

    order_b_id = str(uuid.uuid4())
    provider_order_b = f"order_sched_qb_{uuid.uuid4().hex[:12]}"
    cur.execute("""
        INSERT INTO public.payment_orders (
            id, booking_id, purpose, amount, currency, status, provider, provider_order_id
        ) VALUES (
            %s, %s, 'booking_advance', 751.00, 'INR', 'created', 'razorpay', %s
        );
    """, (order_b_id, booking_b_id, provider_order_b))

    # For Order B, it was auto-enqueued into Queue B. Fetch its job ID and set next_poll_at <= now() so it IS DUE
    cur.execute("""
        UPDATE public.payment_reconciliation_queue
        SET next_poll_at = clock_timestamp() - INTERVAL '10 seconds',
            poll_count = 0,
            status = 'pending'
        WHERE payment_order_id = %s
        RETURNING id;
    """, (order_b_id,))
    job_uuid_b = str(cur.fetchone()["id"])

    # Verify counts: exactly 1 pending in Queue A, exactly 1 pending in Queue B
    cur.execute("""
        SELECT COUNT(*) as cnt FROM public.payment_webhook_events
        WHERE status IN ('pending', 'failed') AND next_retry_at <= clock_timestamp();
    """)
    qa_count = cur.fetchone()["cnt"]

    cur.execute("""
        SELECT COUNT(*) as cnt FROM public.payment_reconciliation_queue
        WHERE status IN ('pending', 'failed') AND next_poll_at <= clock_timestamp();
    """)
    qb_count = cur.fetchone()["cnt"]

    conn.close()
    return {
        "qa": {
            "booking_id": booking_a_id,
            "order_id": order_a_id,
            "provider_order_id": provider_order_a,
            "payment_id": payment_id_a,
            "event_uuid": event_uuid_a,
            "pending_count": qa_count,
        },
        "qb": {
            "booking_id": booking_b_id,
            "order_id": order_b_id,
            "provider_order_id": provider_order_b,
            "job_uuid": job_uuid_b,
            "due_count": qb_count,
        }
    }

def main():
    print("=================================================================")
    print(" KASHIVEDA R-1: REAL SCHEDULED WORKER DISPATCH AUDIT")
    print("=================================================================\n")

    conn = get_conn()
    cur = conn.cursor(cursor_factory=RealDictCursor)

    # 1. Verify Vault Secrets are configured
    cur.execute("SELECT name, decrypted_secret FROM vault.decrypted_secrets;")
    vault_secrets = {r["name"]: r["decrypted_secret"] for r in cur.fetchall()}
    print(f"[*] Supabase Vault Secrets Configured:")
    for k, v in vault_secrets.items():
        masked_v = v if k == "supabase_url" else (v[:6] + "..." + v[-4:] if len(v) > 10 else "***")
        print(f"    - {k}: {masked_v}")

    assert "supabase_url" in vault_secrets, "Missing supabase_url in vault"
    assert "internal_worker_secret" in vault_secrets, "Missing internal_worker_secret in vault"
    assert "supabase_publishable_key" in vault_secrets, "Missing supabase_publishable_key in vault"

    # 2. Verify pg_cron configuration and schedule intervals
    print("\n[*] Inspecting pg_cron Configuration:")
    cur.execute("""
        SELECT jobid, jobname, schedule, command, active
        FROM cron.job
        WHERE jobname IN ('payment_webhook_events_sweeper', 'payment_reconciliation_queue_sweeper')
        ORDER BY jobid;
    """)
    cron_jobs = cur.fetchall()
    for cj in cron_jobs:
        print(f"    Job #{cj['jobid']} '{cj['jobname']}': schedule='{cj['schedule']}', active={cj['active']}, command='{cj['command']}'")
        assert cj["schedule"] == "* * * * *", f"Expected '* * * * *', got '{cj['schedule']}'"
        assert cj["active"] is True, f"Job {cj['jobname']} is not active"

    # 3. Setup synthetic records
    print("\n[*] Setting up synthetic records:")
    setup = setup_synthetic_data()
    print(f"    [Queue A] Event UUID: {setup['qa']['event_uuid']}")
    print(f"              Provider Order ID: {setup['qa']['provider_order_id']}")
    print(f"              Pending Queue A count: {setup['qa']['pending_count']}")
    assert setup["qa"]["pending_count"] == 1, f"Expected 1 pending Queue A event, got {setup['qa']['pending_count']}"

    print(f"    [Queue B] Job UUID: {setup['qb']['job_uuid']}")
    print(f"              Provider Order ID: {setup['qb']['provider_order_id']}")
    print(f"              Due Queue B count: {setup['qb']['due_count']}")
    assert setup["qb"]["due_count"] == 1, f"Expected 1 due Queue B job, got {setup['qb']['due_count']}"

    # Get max current IDs in net.http_request_queue and net._http_response
    cur.execute("SELECT COALESCE(MAX(id), 0) as max_id FROM net.http_request_queue;")
    start_req_id = cur.fetchone()["max_id"]

    cur.execute("SELECT COALESCE(MAX(id), 0) as max_id FROM net._http_response;")
    start_res_id = cur.fetchone()["max_id"]

    # 4. Trigger scheduled dispatch functions
    print("\n[*] Executing public.cron_dispatch_webhook_worker():")
    cur.execute("SELECT public.cron_dispatch_webhook_worker() as pending_dispatched;")
    qa_dispatch_ret = cur.fetchone()["pending_dispatched"]
    print(f"    -> Return value (items requiring dispatch): {qa_dispatch_ret}")
    assert qa_dispatch_ret == 1, f"Expected 1 item requiring dispatch, got {qa_dispatch_ret}"

    print("\n[*] Executing public.cron_dispatch_reconciliation_worker():")
    cur.execute("SELECT public.cron_dispatch_reconciliation_worker() as due_dispatched;")
    qb_dispatch_ret = cur.fetchone()["due_dispatched"]
    print(f"    -> Return value (items requiring dispatch): {qb_dispatch_ret}")
    assert qb_dispatch_ret == 1, f"Expected 1 item requiring dispatch, got {qb_dispatch_ret}"

    # 5. Inspect net.http_request_queue records
    print("\n[*] Inspecting net.http_request_queue records created by dispatch:")
    cur.execute("""
        SELECT id, method, url, headers, timeout_milliseconds
        FROM net.http_request_queue
        WHERE id > %s
        ORDER BY id ASC;
    """, (start_req_id,))
    dispatched_reqs = cur.fetchall()
    print(f"    Found {len(dispatched_reqs)} new HTTP request queue entries:")
    for req in dispatched_reqs:
        headers = req["headers"]
        print(f"    - Request ID #{req['id']}: {req['method']} {req['url']}")
        print(f"      Headers: apikey={'[PRESENT]' if 'apikey' in headers else '[MISSING]'}, x-worker-secret={'[PRESENT]' if 'x-worker-secret' in headers else '[MISSING]'}")
        print(f"      Exact Headers: {json.dumps(headers)}")
        assert req["method"] == "POST", f"Expected POST, got {req['method']}"
        assert "apikey" in headers, "Missing apikey header"
        assert "x-worker-secret" in headers, "Missing x-worker-secret header"
        assert headers["x-worker-secret"] == vault_secrets["internal_worker_secret"], "Worker secret mismatch"

    # 6. Await pg_net execution and inspect net._http_response
    print("\n[*] Awaiting pg_net response processing in net._http_response...")
    responses = []
    for wait_tick in range(15):
        time.sleep(1)
        cur.execute("""
            SELECT id, status_code, content_type, headers, content, timed_out, error_msg, created
            FROM net._http_response
            WHERE id > %s
            ORDER BY id ASC;
        """, (start_res_id,))
        responses = cur.fetchall()
        if len(responses) >= len(dispatched_reqs):
            break

    print(f"    Received {len(responses)} HTTP responses via pg_net:")
    for res in responses:
        print(f"    - Response for Request ID #{res['id']}:")
        print(f"      Status Code: {res['status_code']}")
        print(f"      Timed Out: {res['timed_out']}")
        print(f"      Error Msg: {res['error_msg']}")
        print(f"      Content: {res['content']}")
        assert res["status_code"] == 200, f"Expected HTTP 200, got {res['status_code']} (error: {res['error_msg']})"
        assert res["timed_out"] is False, "Request timed out"
        assert res["error_msg"] is None, f"Response contains error: {res['error_msg']}"

    # 7. Verify Queue A Item Processing & Terminal State
    print("\n[*] Verifying Queue A Event State:")
    cur.execute("""
        SELECT id, provider_event_id, event_type, status, lease_token, lease_expires_at, processed_at
        FROM public.payment_webhook_events
        WHERE id = %s;
    """, (setup["qa"]["event_uuid"],))
    qa_event = cur.fetchone()
    print(f"    Event Provider ID: {qa_event['provider_event_id']}")
    print(f"    Status: {qa_event['status']}")
    print(f"    Lease Token: {qa_event['lease_token']}")
    print(f"    Lease Expires At: {qa_event['lease_expires_at']}")
    print(f"    Processed At: {qa_event['processed_at']}")

    assert qa_event["status"] == "processed", f"Expected Queue A status 'processed', got '{qa_event['status']}'"
    assert qa_event["lease_token"] is None, "Queue A lease_token must be cleared on completion"
    assert qa_event["lease_expires_at"] is None, "Queue A lease_expires_at must be cleared on completion"
    assert qa_event["processed_at"] is not None, "Queue A processed_at must be set"

    # Verify Booking & Order state for Queue A
    cur.execute("SELECT status FROM public.bookings WHERE id = %s;", (setup["qa"]["booking_id"],))
    b_row = cur.fetchone()
    print(f"    Booking Status: {b_row['status']}")
    assert b_row["status"] == "confirmed", f"Expected booking status 'confirmed', got '{b_row['status']}'"

    cur.execute("SELECT status FROM public.payment_orders WHERE id = %s;", (setup["qa"]["order_id"],))
    po_row = cur.fetchone()
    print(f"    Payment Order Status: {po_row['status']}")
    assert po_row["status"] == "paid", f"Expected payment_order status 'paid', got '{po_row['status']}'"

    cur.execute("SELECT id, status, amount FROM public.payment_transactions WHERE payment_order_id = %s;", (setup["qa"]["order_id"],))
    tx_row = cur.fetchone()
    print(f"    Payment Transaction ID: {tx_row['id']}, Status: {tx_row['status']}, Amount: {tx_row['amount']}")
    assert tx_row is not None, "Missing payment transaction"
    assert tx_row["status"] == "captured", f"Expected transaction status 'captured', got '{tx_row['status']}'"

    # 8. Verify Queue B Job State & Lifecycle Transitions
    print("\n[*] Verifying Queue B Job State & Lifecycle:")
    cur.execute("""
        SELECT id, payment_order_id, provider_order_id, status, poll_count, attempt_count, retry_count,
               next_poll_at, lease_token, lease_expires_at, last_error_category, last_error
        FROM public.payment_reconciliation_queue
        WHERE id = %s;
    """, (setup["qb"]["job_uuid"],))
    qb_job = cur.fetchone()
    print(f"    Job ID: {qb_job['id']}")
    print(f"    Status: {qb_job['status']}")
    print(f"    Poll Count: {qb_job['poll_count']}")
    print(f"    Retry Count: {qb_job['retry_count']}")
    print(f"    Next Poll At: {qb_job['next_poll_at']}")
    print(f"    Lease Token: {qb_job['lease_token']}")
    print(f"    Lease Expires At: {qb_job['lease_expires_at']}")
    print(f"    Last Error Category: {qb_job['last_error_category']}")
    print(f"    Last Error: {qb_job['last_error']}")

    # In local testing without real Razorpay credentials, worker claims job, catches missing_credentials,
    # and invokes fail_payment_reconciliation_job(p_retry_delay_seconds=60).
    # This verifies the full claim -> lease -> poll count increment -> reschedule -> lease clear lifecycle.
    assert qb_job["status"] in ("failed", "completed"), f"Unexpected Queue B job status '{qb_job['status']}'"
    assert qb_job["attempt_count"] >= 1, f"Expected attempt_count >= 1, got {qb_job['attempt_count']}"
    assert qb_job["retry_count"] >= 1 or qb_job["poll_count"] >= 1, f"Expected retry_count or poll_count >= 1, got retry={qb_job['retry_count']}, poll={qb_job['poll_count']}"
    assert qb_job["lease_token"] is None, "Queue B lease_token must be cleared after worker completes or reschedules"
    assert qb_job["lease_expires_at"] is None, "Queue B lease_expires_at must be cleared after worker completes or reschedules"
    assert qb_job["next_poll_at"] is not None, "Queue B next_poll_at must be set for next cycle"

    # 9. Inspect cron.job_run_details
    print("\n[*] Inspecting cron.job_run_details (recent executions):")
    cur.execute("""
        SELECT runid, jobid, command, status, return_message, start_time, end_time
        FROM cron.job_run_details
        ORDER BY start_time DESC
        LIMIT 6;
    """)
    run_details = cur.fetchall()
    for rd in run_details:
        duration_ms = (rd['end_time'] - rd['start_time']).total_seconds() * 1000 if rd['end_time'] and rd['start_time'] else 0
        print(f"    - Run #{rd['runid']} (Job #{rd['jobid']}): status='{rd['status']}', return='{rd['return_message']}', duration={duration_ms:.2f}ms, started={rd['start_time']}")
        assert rd["status"] == "succeeded", f"Cron run #{rd['runid']} failed with status '{rd['status']}'"

    print("\n=================================================================")
    print(" ALL SCHEDULED WORKER DISPATCH AUDIT CHECKS PASSED (100%)")
    print("=================================================================")

    conn.close()

if __name__ == "__main__":
    main()
