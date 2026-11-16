with open('supabase/migrations/072_fix_balance_payment_order_amount_immutability.sql', 'r', encoding='utf-8') as f:
    text = f.read()

idx = text.find('CREATE OR REPLACE FUNCTION public.confirm_booking_payment')
if idx != -1:
    print(text[idx+7000:idx+10500])

