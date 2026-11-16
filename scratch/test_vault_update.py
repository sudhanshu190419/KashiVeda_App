import psycopg2

conn = psycopg2.connect('postgresql://postgres:postgres@127.0.0.1:54322/postgres')
cur = conn.cursor()
cur.execute("SELECT id, name FROM vault.decrypted_secrets WHERE name = 'supabase_url';")
sid = cur.fetchone()[0]
print('Secret ID:', sid)
cur.execute('SELECT vault.update_secret(%s, new_secret := %s);', (sid, 'http://test-url:1234'))
conn.commit()
cur.execute("SELECT id, name, decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url';")
print('Updated:', cur.fetchone())
cur.execute('SELECT vault.update_secret(%s, new_secret := %s);', (sid, 'http://supabase_kong_KashiVeda:8000'))
conn.commit()
print('Restored successfully')
conn.close()

