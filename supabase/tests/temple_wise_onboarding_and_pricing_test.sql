-- =============================================================================
-- Test Script: temple_wise_onboarding_and_pricing_test.sql
-- Description: Comprehensive SQL-level verification test suite for Migration 092
--              (Temple-Wise Puja Pricing and Onboarding Engine - Refined Phase 1).
--
-- Safety Guarantees:
--   - Executed inside an explicit transaction block that rolls back (BEGIN ... ROLLBACK).
--   - ZERO persistent state or production mutation.
--   - Can be executed in Supabase SQL Editor or psql against any PostgreSQL database.
--
-- Test Coverage:
--   1.  Home-only base offering.
--   2.  Remote-only base offering.
--   3.  Home + Remote base offering.
--   4.  Temple-only base offering with all scalar prices NULL.
--   5.  Multiple temples with different prices for the same Puja.
--   6.  Temple-only application submission.
--   7.  Home/Remote application submission with no Temple Puja.
--   8.  Mixed Home + Temple offering.
--   9.  Invalid temple UUID in temple_offerings.
--   10. Unselected temple in JSONB temple_offerings.
--   11. Unselected Puja in JSONB temple_offerings.
--   12. Puja without Temple mode in temple_offerings.
--   13. String instead of numeric price in temple_offerings.
--   14. Zero and negative prices in temple_offerings.
--   15. Missing required price for selected puja offering.
--   16. Inactive temple rejection.
--   17. Inactive Puja catalog entry rejection.
--   18. Selected temple with empty or missing offerings rejection.
--   19. Main approval creates pending associations with correct application provenance.
--   20. Main approval does not insert live temple offerings prematurely.
--   21. Approval of Temple A transfers only Temple A's staged prices.
--   22. Temple B remains pending and unbookable.
--   23. Association rejection deactivates live offerings without deleting pricing history.
--   24. CRITICAL: Reapproval preserves Pandit-owned price (4,500) over stale staged price (3,100).
--   25. Repeated approval calls do not duplicate records or overwrite live prices.
--   26. Application provenance prevents cross-application or cross-Pandit transfer.
--   27. Home/Remote booking does not use Temple prices.
--   28. Temple booking does not use Home/Remote prices.
--   29. RLS: Pandit owner write succeeds on approved active association.
--   30. RLS: Non-owner Pandit write is denied.
--   31. Rollback atomicity test: Transaction rolls back association status when transfer fails.
-- =============================================================================

BEGIN;

DO $$
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'Starting Migration 092 Refined Pricing SQL Test Suite';
    RAISE NOTICE '=============================================================';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 1: Apply Migration 092 DDL, RLS & Function Definitions
-- -----------------------------------------------------------------------------

ALTER TABLE public.pandit_applications
ADD COLUMN IF NOT EXISTS temple_offerings JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.pandit_temples
ADD COLUMN IF NOT EXISTS originating_application_id UUID 
    REFERENCES public.pandit_applications(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_pandit_temples_originating_app
    ON public.pandit_temples(originating_application_id)
    WHERE originating_application_id IS NOT NULL;

ALTER TABLE public.pandit_puja_services
DROP CONSTRAINT IF EXISTS chk_pandit_puja_services_at_least_one_mode;

-- Align RLS policies: remove public.is_admin() direct write bypass
DROP POLICY IF EXISTS "ptpo_insert_pandit" ON public.pandit_temple_puja_offerings;
CREATE POLICY "ptpo_insert_pandit"
    ON public.pandit_temple_puja_offerings FOR INSERT
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.pandit_profiles pp
            WHERE pp.id = pandit_temple_puja_offerings.pandit_id 
              AND pp.user_id = auth.uid()
        )
        AND EXISTS (
            SELECT 1 FROM public.pandit_temples pt
            WHERE pt.pandit_id = pandit_temple_puja_offerings.pandit_id
              AND pt.temple_id = pandit_temple_puja_offerings.temple_id
              AND pt.status = 'approved'::public.pandit_temple_association_status
              AND pt.is_active = true
        )
        AND EXISTS (
            SELECT 1 FROM public.pandit_puja_services pps
            WHERE pps.pandit_id = pandit_temple_puja_offerings.pandit_id
              AND pps.puja_service_id = pandit_temple_puja_offerings.puja_service_id
              AND pps.is_active = true
        )
        AND EXISTS (
            SELECT 1 FROM public.puja_services ps
            WHERE ps.id = pandit_temple_puja_offerings.puja_service_id
              AND ps.is_active = true
              AND 'temple'::public.service_mode = ANY(ps.allowed_modes)
        )
    );

