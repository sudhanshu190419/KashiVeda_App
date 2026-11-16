import urllib.request
import json

with open('.env') as f:
    env = {}
    for line in f:
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1)
            env[k.strip()] = v.strip().strip('"').strip("'")

url = env['EXPO_PUBLIC_SUPABASE_URL']
key = env['EXPO_PUBLIC_SUPABASE_ANON_KEY']
headers = {'apikey': key, 'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'}

def rpc(name, body):
    req = urllib.request.Request(f'{url}/rest/v1/rpc/{name}', data=json.dumps(body).encode('utf-8'), headers=headers, method='POST')
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode('utf-8'))

for pid in ['b220de15-7234-4df6-b6a9-8506b6f37962', '84e3d8c1-a24b-4ddb-b66c-cd8de3994d35']:
    detail = rpc('get_customer_pandit_detail', {'p_pandit_id': pid})
    p = detail['pandit']
    print(f"=== {p.get('display_name')} (ID: {pid}) ===")
    print(f"  City: {p.get('city')}, Radius: {p.get('service_radius_km')}")
    print(f"  Service areas: {p.get('service_areas')}")
