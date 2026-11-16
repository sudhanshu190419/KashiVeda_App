import os
import urllib.request
import json

# Read .env file without printing secrets
env_vars = {}
if os.path.exists('.env'):
    with open('.env') as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                env_vars[k.strip()] = v.strip().strip('"').strip("'")

url = env_vars.get('EXPO_PUBLIC_SUPABASE_URL')
anon_key = env_vars.get('EXPO_PUBLIC_SUPABASE_ANON_KEY')

print(f"Supabase URL: {url}")
print(f"Anon key available: {bool(anon_key and len(anon_key) > 20)}")

if url and anon_key:
    # Test rpc get_customer_pandits
    req_url = f"{url}/rest/v1/rpc/get_customer_pandits"
    headers = {
        "apikey": anon_key,
        "Authorization": f"Bearer {anon_key}",
        "Content-Type": "application/json"
    }
    data = json.dumps({"p_limit": 5}).encode('utf-8')
    req = urllib.request.Request(req_url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            res_body = response.read().decode('utf-8')
            res_json = json.loads(res_body)
            print("Successfully called get_customer_pandits on Supabase!")
            print(f"Result count: {len(res_json)}")
            if len(res_json) > 0:
                print("First record keys:", list(res_json[0].keys()))
                # Print non-sensitive fields
                first = res_json[0]
                safe_display = {
                    "id": first.get("id"),
                    "city": first.get("city"),
                    "public_status": first.get("public_status"),
                    "years_experience": first.get("years_experience"),
                    "rating_avg": first.get("rating_avg"),
                    "distance_km": first.get("distance_km")
                }
                print("Safe summary:", safe_display)
    except Exception as e:
        print(f"Error calling get_customer_pandits: {e}")

