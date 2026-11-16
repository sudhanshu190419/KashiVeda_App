import glob

for f in sorted(glob.glob('supabase/migrations/*.sql')):
    with open(f, 'r', encoding='utf-8') as fp:
        content = fp.read()
        if 'CREATE OR REPLACE FUNCTION public.confirm_booking_payment' in content:
            print(f, content.count('CREATE OR REPLACE FUNCTION public.confirm_booking_payment'))

