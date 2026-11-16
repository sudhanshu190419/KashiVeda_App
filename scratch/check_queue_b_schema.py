import psycopg2

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
cur = conn.cursor()

cur.execute("""
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns 
WHERE table_schema = 'public' AND table_name = 'payment_reconciliation_queue'
ORDER BY ordinal_position;
""")
for r in cur.fetchall():
    print(r)

conn.close()

