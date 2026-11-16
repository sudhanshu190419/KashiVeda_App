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

req = urllib.request.Request(
    f"{url}/rest/v1/rpc/get_temple_pujas",
    data=json.dumps({"p_temple_id": "e855f136-fa6f-470e-b67b-419bac7c11f0"}).encode('utf-8'),
    headers=headers,
    method="POST"
)

try:
    with urllib.request.urlopen(req) as resp:
        print("get_temple_pujas result:")
        print(json.dumps(json.loads(resp.read().decode('utf-8')), indent=2))
except Exception as e:
    print(f"Error: {e}")

