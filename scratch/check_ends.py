import re

with open('supabase/migrations/063_improve_pandit_discovery_and_geolocation.sql', encoding='utf-8') as f:
    sql = f.read()

fn = re.findall(r'CREATE OR REPLACE FUNCTION (public\.\w+).*?AS \$\$(.*?)\$\$;', sql, re.DOTALL)[0]
clean_body = re.sub(r'--.*$', '', fn[1], flags=re.MULTILINE)

ends = re.findall(r'\bEND\b(\s+\w+)?', clean_body, re.I)
for e in ends:
    print(e)

