import re
with open('supabase/migrations/063_improve_pandit_discovery_and_geolocation.sql', encoding='utf-8') as f:
    sql = f.read()

gcp = re.findall(r'CREATE OR REPLACE FUNCTION (public\.\w+).*?AS \$\$(.*?)\$\$;', sql, re.DOTALL)[1][1]
inner = re.search(r'FROM \((.*?)\) AS raw', gcp, re.DOTALL).group(1)
for i, line in enumerate(inner.splitlines()):
    if 'distance_km' in line:
        print(f'{i+1}: {line}')

