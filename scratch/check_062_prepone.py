with open('supabase/migrations/062_pandit_controlled_booking_completion.sql', 'r', encoding='utf-8') as f:
    text = f.read()

start_idx = text.find("WHEN 'prepone_fee' THEN")
end_idx = text.find("WHEN 'kundli' THEN")
print(text[start_idx:end_idx])

