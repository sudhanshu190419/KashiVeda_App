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

def rpc(name, body):
    req = urllib.request.Request(f'{url}/rest/v1/rpc/{name}', data=json.dumps(body).encode('utf-8'), headers=headers, method='POST')
    try:
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except Exception as e:
        return {'error': str(e)}

pandits = rpc('get_customer_pandits', {'p_limit': 10})
print(f"Total pandits returned: {len(pandits)}")
for p in pandits:
    pid = p.get('id')
    detail = rpc('get_customer_pandit_detail', {'p_pandit_id': pid})
    print('==============================')
    print('PANDIT:', p.get('display_name'), '| ID:', pid)
    print('City in p:', p.get('city'))
    print('Bio:', p.get('bio'))
    print('Offerings names in p:', p.get('offering_names'))
    print('Pandit Profile in detail:', json.dumps(detail.get('pandit'), indent=2))
    print('Offerings in detail:', json.dumps(detail.get('offerings'), indent=2))
    print('Service Areas in detail:', json.dumps(detail.get('service_areas'), indent=2))

