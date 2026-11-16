import psycopg2

conn = psycopg2.connect(host='127.0.0.1', port=5433, user='postgres', dbname='postgres')
cur = conn.cursor()

with open('supabase/migrations/065_finalize_pandit_approval_hardening.sql', 'r', encoding='utf-8') as f:
    sql = f.read()

# Extract approve_pandit_application
start = sql.find("CREATE OR REPLACE FUNCTION public.approve_pandit_application")
end = sql.find("REVOKE ALL ON FUNCTION public.approve_pandit_application", start)
fn_sql = sql[start:end].strip()

try:
    cur.execute(fn_sql)
    conn.commit()
    print("SUCCESS! approve_pandit_application compiled without syntax errors!")
except Exception as e:
    print("FAILED with error:")
    print(e)

