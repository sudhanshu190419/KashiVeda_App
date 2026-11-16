import urllib.request
import json

with open('.env') as f:
    env_vars = {}
    for line in f:
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1)
            env_vars[k.strip()] = v.strip().strip('"').strip("'")

url = env_vars['EXPO_PUBLIC_SUPABASE_URL']
key = env_vars['EXPO_PUBLIC_SUPABASE_ANON_KEY']
headers = {'apikey': key, 'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'}

req = urllib.request.Request(f'{url}/rest/v1/rpc/get_customer_pandits', data=json.dumps({'p_limit': 10}).encode('utf-8'), headers=headers, method='POST')
with urllib.request.urlopen(req) as resp:
    pandits = json.loads(resp.read().decode('utf-8'))

for p in pandits:
    print(p.get('id'), '|', p.get('display_name'), '| avatar_url:', p.get('avatar_url'))

