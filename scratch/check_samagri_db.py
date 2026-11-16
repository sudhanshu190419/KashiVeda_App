import psycopg2

conn = psycopg2.connect('postgresql://postgres:postgres@127.0.0.1:54322/postgres')
cur = conn.cursor()
cur.execute("""
    SELECT count(*) FROM payment_orders WHERE purpose = 'samagri';
""")
print('Payment orders with purpose samagri:', cur.fetchone()[0])

cur.execute("""
    SELECT distinct purpose FROM payment_orders;
""")
print('Existing purposes in payment_orders:', [r[0] for r in cur.fetchall()])
conn.close()

