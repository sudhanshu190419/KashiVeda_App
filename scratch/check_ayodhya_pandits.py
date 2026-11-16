import os
import urllib.request
import json

env_vars = {}
with open('.env') as f:
    for line in f:
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1)
            env_vars[k.strip()] = v.strip().strip('"').strip("'")

url = env_vars.get('EXPO_PUBLIC_SUPABASE_URL')
anon_key = env_vars.get('EXPO_PUBLIC_SUPABASE_ANON_KEY')

headers = {
    'apikey': anon_key,
    'Authorization': f'Bearer {anon_key}',
    'Content-Type': 'application/json'
}

def query_table(endpoint):
    req_url = f'{url}/rest/v1/{endpoint}'
    req = urllib.request.Request(req_url, headers=headers, method='GET')
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except Exception as e:
        return f'Error: {e}'

print('=== PANDIT PROFILES ===')
pandits = query_table('pandit_profiles?select=id,user_id,years_experience,verification_status,public_status,approved_at,profiles(display_name,city,status)')
print(json.dumps(pandits, indent=2))

print('=== PANDIT SERVICE AREAS ===')
areas = query_table('pandit_service_areas?select=*')
print(json.dumps(areas, indent=2))

print('=== PUJA SERVICES ===')
pujas = query_table('puja_services?select=id,name,allowed_modes,is_active')
print(json.dumps(pujas, indent=2))

print('=== PANDIT PUJA OFFERINGS ===')
offerings = query_table('pandit_puja_services?select=id,pandit_id,puja_service_id,price,home_price,temple_price,remote_price,is_active')
print(json.dumps(offerings, indent=2))

