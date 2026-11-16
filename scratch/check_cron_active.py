import psycopg2

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
cur = conn.cursor()

cur.execute("SHOW shared_preload_libraries;")
print("shared_preload_libraries:", cur.fetchall())

cur.execute("SELECT * FROM cron.job_run_details ORDER BY start_time DESC LIMIT 10;")
print("Existing cron runs:", cur.fetchall())

conn.close()

