import json, subprocess

queries = [
    ("Paid orders without captured transactions", """
        SELECT po.id, po.status, po.provider_order_id 
        FROM payment_orders po 
        LEFT JOIN payment_transactions pt ON pt.payment_order_id = po.id AND pt.status IN ('captured', 'refunded', 'partially_refunded')
        WHERE po.status = 'paid' AND pt.id IS NULL;
    """),
    ("Captured transactions linked to unpaid orders", """
        SELECT pt.id, pt.payment_order_id, pt.status, po.status AS order_status
        FROM payment_transactions pt
        JOIN payment_orders po ON po.id = pt.payment_order_id
        WHERE pt.status = 'captured' AND po.status != 'paid';
    """),
    ("Multiple captured transactions for same payment order", """
        SELECT payment_order_id, COUNT(*) 
        FROM payment_transactions 
        WHERE status = 'captured' 
        GROUP BY payment_order_id 
        HAVING COUNT(*) > 1;
    """),
    ("Duplicate provider_payment_id in payment_transactions", """
        SELECT provider_payment_id, COUNT(*) 
        FROM payment_transactions 
        WHERE provider_payment_id IS NOT NULL 
        GROUP BY provider_payment_id 
        HAVING COUNT(*) > 1;
    """),
    ("Confirmed bookings without paid advance payment orders", """
        SELECT b.id, b.status, b.booking_number
        FROM bookings b
        LEFT JOIN payment_orders po ON po.booking_id = b.id AND po.purpose = 'booking_advance' AND po.status = 'paid'
        WHERE b.status IN ('confirmed', 'upcoming', 'in_progress', 'completed') AND po.id IS NULL;
    """),
    ("Refund totals exceeding captured amounts", """
        SELECT pt.id, pt.amount AS captured_amount, COALESCE(SUM(r.amount), 0) AS total_refunded
        FROM payment_transactions pt
        JOIN refunds r ON r.payment_transaction_id = pt.id
        WHERE r.status = 'processed'
        GROUP BY pt.id, pt.amount
        HAVING COALESCE(SUM(r.amount), 0) > pt.amount;
    """),
    ("Duplicate provider_event_id in payment_webhook_events", """
        SELECT provider, provider_event_id, COUNT(*)
        FROM payment_webhook_events
        GROUP BY provider, provider_event_id
        HAVING COUNT(*) > 1;
    """),
    ("Queue B reconciled jobs with unpaid orders", """
        SELECT q.id, q.payment_order_id, q.status, po.status AS order_status
        FROM payment_reconciliation_queue q
        JOIN payment_orders po ON po.id = q.payment_order_id
        WHERE q.status = 'reconciled' AND po.status != 'paid';
    """)
]

print("=== REMOTE DEPLOYED DATABASE (wfovneedmwetxnzhhobh) FINANCIAL AUDIT ===")
for title, q in queries:
    cmd = ["supabase", "db", "query", "--linked", q.strip().replace("\n", " ")]
    res = subprocess.run(cmd, capture_output=True, text=True)
    out = res.stdout
    # parse json
    idx = out.find('{')
    if idx != -1:
        try:
            data = json.loads(out[idx:])
            rows = data.get("rows", [])
            print(f"{title}: {len(rows)} violations")
            if rows:
                print("  Rows:", rows[:3])
        except Exception as e:
            print(f"{title}: Parse error {e}")
    else:
        print(f"{title}: No json output ({res.stderr[:100]})")

