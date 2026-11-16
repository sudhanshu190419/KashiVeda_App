import psycopg2

conn = psycopg2.connect('postgresql://postgres:postgres@127.0.0.1:54322/postgres')
cur = conn.cursor()
cur.execute("""
    SELECT t.typname, e.enumlabel 
    FROM pg_type t 
    JOIN pg_enum e ON t.oid = e.enumtypid 
    WHERE t.typname IN ('booking_status', 'payment_order_status', 'payment_transaction_status', 'payment_order_purpose') 
    ORDER BY t.typname, e.enumsortorder;
""")
rows = cur.fetchall()
for r in rows:
    print(r)
conn.close()

