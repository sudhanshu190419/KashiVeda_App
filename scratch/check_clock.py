import psycopg2
import datetime

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
cur = conn.cursor()

cur.execute("SELECT clock_timestamp();")
print("Postgres clock_timestamp:", cur.fetchone()[0])

cur.execute("SELECT runid, jobid, command, status, start_time, end_time FROM cron.job_run_details ORDER BY runid DESC LIMIT 5;")
for r in cur.fetchall():
    print("Recent cron run:", r)

conn.close()

