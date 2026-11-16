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

def query_endpoint(endpoint):
    req_url = f"{url}/rest/v1/{endpoint}"
    req = urllib.request.Request(req_url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode('utf-8'))
            print(f"[{endpoint}] SUCCESS, count: {len(data)}")
            if len(data) > 0:
                print(f"  Sample keys: {list(data[0].keys())}")
            return data
    except Exception as e:
        print(f"[{endpoint}] ERROR: {e}")
        return None

query_endpoint("pandit_service_areas?select=id,city,pincode,latitude,longitude,radius_km,is_active")
query_endpoint("pandit_profiles?select=id,verification_status,public_status,base_latitude,base_longitude")
query_endpoint("puja_services?select=id,name,is_active,allowed_modes")
query_endpoint("temples?select=id,name,city,is_active")

