import urllib.request
import json
import urllib.parse

headers = {'User-Agent': 'KashiVedaApp/1.0 (contact@kashiveda.com)'}

def test_query(q):
    url = f'https://nominatim.openstreetmap.org/search?format=json&q={urllib.parse.quote(q)}&countrycodes=in&limit=1'
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=4) as resp:
            data = json.loads(resp.read().decode())
            if data:
                print(f"MATCH: '{q}' -> ({data[0]['lat']}, {data[0]['lon']})")
                return float(data[0]['lat']), float(data[0]['lon'])
            else:
                print(f"NO RESULT: '{q}'")
                return None, None
    except Exception as e:
        print(f"ERROR: '{q}' -> {e}")
        return None, None

test_query("Ayodhya, 224123, India")
test_query("Ayodhya, Uttar Pradesh, India")
test_query("Varanasi, 221001, India")
test_query("Delhi, 110094, India")
