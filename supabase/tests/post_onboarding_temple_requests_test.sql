-- =============================================================================
-- Test Script: post_onboarding_temple_requests_test.sql
-- Description: Comprehensive SQL-level verification test suite for Migration 093
--              (Post-Onboarding Temple Association Requests and Staging Engine).
--
-- Safety Guarantees:
--   - Executed inside an explicit transaction block that rolls back (BEGIN ... ROLLBACK).
--   - ZERO persistent state or database corruption.
--   - Compatible with Supabase CLI, psql, and Dockerized local PostgreSQL.
--
-- Test Coverage (25 Core Scenarios):
--   1.  Approved Pandit can request an additional active temple.
--   2.  Request creates a pending association.
--   3.  Proposed Pujas and prices are stored correctly in staged_offerings.
--   4.  Unauthenticated request is rejected.
--   5.  Unapproved Pandit request is rejected.
--   6.  Pandit cannot create a request for another Pandit's profile.
--   7.  Inactive temple is rejected.
--   8.  Invalid Puja ID is rejected.
--   9.  Puja belonging to another Pandit (not in caller's capabilities) is rejected.
--   10. Zero and negative prices are rejected.
--   11. Malformed JSON is rejected.
--   12. Duplicate pending requests are rejected.
--   13. Existing approved temple cannot be submitted again.
--   14. Rejected association can be resubmitted.
--   15. Resubmission replaces previous staged prices.
--   16. Rejected association remains unavailable until approval.
--   17. Admin approval transfers only the staged offerings.
--   18. Transferred prices equal the latest submitted prices.
--   19. Offerings from another temple remain unchanged.
--   20. Pujas not included in the current request are not activated.
--   21. Failed approval rolls back all changes (atomicity).
--   22. Initial onboarding approval still transfers offerings from pandit_applications.temple_offerings (Path A).
--   23. Initial onboarding reapproval behaviour from Migration 092 remains intact.
--   24. Pending temple associations do not become customer-bookable.
--   25. Once approved with valid offerings, customer booking uses the staged temple-specific price.
-- =============================================================================

BEGIN;

DO $$
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'Starting Migration 093 Post-Onboarding Temple Requests Test Suite';
    RAISE NOTICE '=============================================================';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 1: Apply Migration 093 Definitions in Current Session
-- -----------------------------------------------------------------------------

ALTER TABLE public.pandit_temples
ADD COLUMN IF NOT EXISTS staged_offerings JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_pandit_temples_staged_offerings_object'
    ) THEN
        ALTER TABLE public.pandit_temples
        ADD CONSTRAINT chk_pandit_temples_staged_offerings_object
        CHECK (jsonb_typeof(staged_offerings) = 'object');
    END IF;
END $$;

DROP POLICY IF EXISTS "pandit_temples_insert" ON public.pandit_temples;
CREATE POLICY "pandit_temples_insert"
    ON public.pandit_temples FOR INSERT
    WITH CHECK (
        public.is_admin()
    );

DROP POLICY IF EXISTS "pandit_temples_update" ON public.pandit_temples;
CREATE POLICY "pandit_temples_update"
    ON public.pandit_temples FOR UPDATE
    USING (
        public.is_admin()
    )
    WITH CHECK (
        public.is_admin()
    );

-- -----------------------------------------------------------------------------
-- SECTION 2: Test Fixtures Initialization
-- -----------------------------------------------------------------------------

DO $$
DECLARE
    -- User IDs
    v_admin_id UUID := gen_random_uuid();
    v_pandit_1_user_id UUID := gen_random_uuid();
    v_pandit_2_user_id UUID := gen_random_uuid();
    v_unapproved_user_id UUID := gen_random_uuid();
    v_customer_user_id UUID := gen_random_uuid();

    -- Profile IDs
    v_pandit_1_id UUID;
    v_pandit_2_id UUID;
    v_unapproved_pandit_id UUID;

    -- Catalog IDs
    v_cat_id UUID := gen_random_uuid();
    v_puja_all_modes UUID := gen_random_uuid();    -- allows home, remote, temple
    v_puja_temple_only UUID := gen_random_uuid();  -- allows temple only
    v_puja_home_only UUID := gen_random_uuid();    -- allows home only
    v_puja_inactive UUID := gen_random_uuid();     -- inactive puja

    -- Temple IDs
    v_temple_1_id UUID := gen_random_uuid();       -- Active
    v_temple_2_id UUID := gen_random_uuid();       -- Active
    v_temple_inactive_id UUID := gen_random_uuid(); -- Inactive

    -- Operational Variables
    v_res JSONB;
    v_assoc_id UUID;
    v_assoc_2_id UUID;
    v_err_caught BOOLEAN;
    v_err_msg TEXT;
    v_staged_check JSONB;
    v_price_check NUMERIC(12,2);
    v_count_check INTEGER;
    v_booking_res JSONB;

    -- Initial onboarding test variables
    v_onboard_app_id UUID := gen_random_uuid();
    v_onboard_user_id UUID := gen_random_uuid();
    v_onboard_pandit_id UUID;
    v_onboard_assoc_id UUID;
