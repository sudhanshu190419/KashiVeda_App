with open('supabase/functions/create-razorpay-order/index.ts', 'r', encoding='utf-8') as f:
    text = f.read()

import re
idx = text.find('amount')
for m in re.finditer(r'p_amount|expectedAmount|amountPaise|amount', text):
    start = max(0, m.start() - 30)
    end = min(len(text), m.end() + 100)
    if 'order' in text[start:end].lower() or 'req' in text[start:end].lower():
        print(text[start:end].replace('\n', ' '))
        print('---')

