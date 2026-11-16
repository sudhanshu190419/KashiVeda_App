import psycopg2
conn = psycopg2.connect('postgresql://postgres:postgres@127.0.0.1:54322/postgres')
cur = conn.cursor()
cur.execute("""
    SELECT proname, pg_get_function_arguments(oid), pg_get_function_result(oid)
    FROM pg_proc
    WHERE proname = 'confirm_booking_payment';
""")
for r in cur.fetchall():
    print(r)
conn.close()

