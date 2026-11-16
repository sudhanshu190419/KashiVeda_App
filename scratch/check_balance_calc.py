with open('scratch/def_calculate_booking_balance.sql', 'r', encoding='utf-8') as f:
    text = f.read()

print('=== calculate_booking_balance ===')
print(text)

with open('scratch/def_create_booking_balance_payment_order.sql', 'r', encoding='utf-8') as f:
    text2 = f.read()

print('\n=== create_booking_balance_payment_order (balance calc) ===')
idx = text2.find('v_total_obligation')
if idx == -1: idx = text2.find('balance')
print(text2[idx:idx+2000])

