import psycopg2

conn = psycopg2.connect("postgresql://postgres:postgres@127.0.0.1:54322/postgres")
cur = conn.cursor()

cur.execute("""
SELECT routine_name, routine_type, specific_name 
FROM information_schema.routines 
WHERE specific_schema = 'vault';
""")
print("Vault functions:", cur.fetchall())

cur.execute("""
SELECT p.proname, pg_get_function_arguments(p.oid)
FROM pg_proc p
JOIN pg_namespace n ON p.pronamespace = n.oid
WHERE n.nspname = 'vault';
""")
for r in cur.fetchall():
    print(r)

conn.close()

