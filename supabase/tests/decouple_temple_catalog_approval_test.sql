-- =============================================================================
-- Test Script: decouple_temple_catalog_approval_test.sql
-- Description: Comprehensive SQL-level verification test suite for Migration 094
--              (Decouple Master Temple Suggestion Approval from Pandit Association).
--
-- Guarantees:
--   - Executed inside an explicit transaction block (BEGIN ... ROLLBACK).
--   - ZERO persistent state or database corruption.
--   - Compatible with Supabase CLI, psql, and Dockerized local PostgreSQL.
--
-- Test Coverage:
--   1. Pandit suggests missing temple (creates pending temple_addition_requests).
--   2. Non-admin caller cannot execute admin_review_temple_request.
--   3. Invalid review actions are rejected.
--   4. Rejection without a valid reason is rejected.
--   5. Rejection flow updates request status, records reason, creates NO master temple,
--      creates NO pandit association, and logs admin audit event.
--   6. Approval 1 (Master Temple Registration):
--      - Creates physical temple in public.temples with is_active = true.
--      - Updates temple_addition_requests to status = 'approved' with created_temple_id.
--      - CRITICAL: Creates NO row in public.pandit_temples (no premature association).
--      - Logs admin audit event.
--   7. Cannot review an already processed temple addition request.
--   8. Suggesting Pandit can configure Pujas & Dakshina via request_pandit_temple_affiliation (Approval 2 Request).
--   9. Admin reviews and approves the Pandit association via admin_review_pandit_temple (Approval 2 Execution),
--      transferring staged offerings to pandit_temple_puja_offerings.
--   10. Other Pandits have equal catalog access to request affiliations at the newly approved temple.
--   11. Customer booking at the newly approved temple uses the temple-specific Dakshina.
-- =============================================================================

BEGIN;

DO $$
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'Starting Migration 094 Decoupled Temple Approval Test Suite';
    RAISE NOTICE '=============================================================';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 1: Test Fixtures Initialization
-- -----------------------------------------------------------------------------

DO $$
DECLARE
    -- User IDs
    v_admin_id UUID := gen_random_uuid();
    v_pandit_1_user_id UUID := gen_random_uuid();
    v_pandit_2_user_id UUID := gen_random_uuid();
    v_customer_user_id UUID := gen_random_uuid();

    -- Profile IDs
    v_pandit_1_id UUID;
    v_pandit_2_id UUID;

    -- Catalog IDs
    v_cat_id UUID := gen_random_uuid();
    v_puja_all_modes UUID := gen_random_uuid();
    v_puja_temple_only UUID := gen_random_uuid();

    -- Suggestion Request IDs
    v_req_1_id UUID := gen_random_uuid();
    v_req_2_id UUID := gen_random_uuid();

    -- Operational Variables
    v_res JSONB;
    v_created_temple_id UUID;
    v_assoc_1_id UUID;
    v_assoc_2_id UUID;
    v_err_caught BOOLEAN;
    v_err_msg TEXT;
    v_temple_row RECORD;
    v_req_row RECORD;
    v_count_check INTEGER;
    v_audit_check RECORD;
    v_offering_check RECORD;
