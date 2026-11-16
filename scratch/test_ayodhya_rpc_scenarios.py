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
    except urllib.error.HTTPError as e:
        return {'http_error': e.code, 'msg': e.read().decode('utf-8')}
    except Exception as e:
        return {'error': str(e)}

griha_test_id = "bdeff863-337e-418d-be1f-0cb71d0434e1"
# Ayodhya coordinates approximately: 26.7922, 82.1998 (Ram Mandir / Ayodhya city)
# Pincode: 224123 (Ayodhya / Faizabad area)

tests = [
    # Test 1: service_mode = 'home', city = 'Ayodhya', puja = Griha Test (no coords)
    {
        "name": "Home mode + City = Ayodhya + Griha Test",
        "params": {
            "p_service_mode": "home",
            "p_city": "Ayodhya",
            "p_puja_service_id": griha_test_id
        }
    },
    # Test 2: service_mode = 'home', city = 'Ayodhya', pincode = '224123' + Griha Test (no coords)
    {
        "name": "Home mode + City = Ayodhya + Pincode = 224123 + Griha Test",
        "params": {
            "p_service_mode": "home",
            "p_city": "Ayodhya",
            "p_pincode": "224123",
            "p_puja_service_id": griha_test_id
        }
    },
    # Test 3: service_mode = 'home', pincode = '224123' + Griha Test
    {
        "name": "Home mode + Pincode = 224123 + Griha Test",
        "params": {
            "p_service_mode": "home",
            "p_pincode": "224123",
            "p_puja_service_id": griha_test_id
        }
    },
    # Test 4: service_mode = 'home' + Ayodhya GPS (26.7922, 82.1998) + Griha Test
    {
        "name": "Home mode + Ayodhya GPS coords + Griha Test",
        "params": {
            "p_service_mode": "home",
            "p_latitude": 26.7922,
            "p_longitude": 82.1998,
            "p_puja_service_id": griha_test_id
        }
    },
    # Test 5: service_mode = 'home' + Ayodhya GPS + City = Ayodhya + Griha Test
    {
        "name": "Home mode + Ayodhya GPS coords + City = Ayodhya + Griha Test",
        "params": {
            "p_service_mode": "home",
            "p_latitude": 26.7922,
            "p_longitude": 82.1998,
            "p_city": "Ayodhya",
            "p_puja_service_id": griha_test_id
        }
    },
    # Test 6: service_mode = 'home' + Varanasi GPS (25.3176, 82.9739) + Griha Test
    {
        "name": "Home mode + Varanasi GPS coords + Griha Test",
        "params": {
            "p_service_mode": "home",
            "p_latitude": 25.3176,
            "p_longitude": 82.9739,
            "p_puja_service_id": griha_test_id
        }
    },
    # Test 7: service_mode = 'home' + no location + Griha Test
    {
        "name": "Home mode + no location params + Griha Test",
        "params": {
            "p_service_mode": "home",
            "p_puja_service_id": griha_test_id
        }
    },
    # Test 8: service_mode = NULL (general) + Griha Test
    {
        "name": "General (service_mode=NULL) + Griha Test",
        "params": {
            "p_puja_service_id": griha_test_id
        }
    }
]

for t in tests:
    res = rpc('get_customer_pandits', t['params'])
    print('========================================')
    print('TEST:', t['name'])
    print('Params:', json.dumps(t['params']))
    if isinstance(res, list):
        print(f"Count returned: {len(res)}")
        for r in res:
            print(f"  -> Pandit: {r.get('display_name')} (ID: {r.get('id')[:8]}) | City in RPC: {r.get('city')} | Dist: {r.get('distance_km')} km | Home Price: {r.get('home_price')}")
    else:
        print("Response:", res)

