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

def rpc(name, body):
    req = urllib.request.Request(f'{url}/rest/v1/rpc/{name}', data=json.dumps(body).encode('utf-8'), headers=headers, method='POST')
    try:
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except Exception as e:
        return {'error': str(e)}

locations = [
    ("Ayodhya Ram Janmabhoomi", 26.7956, 82.1944),
    ("Ayodhya City Center", 26.7730, 82.1460),
    ("Faizabad", 26.7730, 82.1460),
    ("Varanasi Center", 25.3176, 82.9739),
    ("Lucknow Center", 26.8467, 80.9462),
    ("Prayagraj Center", 25.4358, 81.8463),
    ("Delhi Center", 28.6139, 77.2090),
]

for name, lat, lng in locations:
    res = rpc('get_customer_pandits', {
        'p_latitude': lat,
        'p_longitude': lng,
        'p_limit': 10
    })
    print(f"\nLocation: {name} ({lat}, {lng}):")
    if isinstance(res, list):
        for r in res:
            if r.get('city') is not None or r.get('distance_km') is not None:
                print(f"  -> {r.get('display_name')} (ID: {r.get('id')[:8]}) | City: {r.get('city')} | Dist: {r.get('distance_km')} km")
    else:
        print("  Error:", res)