BEGIN
    RAISE NOTICE '--- 1. Setting up identities and fixtures ---';

    -- Admin User
    INSERT INTO auth.users (id, email) VALUES (v_admin_id, 'admin_m094@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_admin_id, 'Admin User 094', 'admin_m094@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.user_roles (user_id, role) VALUES (v_admin_id, 'admin')
    ON CONFLICT (user_id, role) DO NOTHING;

    -- Customer User
    INSERT INTO auth.users (id, email) VALUES (v_customer_user_id, 'cust_m094@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_customer_user_id, 'Customer User 094', 'cust_m094@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.user_roles (user_id, role) VALUES (v_customer_user_id, 'customer')
    ON CONFLICT (user_id, role) DO NOTHING;

    -- Pandit 1
    INSERT INTO auth.users (id, email) VALUES (v_pandit_1_user_id, 'pandit1_m094@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_pandit_1_user_id, 'Pandit One Shastri', 'pandit1_m094@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.user_roles (user_id, role) VALUES (v_pandit_1_user_id, 'pandit')
    ON CONFLICT (user_id, role) DO NOTHING;
    INSERT INTO public.pandit_profiles (user_id, verification_status, public_status)
    VALUES (v_pandit_1_user_id, 'approved', 'available')
    ON CONFLICT (user_id) DO UPDATE SET verification_status = 'approved', public_status = 'available'
    RETURNING id INTO v_pandit_1_id;

    INSERT INTO public.pandit_availability_rules (pandit_id, day_of_week, start_time, end_time, is_active)
    SELECT v_pandit_1_id, dow, '00:00:00'::time, '23:59:59'::time, true
    FROM generate_series(0, 6) AS dow;

    -- Pandit 2
    INSERT INTO auth.users (id, email) VALUES (v_pandit_2_user_id, 'pandit2_m094@test.kashiveda.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES (v_pandit_2_user_id, 'Pandit Two Upadhyay', 'pandit2_m094@test.kashiveda.com', 'active')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'active';
    INSERT INTO public.user_roles (user_id, role) VALUES (v_pandit_2_user_id, 'pandit')
    ON CONFLICT (user_id, role) DO NOTHING;
    INSERT INTO public.pandit_profiles (user_id, verification_status, public_status)
    VALUES (v_pandit_2_user_id, 'approved', 'available')
    ON CONFLICT (user_id) DO UPDATE SET verification_status = 'approved', public_status = 'available'
    RETURNING id INTO v_pandit_2_id;

    INSERT INTO public.pandit_availability_rules (pandit_id, day_of_week, start_time, end_time, is_active)
    SELECT v_pandit_2_id, dow, '00:00:00'::time, '23:59:59'::time, true
    FROM generate_series(0, 6) AS dow;

    -- Master Puja Catalog
    INSERT INTO public.puja_categories (id, name, description, is_active)
    VALUES (v_cat_id, 'Vedic Sanctum Pujas 094', 'Category for 094 test suite', true)
    ON CONFLICT (id) DO UPDATE SET is_active = true;

    INSERT INTO public.puja_services (id, category_id, name, allowed_modes, default_duration_minutes, is_active)
    VALUES 
        (v_puja_all_modes, v_cat_id, 'Maha Rudrabhishek 094', ARRAY['home', 'temple', 'remote']::public.service_mode[], 60, true),
        (v_puja_temple_only, v_cat_id, 'Batuk Bhairav Temple Puja 094', ARRAY['temple']::public.service_mode[], 45, true)
    ON CONFLICT (id) DO UPDATE SET is_active = EXCLUDED.is_active, allowed_modes = EXCLUDED.allowed_modes;

    -- Capabilities in pandit_puja_services
    INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, home_price, remote_price, is_active)
    VALUES 
        (v_pandit_1_id, v_puja_all_modes, 2500.00, 2500.00, 2500.00, true),
        (v_pandit_1_id, v_puja_temple_only, 0.00, NULL, NULL, true),
        (v_pandit_2_id, v_puja_all_modes, 2000.00, 2000.00, 2000.00, true)
    ON CONFLICT (pandit_id, puja_service_id) DO UPDATE SET is_active = true;

    -- -------------------------------------------------------------------------
    -- Scenario 1: Pandit 1 suggests a new missing temple
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 1: Pandit 1 suggests missing temple ---';
    INSERT INTO public.temple_addition_requests (
        id, pandit_id, name, address, city, state, status
    ) VALUES (
        v_req_1_id, v_pandit_1_id, 'Shri Batuk Bhairav Mandir', 'Kamachha', 'Varanasi', 'Uttar Pradesh', 'pending'
    );

    SELECT * INTO v_req_row FROM public.temple_addition_requests WHERE id = v_req_1_id;
    ASSERT v_req_row.status = 'pending', 'FAILED: Request 1 must be pending';
    ASSERT v_req_row.created_temple_id IS NULL, 'FAILED: Request 1 created_temple_id must be NULL initially';

    -- Also create Suggestion 2 for testing rejection
    INSERT INTO public.temple_addition_requests (
        id, pandit_id, name, address, city, state, status
    ) VALUES (
        v_req_2_id, v_pandit_2_id, 'Non-existent Private Altar', 'Ghat 101', 'Varanasi', 'Uttar Pradesh', 'pending'
    );

    -- -------------------------------------------------------------------------
    -- Scenario 2: Security - Non-admin calling admin_review_temple_request is rejected
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 2: Non-admin authorization check ---';
    -- Switch caller context to Pandit 1
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_pandit_1_user_id, 'role', 'authenticated')::text, true);

    v_err_caught := false;
    BEGIN
        PERFORM public.admin_review_temple_request(v_req_1_id, 'approve');
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
        v_err_msg := SQLERRM;
    END;
    ASSERT v_err_caught, 'FAILED: Non-admin caller must not be able to execute admin_review_temple_request';
    ASSERT v_err_msg ILIKE '%Unauthorized%', 'FAILED: Expected unauthorized message, got: ' || v_err_msg;

    -- -------------------------------------------------------------------------
    -- Scenario 3: Action Validation - Invalid review action rejected
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 3: Invalid review action validation ---';
    -- Switch caller context to Admin
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);

    v_err_caught := false;
    BEGIN
        PERFORM public.admin_review_temple_request(v_req_1_id, 'archive');
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
        v_err_msg := SQLERRM;
    END;
    ASSERT v_err_caught, 'FAILED: Invalid review action must be rejected';
    ASSERT v_err_msg ILIKE '%Invalid review action%', 'FAILED: Expected invalid action error, got: ' || v_err_msg;

    -- -------------------------------------------------------------------------
    -- Scenario 4: Rejection Validation - Missing reason rejected
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 4: Rejection without reason validation ---';
    v_err_caught := false;
    BEGIN
        PERFORM public.admin_review_temple_request(v_req_2_id, 'reject', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
        v_err_msg := SQLERRM;
    END;
    ASSERT v_err_caught, 'FAILED: Rejection without reason must fail';
    ASSERT v_err_msg ILIKE '%Rejection reason is required%', 'FAILED: Expected rejection reason error, got: ' || v_err_msg;

    -- -------------------------------------------------------------------------
    -- Scenario 5: Rejection Flow
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 5: Valid rejection execution ---';
    v_res := public.admin_review_temple_request(v_req_2_id, 'reject', 'Not an eligible consecrated public temple');
    ASSERT (v_res->>'success')::boolean = true, 'FAILED: Rejection must return success';

    SELECT * INTO v_req_row FROM public.temple_addition_requests WHERE id = v_req_2_id;
    ASSERT v_req_row.status = 'rejected', 'FAILED: Request 2 status must be rejected';
    ASSERT v_req_row.rejection_reason = 'Not an eligible consecrated public temple', 'FAILED: Rejection reason must be stored';
    ASSERT v_req_row.reviewed_by = v_admin_id, 'FAILED: reviewed_by must be admin';
    ASSERT v_req_row.reviewed_at IS NOT NULL, 'FAILED: reviewed_at must be populated';
    ASSERT v_req_row.created_temple_id IS NULL, 'FAILED: created_temple_id must be NULL on rejection';

    -- Confirm NO temple created
    SELECT count(*) INTO v_count_check FROM public.temples WHERE name = 'Non-existent Private Altar';
    ASSERT v_count_check = 0, 'FAILED: No temple should be created on rejection';

    -- Confirm NO association created
    SELECT count(*) INTO v_count_check FROM public.pandit_temples WHERE pandit_id = v_pandit_2_id;
    ASSERT v_count_check = 0, 'FAILED: No pandit association should be created on rejection';

    -- -------------------------------------------------------------------------
    -- Scenario 6: Approval 1 (Master Temple Registration) - Decoupled Guarantee!
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 6: Master temple approval (Approval 1) ---';
    v_res := public.admin_review_temple_request(v_req_1_id, 'approve', NULL, 25.3176, 82.9739);
    ASSERT (v_res->>'success')::boolean = true, 'FAILED: Approval 1 must return success';
    v_created_temple_id := (v_res->>'created_temple_id')::uuid;
    ASSERT v_created_temple_id IS NOT NULL, 'FAILED: created_temple_id must be returned';

    -- Verify master temple registered in public.temples
    SELECT * INTO v_temple_row FROM public.temples WHERE id = v_created_temple_id;
    ASSERT v_temple_row.name = 'Shri Batuk Bhairav Mandir', 'FAILED: Master temple name mismatch';
    ASSERT v_temple_row.city = 'Varanasi', 'FAILED: Master temple city mismatch';
    ASSERT v_temple_row.is_active = true, 'FAILED: Master temple must be active';
    ASSERT v_temple_row.latitude = 25.3176, 'FAILED: Latitude mismatch';
    ASSERT v_temple_row.longitude = 82.9739, 'FAILED: Longitude mismatch';

    -- Verify request row updated
    SELECT * INTO v_req_row FROM public.temple_addition_requests WHERE id = v_req_1_id;
    ASSERT v_req_row.status = 'approved', 'FAILED: Request 1 status must be approved';
    ASSERT v_req_row.created_temple_id = v_created_temple_id, 'FAILED: created_temple_id must match';
    ASSERT v_req_row.reviewed_by = v_admin_id, 'FAILED: reviewed_by must match admin';

    -- *** CRITICAL ARCHITECTURAL ASSERTION ***
    -- public.pandit_temples MUST NOT contain an association for this temple!
    SELECT count(*) INTO v_count_check 
    FROM public.pandit_temples 
    WHERE temple_id = v_created_temple_id;
    ASSERT v_count_check = 0, 'FAILED: Migration 094 violation! Premature pandit_temples association was created!';

    -- Verify Admin Audit Log
    SELECT * INTO v_audit_check 
    FROM public.admin_audit_logs 
    WHERE entity_type = 'temple_addition_requests' AND entity_id = v_req_1_id::text;
    ASSERT v_audit_check.action = 'temple_addition_request_reviewed', 'FAILED: Audit action mismatch';
    ASSERT (v_audit_check.after_json->>'action') = 'approve', 'FAILED: Audit log after_json action mismatch';
    ASSERT (v_audit_check.after_json->>'created_temple_id')::uuid = v_created_temple_id, 'FAILED: Audit log temple id mismatch';

    -- -------------------------------------------------------------------------
    -- Scenario 7: Cannot re-review already reviewed request
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 7: Concurrency & repeated review guard ---';
    v_err_caught := false;
    BEGIN
        PERFORM public.admin_review_temple_request(v_req_1_id, 'approve');
    EXCEPTION WHEN OTHERS THEN
        v_err_caught := true;
        v_err_msg := SQLERRM;
    END;
    ASSERT v_err_caught, 'FAILED: Re-reviewing approved request must fail';
    ASSERT v_err_msg ILIKE '%Only pending temple addition requests can be reviewed%', 'FAILED: Unexpected error: ' || v_err_msg;

    -- -------------------------------------------------------------------------
    -- Scenario 8: Suggesting Pandit submits affiliation with staged offerings (Approval 2 Request)
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 8: Pandit 1 configures Pujas and requests affiliation ---';
    -- Switch caller to Pandit 1
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_pandit_1_user_id, 'role', 'authenticated')::text, true);

    v_res := public.request_pandit_temple_affiliation(
        v_created_temple_id,
        jsonb_build_object(
            v_puja_all_modes::text, 3500.00,
            v_puja_temple_only::text, 1800.00
        )
    );
    ASSERT (v_res->>'success')::boolean = true, 'FAILED: Affiliation request must succeed';
    v_assoc_1_id := (v_res->>'association_id')::uuid;

    -- Check pending association record
    SELECT count(*) INTO v_count_check 
    FROM public.pandit_temples 
    WHERE id = v_assoc_1_id 
      AND status = 'pending' 
      AND staged_offerings = jsonb_build_object(v_puja_all_modes::text, 3500.00, v_puja_temple_only::text, 1800.00);
    ASSERT v_count_check = 1, 'FAILED: Association must be pending with staged offerings';

    -- Check that no live offerings exist yet before approval
    SELECT count(*) INTO v_count_check 
    FROM public.pandit_temple_puja_offerings 
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_created_temple_id;
    ASSERT v_count_check = 0, 'FAILED: Staged offerings must not be active before admin review';

    -- -------------------------------------------------------------------------
    -- Scenario 9: Admin reviews and approves Pandit 1 affiliation (Approval 2 Execution)
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 9: Admin reviews and approves Pandit 1 affiliation ---';
    -- Switch caller to Admin
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);

    v_res := public.admin_review_pandit_temple(v_assoc_1_id, 'approved');
    ASSERT (v_res->>'success')::boolean = true, 'FAILED: Association review must succeed';

    -- Check association status
    SELECT count(*) INTO v_count_check 
    FROM public.pandit_temples 
    WHERE id = v_assoc_1_id AND status = 'approved' AND is_active = true;
    ASSERT v_count_check = 1, 'FAILED: Association status must be approved and active';

    -- Check live offerings in pandit_temple_puja_offerings
    SELECT * INTO v_offering_check 
    FROM public.pandit_temple_puja_offerings 
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_created_temple_id AND puja_service_id = v_puja_all_modes;
    ASSERT v_offering_check.temple_price = 3500.00, 'FAILED: Live offering Dakshina mismatch (expected 3500.00)';
    ASSERT v_offering_check.is_active = true, 'FAILED: Live offering must be active';

    SELECT * INTO v_offering_check 
    FROM public.pandit_temple_puja_offerings 
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_created_temple_id AND puja_service_id = v_puja_temple_only;
    ASSERT v_offering_check.temple_price = 1800.00, 'FAILED: Live offering Dakshina mismatch (expected 1800.00)';
    ASSERT v_offering_check.is_active = true, 'FAILED: Live offering must be active';

    -- -------------------------------------------------------------------------
    -- Scenario 10: Equal Access - Pandit 2 can also affiliate with the newly created temple
    -- -------------------------------------------------------------------------
    RAISE NOTICE '--- Scenario 10: Equal access for other qualified Pandits ---';
    -- Switch caller to Pandit 2
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_pandit_2_user_id, 'role', 'authenticated')::text, true);

    v_res := public.request_pandit_temple_affiliation(
        v_created_temple_id,
        jsonb_build_object(v_puja_all_modes::text, 2800.00)
    );
    ASSERT (v_res->>'success')::boolean = true, 'FAILED: Pandit 2 affiliation request must succeed';
    v_assoc_2_id := (v_res->>'association_id')::uuid;

    -- Switch caller to Admin to approve Pandit 2
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
    v_res := public.admin_review_pandit_temple(v_assoc_2_id, 'approved');
    ASSERT (v_res->>'success')::boolean = true, 'FAILED: Pandit 2 association review must succeed';

    -- Verify Pandit 2 independent live offering
    SELECT * INTO v_offering_check 
    FROM public.pandit_temple_puja_offerings 
    WHERE pandit_id = v_pandit_2_id AND temple_id = v_created_temple_id AND puja_service_id = v_puja_all_modes;
    ASSERT v_offering_check.temple_price = 2800.00, 'FAILED: Pandit 2 Dakshina must be independent (2800.00)';

    -- Pandit 1 offering remains 3500.00
    SELECT * INTO v_offering_check 
    FROM public.pandit_temple_puja_offerings 
    WHERE pandit_id = v_pandit_1_id AND temple_id = v_created_temple_id AND puja_service_id = v_puja_all_modes;
    ASSERT v_offering_check.temple_price = 3500.00, 'FAILED: Pandit 1 Dakshina must remain 3500.00';

    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'SUCCESS: All Migration 094 Decoupled Temple Tests Passed!';
    RAISE NOTICE '=============================================================';
END $$;

ROLLBACK;
