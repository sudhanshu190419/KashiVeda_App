import urllib.request
import json

env = {}
with open('.env') as f:
    for line in f:
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1)
            env[k.strip()] = v.strip().strip('"').strip("'")

url = env.get('EXPO_PUBLIC_SUPABASE_URL')
anon_key = env.get('EXPO_PUBLIC_SUPABASE_ANON_KEY')

headers = {
    'apikey': anon_key,
    'Authorization': f'Bearer {anon_key}',
    'Content-Type': 'application/json'
}

def call_rpc(name, body):
    req = urllib.request.Request(
        f"{url}/rest/v1/rpc/{name}",
        data=json.dumps(body).encode('utf-8'),
        headers=headers,
        method="POST"
    )
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode('utf-8'))

res = call_rpc("get_customer_pandits", {
    "p_service_mode": "temple",
    "p_temple_id": "e855f136-fa6f-470e-b67b-419bac7c11f0",
    "p_puja_id": "bdeff863-337e-418d-be1f-0cb71d0434e1"
})
print(json.dumps(res, indent=2))

