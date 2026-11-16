with open('scratch/def_create_or_validate_booking.sql', 'r', encoding='utf-8') as f:
    text = f.read()

import re
matches = [m.start() for m in re.finditer(r'advance_percent|total_amount|advance_amount|balance_amount', text)]
print(f'Found {len(matches)} occurrences')
for m in matches[:10]:
    start = max(0, m - 50)
    end = min(len(text), m + 200)
    print(text[start:end].replace('\n', ' '))
    print('---')