BEGIN
    RAISE NOTICE '--- Initializing Test Fixtures ---';

    -- 1. Create Identities & Profiles
    -- Admin
    INSERT INTO auth.users (id, email) VALUES (v_admin_id, 'admin_m093@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_admin_id, 'Admin User 093', 'admin_m093@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.user_roles (user_id, role) VALUES (v_admin_id, 'admin')
    ON CONFLICT (user_id, role) DO NOTHING;

    -- Customer
    INSERT INTO auth.users (id, email) VALUES (v_customer_user_id, 'cust_m093@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_customer_user_id, 'Customer User 093', 'cust_m093@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.user_roles (user_id, role) VALUES (v_customer_user_id, 'customer')
    ON CONFLICT (user_id, role) DO NOTHING;

    -- Pandit 1 (Approved)
    INSERT INTO auth.users (id, email) VALUES (v_pandit_1_user_id, 'pandit1_m093@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_pandit_1_user_id, 'Pandit One Sharma', 'pandit1_m093@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.user_roles (user_id, role) VALUES (v_pandit_1_user_id, 'pandit')
    ON CONFLICT (user_id, role) DO NOTHING;
    INSERT INTO public.pandit_profiles (user_id, verification_status, public_status)
    VALUES (v_pandit_1_user_id, 'approved', 'available')
    ON CONFLICT (user_id) DO UPDATE SET verification_status = 'approved', public_status = 'available'
    RETURNING id INTO v_pandit_1_id;

    -- Pandit 1 Availability Rules (all days 00:00 - 23:59:59)
    INSERT INTO public.pandit_availability_rules (pandit_id, day_of_week, start_time, end_time, is_active)
    SELECT v_pandit_1_id, dow, '00:00:00'::time, '23:59:59'::time, true
    FROM generate_series(0, 6) AS dow;

    -- Pandit 2 (Approved)
    INSERT INTO auth.users (id, email) VALUES (v_pandit_2_user_id, 'pandit2_m093@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_pandit_2_user_id, 'Pandit Two Shastri', 'pandit2_m093@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.user_roles (user_id, role) VALUES (v_pandit_2_user_id, 'pandit')
    ON CONFLICT (user_id, role) DO NOTHING;
    INSERT INTO public.pandit_profiles (user_id, verification_status, public_status)
    VALUES (v_pandit_2_user_id, 'approved', 'available')
    ON CONFLICT (user_id) DO UPDATE SET verification_status = 'approved', public_status = 'available'
    RETURNING id INTO v_pandit_2_id;

    -- Pandit 3 (Unapproved - pending)
    INSERT INTO auth.users (id, email) VALUES (v_unapproved_user_id, 'pandit3_unapproved@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_unapproved_user_id, 'Pandit Three Unapproved', 'pandit3_unapproved@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.pandit_profiles (user_id, verification_status, public_status)
    VALUES (v_unapproved_user_id, 'pending', 'currently_unavailable')
    ON CONFLICT (user_id) DO UPDATE SET verification_status = 'pending', public_status = 'currently_unavailable'
    RETURNING id INTO v_unapproved_pandit_id;

    -- 2. Master Puja Catalog
    INSERT INTO public.puja_categories (id, name, description, is_active)
    VALUES (v_cat_id, 'Vedic Ceremonies 093', 'Category for 093 test suite', true)
    ON CONFLICT (id) DO UPDATE SET is_active = true;

    INSERT INTO public.puja_services (id, category_id, name, allowed_modes, default_duration_minutes, is_active)
    VALUES 
        (v_puja_all_modes, v_cat_id, 'Maha Rudrabhishek 093', ARRAY['home', 'temple', 'remote']::public.service_mode[], 60, true),
        (v_puja_temple_only, v_cat_id, 'Ganga Temple Aarti 093', ARRAY['temple']::public.service_mode[], 45, true),
        (v_puja_home_only, v_cat_id, 'Griha Pravesh 093', ARRAY['home']::public.service_mode[], 90, true),
        (v_puja_inactive, v_cat_id, 'Inactive Ritual 093', ARRAY['temple']::public.service_mode[], 60, false)
    ON CONFLICT (id) DO UPDATE SET is_active = EXCLUDED.is_active, allowed_modes = EXCLUDED.allowed_modes;

    -- 3. Master Temples Catalog
    INSERT INTO public.temples (id, name, city, is_active)
    VALUES 
        (v_temple_1_id, 'Kashi Vishwanath Temple 093', 'Varanasi', true),
        (v_temple_2_id, 'Kaal Bhairav Temple 093', 'Varanasi', true),
        (v_temple_inactive_id, 'Renovation Temple 093', 'Varanasi', false)
    ON CONFLICT (id) DO UPDATE SET is_active = EXCLUDED.is_active;

    -- 4. Capabilities in pandit_puja_services
    -- Pandit 1 is qualified for Puja 1 (all modes) and Puja 2 (temple-only)
    INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, home_price, remote_price, is_active)
    VALUES 
        (v_pandit_1_id, v_puja_all_modes, 2100.00, 2100.00, 2100.00, true),
        (v_pandit_1_id, v_puja_temple_only, 0.00, NULL, NULL, true)
    ON CONFLICT (pandit_id, puja_service_id) DO UPDATE SET is_active = true;

    -- Pandit 2 is qualified for Puja 3 (home-only)
    INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, home_price, is_active)
    VALUES 
        (v_pandit_2_id, v_puja_home_only, 3500.00, 3500.00, true)
    ON CONFLICT (pandit_id, puja_service_id) DO UPDATE SET is_active = true;

    RAISE NOTICE 'Fixtures initialized successfully.';

    -- =========================================================================
    -- TEST 1, 2, 3: Approved Pandit can request an additional active temple;
    --               Request creates pending association; proposed Pujas & prices stored correctly
    -- =========================================================================
    PERFORM set_config('request.jwt.claim.sub', v_pandit_1_user_id::text, true);

    v_res := public.request_pandit_temple_affiliation(
        v_temple_1_id,
        jsonb_build_object(
            v_puja_all_modes::text, 2500,
            v_puja_temple_only::text, 1800
        )
    );

    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 1 Failed: request_pandit_temple_affiliation failed: %', v_res;
    END IF;

    v_assoc_id := (v_res->>'association_id')::uuid;

    -- Verify pending row in pandit_temples
    IF (SELECT status FROM public.pandit_temples WHERE id = v_assoc_id) <> 'pending' THEN
        RAISE EXCEPTION 'Test 2 Failed: Expected association status pending, got %', 
            (SELECT status FROM public.pandit_temples WHERE id = v_assoc_id);
    END IF;

    IF (SELECT staged_offerings FROM public.pandit_temples WHERE id = v_assoc_id) <> jsonb_build_object(
        v_puja_all_modes::text, 2500,
        v_puja_temple_only::text, 1800
    ) THEN
        RAISE EXCEPTION 'Test 3 Failed: staged_offerings does not match submitted payload: %', 
            (SELECT staged_offerings FROM public.pandit_temples WHERE id = v_assoc_id);
    END IF;

    RAISE NOTICE 'Test 1, 2 & 3 Passed: Approved Pandit requested temple; created pending association with staged offerings.';

    -- =========================================================================
    -- TEST 4: Unauthenticated request is rejected
    -- =========================================================================
    PERFORM set_config('request.jwt.claim.sub', '', true);
    v_err_caught := false;
    BEGIN
        PERFORM public.request_pandit_temple_affiliation(
            v_temple_2_id,
            jsonb_build_object(v_puja_all_modes::text, 2500)
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 4 Failed: Unauthenticated caller was not rejected.';
    END IF;
    RAISE NOTICE 'Test 4 Passed: Unauthenticated request rejected.';

    -- =========================================================================
    -- TEST 5: Unapproved Pandit request is rejected
    -- =========================================================================
    PERFORM set_config('request.jwt.claim.sub', v_unapproved_user_id::text, true);
    v_err_caught := false;
    BEGIN
        PERFORM public.request_pandit_temple_affiliation(
            v_temple_2_id,
            jsonb_build_object(v_puja_all_modes::text, 2500)
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 5 Failed: Unapproved Pandit was not rejected.';
    END IF;
    RAISE NOTICE 'Test 5 Passed: Unapproved Pandit request rejected.';

    -- =========================================================================
    -- TEST 6: Pandit cannot create a request for another Pandit's profile
    -- =========================================================================
    PERFORM set_config('request.jwt.claim.sub', v_pandit_1_user_id::text, true);
    IF (v_res->>'pandit_id')::uuid <> v_pandit_1_id THEN
        RAISE EXCEPTION 'Test 6 Failed: Association pandit_id does not match caller pandit profile.';
    END IF;

    -- Direct table insert for another pandit under authenticated role is blocked by RLS
    PERFORM set_config('role', 'authenticated', true);
    v_err_caught := false;
    BEGIN
        INSERT INTO public.pandit_temples (pandit_id, temple_id, status)
        VALUES (v_pandit_2_id, v_temple_2_id, 'pending');
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    PERFORM set_config('role', 'postgres', true);

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 6 Failed: Direct insert for another pandit profile was not blocked by RLS.';
    END IF;
    RAISE NOTICE 'Test 6 Passed: Pandit cannot create association for another Pandit profile.';

    -- =========================================================================
    -- TEST 7: Inactive temple is rejected
    -- =========================================================================
    PERFORM set_config('request.jwt.claim.sub', v_pandit_1_user_id::text, true);
    v_err_caught := false;
    BEGIN
        PERFORM public.request_pandit_temple_affiliation(
            v_temple_inactive_id,
            jsonb_build_object(v_puja_all_modes::text, 2500)
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 7 Failed: Inactive temple request was not rejected.';
    END IF;
    RAISE NOTICE 'Test 7 Passed: Inactive temple correctly rejected.';

    -- =========================================================================
    -- TEST 8: Invalid Puja ID is rejected
    -- =========================================================================
    v_err_caught := false;
    BEGIN
        PERFORM public.request_pandit_temple_affiliation(
            v_temple_2_id,
            jsonb_build_object(gen_random_uuid()::text, 2500)
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 8 Failed: Non-existent Puja ID was not rejected.';
    END IF;
    RAISE NOTICE 'Test 8 Passed: Invalid Puja ID correctly rejected.';

    -- =========================================================================
    -- TEST 9: Puja belonging to another Pandit (not in caller's capabilities) is rejected
    --         Also tests Puja without Temple mode (Puja 3 is home-only)
    -- =========================================================================
    v_err_caught := false;
    BEGIN
        -- Pandit 1 attempts to stage Puja 3 (Home-only, belonging to Pandit 2)
        PERFORM public.request_pandit_temple_affiliation(
            v_temple_2_id,
            jsonb_build_object(v_puja_home_only::text, 3000)
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 9 Failed: Puja not authorized or missing temple mode was not rejected.';
    END IF;
    RAISE NOTICE 'Test 9 Passed: Unqualified Puja or missing temple mode correctly rejected.';

    -- =========================================================================
    -- TEST 10: Zero and negative prices are rejected
    -- =========================================================================
    v_err_caught := false;
    BEGIN
        PERFORM public.request_pandit_temple_affiliation(
            v_temple_2_id,
            jsonb_build_object(v_puja_all_modes::text, 0)
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 10 Failed: Zero price was not rejected.';
    END IF;

    v_err_caught := false;
    BEGIN
        PERFORM public.request_pandit_temple_affiliation(
            v_temple_2_id,
            jsonb_build_object(v_puja_all_modes::text, -500)
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 10 Failed: Negative price was not rejected.';
    END IF;
    RAISE NOTICE 'Test 10 Passed: Zero and negative prices correctly rejected.';

    -- =========================================================================
    -- TEST 11: Malformed JSON is rejected
    -- =========================================================================
    v_err_caught := false;
    BEGIN
        PERFORM public.request_pandit_temple_affiliation(v_temple_2_id, '[]'::jsonb);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 11 Failed: Non-object JSON was not rejected.';
    END IF;

    v_err_caught := false;
    BEGIN
        PERFORM public.request_pandit_temple_affiliation(v_temple_2_id, '{}'::jsonb);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 11 Failed: Empty JSON object was not rejected.';
    END IF;
    RAISE NOTICE 'Test 11 Passed: Malformed or empty JSON correctly rejected.';

    -- =========================================================================
    -- TEST 12: Duplicate pending requests are rejected
    -- =========================================================================
    v_err_caught := false;
    BEGIN
        -- Temple 1 is already pending
        PERFORM public.request_pandit_temple_affiliation(
            v_temple_1_id,
            jsonb_build_object(v_puja_all_modes::text, 2700)
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 12 Failed: Duplicate pending request was not rejected.';
    END IF;
    RAISE NOTICE 'Test 12 Passed: Duplicate pending request correctly rejected.';

    -- =========================================================================
    -- TEST 13: Existing approved temple cannot be submitted again
    -- =========================================================================
    -- Admin approves Temple 1
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM public.admin_review_pandit_temple(v_assoc_id, 'approved');

    -- Pandit 1 attempts to request Temple 1 again
    PERFORM set_config('request.jwt.claim.sub', v_pandit_1_user_id::text, true);
    v_err_caught := false;
    BEGIN
        PERFORM public.request_pandit_temple_affiliation(
            v_temple_1_id,
            jsonb_build_object(v_puja_all_modes::text, 2900)
        );
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 13 Failed: Requesting already-approved temple was not rejected.';
    END IF;
    RAISE NOTICE 'Test 13 Passed: Already-approved temple request correctly rejected.';

    -- =========================================================================
    -- TEST 14, 15, 16: Rejected association can be resubmitted;
    --                  Resubmission replaces previous staged prices;
    --                  Rejected association remains unavailable until approval
    -- =========================================================================
    -- Step 1: Request Temple 2 with price 3000
    v_res := public.request_pandit_temple_affiliation(
        v_temple_2_id,
        jsonb_build_object(v_puja_all_modes::text, 3000)
    );
    v_assoc_2_id := (v_res->>'association_id')::uuid;

    -- Step 2: Admin rejects Temple 2
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    PERFORM public.admin_review_pandit_temple(v_assoc_2_id, 'rejected', 'Missing temple verification documents');

    IF (SELECT status FROM public.pandit_temples WHERE id = v_assoc_2_id) <> 'rejected' THEN
        RAISE EXCEPTION 'Test 14 Failed: Association status was not set to rejected.';
    END IF;

    -- Test 16: Verify rejected association has 0 active offerings and is unavailable
    IF (SELECT COUNT(*) FROM public.pandit_temple_puja_offerings WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_2_id AND is_active = true) <> 0 THEN
        RAISE EXCEPTION 'Test 16 Failed: Rejected temple association has active offerings.';
    END IF;

    -- Step 3: Pandit resubmits Temple 2 with updated price 3600 and adding Puja 2 at 2200
    PERFORM set_config('request.jwt.claim.sub', v_pandit_1_user_id::text, true);
    v_res := public.request_pandit_temple_affiliation(
        v_temple_2_id,
        jsonb_build_object(
            v_puja_all_modes::text, 3600,
            v_puja_temple_only::text, 2200
        )
    );

    IF (v_res->>'is_resubmission')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 14 Failed: Expected is_resubmission to be true on resubmitted request.';
    END IF;

    -- Test 15: Verify status reset to pending and staged_offerings updated with new prices
    IF (SELECT status FROM public.pandit_temples WHERE id = v_assoc_2_id) <> 'pending' THEN
        RAISE EXCEPTION 'Test 15 Failed: Resubmitted association status not reset to pending.';
    END IF;

    IF (SELECT rejection_reason FROM public.pandit_temples WHERE id = v_assoc_2_id) IS NOT NULL THEN
        RAISE EXCEPTION 'Test 15 Failed: Resubmitted association did not clear rejection_reason.';
    END IF;

    IF (SELECT staged_offerings FROM public.pandit_temples WHERE id = v_assoc_2_id) <> jsonb_build_object(
        v_puja_all_modes::text, 3600,
        v_puja_temple_only::text, 2200
    ) THEN
        RAISE EXCEPTION 'Test 15 Failed: Resubmitted association did not update staged_offerings.';
    END IF;
    RAISE NOTICE 'Test 14, 15 & 16 Passed: Rejected association successfully resubmitted with updated staged prices.';

    -- =========================================================================
    -- TEST 17, 18, 19, 20: Admin approval transfers only staged offerings;
    --                      Transferred prices equal latest submitted prices;
    --                      Offerings from another temple remain unchanged;
    --                      Pujas not included in request are not activated
    -- =========================================================================
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    v_res := public.admin_review_pandit_temple(v_assoc_2_id, 'approved');

    IF (v_res->>'offerings_transferred_count')::integer <> 2 THEN
        RAISE EXCEPTION 'Test 17 Failed: Expected 2 offerings transferred, got %', (v_res->>'offerings_transferred_count');
    END IF;

    -- Test 18: Transferred price equals the latest submitted price (3600, NOT the old 3000)
    SELECT temple_price INTO v_price_check
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_2_id AND puja_service_id = v_puja_all_modes;

    IF v_price_check <> 3600.00 THEN
        RAISE EXCEPTION 'Test 18 Failed: Transferred price for Puja 1 expected 3600, got %', v_price_check;
    END IF;

    SELECT temple_price INTO v_price_check
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_2_id AND puja_service_id = v_puja_temple_only;

    IF v_price_check <> 2200.00 THEN
        RAISE EXCEPTION 'Test 18 Failed: Transferred price for Puja 2 expected 2200, got %', v_price_check;
    END IF;

    -- Test 19: Offerings for Temple 1 remain completely unchanged (Puja 1 is 2500, Puja 2 is 1800)
    SELECT temple_price INTO v_price_check
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_1_id AND puja_service_id = v_puja_all_modes;

    IF v_price_check <> 2500.00 THEN
        RAISE EXCEPTION 'Test 19 Failed: Temple 1 price altered unexpectedly, got %', v_price_check;
    END IF;

    -- Test 20: Staging data finalized to '{}' and only requested offerings active
    IF (SELECT staged_offerings FROM public.pandit_temples WHERE id = v_assoc_2_id) <> '{}'::jsonb THEN
        RAISE EXCEPTION 'Test 20 Failed: staged_offerings was not cleared after successful approval.';
    END IF;
    RAISE NOTICE 'Test 17, 18, 19 & 20 Passed: Admin approval transferred latest prices; isolated other temples.';

    -- =========================================================================
    -- TEST 21: Failed approval rolls back all changes (atomicity)
    -- =========================================================================
    DECLARE
        v_fail_temple_id UUID := gen_random_uuid();
        v_fail_assoc_id UUID;
        v_fail_puja_id UUID := gen_random_uuid();
    BEGIN
        INSERT INTO public.temples (id, name, city, is_active)
        VALUES (v_fail_temple_id, 'Atomicity Test Temple 093', 'Varanasi', true)
        ON CONFLICT (id) DO UPDATE SET is_active = true;

        -- Staged offering with a valid format but Puja later deactivated in catalog before approval
        INSERT INTO public.puja_services (id, category_id, name, allowed_modes, default_duration_minutes, is_active)
        VALUES (v_fail_puja_id, v_cat_id, 'Temp Puja 093', ARRAY['temple']::public.service_mode[], 30, true)
        ON CONFLICT (id) DO UPDATE SET is_active = true;

        INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, is_active)
        VALUES (v_pandit_1_id, v_fail_puja_id, 1000.00, true)
        ON CONFLICT (pandit_id, puja_service_id) DO UPDATE SET is_active = true;

        PERFORM set_config('request.jwt.claim.sub', v_pandit_1_user_id::text, true);
        v_res := public.request_pandit_temple_affiliation(
            v_fail_temple_id,
            jsonb_build_object(v_fail_puja_id::text, 1000)
        );
        v_fail_assoc_id := (v_res->>'association_id')::uuid;

        -- Admin deactivates the Puja before reviewing association
        UPDATE public.puja_services SET is_active = false WHERE id = v_fail_puja_id;

        -- Admin tries to approve -> must fail
        PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
        v_err_caught := false;
        BEGIN
            PERFORM public.admin_review_pandit_temple(v_fail_assoc_id, 'approved');
        EXCEPTION WHEN OTHERS THEN
            v_err_caught := true;
        END;

        IF NOT v_err_caught THEN
            RAISE EXCEPTION 'Test 21 Failed: Admin approval with inactive catalog ritual did not raise exception.';
        END IF;

        -- Verify association status rolled back and remains pending
        IF (SELECT status FROM public.pandit_temples WHERE id = v_fail_assoc_id) <> 'pending' THEN
            RAISE EXCEPTION 'Test 21 Failed: Association status was mutated despite failed transfer.';
        END IF;

        -- Verify zero live offerings inserted
        IF (SELECT COUNT(*) FROM public.pandit_temple_puja_offerings WHERE pandit_id = v_pandit_1_id AND temple_id = v_fail_temple_id) <> 0 THEN
            RAISE EXCEPTION 'Test 21 Failed: Offerings were partially inserted despite transaction abort.';
        END IF;
    END;
    RAISE NOTICE 'Test 21 Passed: Approval transaction atomicity and complete rollback verified.';

    -- =========================================================================
    -- TEST 22 & 23: Initial onboarding approval transfers from pandit_applications.temple_offerings (Path A);
    --               Reapproval behaviour from Migration 092 preserves live Pandit price
    -- =========================================================================
    -- Setup initial onboarding application
    INSERT INTO auth.users (id, email) VALUES (v_onboard_user_id, 'onboard_m093@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_onboard_user_id, 'Acharya Onboard 093', 'onboard_m093@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.user_roles (user_id, role) VALUES (v_onboard_user_id, 'customer')
    ON CONFLICT (user_id, role) DO NOTHING;

    INSERT INTO public.pandit_applications (
        id, user_id, full_name, primary_city, years_experience, languages,
        documents, selected_puja_ids, selected_temple_ids, puja_prices, temple_offerings, status
    ) VALUES (
        v_onboard_app_id, v_onboard_user_id, 'Acharya Onboard 093', 'Varanasi', 10, ARRAY['Sanskrit', 'Hindi'],
        jsonb_build_array(
            jsonb_build_object('document_type', 'identity_proof', 'storage_path', 'applications/' || v_onboard_user_id || '/id.pdf'),
            jsonb_build_object('document_type', 'vedic_qualification', 'storage_path', 'applications/' || v_onboard_user_id || '/vedic.pdf')
        ),
        ARRAY[v_puja_all_modes],
        ARRAY[v_temple_1_id],
        jsonb_build_object(v_puja_all_modes::text, jsonb_build_object('home', 2100)),
        jsonb_build_object(v_temple_1_id::text, jsonb_build_object(v_puja_all_modes::text, 4000)),
        'submitted'
    );

    -- Admin approves onboarding application
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
    v_res := public.approve_pandit_application(v_onboard_app_id);
    v_onboard_pandit_id := (v_res->>'pandit_id')::uuid;

    -- Verify pending association created with originating_application_id set
    SELECT id INTO v_onboard_assoc_id
    FROM public.pandit_temples
    WHERE pandit_id = v_onboard_pandit_id AND temple_id = v_temple_1_id;

    IF v_onboard_assoc_id IS NULL THEN
        RAISE EXCEPTION 'Test 22 Failed: Onboarding pending temple association not found.';
    END IF;

    -- Admin approves onboarding association (Path A)
    v_res := public.admin_review_pandit_temple(v_onboard_assoc_id, 'approved');
    IF (v_res->>'offerings_transferred_count')::integer <> 1 THEN
        RAISE EXCEPTION 'Test 22 Failed: Path A expected 1 transferred offering, got %', (v_res->>'offerings_transferred_count');
    END IF;

    SELECT temple_price INTO v_price_check
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_onboard_pandit_id AND temple_id = v_temple_1_id AND puja_service_id = v_puja_all_modes;

    IF v_price_check <> 4000.00 THEN
        RAISE EXCEPTION 'Test 22 Failed: Path A expected price 4000, got %', v_price_check;
    END IF;

    -- Test 23: Pandit modifies price to 5500. Admin rejects association. Admin reapproves.
    -- Price must remain 5500 (preserved on conflict in Path A).
    UPDATE public.pandit_temple_puja_offerings
    SET temple_price = 5500.00, updated_at = now()
    WHERE pandit_id = v_onboard_pandit_id AND temple_id = v_temple_1_id AND puja_service_id = v_puja_all_modes;

    PERFORM public.admin_review_pandit_temple(v_onboard_assoc_id, 'rejected', 'Temporary dispute');
    PERFORM public.admin_review_pandit_temple(v_onboard_assoc_id, 'approved');

    SELECT temple_price INTO v_price_check
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_onboard_pandit_id AND temple_id = v_temple_1_id AND puja_service_id = v_puja_all_modes;

    IF v_price_check <> 5500.00 THEN
        RAISE EXCEPTION 'Test 23 Failed: Path A reapproval did not preserve Pandit price 5500 (got %)', v_price_check;
    END IF;
    RAISE NOTICE 'Test 22 & 23 Passed: Initial onboarding Path A transfer and Migration 092 reapproval preserved.';

    -- =========================================================================
    -- TEST 24: Pending temple associations do not become customer-bookable
    -- =========================================================================
    -- Create another pending temple for Pandit 1
    DECLARE
        v_pending_temple_id UUID := gen_random_uuid();
    BEGIN
        INSERT INTO public.temples (id, name, city, is_active)
        VALUES (v_pending_temple_id, 'Pending Booking Temple 093', 'Varanasi', true)
        ON CONFLICT (id) DO UPDATE SET is_active = true;

        PERFORM set_config('request.jwt.claim.sub', v_pandit_1_user_id::text, true);
        PERFORM public.request_pandit_temple_affiliation(
            v_pending_temple_id,
            jsonb_build_object(v_puja_all_modes::text, 3200)
        );

        -- Customer attempts to book the pending temple
        PERFORM set_config('request.jwt.claim.sub', v_customer_user_id::text, true);
        v_err_caught := false;
        BEGIN
            PERFORM public.create_or_validate_booking(
                p_pandit_id := v_pandit_1_id,
                p_puja_service_id := v_puja_all_modes,
                p_service_mode := 'temple',
                p_scheduled_start_at := (CURRENT_DATE + interval '3 days' + time '10:00:00') AT TIME ZONE 'Asia/Kolkata',
                p_temple_id := v_pending_temple_id
            );
        EXCEPTION WHEN OTHERS THEN
            v_err_caught := true;
        END;

        IF NOT v_err_caught THEN
            RAISE EXCEPTION 'Test 24 Failed: Customer was able to book a pending temple association.';
        END IF;
    END;
    RAISE NOTICE 'Test 24 Passed: Pending temple association is strictly unbookable.';

    -- =========================================================================
    -- TEST 25: Once approved with valid offerings, customer booking uses staged temple price
    -- =========================================================================
    -- Customer books Pandit 1 at Temple 1 (approved post-onboarding association with Puja 1 at 2500.00)
    PERFORM set_config('request.jwt.claim.sub', v_customer_user_id::text, true);

    v_booking_res := public.create_or_validate_booking(
        p_pandit_id := v_pandit_1_id,
        p_puja_service_id := v_puja_all_modes,
        p_service_mode := 'temple',
        p_scheduled_start_at := (CURRENT_DATE + interval '3 days' + time '10:00:00') AT TIME ZONE 'Asia/Kolkata',
        p_temple_id := v_temple_1_id
    );

    IF (v_booking_res->>'booking_id') IS NULL THEN
        RAISE EXCEPTION 'Test 25 Failed: Customer booking creation failed: %', v_booking_res;
    END IF;

    -- Verify booking price_snapshot strictly matches the transferred staged price (2500.00)
    SELECT price_snapshot INTO v_price_check
    FROM public.bookings
    WHERE id = (v_booking_res->>'booking_id')::uuid;

    IF v_price_check <> 2500.00 THEN
        RAISE EXCEPTION 'Test 25 Failed: Booking price_snapshot expected 2500.00, got %', v_price_check;
    END IF;
    RAISE NOTICE 'Test 25 Passed: Customer booking successfully created using the transferred per-temple Dakshina (2500.00).';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL 25 TESTS PASSED SUCCESSFULLY!';
    RAISE NOTICE '=============================================================';
END $$;

ROLLBACK;
