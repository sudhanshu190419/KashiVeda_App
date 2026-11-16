import psycopg2
import time

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
conn.autocommit = True
cur = conn.cursor()

# Test direct http_post via pg_net
cur.execute("""
SELECT net.http_post(
    url := 'http://supabase_kong_KashiVeda:8000/functions/v1/process-webhook-events',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{"batch_size": 1}'::jsonb
);
""")
req_id = cur.fetchone()[0]
print("Submitted request ID:", req_id)

# Wait up to 5 seconds for pg_net to process and write to _http_response
for i in range(10):
    time.sleep(0.5)
    cur.execute("SELECT id, status_code, content, error_msg FROM net._http_response WHERE id = %s;", (req_id,))
    res = cur.fetchone()
    if res:
        print("Response received:", res)
        break
else:
    print("Timed out waiting for response")

conn.close()

