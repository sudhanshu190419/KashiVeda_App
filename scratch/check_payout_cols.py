import psycopg2

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
cur = conn.cursor()
cur.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pandit_payouts';")
print("pandit_payouts columns:", [r[0] for r in cur.fetchall()])
conn.close()

