import psycopg2

conn = psycopg2.connect('postgresql://postgres:postgres@127.0.0.1:54322/postgres')
cur = conn.cursor()

rpcs_to_inspect = [
    'create_or_validate_booking',
    'create_booking_balance_payment_order',
    'create_kundli_order',
    'create_astrology_subscription_order',
    'request_booking_reschedule',
    'calculate_booking_balance',
    'mark_booking_completed',
    'cancel_booking_and_calculate_refund',
    'confirm_booking_payment'
]

for rpc in rpcs_to_inspect:
    cur.execute("""
        SELECT pg_get_functiondef(oid) 
        FROM pg_proc 
        WHERE proname = %s;
    """, (rpc,))
    row = cur.fetchone()
    if row:
        with open(f'scratch/def_{rpc}.sql', 'w', encoding='utf-8') as f:
            f.write(row[0])
        print(f'Wrote scratch/def_{rpc}.sql ({len(row[0])} chars)')
    else:
        print(f'RPC not found: {rpc}')

conn.close()