DROP POLICY IF EXISTS "ptpo_update_pandit" ON public.pandit_temple_puja_offerings;
CREATE POLICY "ptpo_update_pandit"
    ON public.pandit_temple_puja_offerings FOR UPDATE
    USING (
        EXISTS (
            SELECT 1 FROM public.pandit_profiles pp
            WHERE pp.id = pandit_temple_puja_offerings.pandit_id 
              AND pp.user_id = auth.uid()
        )
        AND EXISTS (
            SELECT 1 FROM public.pandit_temples pt
            WHERE pt.pandit_id = pandit_temple_puja_offerings.pandit_id
              AND pt.temple_id = pandit_temple_puja_offerings.temple_id
              AND pt.status = 'approved'::public.pandit_temple_association_status
              AND pt.is_active = true
        )
        AND EXISTS (
            SELECT 1 FROM public.pandit_puja_services pps
            WHERE pps.pandit_id = pandit_temple_puja_offerings.pandit_id
              AND pps.puja_service_id = pandit_temple_puja_offerings.puja_service_id
              AND pps.is_active = true
        )
        AND EXISTS (
            SELECT 1 FROM public.puja_services ps
            WHERE ps.id = pandit_temple_puja_offerings.puja_service_id
              AND ps.is_active = true
              AND 'temple'::public.service_mode = ANY(ps.allowed_modes)
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.pandit_profiles pp
            WHERE pp.id = pandit_temple_puja_offerings.pandit_id 
              AND pp.user_id = auth.uid()
        )
        AND EXISTS (
            SELECT 1 FROM public.pandit_temples pt
            WHERE pt.pandit_id = pandit_temple_puja_offerings.pandit_id
              AND pt.temple_id = pandit_temple_puja_offerings.temple_id
              AND pt.status = 'approved'::public.pandit_temple_association_status
              AND pt.is_active = true
        )
        AND EXISTS (
            SELECT 1 FROM public.pandit_puja_services pps
            WHERE pps.pandit_id = pandit_temple_puja_offerings.pandit_id
              AND pps.puja_service_id = pandit_temple_puja_offerings.puja_service_id
              AND pps.is_active = true
        )
        AND EXISTS (
            SELECT 1 FROM public.puja_services ps
            WHERE ps.id = pandit_temple_puja_offerings.puja_service_id
              AND ps.is_active = true
              AND 'temple'::public.service_mode = ANY(ps.allowed_modes)
        )
    );

-- -----------------------------------------------------------------------------
-- SECTION 2: Test Harness Setup & Assertions
-- -----------------------------------------------------------------------------

DO $$
DECLARE
    v_admin_id UUID := '11111111-1111-1111-1111-111111111111'::uuid;
    v_applicant_1_id UUID := '22222222-2222-2222-2222-222222222222'::uuid;
    v_applicant_2_id UUID := '33333333-3333-3333-3333-333333333333'::uuid;
    v_customer_id UUID := '44444444-4444-4444-4444-444444444444'::uuid;

    v_temple_active_1 UUID := '55555555-5555-5555-5555-555555555551'::uuid;
    v_temple_active_2 UUID := '55555555-5555-5555-5555-555555555552'::uuid;
    v_temple_inactive UUID := '55555555-5555-5555-5555-555555555553'::uuid;

    v_puja_all_modes UUID := '66666666-6666-6666-6666-666666666661'::uuid;
    v_puja_temple_only UUID := '66666666-6666-6666-6666-666666666662'::uuid;
    v_puja_home_remote UUID := '66666666-6666-6666-6666-666666666663'::uuid;
    v_puja_inactive UUID := '66666666-6666-6666-6666-666666666664'::uuid;

    v_app_id UUID;
    v_res JSONB;
    v_pandit_1_id UUID;
    v_pandit_2_id UUID;
    v_assoc_1_id UUID;
    v_assoc_2_id UUID;
    v_ptpo_price NUMERIC;
    v_ptpo_count INTEGER;
    v_err_caught BOOLEAN;
    v_pps_record RECORD;
