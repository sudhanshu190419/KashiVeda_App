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
    "apikey": anon_key,
    "Authorization": f"Bearer {anon_key}",
    "Content-Type": "application/json"
}

def call_rpc(params):
    req_url = f"{url}/rest/v1/rpc/get_customer_pandits"
    data = json.dumps(params).encode('utf-8')
    req = urllib.request.Request(req_url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return True, json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        err_msg = e.read().decode('utf-8')
        return False, f"HTTP {e.code}: {err_msg}"
    except Exception as e:
        return False, str(e)

# Test 1: Call with GPS coordinates (Varanasi Dashashwamedh Ghat: 25.3109, 83.0107)
success, res = call_rpc({
    "p_latitude": 25.3109,
    "p_longitude": 83.0107
})

print(f"Test 1 (GPS coords): Success = {success}")
if success:
    print(f"Count returned: {len(res)}")
    for r in res:
        print(f"  Pandit ID: {r['id'][:8]}... | City: {r['city']} | Dist: {r['distance_km']} km | Status: {r['public_status']}")
else:
    print(f"Error: {res}")

# Test 2: Call with GPS coords and p_service_mode = 'home'
success, res = call_rpc({
    "p_service_mode": "home",
    "p_latitude": 25.3109,
    "p_longitude": 83.0107
})
print(f"\nTest 2 (mode=home, GPS coords): Success = {success}")
if success:
    print(f"Count returned: {len(res)}")
    for r in res:
        print(f"  Pandit ID: {r['id'][:8]}... | City: {r['city']} | Dist: {r['distance_km']} km | Price: {r['puja_price']}")
else:
    print(f"Error: {res}")

