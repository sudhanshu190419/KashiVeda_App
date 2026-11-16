import psycopg2

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
cur = conn.cursor()

cur.execute("""
SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_schema = 'net' AND table_name = 'http_request_queue'
ORDER BY ordinal_position;
""")
print("net.http_request_queue columns:", cur.fetchall())

cur.execute("""
SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_schema = 'net' AND table_name = '_http_response'
ORDER BY ordinal_position;
""")
print("net._http_response columns:", cur.fetchall())

conn.close()

