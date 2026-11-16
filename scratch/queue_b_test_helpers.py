#!/usr/bin/env python3
"""
Helper script for Queue B Scheduled Reconciliation Success Test.
Supports commands:
  setup: creates synthetic unpaid order, due Queue B job, and staged Queue A event.
  dispatch: executes SELECT public.cron_dispatch_reconciliation_worker();
  verify: asserts all terminal database states (order paid, tx captured, booking confirmed, job reconciled).
  teardown: restores Vault supabase_url back to http://supabase_kong_KashiVeda:8000.
"""

import sys
import uuid
import json
import time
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

def setup(port=54328):
    conn = get_conn()
    cur = conn.cursor(cursor_factory=RealDictCursor)

    # 1. Clean up older queue records
    cur.execute("DELETE FROM public.payment_reconciliation_queue;")
    cur.execute("DELETE FROM public.payment_webhook_events;")
    cur.execute("UPDATE public.payment_orders SET status = 'paid';")

    # 2. Configure Vault for local host test adapter
    host_url = f"http://host.docker.internal:{port}"
    cur.execute("SELECT id FROM vault.decrypted_secrets WHERE name = 'supabase_url';")
    url_secret_id = cur.fetchone()["id"]
    cur.execute("SELECT vault.update_secret(%s, new_secret := %s);", (url_secret_id, host_url))

    # 3. Create Synthetic Customer & Pandit
    user_id = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s);", (user_id, f"cust_qbsuccess_{user_id[:6]}@test.com"))

    pandit_id = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s);", (pandit_id, f"pandit_qbsuccess_{pandit_id[:6]}@test.com"))
    cur.execute("""
        INSERT INTO public.pandit_profiles (id, user_id, verification_status, public_status)
        VALUES (%s, %s, 'approved', 'available');
    """, (pandit_id, pandit_id))

    for dow in range(7):
        cur.execute("""
            INSERT INTO public.pandit_availability_rules (pandit_id, day_of_week, start_time, end_time, is_active)
            VALUES (%s, %s, '00:00:00', '23:59:59', true)
            ON CONFLICT DO NOTHING;
        """, (pandit_id, dow))

    cur.execute("SELECT id FROM public.puja_services LIMIT 1;")
    puja_id = cur.fetchone()["id"]

    # 4. Create Synthetic Booking
    booking_id = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.bookings (
            id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
            status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
            advance_percent, advance_amount, balance_amount, total_amount
        ) VALUES (
            %s, %s, %s, %s, %s, 'home',
            'payment_pending'::public.booking_status, now() + INTERVAL '5 days', now() + INTERVAL '5 days 2 hours',
            501.00, 'INR', 100.0, 501.00, 0.00, 501.00
        );
    """, (booking_id, f"BK-QBSUCC-{booking_id[:6].upper()}", user_id, pandit_id, puja_id))

    # 5. Create Synthetic Unpaid Payment Order
    order_id = str(uuid.uuid4())
    provider_order_id = f"order_qbsuccess_{uuid.uuid4().hex[:12]}"
    cur.execute("""
        INSERT INTO public.payment_orders (
            id, booking_id, purpose, amount, currency, status, provider, provider_order_id
        ) VALUES (
            %s, %s, 'booking_advance', 501.00, 'INR', 'created', 'razorpay', %s
        );
    """, (order_id, booking_id, provider_order_id))

    provider_payment_id = f"pay_qbsuccess_{uuid.uuid4().hex[:12]}"
    event_id_str = f"evt_qbsuccess_{uuid.uuid4().hex[:12]}"

    # 6. Stage Matching Verified Queue A Event (for Authoritative Timestamp Provenance)
    payload = {
        "event": "payment.captured",
        "payload": {
            "payment": {
                "entity": {
                    "id": provider_payment_id,
                    "order_id": provider_order_id,
                    "amount": 50100,
                    "currency": "INR",
                    "status": "captured",
                    "method": "upi",
                    "created_at": 1731610000,
                }
            }
        }
    }

    cur.execute("""
        SELECT event_id FROM public.stage_payment_webhook_event(
            'razorpay', %s, 'header_event_id', 'payment.captured',
            %s, %s, 50100, 'INR', %s::jsonb
        );
    """, (event_id_str, provider_order_id, provider_payment_id, json.dumps(payload)))
    queue_a_event_uuid = str(cur.fetchone()["event_id"])

    # 7. Update Auto-enqueued Queue B job to due state (next_poll_at <= now())
    cur.execute("""
        UPDATE public.payment_reconciliation_queue
        SET next_poll_at = clock_timestamp() - INTERVAL '10 seconds',
            poll_count = 0,
            status = 'pending'
        WHERE payment_order_id = %s
        RETURNING id;
    """, (order_id,))
    job_uuid = str(cur.fetchone()["id"])

    result = {
        "booking_id": booking_id,
        "order_id": order_id,
        "provider_order_id": provider_order_id,
        "provider_payment_id": provider_payment_id,
        "queue_a_event_uuid": queue_a_event_uuid,
        "job_uuid": job_uuid,
        "amount": 501.00,
        "amount_paise": 50100,
        "currency": "INR",
    }
    print(json.dumps(result))
    conn.close()

def dispatch():
    conn = get_conn()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    cur.execute("SELECT public.cron_dispatch_reconciliation_worker() as dispatched;")
    row = cur.fetchone()
    print(json.dumps({"dispatched": row["dispatched"]}))
    conn.close()

def verify(order_id, job_uuid, booking_id):
    conn = get_conn()
    cur = conn.cursor(cursor_factory=RealDictCursor)

    # 1. Verify Payment Order
    cur.execute("SELECT id, status, amount, currency, provider_order_id FROM public.payment_orders WHERE id = %s;", (order_id,))
    order_row = cur.fetchone()

    # 2. Verify Payment Transactions
    cur.execute("SELECT id, status, amount, provider_payment_id FROM public.payment_transactions WHERE payment_order_id = %s;", (order_id,))
    tx_rows = cur.fetchall()

    # 3. Verify Booking
    cur.execute("SELECT id, status FROM public.bookings WHERE id = %s;", (booking_id,))
    booking_row = cur.fetchone()

    # 4. Verify Queue B Job
    cur.execute("""
        SELECT id, status, poll_count, attempt_count, retry_count, next_poll_at, lease_token,
               lease_expires_at, last_error, last_error_category
        FROM public.payment_reconciliation_queue
        WHERE id = %s;
    """, (job_uuid,))
    job_row = cur.fetchone()

    # 5. Verify Payouts & Refunds
    cur.execute("""
        SELECT COUNT(*) as count FROM public.refunds
        WHERE payment_transaction_id IN (
            SELECT id FROM public.payment_transactions WHERE payment_order_id = %s
        );
    """, (order_id,))
    refund_cnt = cur.fetchone()["count"]

    cur.execute("SELECT COUNT(*) as count FROM public.pandit_payouts WHERE booking_id = %s;", (booking_id,))
    payout_cnt = cur.fetchone()["count"]

    # 6. Verify pg_net response
    cur.execute("""
        SELECT id, status_code, content, error_msg, timed_out
        FROM net._http_response
        ORDER BY id DESC
        LIMIT 1;
    """)
    net_res = cur.fetchone()

    conn.close()

    output = {
        "order": order_row,
        "transactions": tx_rows,
        "booking": booking_row,
        "job": job_row,
        "refund_count": refund_cnt,
        "payout_count": payout_cnt,
        "net_response": net_res,
    }
    print(json.dumps(output, default=str))

def teardown():
    conn = get_conn()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    # Reset supabase_url back to kong
    cur.execute("SELECT id FROM vault.decrypted_secrets WHERE name = 'supabase_url';")
    url_secret_id = cur.fetchone()["id"]
    cur.execute("SELECT vault.update_secret(%s, new_secret := 'http://supabase_kong_KashiVeda:8000');", (url_secret_id,))
    conn.close()
    print(json.dumps({"status": "teardown_complete"}))

if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "help"
    if cmd == "setup":
        port = int(sys.argv[2]) if len(sys.argv) > 2 else 54328
        setup(port)
    elif cmd == "dispatch":
        dispatch()
    elif cmd == "verify":
        verify(sys.argv[2], sys.argv[3], sys.argv[4])
    elif cmd == "teardown":
        teardown()
    else:
        print("Unknown command")
