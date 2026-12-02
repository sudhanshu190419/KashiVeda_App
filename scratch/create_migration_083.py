import os

with open('supabase/migrations/072_fix_balance_payment_order_amount_immutability.sql', 'r', encoding='utf-8') as f:
    content = f.read()

start_str = 'CREATE OR REPLACE FUNCTION public.confirm_booking_payment('
end_str = 'GRANT EXECUTE ON FUNCTION public.confirm_booking_payment(\n    UUID, TEXT, NUMERIC, TEXT, JSONB\n) TO service_role, postgres;\n'

start_idx = content.find(start_str)
end_idx = content.find(end_str) + len(end_str)

fn_body = content[start_idx:end_idx]

old_block = """                IF v_subscription.status != 'pending_payment' THEN
                    RAISE EXCEPTION 'Subscription is not in pending_payment state (current state: %).', v_subscription.status;
                END IF;"""

new_block = """                IF v_subscription.status != 'payment_pending'::public.astrology_subscription_status THEN
                    RAISE EXCEPTION
                        'Subscription is not in payment_pending state (current state: %).',
                        v_subscription.status;
                END IF;"""

if old_block not in fn_body:
    # Try with \r\n
    old_block_crlf = old_block.replace('\n', '\r\n')
    new_block_crlf = new_block.replace('\n', '\r\n')
    assert old_block_crlf in fn_body, "Could not find old_block in fn_body"
    fn_body_fixed = fn_body.replace(old_block_crlf, new_block_crlf, 1)
else:
    fn_body_fixed = fn_body.replace(old_block, new_block, 1)

header = """-- =============================================================================
-- Migration 083: Fix Astrology Subscription Payment Confirmation Enum Check
-- =============================================================================
--
-- Incident Remediation:
--   During captured Vedic Astrology subscription payment verification, PostgreSQL
--   raised:
--     ERROR: 22P02: invalid input value for enum astrology_subscription_status: "pending_payment"
--   causing confirm_booking_payment to roll back and PostgREST to return HTTP 400.
--
-- Root Cause:
--   The subscription branch of confirm_booking_payment evaluated:
--     IF v_subscription.status != 'pending_payment' THEN
--   The valid enum label in public.astrology_subscription_status is 'payment_pending'.
--   Comparing the enum column against the string literal 'pending_payment' forced
--   PostgreSQL to cast the string to astrology_subscription_status, which failed with 22P02.
--
-- Remediation:
--   Update public.confirm_booking_payment to explicitly compare against:
--     v_subscription.status != 'payment_pending'::public.astrology_subscription_status
--
-- Invariants Preserved:
--   - 100% of Migration 072 logic, parameters, returns, and comments preserved.
--   - H-3 canonical lock order (booking row -> payment order row -> payment/refund rows).
--   - AST-07 per-customer advisory transaction locking.
--   - Payment order amount immutability and exact paise comparison.
--   - Idempotency checks for duplicate provider payment IDs.
--   - All booking_advance, booking_balance, prepone_fee, kundli, and subscription handling.
--   - Security definer execution, search_path = public, extensions.
--   - Strict permissions: REVOKE from PUBLIC, anon, authenticated; GRANT to service_role, postgres.
-- =============================================================================

"""

full_migration = header + fn_body_fixed

with open('supabase/migrations/083_fix_confirm_booking_payment_astrology_enum.sql', 'w', encoding='utf-8') as f:
    f.write(full_migration)

print('Migration 083 written successfully. Total length:', len(full_migration))

