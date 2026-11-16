import glob, re

for f in sorted(glob.glob('supabase/migrations/*.sql')):
    with open(f, 'r', encoding='utf-8', errors='ignore') as fp:
        c = fp.read()
        if re.search(r"purpose\s*=\s*'samagri'", c) or re.search(r"VALUES\s*\([^)]*'samagri'", c):
            print('Found in migration:', f)

for f in glob.glob('supabase/functions/**/*.ts', recursive=True):
    with open(f, 'r', encoding='utf-8', errors='ignore') as fp:
        c = fp.read()
        if 'samagri' in c:
            print('Found in edge fn:', f)

for f in glob.glob('src/**/*.ts*', recursive=True):
    with open(f, 'r', encoding='utf-8', errors='ignore') as fp:
        c = fp.read()
        if "purpose === 'samagri'" in c or 'purpose: "samagri"' in c:
            print('Found in src:', f)

