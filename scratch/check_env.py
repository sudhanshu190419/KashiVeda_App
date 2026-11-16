import psycopg2

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
cur = conn.cursor()

cur.execute("SELECT extname FROM pg_extension WHERE extname IN ('pg_net', 'pg_cron', 'supabase_vault');")
print("Extensions:", cur.fetchall())

cur.execute("SELECT jobid, jobname, schedule, command, active FROM cron.job;")
print("Cron jobs:")
for row in cur.fetchall():
    print(" ", row)

try:
    cur.execute("SELECT id, name, description FROM vault.decrypted_secrets;")
    print("Vault secrets:", cur.fetchall())
except Exception as e:
    print("Vault error:", e)

conn.close()

