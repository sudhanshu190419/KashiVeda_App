import psycopg2

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
conn.autocommit = True
cur = conn.cursor()

# Insert test vault secrets
cur.execute("SELECT vault.create_secret(%s, %s, %s);", ('http://supabase_kong_KashiVeda:8000', 'supabase_url', 'Supabase Kong URL'))
cur.execute("SELECT vault.create_secret(%s, %s, %s);", ('worker_secret_sched_test', 'internal_worker_secret', 'Internal Worker Secret'))
cur.execute("SELECT vault.create_secret(%s, %s, %s);", ('sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', 'supabase_publishable_key', 'Publishable Key'))

cur.execute("SELECT id, name, decrypted_secret, description FROM vault.decrypted_secrets;")
for row in cur.fetchall():
    print("Decrypted Vault Secret:", row[1], "=>", row[2], f"({row[3]})")

conn.close()

