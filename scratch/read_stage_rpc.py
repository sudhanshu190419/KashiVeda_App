with open('supabase/migrations/075_payment_webhook_reconciliation.sql', 'r', encoding='utf-8') as f:
    text = f.read()

idx = text.find('CREATE OR REPLACE FUNCTION public.stage_payment_webhook_event')
if idx != -1:
    print(text[idx:idx+2500])

