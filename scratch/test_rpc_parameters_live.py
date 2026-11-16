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

# Get temple id from temples table
req = urllib.request.Request(f"{url}/rest/v1/temples?select=id,name,city", headers=headers)
with urllib.request.urlopen(req) as resp:
    temples = json.loads(resp.read().decode('utf-8'))
    sample_temple_id = temples[0]['id'] if temples else None
    print(f"Sample Temple ID from DB: {sample_temple_id} ({temples[0]['name'] if temples else 'None'})")

CASES = [
    ("Case 1: Home mode with GPS coordinates", {
        "p_service_mode": "home",
        "p_latitude": 25.3109,
        "p_longitude": 83.0107
    }),
    ("Case 2: Home mode with city, without GPS", {
        "p_service_mode": "home",
        "p_city": "Varanasi"
    }),
    ("Case 3: Home mode with pincode, without GPS", {
        "p_service_mode": "home",
        "p_pincode": "221001"
    }),
    ("Case 4: Home mode with both city and pincode", {
        "p_service_mode": "home",
        "p_city": "Varanasi",
        "p_pincode": "221001"
    }),
    ("Case 5: Remote mode (with GPS supplied to test distance suppression)", {
        "p_service_mode": "remote",
        "p_latitude": 25.3109,
        "p_longitude": 83.0107
    }),
    ("Case 6: Temple mode (with temple_id)", {
        "p_service_mode": "temple",
        "p_temple_id": sample_temple_id
    }),
    ("Case 7: General directory browsing (p_service_mode is NULL)", {
        "p_service_mode": None,
        "p_city": "Varanasi"
    }),
    ("Case 8: Booking eligible only = true (home mode)", {
        "p_service_mode": "home",
        "p_latitude": 25.3109,
        "p_longitude": 83.0107,
        "p_booking_eligible_only": True
    }),
    ("Case 9: Coordinate validation (lone latitude)", {
        "p_latitude": 25.3109
    }),
    ("Case 10: Coordinate validation (out-of-bounds latitude 95.0)", {
        "p_latitude": 95.0,
        "p_longitude": 83.0107
    }),
]

print("="*80)
print("TESTING ALL 10 RPC PARAMETER SCENARIOS ON DEPLOYED SUPABASE")
print("="*80)

for title, params in CASES:
    print(f"\n--- {title} ---")
    print(f"  Params: {params}")
    ok, res = call_rpc(params)
    if ok:
        print(f"  Status: SUCCESS | Count: {len(res)}")
        for r in res[:3]: # show up to 3
            print(f"    - {r['display_name']} ({r['id'][:8]}) | City: {r['city']} | Dist: {r['distance_km']} km | Status: {r['public_status']}")
    else:
        print(f"  Status: EXPECTED/RAISED ERROR | {res}")

