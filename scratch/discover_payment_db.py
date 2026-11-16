import psycopg2

conn = psycopg2.connect('postgresql://postgres:postgres@127.0.0.1:54322/postgres')
cur = conn.cursor()

# 1. Enums
cur.execute("""
    SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder)
    FROM pg_type t
    JOIN pg_enum e ON t.oid = e.enumtypid
    WHERE t.typname LIKE '%payment%' OR t.typname LIKE '%booking%' OR t.typname LIKE '%refund%' OR t.typname LIKE '%payout%'
    GROUP BY t.typname;
""")
print('=== PAYMENT ENUMS ===')
for row in cur.fetchall():
    print(f'{row[0]}: {row[1]}')

# 2. Tables
cur.execute("""
    SELECT table_name 
    FROM information_schema.tables 
    WHERE table_schema = 'public' 
      AND (table_name LIKE '%payment%' OR table_name LIKE '%booking%' OR table_name LIKE '%refund%' OR table_name LIKE '%payout%' OR table_name LIKE '%reconcil%')
    ORDER BY table_name;
""")
print('\n=== PAYMENT TABLES ===')
for row in cur.fetchall():
    print(row[0])

# 3. RPCs / Functions
cur.execute("""
    SELECT p.proname, pg_get_function_arguments(p.oid), pg_get_function_result(p.oid)
    FROM pg_proc p
    JOIN pg_namespace n ON p.pronamespace = n.oid
    WHERE n.nspname = 'public'
      AND (p.proname LIKE '%payment%' OR p.proname LIKE '%booking%' OR p.proname LIKE '%refund%' OR p.proname LIKE '%payout%' OR p.proname LIKE '%reconcil%' OR p.proname LIKE '%webhook%' OR p.proname LIKE '%order%')
    ORDER BY p.proname;
""")
print('\n=== PAYMENT RPCS / FUNCTIONS ===')
for row in cur.fetchall():
    print(f'{row[0]}({row[1]}) -> {row[2]}')

conn.close()

