with open('supabase/migrations/032_fix_booking_payment_orders.sql', 'r', encoding='utf-8') as f:
    text = f.read()

import re
for m in re.finditer(r"VALUES\s*\([^)]*'samagri'", text):
    start = max(0, m.start() - 50)
    end = min(len(text), m.end() + 100)
    print(text[start:end])

