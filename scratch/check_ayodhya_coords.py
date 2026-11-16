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
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode('utf-8'))

# Call get_customer_pandits with Ayodhya GPS and p_service_mode = NULL
res = rpc('get_customer_pandits', {
    'p_latitude': 26.7922,
    'p_longitude': 82.1998,
    'p_limit': 10
})

print(f"Results for Ayodhya GPS (26.7922, 82.1998) with p_service_mode = NULL:")
for r in res:
    print(f"  {r.get('display_name')} (ID: {r.get('id')[:8]}) | City: {r.get('city')} | Dist: {r.get('distance_km')}")

