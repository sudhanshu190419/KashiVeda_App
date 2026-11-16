import psycopg2

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
cur = conn.cursor()

cur.execute("""
SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_schema = 'cron' AND table_name = 'job_run_details'
ORDER BY ordinal_position;
""")
print("cron.job_run_details columns:", cur.fetchall())

conn.close()

