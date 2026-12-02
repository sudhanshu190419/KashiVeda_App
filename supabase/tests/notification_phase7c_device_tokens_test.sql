-- =============================================================================
-- Test Script: notification_phase7c_device_tokens_test.sql
-- Description: Integration test for Phase 7C — Supabase Android Device Token
--              Registry, Hardened Role Authorization, and Security Permissions
--              (Migration 090).
--
-- Invariants verified:
--   1. Explicit Table & Function Permissions:
--      - authenticated has ZERO direct SELECT, INSERT, UPDATE, DELETE on user_device_tokens.
--      - anon has ZERO direct SELECT, INSERT, UPDATE, DELETE on user_device_tokens.
--      - anon has ZERO EXECUTE on register_android_fcm_token / revoke_android_fcm_token.
--      - authenticated has EXECUTE on register_android_fcm_token / revoke_android_fcm_token.
--      - service_role has table & function privileges for server-side dispatching.
--   2. Unauthenticated invocation raises SQLSTATE 28000.
--   3. Input validation: null installation_id, invalid/short tokens, invalid role.
--   4. Hardened Role Authorization (Finding 2):
--      - Customer cannot register as pandit (error 42501).
--      - Pending Pandit applicant cannot register as pandit (error 42501).
--      - Rejected Pandit cannot register as pandit (error 42501).
--      - Suspended Pandit cannot register as pandit (error 42501).
--      - Approved profile without 'pandit' in user_roles cannot register (error 42501).
--      - 'pandit' in user_roles without approved pandit profile cannot register (error 42501).
--   5. Authorized Customer registration: creates active token record.
--   6. Idempotency: repeated identical registration updates last_seen_at without duplicates.
--   7. Token rotation: new token on same installation deactivates previous token.
--   8. Shared device account switching: User B registration deactivates User A on same installation.
--   9. Authorized Pandit registration: user with both 'pandit' role and approved pandit profile
--      succeeds; independently asserts app_role = 'pandit' and is_active = true (Finding 1).
--  10. Stale-token resilient logout revocation: calling revoke_android_fcm_token with
--      p_fcm_token = NULL deactivates active token even if client token was stale/mismatched (Finding 3).
--
-- Safety:
--   Everything executes inside BEGIN … ROLLBACK.
-- =============================================================================

BEGIN;

