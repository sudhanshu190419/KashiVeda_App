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

def get(path):
    req = urllib.request.Request(f'{url}/rest/v1/{path}', headers=headers)
    try:
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read().decode())
    except Exception as e:
        return str(e)

print('=== pandit_profiles ===')
print(json.dumps(get('pandit_profiles?id=eq.831460c8-2efc-42aa-9ed4-baec1bb1466c&select=*'), indent=2))

print('=== pandit_temples ===')
print(json.dumps(get('pandit_temples?pandit_id=eq.831460c8-2efc-42aa-9ed4-baec1bb1466c&select=*'), indent=2))

print('=== pandit_puja_services ===')
print(json.dumps(get('pandit_puja_services?pandit_id=eq.831460c8-2efc-42aa-9ed4-baec1bb1466c&select=*'), indent=2))

print('=== puja_services ===')
print(json.dumps(get('puja_services?id=in.(bdeff863-337e-418d-be1f-0cb71d0434e1,0565dc9e-b634-490c-9997-4b0685c62e16)&select=*'), indent=2))

print('=== pandit_temple_puja_offerings ===')
print(json.dumps(get('pandit_temple_puja_offerings?pandit_id=eq.831460c8-2efc-42aa-9ed4-baec1bb1466c&select=*'), indent=2))

