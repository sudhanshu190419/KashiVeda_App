import psycopg2

conn = psycopg2.connect('postgresql://postgres:postgres@127.0.0.1:54322/postgres')
cur = conn.cursor()

tables = [
    'payment_orders',
    'payment_transactions',
    'payment_webhook_events',
    'payment_reconciliation_queue',
    'refunds',
    'pandit_payouts'
]

for t in tables:
    cur.execute("""
        SELECT relrowsecurity 
        FROM pg_class 
        WHERE relname = %s;
    """, (t,))
    r = cur.fetchone()
    rls_enabled = r[0] if r else None
    
    cur.execute("""
        SELECT polname, polcmd, polroles::regrole[], polqual, polwithcheck
        FROM pg_policy
        WHERE polrelid = %s::regclass;
    """, (t,))
    policies = cur.fetchall()
    print(f'=== {t} (RLS: {rls_enabled}) ===')
    for p in policies:
        print(f'  Policy: {p[0]} [{p[1]}] roles={p[2]}')
        print(f'    USING: {p[3]}')
        print(f'    CHECK: {p[4]}')

conn.close()

