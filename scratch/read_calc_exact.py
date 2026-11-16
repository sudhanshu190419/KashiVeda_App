with open('scratch/def_create_or_validate_booking.sql', 'r', encoding='utf-8') as f:
    text = f.read()

idx = text.find('v_total_amount :=')
if idx != -1:
    print(text[idx:idx+1500])

