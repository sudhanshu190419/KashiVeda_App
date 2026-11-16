import re
with open('supabase/migrations/063_improve_pandit_discovery_and_geolocation.sql', encoding='utf-8') as f:
    sql = f.read()

fn = re.findall(r'CREATE OR REPLACE FUNCTION (public\.\w+).*?AS \$\$(.*?)\$\$;', sql, re.DOTALL)[0]
lines = fn[1].splitlines()
for i, line in enumerate(lines):
    if re.search(r'\bIF\b', line, re.I):
        print(f'{i+1}: {line}')

