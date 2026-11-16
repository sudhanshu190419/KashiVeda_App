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
    except Exception as e:
        return False, str(e)

# Pandit 84e3d8c1 is located around Dashashwamedh (approx lat 25.309, lon 83.008)
# Let's move directly North in latitude steps: 1 degree latitude ~= 111.139 km
# 0.01 deg ~= 1.111 km
# 0.22 deg ~= 24.45 km
# Let's probe precise distances from base lat 25.308, lon 83.009 moving North

print("="*80)
print("BOUNDARY RADIUS TEST (PROBING THE 25 KM OPERATIONAL BOUNDARY)")
print("="*80)

lat_steps = [
    (0.20, "approx 22.2 km"),
    (0.21, "approx 23.3 km"),
    (0.22, "approx 24.4 km"),
    (0.223, "approx 24.8 km"),
    (0.224, "approx 24.9 km"),
    (0.2245, "approx 24.95 km"),
    (0.2250, "approx 25.01 km"),
    (0.2255, "approx 25.06 km"),
    (0.2260, "approx 25.12 km"),
    (0.23, "approx 25.6 km"),
    (0.25, "approx 27.8 km"),
]

base_lat = 25.308
base_lon = 83.009

for offset, desc in lat_steps:
    probe_lat = round(base_lat + offset, 4)
    probe_lon = base_lon
    
    ok, res = call_rpc({
        "p_service_mode": "home",
        "p_latitude": probe_lat,
        "p_longitude": probe_lon
    })
    
    if ok:
        count = len(res)
        p1 = res[0] if count > 0 else None
        dist_str = f"{p1['distance_km']} km" if p1 else "N/A"
        p_name = p1['display_name'] if p1 else "None"
        status = "INSIDE (Eligible)" if count > 0 else "OUTSIDE (Excluded)"
        print(f"Lat: {probe_lat} | Dist from base: {desc:<16} | Result: {count} pandits | Status: {status:<18} | Nearest: {p_name} @ {dist_str}")
    else:
        print(f"Lat: {probe_lat} | Error: {res}")