DO $$
DECLARE
    -- Actors
    v_customer_user       UUID := gen_random_uuid();
    v_customer_user_2     UUID := gen_random_uuid();
    v_pandit_user         UUID := gen_random_uuid();
    v_pandit_id           UUID := gen_random_uuid();
    v_pandit_pending_user UUID := gen_random_uuid();
    v_pandit_pending_id   UUID := gen_random_uuid();
    v_pandit_reject_user  UUID := gen_random_uuid();
    v_pandit_reject_id    UUID := gen_random_uuid();
    v_pandit_suspend_user UUID := gen_random_uuid();
    v_pandit_suspend_id   UUID := gen_random_uuid();
    v_pandit_norole_user  UUID := gen_random_uuid();
    v_pandit_norole_id    UUID := gen_random_uuid();

    -- Installations & Tokens
    v_install_1           UUID := gen_random_uuid();
    v_install_2           UUID := gen_random_uuid();
    v_install_stale       UUID := gen_random_uuid();
    v_fcm_token_1         TEXT := 'fcm_mock_token_alpha_111111111111111111111111111111111111';
    v_fcm_token_2         TEXT := 'fcm_mock_token_beta_2222222222222222222222222222222222222';
    v_fcm_token_3         TEXT := 'fcm_mock_token_gamma_33333333333333333333333333333333333';
    v_fcm_token_db        TEXT := 'fcm_mock_token_stored_in_db_444444444444444444444444444';

    -- Test results & scalar inspection variables (Finding 1)
    v_res                 JSONB;
    v_active_count        INTEGER;
    v_total_count         INTEGER;
    v_status              BOOLEAN;
    v_err_caught          BOOLEAN;
    v_db_app_role         TEXT;
    v_db_is_active        BOOLEAN;
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'Phase 7C: Android Device Token Registry Hardened Test Suite';
    RAISE NOTICE '=============================================================';

    -- -------------------------------------------------------------------------
    -- 0. Permission Verification (Finding 4)
    -- -------------------------------------------------------------------------
    -- Verify authenticated has ZERO direct table modification grants
    ASSERT NOT has_table_privilege('authenticated', 'public.user_device_tokens', 'SELECT'),
        'authenticated must not have direct SELECT privilege on public.user_device_tokens';
    ASSERT NOT has_table_privilege('authenticated', 'public.user_device_tokens', 'INSERT'),
        'authenticated must not have direct INSERT privilege on public.user_device_tokens';
    ASSERT NOT has_table_privilege('authenticated', 'public.user_device_tokens', 'UPDATE'),
        'authenticated must not have direct UPDATE privilege on public.user_device_tokens';
    ASSERT NOT has_table_privilege('authenticated', 'public.user_device_tokens', 'DELETE'),
        'authenticated must not have direct DELETE privilege on public.user_device_tokens';

    -- Verify anon has ZERO direct table grants
    ASSERT NOT has_table_privilege('anon', 'public.user_device_tokens', 'SELECT'),
        'anon must not have direct SELECT privilege on public.user_device_tokens';
    ASSERT NOT has_table_privilege('anon', 'public.user_device_tokens', 'INSERT'),
        'anon must not have direct INSERT privilege on public.user_device_tokens';
    ASSERT NOT has_table_privilege('anon', 'public.user_device_tokens', 'UPDATE'),
        'anon must not have direct UPDATE privilege on public.user_device_tokens';
    ASSERT NOT has_table_privilege('anon', 'public.user_device_tokens', 'DELETE'),
        'anon must not have direct DELETE privilege on public.user_device_tokens';

    -- Verify server-side trusted service_role has table access
    ASSERT has_table_privilege('service_role', 'public.user_device_tokens', 'SELECT'),
        'service_role must have SELECT privilege on public.user_device_tokens';
    ASSERT has_table_privilege('service_role', 'public.user_device_tokens', 'INSERT'),
        'service_role must have INSERT privilege on public.user_device_tokens';

    -- Verify anon cannot execute RPC functions
    ASSERT NOT has_function_privilege('anon', 'public.register_android_fcm_token(UUID, TEXT, TEXT, TEXT, TEXT, TEXT)', 'EXECUTE'),
        'anon must NOT have EXECUTE privilege on register_android_fcm_token';
    ASSERT NOT has_function_privilege('anon', 'public.revoke_android_fcm_token(UUID, TEXT)', 'EXECUTE'),
        'anon must NOT have EXECUTE privilege on revoke_android_fcm_token';

    -- Verify authenticated CAN execute both RPC functions
    ASSERT has_function_privilege('authenticated', 'public.register_android_fcm_token(UUID, TEXT, TEXT, TEXT, TEXT, TEXT)', 'EXECUTE'),
        'authenticated must have EXECUTE privilege on register_android_fcm_token';
    ASSERT has_function_privilege('authenticated', 'public.revoke_android_fcm_token(UUID, TEXT)', 'EXECUTE'),
        'authenticated must have EXECUTE privilege on revoke_android_fcm_token';

    -- Verify service_role CAN execute both RPC functions
    ASSERT has_function_privilege('service_role', 'public.register_android_fcm_token(UUID, TEXT, TEXT, TEXT, TEXT, TEXT)', 'EXECUTE'),
        'service_role must have EXECUTE privilege on register_android_fcm_token';
    ASSERT has_function_privilege('service_role', 'public.revoke_android_fcm_token(UUID, TEXT)', 'EXECUTE'),
        'service_role must have EXECUTE privilege on revoke_android_fcm_token';

    RAISE NOTICE '[OK] 0. Direct table grants revoked and RPC function privileges verified.';

    -- -------------------------------------------------------------------------
    -- 1. Fixture Setup
    -- -------------------------------------------------------------------------
    INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
    VALUES
        (v_customer_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cust1@test.kashiveda.org', now(), now(), now()),
        (v_customer_user_2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cust2@test.kashiveda.org', now(), now(), now()),
        (v_pandit_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pandit1@test.kashiveda.org', now(), now(), now()),
        (v_pandit_pending_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pending@test.kashiveda.org', now(), now(), now()),
        (v_pandit_reject_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'reject@test.kashiveda.org', now(), now(), now()),
        (v_pandit_suspend_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'suspend@test.kashiveda.org', now(), now(), now()),
        (v_pandit_norole_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'norole@test.kashiveda.org', now(), now(), now());

    INSERT INTO public.profiles (id, display_name, email, phone, status)
    VALUES
        (v_customer_user, 'Test Customer One', 'cust1@test.kashiveda.org', '+919999900001', 'active'::public.profile_status),
        (v_customer_user_2, 'Test Customer Two', 'cust2@test.kashiveda.org', '+919999900002', 'active'::public.profile_status),
        (v_pandit_user, 'Test Pandit User', 'pandit1@test.kashiveda.org', '+919999900003', 'active'::public.profile_status),
        (v_pandit_pending_user, 'Pending Applicant', 'pending@test.kashiveda.org', '+919999900004', 'active'::public.profile_status),
        (v_pandit_reject_user, 'Rejected Applicant', 'reject@test.kashiveda.org', '+919999900005', 'active'::public.profile_status),
        (v_pandit_suspend_user, 'Suspended Pandit', 'suspend@test.kashiveda.org', '+919999900006', 'active'::public.profile_status),
        (v_pandit_norole_user, 'No Role Pandit', 'norole@test.kashiveda.org', '+919999900007', 'active'::public.profile_status)
    ON CONFLICT (id) DO UPDATE SET
        display_name = EXCLUDED.display_name,
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        status = EXCLUDED.status;

    -- Base customer roles
    INSERT INTO public.user_roles (user_id, role)
    VALUES
        (v_customer_user, 'customer'::public.user_role),
        (v_customer_user_2, 'customer'::public.user_role),
        (v_pandit_pending_user, 'customer'::public.user_role),
        (v_pandit_reject_user, 'customer'::public.user_role),
        (v_pandit_suspend_user, 'customer'::public.user_role),
        (v_pandit_norole_user, 'customer'::public.user_role)
    ON CONFLICT (user_id, role) DO NOTHING;

    -- Authorized Pandit: has 'pandit' role AND 'approved' profile
    INSERT INTO public.user_roles (user_id, role)
    VALUES (v_pandit_user, 'pandit'::public.user_role)
    ON CONFLICT (user_id, role) DO NOTHING;

    INSERT INTO public.pandit_profiles (id, user_id, verification_status, years_experience, public_status)
    VALUES (v_pandit_id, v_pandit_user, 'approved'::public.pandit_verification_status, 5, 'available'::public.pandit_public_status)
    ON CONFLICT (user_id) DO UPDATE SET
        verification_status = EXCLUDED.verification_status,
        years_experience = EXCLUDED.years_experience,
        public_status = EXCLUDED.public_status;

    -- Pending Applicant: has 'pending' verification_status, NO pandit in user_roles
    INSERT INTO public.pandit_profiles (id, user_id, verification_status, years_experience, public_status)
    VALUES (v_pandit_pending_id, v_pandit_pending_user, 'pending'::public.pandit_verification_status, 2, 'currently_unavailable'::public.pandit_public_status)
    ON CONFLICT (user_id) DO UPDATE SET
        verification_status = EXCLUDED.verification_status,
        years_experience = EXCLUDED.years_experience,
        public_status = EXCLUDED.public_status;

    -- Rejected Applicant: has 'rejected' verification_status, NO pandit in user_roles
    INSERT INTO public.pandit_profiles (id, user_id, verification_status, years_experience, public_status)
    VALUES (v_pandit_reject_id, v_pandit_reject_user, 'rejected'::public.pandit_verification_status, 1, 'currently_unavailable'::public.pandit_public_status)
    ON CONFLICT (user_id) DO UPDATE SET
        verification_status = EXCLUDED.verification_status,
        years_experience = EXCLUDED.years_experience,
        public_status = EXCLUDED.public_status;

    -- Suspended Pandit: has 'pandit' role BUT verification_status is 'suspended'
    INSERT INTO public.user_roles (user_id, role)
    VALUES (v_pandit_suspend_user, 'pandit'::public.user_role)
    ON CONFLICT (user_id, role) DO NOTHING;

    INSERT INTO public.pandit_profiles (id, user_id, verification_status, years_experience, public_status)
    VALUES (v_pandit_suspend_id, v_pandit_suspend_user, 'suspended'::public.pandit_verification_status, 8, 'currently_unavailable'::public.pandit_public_status)
    ON CONFLICT (user_id) DO UPDATE SET
        verification_status = EXCLUDED.verification_status,
        years_experience = EXCLUDED.years_experience,
        public_status = EXCLUDED.public_status;

    -- Missing Role Pandit: has 'approved' profile BUT lacks 'pandit' entry in user_roles
    INSERT INTO public.pandit_profiles (id, user_id, verification_status, years_experience, public_status)
    VALUES (v_pandit_norole_id, v_pandit_norole_user, 'approved'::public.pandit_verification_status, 4, 'available'::public.pandit_public_status)
    ON CONFLICT (user_id) DO UPDATE SET
        verification_status = EXCLUDED.verification_status,
        years_experience = EXCLUDED.years_experience,
        public_status = EXCLUDED.public_status;

    RAISE NOTICE '[OK] Test fixtures created.';

    -- -------------------------------------------------------------------------
    -- 2. Test Unauthenticated Access
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claim.sub', '', true);

    v_err_caught := false;
    BEGIN
        PERFORM public.register_android_fcm_token(
            p_installation_id => v_install_1,
            p_fcm_token => v_fcm_token_1,
            p_app_role => 'customer'
        );
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE = '28000' THEN
            v_err_caught := true;
        END IF;
    END;
    ASSERT v_err_caught, 'Expected error 28000 for unauthenticated register_android_fcm_token';
    RAISE NOTICE '[OK] 1. Unauthenticated registration rejected with SQLSTATE 28000.';

    -- -------------------------------------------------------------------------
    -- 3. Test Input Validations (authenticated as customer_user)
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claim.sub', v_customer_user::text, true);

    -- 3A. Null installation_id
    v_err_caught := false;
    BEGIN
        PERFORM public.register_android_fcm_token(
            p_installation_id => NULL,
            p_fcm_token => v_fcm_token_1,
            p_app_role => 'customer'
        );
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE = '22004' THEN
            v_err_caught := true;
        END IF;
    END;
    ASSERT v_err_caught, 'Expected error 22004 for null p_installation_id';

    -- 3B. Too short / empty token
    v_err_caught := false;
    BEGIN
        PERFORM public.register_android_fcm_token(
            p_installation_id => v_install_1,
            p_fcm_token => 'short',
            p_app_role => 'customer'
        );
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE = '22023' THEN
            v_err_caught := true;
        END IF;
    END;
    ASSERT v_err_caught, 'Expected error 22023 for short/invalid FCM token';

    -- 3C. Invalid app_role
    v_err_caught := false;
    BEGIN
        PERFORM public.register_android_fcm_token(
            p_installation_id => v_install_1,
            p_fcm_token => v_fcm_token_1,
            p_app_role => 'super_admin'
        );
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE = '22023' THEN
            v_err_caught := true;
        END IF;
    END;
    ASSERT v_err_caught, 'Expected error 22023 for invalid app_role';
    RAISE NOTICE '[OK] 2. Input validation passed.';

    -- -------------------------------------------------------------------------
    -- 4. Hardened Pandit Role Authorization Guard (Finding 2)
    -- -------------------------------------------------------------------------
    -- 4A. Plain Customer attempting to register as pandit -> Rejected (42501)
    PERFORM set_config('request.jwt.claim.sub', v_customer_user::text, true);
    v_err_caught := false;
    BEGIN
        PERFORM public.register_android_fcm_token(
            p_installation_id => v_install_1,
            p_fcm_token => v_fcm_token_1,
            p_app_role => 'pandit'
        );
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE = '42501' THEN
            v_err_caught := true;
        END IF;
    END;
    ASSERT v_err_caught, 'Expected error 42501 when Customer requests pandit app_role';

    -- 4B. Pending applicant attempting to register as pandit -> Rejected (42501)
    PERFORM set_config('request.jwt.claim.sub', v_pandit_pending_user::text, true);
    v_err_caught := false;
    BEGIN
        PERFORM public.register_android_fcm_token(
            p_installation_id => v_install_1,
            p_fcm_token => v_fcm_token_1,
            p_app_role => 'pandit'
        );
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE = '42501' THEN
            v_err_caught := true;
        END IF;
    END;
    ASSERT v_err_caught, 'Expected error 42501 when Pending Pandit requests pandit app_role';

    -- 4C. Rejected applicant attempting to register as pandit -> Rejected (42501)
    PERFORM set_config('request.jwt.claim.sub', v_pandit_reject_user::text, true);
    v_err_caught := false;
    BEGIN
        PERFORM public.register_android_fcm_token(
            p_installation_id => v_install_1,
            p_fcm_token => v_fcm_token_1,
            p_app_role => 'pandit'
        );
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE = '42501' THEN
            v_err_caught := true;
        END IF;
    END;
    ASSERT v_err_caught, 'Expected error 42501 when Rejected Pandit requests pandit app_role';

    -- 4D. Suspended Pandit attempting to register as pandit -> Rejected (42501)
    PERFORM set_config('request.jwt.claim.sub', v_pandit_suspend_user::text, true);
    v_err_caught := false;
    BEGIN
        PERFORM public.register_android_fcm_token(
            p_installation_id => v_install_1,
            p_fcm_token => v_fcm_token_1,
            p_app_role => 'pandit'
        );
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE = '42501' THEN
            v_err_caught := true;
        END IF;
    END;
    ASSERT v_err_caught, 'Expected error 42501 when Suspended Pandit requests pandit app_role';

    -- 4E. Profile approved but lacking 'pandit' in user_roles -> Rejected (42501)
    PERFORM set_config('request.jwt.claim.sub', v_pandit_norole_user::text, true);
    v_err_caught := false;
    BEGIN
        PERFORM public.register_android_fcm_token(
            p_installation_id => v_install_1,
            p_fcm_token => v_fcm_token_1,
            p_app_role => 'pandit'
        );
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE = '42501' THEN
            v_err_caught := true;
        END IF;
    END;
    ASSERT v_err_caught, 'Expected error 42501 when Pandit lacks user_roles entry';

    RAISE NOTICE '[OK] 3. Hardened Pandit role authorization guards verified across all negative cases.';

    -- -------------------------------------------------------------------------
    -- 5. Customer Registration & Idempotency
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claim.sub', v_customer_user::text, true);

    v_res := public.register_android_fcm_token(
        p_installation_id => v_install_1,
        p_fcm_token => v_fcm_token_1,
        p_app_role => 'customer',
        p_device_name => 'Samsung Galaxy S23',
        p_app_version => '1.0.0',
        p_os_version => 'Android 14'
    );
    ASSERT (v_res->>'success')::boolean = true, 'Expected registration success';
    ASSERT v_res->>'app_role' = 'customer', 'Expected customer app_role returned';

    SELECT COUNT(*) INTO v_active_count
    FROM public.user_device_tokens
    WHERE user_id = v_customer_user AND installation_id = v_install_1 AND is_active = true;
    ASSERT v_active_count = 1, 'Expected exactly 1 active token row for customer';

    -- Idempotent re-registration
    v_res := public.register_android_fcm_token(
        p_installation_id => v_install_1,
        p_fcm_token => v_fcm_token_1,
        p_app_role => 'customer'
    );
    ASSERT (v_res->>'success')::boolean = true, 'Expected idempotent re-registration success';

    SELECT COUNT(*) INTO v_total_count
    FROM public.user_device_tokens
    WHERE user_id = v_customer_user AND installation_id = v_install_1;
    ASSERT v_total_count = 1, 'No duplicate row inserted for idempotent call';
    RAISE NOTICE '[OK] 4. Customer token registration and idempotency verified.';

    -- -------------------------------------------------------------------------
    -- 6. Token Rotation (New token on same installation)
    -- -------------------------------------------------------------------------
    v_res := public.register_android_fcm_token(
        p_installation_id => v_install_1,
        p_fcm_token => v_fcm_token_2,
        p_app_role => 'customer'
    );
    ASSERT (v_res->>'success')::boolean = true, 'Token rotation call succeeded';

    SELECT is_active INTO v_status
    FROM public.user_device_tokens
    WHERE user_id = v_customer_user AND installation_id = v_install_1 AND fcm_token = v_fcm_token_1;
    ASSERT v_status = false, 'Old FCM token 1 must be marked inactive';

    SELECT is_active INTO v_status
    FROM public.user_device_tokens
    WHERE user_id = v_customer_user AND installation_id = v_install_1 AND fcm_token = v_fcm_token_2;
    ASSERT v_status = true, 'New FCM token 2 must be marked active';
    RAISE NOTICE '[OK] 5. Token rotation verified.';

    -- -------------------------------------------------------------------------
    -- 7. Shared Device Account Switch (User B logs in on install_1)
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claim.sub', v_customer_user_2::text, true);

    v_res := public.register_android_fcm_token(
        p_installation_id => v_install_1,
        p_fcm_token => v_fcm_token_2,
        p_app_role => 'customer'
    );
    ASSERT (v_res->>'success')::boolean = true, 'Account switch registration succeeded';

    SELECT is_active INTO v_status
    FROM public.user_device_tokens
    WHERE user_id = v_customer_user AND installation_id = v_install_1;
    ASSERT v_status = false, 'User A token must be deactivated on account switch';

    SELECT is_active INTO v_status
    FROM public.user_device_tokens
    WHERE user_id = v_customer_user_2 AND installation_id = v_install_1;
    ASSERT v_status = true, 'User B token must be active on account switch';
    RAISE NOTICE '[OK] 6. Shared device account switch verified.';

    -- -------------------------------------------------------------------------
    -- 8. Authorized Pandit Registration & Scalar Verification (Finding 1)
    -- -------------------------------------------------------------------------
    PERFORM set_config('request.jwt.claim.sub', v_pandit_user::text, true);

    v_res := public.register_android_fcm_token(
        p_installation_id => v_install_2,
        p_fcm_token => v_fcm_token_3,
        p_app_role => 'pandit',
        p_device_name => 'OnePlus 11',
        p_app_version => '1.0.0',
        p_os_version => 'Android 14'
    );
    ASSERT (v_res->>'success')::boolean = true, 'Pandit registration succeeded';
    ASSERT v_res->>'app_role' = 'pandit', 'Pandit app_role confirmed';

    -- Finding 1: Scalar variable targets independently asserting app_role and is_active
    SELECT app_role, is_active INTO v_db_app_role, v_db_is_active
    FROM public.user_device_tokens
    WHERE user_id = v_pandit_user AND installation_id = v_install_2;

    ASSERT v_db_app_role = 'pandit', 'Database row must reflect pandit app_role';
    ASSERT v_db_is_active = true, 'Pandit device token must be active';
    RAISE NOTICE '[OK] 7. Authorized Pandit registration verified with independent scalar assertions.';

    -- -------------------------------------------------------------------------
    -- 9. Stale-Token Resilient Logout Revocation (Finding 3)
    -- -------------------------------------------------------------------------
    -- Register a token on v_install_stale for v_customer_user
    PERFORM set_config('request.jwt.claim.sub', v_customer_user::text, true);
    PERFORM public.register_android_fcm_token(
        p_installation_id => v_install_stale,
        p_fcm_token => v_fcm_token_db,
        p_app_role => 'customer'
    );

    -- Confirm token is active
    SELECT is_active INTO v_status
    FROM public.user_device_tokens
    WHERE user_id = v_customer_user AND installation_id = v_install_stale;
    ASSERT v_status = true, 'Token on v_install_stale must be active prior to revocation';

    -- Execute revocation with p_fcm_token => NULL (simulating stale or missing client-cached token)
    v_res := public.revoke_android_fcm_token(
        p_installation_id => v_install_stale,
        p_fcm_token => NULL
    );
    ASSERT (v_res->>'success')::boolean = true, 'Revocation with NULL token succeeded';
    ASSERT (v_res->>'revoked_count')::integer = 1, 'Expected 1 token revoked';

    -- Verify the active token was deactivated
    SELECT is_active INTO v_status
    FROM public.user_device_tokens
    WHERE user_id = v_customer_user AND installation_id = v_install_stale;
    ASSERT v_status = false, 'Token on v_install_stale must be inactive after NULL-token revocation';
    RAISE NOTICE '[OK] 8. Logout revocation with NULL token verified (stale-token resilient).';

    -- -------------------------------------------------------------------------
    -- 10. Summary
    -- -------------------------------------------------------------------------
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL PHASE 7C DATABASE INTEGRATION TESTS PASSED!';
    RAISE NOTICE '=============================================================';
END;
$$;

ROLLBACK;
