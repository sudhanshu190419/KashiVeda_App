#!/usr/bin/env python3
"""
KashiVeda R-1 — Dual Payment Confirmation Path Concurrency Race Test
Verifies concurrency safety between razorpay-webhook and process-webhook-events across separate PostgreSQL sessions.
"""

import sys
import uuid
import json
import threading
import psycopg2
from psycopg2.extras import RealDictCursor

DB_HOST = "127.0.0.1"
DB_PORT = 54322
DB_NAME = "postgres"
DB_USER = "postgres"
DB_PASS = "postgres"

def get_conn():
    return psycopg2.connect(
        host=DB_HOST,
        port=DB_PORT,
        dbname=DB_NAME,
        user=DB_USER,
        password=DB_PASS
    )

def setup_synthetic_booking():
    conn = get_conn()
    conn.autocommit = True
    cur = conn.cursor(cursor_factory=RealDictCursor)

    user_id = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s);", (user_id, f"race_{user_id[:6]}@test.com"))

    pandit_id = str(uuid.uuid4())
    cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s);", (pandit_id, f"pandit_race_{pandit_id[:6]}@test.com"))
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
    puja_row = cur.fetchone()
    if puja_row:
        puja_id = puja_row["id"]
    else:
        puja_id = str(uuid.uuid4())
        cur.execute("INSERT INTO public.puja_services (id, name, is_active) VALUES (%s, 'Synthetic Race Puja', true);", (puja_id,))

    booking_id = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.bookings (
            id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
            status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
            advance_percent, advance_amount, balance_amount, total_amount
        ) VALUES (
            %s, %s, %s, %s, %s, 'home',
            'payment_pending'::public.booking_status, now() + INTERVAL '2 days', now() + INTERVAL '2 days 2 hours',
            501.00, 'INR', 100.0, 501.00, 0.00, 501.00
        ) RETURNING id;
    """, (booking_id, f"BK-RACE-{booking_id[:6].upper()}", user_id, pandit_id, puja_id))

    order_id = str(uuid.uuid4())
    provider_order_id = f"order_race_{uuid.uuid4().hex[:12]}"
    cur.execute("""
        INSERT INTO public.payment_orders (
            id, booking_id, purpose, amount, currency, status, provider, provider_order_id
        ) VALUES (
            %s, %s, 'booking_advance', 501.00, 'INR', 'created', 'razorpay', %s
        ) RETURNING id;
    """, (order_id, booking_id, provider_order_id))

    conn.close()
    return {
        "user_id": user_id,
        "pandit_id": pandit_id,
        "booking_id": booking_id,
        "order_id": order_id,
        "provider_order_id": provider_order_id,
    }

def run_concurrency_trial(trial_num):
    print(f"\n--- TRIAL {trial_num}: Starting Concurrent Execution ---")
    ent = setup_synthetic_booking()
    order_id = ent["order_id"]
    provider_order_id = ent["provider_order_id"]
    provider_payment_id = f"pay_race_{uuid.uuid4().hex[:12]}"
    event_id_str = f"evt_race_{uuid.uuid4().hex[:12]}"

    # 1. Stage the event in Queue A
    conn_setup = get_conn()
    conn_setup.autocommit = True
    cur_setup = conn_setup.cursor(cursor_factory=RealDictCursor)
    cur_setup.execute("""
        SELECT event_id FROM public.stage_payment_webhook_event(
            'razorpay', %s, 'header_event_id', 'payment.captured',
            %s, %s, 50100, 'INR', '{"event":"payment.captured"}'::jsonb
        );
    """, (event_id_str, provider_order_id, provider_payment_id))
    staged_event_uuid = str(cur_setup.fetchone()["event_id"])
    conn_setup.close()

    barrier = threading.Barrier(2)
    results = {}

    # Thread 1: razorpay-webhook inline settlement
    def session1_worker():
        conn = get_conn()
        conn.autocommit = True
        cur = conn.cursor(cursor_factory=RealDictCursor)
        barrier.wait()
        try:
            # Inline path: confirm payment directly
            cur.execute("""
                SELECT public.confirm_booking_payment(
                    p_payment_order_id := %s,
                    p_provider_payment_id := %s,
                    p_verified_amount := 501.00,
                    p_provider_signature := 'sig_webhook_inline',
                    p_raw_response := '{"source": "inline_webhook"}'::jsonb
                );
            """, (order_id, provider_payment_id))
            res = cur.fetchone()["confirm_booking_payment"]
            results["session1"] = {"status": res.get("status"), "data": res}

            # Inline update to payment_webhook_events if confirmed
            cur.execute("""
                UPDATE public.payment_webhook_events
                SET status = 'processed', processed_at = clock_timestamp(), next_retry_at = NULL,
                    lease_token = NULL, lease_expires_at = NULL
                WHERE id = %s AND status IN ('pending', 'processing');
            """, (staged_event_uuid,))
        except Exception as e:
            results["session1"] = {"error": str(e)}
        finally:
            conn.close()

    # Thread 2: process-webhook-events Queue A worker
    def session2_worker():
        conn = get_conn()
        conn.autocommit = True
        cur = conn.cursor(cursor_factory=RealDictCursor)
        barrier.wait()
        try:
            # Queue A worker path: claim events
            cur.execute("""
                SELECT * FROM public.claim_payment_webhook_events(p_batch_size := 10, p_lease_duration_seconds := 60);
            """)
            claimed = cur.fetchall()
            matching = [c for c in claimed if str(c["event_id"]) == staged_event_uuid]

            if matching:
                claim = matching[0]
                lease_tok = claim["lease_token"]
                # Worker confirms payment
                cur.execute("""
                    SELECT public.confirm_booking_payment(
                        p_payment_order_id := %s,
                        p_provider_payment_id := %s,
                        p_verified_amount := 501.00,
                        p_provider_signature := 'sig_queue_a_worker',
                        p_raw_response := '{"source": "queue_a_worker"}'::jsonb
                    );
                """, (order_id, provider_payment_id))
                res = cur.fetchone()["confirm_booking_payment"]
                results["session2"] = {"status": res.get("status"), "claimed": True, "data": res}

                # Complete event
                cur.execute("""
                    SELECT public.complete_payment_webhook_event(%s, %s, 'processed');
                """, (staged_event_uuid, lease_tok))
            else:
                results["session2"] = {"claimed": False, "note": "Already claimed or processed by session1"}
        except Exception as e:
            results["session2"] = {"error": str(e)}
        finally:
            conn.close()

    t1 = threading.Thread(target=session1_worker)
    t2 = threading.Thread(target=session2_worker)

    t1.start()
    t2.start()
    t1.join()
    t2.join()

    print(f"  Session 1 (Inline Webhook): {results.get('session1')}")
    print(f"  Session 2 (Queue A Worker): {results.get('session2')}")

    # Verification on authoritative database state
    conn_val = get_conn()
    cur_val = conn_val.cursor(cursor_factory=RealDictCursor)

    # 1. Exactly 1 payment transaction
    cur_val.execute("SELECT id, status, amount FROM public.payment_transactions WHERE payment_order_id = %s;", (order_id,))
    txs = cur_val.fetchall()
    assert len(txs) == 1, f"CRITICAL FAILURE: Expected exactly 1 transaction, found {len(txs)}"
    assert txs[0]["status"] == "captured"
    assert float(txs[0]["amount"]) == 501.00

    # 2. Booking status confirmed
    cur_val.execute("SELECT status FROM public.bookings WHERE id = %s;", (ent["booking_id"],))
    b_row = cur_val.fetchone()
    assert b_row["status"] == "confirmed", f"Expected booking confirmed, got {b_row['status']}"

    # 3. Payment order status paid
    cur_val.execute("SELECT status FROM public.payment_orders WHERE id = %s;", (order_id,))
    o_row = cur_val.fetchone()
    assert o_row["status"] == "paid", f"Expected order paid, got {o_row['status']}"

    # 4. Queue A event in processed status
    cur_val.execute("SELECT status, lease_token FROM public.payment_webhook_events WHERE id = %s;", (staged_event_uuid,))
    evt_row = cur_val.fetchone()
    assert evt_row["status"] == "processed", f"Expected event processed, got {evt_row['status']}"
    assert evt_row["lease_token"] is None, "Expected lease_token cleared"

    # 5. Zero duplicate refunds
    cur_val.execute("SELECT COUNT(*) FROM public.refunds WHERE payment_transaction_id = %s;", (txs[0]["id"],))
    refund_count = cur_val.fetchone()["count"]
    assert refund_count == 0, f"Expected 0 refunds, found {refund_count}"

    # 6. Zero duplicate payouts
    cur_val.execute("SELECT COUNT(*) FROM public.pandit_payouts WHERE booking_id = %s;", (ent["booking_id"],))
    payout_count = cur_val.fetchone()["count"]
    assert payout_count <= 1, f"Expected at most 1 payout, found {payout_count}"

    conn_val.close()
    print(f"  -> TRIAL {trial_num} VERIFIED: Exactly 1 transaction created, booking confirmed, event processed, 0 duplicate refunds/payouts.")

def main():
    print("===============================================================================")
    print(" KashiVeda R-1 — Concurrency Audit: Dual Payment Confirmation Race")
    print(" Target: Local PostgreSQL 17 on 127.0.0.1:54322 (2 Parallel Sessions)")
    print("===============================================================================")

    for i in range(1, 4):
        run_concurrency_trial(i)

    print("\n===============================================================================")
    print(" DUAL PAYMENT CONFIRMATION RACE AUDIT: 100% PASS (Zero Duplicate State)")
    print("===============================================================================")

if __name__ == "__main__":
    main()