BEGIN
    RAISE NOTICE '--- Initializing Test Fixtures ---';

    -- 1. Create auth users & profiles
    INSERT INTO auth.users (id, email)
    VALUES 
        (v_admin_id, 'test_admin_092@kashiveda.internal'),
        (v_applicant_1_id, 'pandit_app_1@kashiveda.internal'),
        (v_applicant_2_id, 'pandit_app_2@kashiveda.internal'),
        (v_customer_id, 'customer_092@kashiveda.internal')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.profiles (id, phone, display_name, status)
    VALUES 
        (v_admin_id, '+919999000001', 'Test Admin User', 'active'),
        (v_applicant_1_id, '+919999000002', 'Acharya Ramakant Sharma', 'active'),
        (v_applicant_2_id, '+919999000003', 'Pandit Vishwanath Shastri', 'active'),
        (v_customer_id, '+919999000004', 'Test Devotee Customer', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name;

    INSERT INTO public.user_roles (user_id, role, assigned_by)
    VALUES 
        (v_admin_id, 'admin', v_admin_id),
        (v_applicant_1_id, 'customer', v_admin_id),
        (v_applicant_2_id, 'customer', v_admin_id),
        (v_customer_id, 'customer', v_admin_id)
    ON CONFLICT (user_id, role) DO NOTHING;

    -- 2. Create test temples
    INSERT INTO public.temples (id, name, city, is_active)
    VALUES 
        (v_temple_active_1, 'Kashi Vishwanath Mandir', 'Varanasi', true),
        (v_temple_active_2, 'Sankat Mochan Mandir', 'Varanasi', true),
        (v_temple_inactive, 'Ancient Inactive Mandir', 'Varanasi', false)
    ON CONFLICT (id) DO UPDATE SET is_active = EXCLUDED.is_active;

    -- 3. Create test puja services catalog
    INSERT INTO public.puja_services (id, name, description, default_duration_minutes, allowed_modes, is_active)
    VALUES 
        (v_puja_all_modes, 'Maha Rudrabhishek', 'Sacred Vedic Shiva Abhishekam', 90, ARRAY['home', 'temple', 'remote']::public.service_mode[], true),
        (v_puja_temple_only, 'Ganga Temple Aarti Archana', 'Ghat Temple Sanctum Aarti', 45, ARRAY['temple']::public.service_mode[], true),
        (v_puja_home_remote, 'Navagraha Shanti Homa', 'Personal Home Planetary Healing', 120, ARRAY['home', 'remote']::public.service_mode[], true),
        (v_puja_inactive, 'Obsolete Archived Ritual', 'Inactive ritual for testing', 30, ARRAY['home', 'temple']::public.service_mode[], false)
    ON CONFLICT (id) DO UPDATE SET is_active = EXCLUDED.is_active, allowed_modes = EXCLUDED.allowed_modes;

    RAISE NOTICE 'Fixtures initialized successfully.';

    -- =========================================================================
    -- TEST 1: Home-only base offering
    -- =========================================================================
    PERFORM set_config('request.jwt.claim.sub', v_applicant_1_id::text, true);

    v_app_id := gen_random_uuid();
    INSERT INTO public.pandit_applications (
        id, user_id, full_name, primary_city, years_experience, languages,
        documents, selected_puja_ids, puja_prices, status
    ) VALUES (
        v_app_id, v_applicant_1_id, 'Acharya Ramakant Sharma', 'Varanasi', 12, ARRAY['Hindi', 'Sanskrit'],
        jsonb_build_array(
            jsonb_build_object('document_type', 'identity_proof', 'storage_path', 'applications/' || v_applicant_1_id || '/id.pdf'),
            jsonb_build_object('document_type', 'vedic_qualification', 'storage_path', 'applications/' || v_applicant_1_id || '/vedic.pdf')
        ),
        ARRAY[v_puja_home_remote],
        jsonb_build_object(v_puja_home_remote::text, jsonb_build_object('home', 2100)),
        'draft'
    );

    v_res := public.submit_pandit_application(v_app_id);
    IF (v_res->>'success')::boolean IS NOT TRUE OR v_res->>'status' <> 'submitted' THEN
        RAISE EXCEPTION 'Test 1 Failed: Home-only application submission rejected.';
    END IF;
    RAISE NOTICE 'Test 1 Passed: Home-only application submitted successfully.';

    -- =========================================================================
    -- TEST 2: Remote-only base offering
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        puja_prices = jsonb_build_object(v_puja_home_remote::text, jsonb_build_object('remote', 1500))
    WHERE id = v_app_id;

    v_res := public.submit_pandit_application(v_app_id);
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 2 Failed: Remote-only application submission rejected.';
    END IF;
    RAISE NOTICE 'Test 2 Passed: Remote-only application submitted successfully.';

    -- =========================================================================
    -- TEST 3: Home + Remote base offering
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        puja_prices = jsonb_build_object(v_puja_home_remote::text, jsonb_build_object('home', 2500, 'remote', 1800))
    WHERE id = v_app_id;

    v_res := public.submit_pandit_application(v_app_id);
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 3 Failed: Home + Remote application submission rejected.';
    END IF;
    RAISE NOTICE 'Test 3 Passed: Home + Remote application submitted successfully.';

    -- =========================================================================
    -- TEST 4 & 6: Temple-only base offering with all scalar prices NULL & submission
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_temple_only],
        selected_temple_ids = ARRAY[v_temple_active_1],
        puja_prices = jsonb_build_object(v_puja_temple_only::text, '{}'::jsonb),
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(v_puja_temple_only::text, 1100)
        )
    WHERE id = v_app_id;

    v_res := public.submit_pandit_application(v_app_id);
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 4/6 Failed: Temple-only application submission rejected.';
    END IF;
    RAISE NOTICE 'Test 4 & 6 Passed: Temple-only application submitted with all scalar prices NULL.';

    -- =========================================================================
    -- TEST 5: Multiple temples with different prices for the same Puja
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_all_modes],
        selected_temple_ids = ARRAY[v_temple_active_1, v_temple_active_2],
        puja_prices = jsonb_build_object(v_puja_all_modes::text, jsonb_build_object('home', 2100, 'remote', 1500)),
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(v_puja_all_modes::text, 3100),
            v_temple_active_2::text, jsonb_build_object(v_puja_all_modes::text, 4100)
        )
    WHERE id = v_app_id;

    v_res := public.submit_pandit_application(v_app_id);
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 5 Failed: Multi-temple differential pricing rejected.';
    END IF;
    RAISE NOTICE 'Test 5 Passed: Multiple temples with independent prices (3100 and 4100) submitted.';

    -- =========================================================================
    -- TEST 7: Home/Remote application submission with no Temple Puja
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_home_remote],
        selected_temple_ids = '{}'::uuid[],
        temple_offerings = '{}'::jsonb,
        puja_prices = jsonb_build_object(v_puja_home_remote::text, jsonb_build_object('home', 2100))
    WHERE id = v_app_id;

    v_res := public.submit_pandit_application(v_app_id);
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 7 Failed: Home/Remote submission with no Temple Puja rejected.';
    END IF;
    RAISE NOTICE 'Test 7 Passed: Pure Home/Remote application with no Temple Puja submitted.';

    -- =========================================================================
    -- TEST 8: Mixed Home + Temple offering
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_all_modes],
        selected_temple_ids = ARRAY[v_temple_active_1],
        puja_prices = jsonb_build_object(v_puja_all_modes::text, jsonb_build_object('home', 2500)),
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(v_puja_all_modes::text, 3500)
        )
    WHERE id = v_app_id;

    v_res := public.submit_pandit_application(v_app_id);
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 8 Failed: Mixed Home + Temple offering rejected.';
    END IF;
    RAISE NOTICE 'Test 8 Passed: Mixed Home + Temple offering submitted.';

    -- =========================================================================
    -- TEST 9: Invalid temple UUID in temple_offerings
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_temple_ids = ARRAY[v_temple_active_1],
        temple_offerings = jsonb_build_object(
            'not-a-valid-uuid', jsonb_build_object(v_puja_all_modes::text, 2500)
        )
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 9 Failed: Invalid temple UUID was not rejected.';
    END IF;
    RAISE NOTICE 'Test 9 Passed: Invalid temple UUID correctly rejected.';

    -- =========================================================================
    -- TEST 10: Unselected temple in JSONB temple_offerings
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_temple_ids = ARRAY[v_temple_active_1],
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(v_puja_all_modes::text, 2500),
            v_temple_active_2::text, jsonb_build_object(v_puja_all_modes::text, 3500)
        )
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 10 Failed: Unselected temple in JSONB was not rejected.';
    END IF;
    RAISE NOTICE 'Test 10 Passed: Unselected temple in temple_offerings correctly rejected.';

    -- =========================================================================
    -- TEST 11: Unselected Puja in JSONB temple_offerings
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_all_modes],
        selected_temple_ids = ARRAY[v_temple_active_1],
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(v_puja_temple_only::text, 2500)
        )
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 11 Failed: Unselected Puja in JSONB was not rejected.';
    END IF;
    RAISE NOTICE 'Test 11 Passed: Unselected Puja in temple_offerings correctly rejected.';

    -- =========================================================================
    -- TEST 12: Puja without Temple mode in temple_offerings
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_home_remote],
        selected_temple_ids = ARRAY[v_temple_active_1],
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(v_puja_home_remote::text, 2500)
        )
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 12 Failed: Puja without Temple mode was not rejected.';
    END IF;
    RAISE NOTICE 'Test 12 Passed: Puja without Temple mode correctly rejected.';

    -- =========================================================================
    -- TEST 13: String instead of numeric price in temple_offerings
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_all_modes],
        selected_temple_ids = ARRAY[v_temple_active_1],
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(v_puja_all_modes::text, 'twenty-five-hundred')
        )
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 13 Failed: String price was not rejected.';
    END IF;
    RAISE NOTICE 'Test 13 Passed: String price correctly rejected.';

    -- =========================================================================
    -- TEST 14: Zero and negative prices in temple_offerings
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(v_puja_all_modes::text, 0)
        )
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 14 Failed: Zero price was not rejected.';
    END IF;

    UPDATE public.pandit_applications
    SET status = 'draft',
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(v_puja_all_modes::text, -500)
        )
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 14 Failed: Negative price was not rejected.';
    END IF;
    RAISE NOTICE 'Test 14 Passed: Zero and negative prices correctly rejected.';

    -- =========================================================================
    -- TEST 15: Missing required price for selected puja offering
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_all_modes],
        selected_temple_ids = '{}'::uuid[],
        puja_prices = '{}'::jsonb,
        temple_offerings = '{}'::jsonb
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 15 Failed: Missing required mode price was not rejected.';
    END IF;
    RAISE NOTICE 'Test 15 Passed: Missing mode price correctly rejected.';

    -- =========================================================================
    -- TEST 16: Inactive temple rejection
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_all_modes],
        selected_temple_ids = ARRAY[v_temple_inactive],
        temple_offerings = jsonb_build_object(
            v_temple_inactive::text, jsonb_build_object(v_puja_all_modes::text, 2100)
        )
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 16 Failed: Inactive temple was not rejected.';
    END IF;
    RAISE NOTICE 'Test 16 Passed: Inactive temple correctly rejected.';

    -- =========================================================================
    -- TEST 17: Inactive Puja catalog entry rejection
    -- =========================================================================
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_inactive],
        selected_temple_ids = '{}'::uuid[],
        puja_prices = jsonb_build_object(v_puja_inactive::text, jsonb_build_object('home', 2100)),
        temple_offerings = '{}'::jsonb
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 17 Failed: Inactive Puja was not rejected.';
    END IF;
    RAISE NOTICE 'Test 17 Passed: Inactive Puja catalog entry correctly rejected.';

    -- =========================================================================
    -- TEST 18: Selected temple with empty/missing offerings rejection (Clean contract)
    -- =========================================================================
    -- Applicant selects Temple 1, but leaves temple_offerings empty
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_all_modes],
        selected_temple_ids = ARRAY[v_temple_active_1],
        puja_prices = jsonb_build_object(v_puja_all_modes::text, jsonb_build_object('home', 2100)),
        temple_offerings = '{}'::jsonb
    WHERE id = v_app_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.submit_pandit_application(v_app_id);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 18 Failed: Selected temple with empty offerings was not rejected.';
    END IF;
    RAISE NOTICE 'Test 18 Passed: Selected temple with empty offerings correctly rejected.';

    -- =========================================================================
    -- TEST 19 & 20: Main approval creates pending associations with application provenance & NO premature live offerings
    -- =========================================================================
    -- Prepare valid comprehensive application for Applicant 1:
    -- Offering Puja 1 (Maha Rudrabhishek): Home = 2100, Temple 1 = 3100, Temple 2 = 3500
    -- Offering Puja 2 (Ganga Temple Aarti): Temple 1 = 1500 (Temple-only)
    UPDATE public.pandit_applications
    SET status = 'draft',
        selected_puja_ids = ARRAY[v_puja_all_modes, v_puja_temple_only],
        selected_temple_ids = ARRAY[v_temple_active_1, v_temple_active_2],
        puja_prices = jsonb_build_object(
            v_puja_all_modes::text, jsonb_build_object('home', 2100),
            v_puja_temple_only::text, '{}'::jsonb
        ),
        temple_offerings = jsonb_build_object(
            v_temple_active_1::text, jsonb_build_object(
                v_puja_all_modes::text, 3100,
                v_puja_temple_only::text, 1500
            ),
            v_temple_active_2::text, jsonb_build_object(
                v_puja_all_modes::text, 3500
            )
        )
    WHERE id = v_app_id;

    PERFORM public.submit_pandit_application(v_app_id);

    -- Switch auth context to Admin for approval
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

    v_res := public.approve_pandit_application(v_app_id);
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 19/20 Failed: Main application approval failed: %', v_res;
    END IF;

    v_pandit_1_id := (v_res->>'pandit_id')::uuid;

    -- Verify pandit_puja_services capabilities registered with temple_price = NULL
    SELECT * INTO v_pps_record 
    FROM public.pandit_puja_services 
    WHERE pandit_id = v_pandit_1_id AND puja_service_id = v_puja_temple_only;

    IF v_pps_record.is_active IS NOT TRUE OR v_pps_record.temple_price IS NOT NULL OR v_pps_record.home_price IS NOT NULL THEN
        RAISE EXCEPTION 'Test 19 Failed: Temple-only base capability does not have null scalar prices with is_active = true.';
    END IF;

    -- Verify pandit_temples associations created in 'pending' status with originating_application_id set
    SELECT id INTO v_assoc_1_id
    FROM public.pandit_temples
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1;

    SELECT id INTO v_assoc_2_id
    FROM public.pandit_temples
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_2;

    IF v_assoc_1_id IS NULL OR v_assoc_2_id IS NULL THEN
        RAISE EXCEPTION 'Test 19 Failed: Pending temple associations not created.';
    END IF;

    IF (SELECT status FROM public.pandit_temples WHERE id = v_assoc_1_id) <> 'pending'
       OR (SELECT originating_application_id FROM public.pandit_temples WHERE id = v_assoc_1_id) <> v_app_id THEN
        RAISE EXCEPTION 'Test 19 Failed: Association 1 status or originating_application_id mismatch.';
    END IF;

    -- Verify NO rows inserted into pandit_temple_puja_offerings prematurely
    SELECT COUNT(*) INTO v_ptpo_count
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_pandit_1_id;

    IF v_ptpo_count <> 0 THEN
        RAISE EXCEPTION 'Test 20 Failed: Offerings prematurely inserted into pandit_temple_puja_offerings (% rows).', v_ptpo_count;
    END IF;
    RAISE NOTICE 'Test 19 & 20 Passed: Main approval created pending associations with provenance; zero premature offerings.';

    -- =========================================================================
    -- TEST 21 & 22: Approval of Temple A transfers only Temple A's staged prices; Temple B remains pending
    -- =========================================================================
    v_res := public.admin_review_pandit_temple(v_assoc_1_id, 'approved');
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 21 Failed: admin_review_pandit_temple for Temple A failed: %', v_res;
    END IF;

    -- Verify Temple A offerings transferred
    SELECT temple_price INTO v_ptpo_price
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1 AND puja_service_id = v_puja_all_modes;

    IF v_ptpo_price <> 3100.00 THEN
        RAISE EXCEPTION 'Test 21 Failed: Temple A Puja 1 price expected 3100, got %', v_ptpo_price;
    END IF;

    SELECT temple_price INTO v_ptpo_price
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1 AND puja_service_id = v_puja_temple_only;

    IF v_ptpo_price <> 1500.00 THEN
        RAISE EXCEPTION 'Test 21 Failed: Temple A Temple-only Puja price expected 1500, got %', v_ptpo_price;
    END IF;

    -- Verify Temple B is STILL pending with ZERO live offerings
    IF (SELECT status FROM public.pandit_temples WHERE id = v_assoc_2_id) <> 'pending' THEN
        RAISE EXCEPTION 'Test 22 Failed: Temple B association is not pending.';
    END IF;

    SELECT COUNT(*) INTO v_ptpo_count
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_2;

    IF v_ptpo_count <> 0 THEN
        RAISE EXCEPTION 'Test 22 Failed: Temple B has % offerings but association is pending.', v_ptpo_count;
    END IF;
    RAISE NOTICE 'Test 21 & 22 Passed: Temple A transferred 2 offerings atomically; Temple B remained pending with 0 offerings.';

    -- =========================================================================
    -- TEST 23 & 24: CRITICAL REAPPROVAL INVARIANT:
    -- Approved -> Pandit updates to 4,500 -> Rejected -> Reapproved -> Price MUST remain 4,500!
    -- =========================================================================
    -- Step 1: Pandit manually updates price to 4,500 in Pandit Mode
    UPDATE public.pandit_temple_puja_offerings
    SET temple_price = 4500.00,
        updated_at = now()
    WHERE pandit_id = v_pandit_1_id 
      AND temple_id = v_temple_active_1 
      AND puja_service_id = v_puja_all_modes;

    -- Step 2: Admin rejects the association (e.g. temporary dispute or document issue)
    v_res := public.admin_review_pandit_temple(v_assoc_1_id, 'rejected', 'Temporary authority re-verification required.');
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 23 Failed: Rejection failed.';
    END IF;

    -- Verify offering was deactivated (is_active = false)
    IF (SELECT is_active FROM public.pandit_temple_puja_offerings WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1 AND puja_service_id = v_puja_all_modes) IS NOT FALSE THEN
        RAISE EXCEPTION 'Test 23 Failed: Offering was not deactivated upon association rejection.';
    END IF;

    -- Step 3: Admin reapproves the association.
    -- Staged application payload still has 3,100. The established Pandit price is 4,500.
    v_res := public.admin_review_pandit_temple(v_assoc_1_id, 'approved');
    IF (v_res->>'success')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 24 Failed: Reapproval failed: %', v_res;
    END IF;

    -- Step 4: Verify the price REMAINS 4,500 and is NOT overwritten with 3,100!
    SELECT temple_price INTO v_ptpo_price
    FROM public.pandit_temple_puja_offerings
    WHERE pandit_id = v_pandit_1_id 
      AND temple_id = v_temple_active_1 
      AND puja_service_id = v_puja_all_modes;

    IF v_ptpo_price <> 4500.00 THEN
        RAISE EXCEPTION 'Test 24 FAILED: Reapproval defect! Pandit price 4500 was overwritten by staged price %', v_ptpo_price;
    END IF;

    -- Verify offering was reactivated (is_active = true)
    IF (SELECT is_active FROM public.pandit_temple_puja_offerings WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1 AND puja_service_id = v_puja_all_modes) IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 24 Failed: Offering was not reactivated on reapproval.';
    END IF;
    RAISE NOTICE 'Test 23 & 24 Passed: Reapproval successfully reactivated offering and PRESERVED Pandit price (4,500).';

    -- =========================================================================
    -- TEST 25: Repeated approval calls are idempotent
    -- =========================================================================
    v_res := public.admin_review_pandit_temple(v_assoc_1_id, 'approved');
    IF (v_res->>'success')::boolean IS NOT TRUE OR (v_res->>'already_approved')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'Test 25 Failed: Repeated approval was not idempotent.';
    END IF;
    RAISE NOTICE 'Test 25 Passed: Repeated approval call exited idempotently.';

    -- =========================================================================
    -- TEST 26: Provenance prevents cross-application or cross-Pandit transfer
    -- =========================================================================
    INSERT INTO public.pandit_applications (
        id, user_id, full_name, primary_city, years_experience, languages,
        documents, selected_puja_ids, puja_prices, status
    ) VALUES (
        '99999999-9999-9999-9999-999999999999'::uuid, v_applicant_2_id, 'Pandit Vishwanath Shastri', 'Varanasi', 15, ARRAY['Hindi'],
        '[]'::jsonb, ARRAY[v_puja_all_modes], '{}'::jsonb, 'draft'
    ) ON CONFLICT (id) DO NOTHING;

    UPDATE public.pandit_temples
    SET originating_application_id = '99999999-9999-9999-9999-999999999999'::uuid,
        status = 'pending'
    WHERE id = v_assoc_2_id;

    v_err_caught := false;
    BEGIN
        PERFORM public.admin_review_pandit_temple(v_assoc_2_id, 'approved');
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Test 26 Failed: Tampered invalid application provenance was not rejected.';
    END IF;

    -- Restore association 2 provenance
    UPDATE public.pandit_temples
    SET originating_application_id = v_app_id,
        status = 'approved'
    WHERE id = v_assoc_2_id;
    RAISE NOTICE 'Test 26 Passed: Application provenance prevents cross-application transfer.';

    -- =========================================================================
    -- TEST 27 & 28: Mode isolation (Home/Remote cannot use Temple prices, Temple cannot use Home prices)
    -- =========================================================================
    IF (SELECT home_price FROM public.pandit_puja_services WHERE pandit_id = v_pandit_1_id AND puja_service_id = v_puja_temple_only) IS NOT NULL THEN
        RAISE EXCEPTION 'Test 27 Failed: Temple-only puja leaked a home price into pandit_puja_services.';
    END IF;

    IF (SELECT temple_price FROM public.pandit_puja_services WHERE pandit_id = v_pandit_1_id AND puja_service_id = v_puja_all_modes) IS NOT NULL THEN
        RAISE EXCEPTION 'Test 28 Failed: Puja 1 leaked a legacy global temple price into pandit_puja_services.';
    END IF;
    RAISE NOTICE 'Test 27 & 28 Passed: Mode pricing isolation verified across Home and Temple.';

    -- =========================================================================
    -- TEST 29 & 30: RLS Permissions: Pandit owner write succeeds; unauthorized Pandit write denied
    -- =========================================================================
    -- Switch to authenticated role so PostgreSQL enforces Row Level Security (superusers bypass RLS)
    PERFORM set_config('role', 'authenticated', true);

    -- Authenticate as Pandit 1 (owner of approved Temple 1 association):
    PERFORM set_config('request.jwt.claim.sub', v_applicant_1_id::text, true);

    -- Pandit 1 updates their own price
    UPDATE public.pandit_temple_puja_offerings
    SET temple_price = 4800.00,
        updated_at = now()
    WHERE pandit_id = v_pandit_1_id 
      AND temple_id = v_temple_active_1 
      AND puja_service_id = v_puja_all_modes;

    IF (SELECT temple_price FROM public.pandit_temple_puja_offerings WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1 AND puja_service_id = v_puja_all_modes) <> 4800.00 THEN
        RAISE EXCEPTION 'Test 29 Failed: Pandit owner was unable to update their own temple price.';
    END IF;
    RAISE NOTICE 'Test 29 Passed: Pandit owner pricing update succeeded under RLS.';

    -- Authenticate as Pandit 2 (unauthorized non-owner):
    PERFORM set_config('request.jwt.claim.sub', v_applicant_2_id::text, true);

    -- Pandit 2 attempts to tamper with Pandit 1's price
    UPDATE public.pandit_temple_puja_offerings
    SET temple_price = 100.00
    WHERE pandit_id = v_pandit_1_id 
      AND temple_id = v_temple_active_1 
      AND puja_service_id = v_puja_all_modes;

    -- Switch back to postgres superuser to inspect authoritative state
    PERFORM set_config('role', 'postgres', true);

    -- Price MUST remain 4800.00 (RLS prevents non-owner from updating)
    IF (SELECT temple_price FROM public.pandit_temple_puja_offerings WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1 AND puja_service_id = v_puja_all_modes) <> 4800.00 THEN
        RAISE EXCEPTION 'Test 30 Failed: Security failure! Non-owner Pandit was able to overwrite another Pandit price.';
    END IF;
    RAISE NOTICE 'Test 30 Passed: Non-owner Pandit write was denied under RLS.';

    -- =========================================================================
    -- TEST 31: Rollback Atomicity Test
    -- Proves that when price transfer encounters an invalid record (e.g. inactive catalog puja),
    -- NEITHER the association approval NOR the price transfer commits.
    -- =========================================================================
    PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

    DECLARE
        v_rollback_app_id UUID := gen_random_uuid();
        v_rollback_assoc_id UUID := gen_random_uuid();
        v_initial_status public.pandit_temple_association_status;
        v_after_status public.pandit_temple_association_status;
    BEGIN
        INSERT INTO public.pandit_applications (
            id, user_id, full_name, primary_city, years_experience, languages,
            documents, selected_puja_ids, selected_temple_ids, puja_prices, temple_offerings, status
        ) VALUES (
            v_rollback_app_id, v_applicant_1_id, 'Acharya Ramakant Sharma', 'Varanasi', 12, ARRAY['Hindi'],
            jsonb_build_array(
                jsonb_build_object('document_type', 'identity_proof', 'storage_path', 'applications/' || v_applicant_1_id || '/id.pdf'),
                jsonb_build_object('document_type', 'vedic_qualification', 'storage_path', 'applications/' || v_applicant_1_id || '/vedic.pdf')
            ),
            ARRAY[v_puja_all_modes],
            ARRAY[v_temple_active_1],
            jsonb_build_object(v_puja_all_modes::text, jsonb_build_object('home', 2100)),
            jsonb_build_object(v_temple_active_1::text, jsonb_build_object(v_puja_inactive::text, 1900)),
            'submitted'
        );

        INSERT INTO public.pandit_temples (
            id, pandit_id, temple_id, status, is_active, originating_application_id
        ) VALUES (
            v_rollback_assoc_id, v_pandit_1_id, v_temple_active_1, 'pending', true, v_rollback_app_id
        )
        ON CONFLICT (pandit_id, temple_id) DO UPDATE
        SET status = 'pending',
            originating_application_id = v_rollback_app_id;

        SELECT status INTO v_initial_status FROM public.pandit_temples WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1;

        v_err_caught := false;
        BEGIN
            PERFORM public.admin_review_pandit_temple(
                (SELECT id FROM public.pandit_temples WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1),
                'approved'
            );
        EXCEPTION WHEN OTHERS THEN
            v_err_caught := true;
        END;

        IF NOT v_err_caught THEN
            RAISE EXCEPTION 'Test 31 Failed: Invalid offering did not raise exception during admin_review_pandit_temple.';
        END IF;

        SELECT status INTO v_after_status FROM public.pandit_temples WHERE pandit_id = v_pandit_1_id AND temple_id = v_temple_active_1;

        IF v_after_status = 'approved' THEN
            RAISE EXCEPTION 'Test 31 Failed: Atomicity failure! Association status remained approved after price transfer failed.';
        END IF;

        IF EXISTS (SELECT 1 FROM public.pandit_temple_puja_offerings WHERE puja_service_id = v_puja_inactive) THEN
            RAISE EXCEPTION 'Test 31 Failed: Atomicity failure! Inactive puja offering was inserted.';
        END IF;
        RAISE NOTICE 'Test 31 Passed: Rollback atomicity verified (neither association approval nor price transfer committed).';
    END;

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'ALL 31 VERIFICATION SCENARIOS PASSED WITH ZERO FAILURES!';
    RAISE NOTICE '=============================================================';
END $$;

DO $$
BEGIN
    RAISE NOTICE 'Rolling back test transaction. Zero production mutation.';
END $$;

ROLLBACK;
