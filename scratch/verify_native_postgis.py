import os
import urllib.request
import json
import math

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

# Locations to test
LOCATIONS = [
    ("Kashi Vishwanath Temple", 25.310866, 83.010696),
    ("Dashashwamedh Ghat", 25.3080, 83.0090),
    ("Assi Ghat", 25.2890, 83.0069),
    ("Sarnath (Dhamek Stupa)", 25.3811, 83.0247),
    ("Babatpur (Varanasi Airport)", 25.4526, 82.8593),
    ("Jaunpur City Center", 25.7464, 82.6837),
    ("Prayagraj (Sangam)", 25.4300, 81.8800),
    ("Ayodhya (Ram Janmabhoomi)", 26.7922, 82.1998),
    ("New Delhi (India Gate)", 28.6129, 77.2295),
]

print("="*80)
print("TESTING NATIVE POSTGIS VIA DEPLOYED SUPABASE get_customer_pandits RPC")
print("="*80)

for name, lat, lon in LOCATIONS:
    print(f"\n--- Testing from: {name} ({lat}, {lon}) ---")
    
    # 1. Without mode constraint (directory browsing with coords)
    ok_any, res_any = call_rpc({"p_latitude": lat, "p_longitude": lon})
    # 2. With mode='home' (strict service radius gating)
    ok_home, res_home = call_rpc({"p_service_mode": "home", "p_latitude": lat, "p_longitude": lon})

    if ok_any:
        print(f"  [All Modes] Returned: {len(res_any)} pandits")
        for r in res_any:
            dist = f"{r['distance_km']} km" if r['distance_km'] is not None else "NULL"
            print(f"    - Pandit: {r['display_name']} ({r['id'][:8]}) | City: {r['city']} | Dist: {dist}")
    else:
        print(f"  [All Modes] Failed: {res_any}")

    if ok_home:
        print(f"  [Mode: home] Gated within service radius: {len(res_home)} pandits")
        for r in res_home:
            print(f"    - Eligible Pandit: {r['display_name']} ({r['id'][:8]}) | Dist: {r['distance_km']} km")
    else:
        print(f"  [Mode: home] Failed: {res_home}")

