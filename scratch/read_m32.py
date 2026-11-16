with open('supabase/migrations/032_fix_booking_payment_orders.sql', 'r', encoding='utf-8') as f:
    text = f.read()

for line in text.splitlines():
    if 'samagri' in line.lower() and 'purpose' in line.lower():
        print(line.strip())

