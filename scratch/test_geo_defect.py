import psycopg2
from psycopg2.extras import RealDictCursor

conn = psycopg2.connect(host='127.0.0.1', port=5437, user='postgres', dbname='postgres')
cur = conn.cursor(cursor_factory=RealDictCursor)

print("WITH p_service_mode := 'home':")
cur.execute("SELECT id, display_name, city FROM public.get_customer_pandits(p_service_mode := 'home', p_city := 'Varanasi');")
for r in cur.fetchall():
    print(" ", r['display_name'], "-> city:", r['city'])

print("\nWITHOUT p_service_mode (p_service_mode is NULL):")
cur.execute("SELECT id, display_name, city FROM public.get_customer_pandits(p_city := 'Varanasi');")
for r in cur.fetchall():
    print(" ", r['display_name'], "-> city:", r['city'])

conn.close()

