import urllib.request
import json

with open('.env') as f:
    env_vars = {}
    for line in f:
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1)
            env_vars[k.strip()] = v.strip().strip('"').strip("'")

url = env_vars['EXPO_PUBLIC_SUPABASE_URL']
key = env_vars['EXPO_PUBLIC_SUPABASE_ANON_KEY']
headers = {'apikey': key, 'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'}

# Check if we can call any address RPC or view customer addresses
# Let's check what RPCs exist or if there is an address function
req = urllib.request.Request(f"{url}/rest/v1/", headers=headers, method='GET')
try:
    with urllib.request.urlopen(req) as resp:
        spec = json.loads(resp.read().decode('utf-8'))
        definitions = spec.get('definitions', {})
        print("Definitions in OpenAPI spec:")
        for d in definitions:
            if 'address' in d.lower() or 'pandit' in d.lower():
                print(" ", d)
except Exception as e:
    print("Error:", e)

