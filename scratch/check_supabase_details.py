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

def get_pandit_detail(pandit_id):
    req_url = f"{url}/rest/v1/rpc/get_customer_pandit_detail"
    data = json.dumps({"p_pandit_id": pandit_id}).encode('utf-8')
    req = urllib.request.Request(req_url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return True, json.loads(resp.read().decode('utf-8'))
    except Exception as e:
        return False, str(e)

pandit_ids = [
    "84e3d8c1-177b-4029-a1b7-a352077e6fa3", # we will get full UUIDs
]

# First fetch full IDs from get_customer_pandits
req_url = f"{url}/rest/v1/rpc/get_customer_pandits"
data = json.dumps({"p_limit": 10}).encode('utf-8')
req = urllib.request.Request(req_url, data=data, headers=headers, method="POST")
with urllib.request.urlopen(req, timeout=10) as resp:
    pandits = json.loads(resp.read().decode('utf-8'))

print(f"Total pandits from get_customer_pandits: {len(pandits)}")
for p in pandits:
    pid = p['id']
    success, detail = get_pandit_detail(pid)
    print(f"\nPandit ID: {pid}")
    if success and detail:
        print("  Service Areas:", detail.get("service_areas"))
        print("  Base Coords in Pandit:", detail.get("pandit", {}).get("base_latitude"), detail.get("pandit", {}).get("base_longitude"))
        print("  Public Status:", detail.get("pandit", {}).get("public_status"))
        print("  Offerings Count:", len(detail.get("offerings", [])))
        print("  Temples:", detail.get("temples"))
    else:
        print(f"  Failed detail: {detail}")

