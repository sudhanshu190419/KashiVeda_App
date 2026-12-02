-- =============================================================================
-- Migration: 093_post_onboarding_temple_requests.sql
-- Description: Post-onboarding temple association requests, staged temple offerings,
--              dedicated request RPC, and dual-path administrative approval engine.
--
-- Business Context:
--   Following Migration 092 (Temple-Wise Puja Pricing and Onboarding Engine),
--   onboarding allows Pandits to select temples and stage temple-specific Puja prices.
--   However, approved Pandits also need to request affiliations with additional temples
--   after initial onboarding from their Pandit Dashboard.
--
-- Core Architecture:
--   1. Staging Column on pandit_temples:
--      - Adds staged_offerings JSONB NOT NULL DEFAULT '{}'::jsonb to public.pandit_temples.
--      - Stores proposed Puja offerings and Dakshina prices while the affiliation is pending.
--      - Schema: { "<puja_service_uuid>": <numeric_price>, ... }
--   2. Direct Association Creation Restricted:
--      - Aligns RLS on public.pandit_temples so direct table INSERT and UPDATE by non-admins
--        are prohibited. Pandits must use the validated SECURITY DEFINER RPC.
--   3. Secure Dedicated Request RPC:
--      - public.request_pandit_temple_affiliation(p_temple_id UUID, p_staged_offerings JSONB)
--      - Validates caller authentication, Pandit profile approval status, temple active status,
--        and ensures every submitted Puja belongs to the Pandit's active capabilities, allows
--        'temple' mode, and carries a strictly positive Dakshina.
--      - Correctly handles new requests, rejects duplicate pending/approved requests, and supports
--        resubmission of rejected associations by resetting status, review metadata, and updating
--        staged offerings atomically.
--   4. Dual-Path Administrative Review Engine:
--      - Updates public.admin_review_pandit_temple(UUID, TEXT, TEXT).
--      - Path A (originating_application_id IS NOT NULL): Preserves Migration 092 onboarding transfer.
--      - Path B (originating_application_id IS NULL): Transfers offerings from pandit_temples.staged_offerings,
--        sets temple_price = EXCLUDED.temple_price (applying latest submitted price), deactivates
--        unrequested offerings for this temple, marks association approved, and clears staging data.
--      - Rejection safely deactivates active offerings and preserves rejection reasons.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Schema Extensions: Staged Offerings on Pandit-Temple Associations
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

COMMENT ON COLUMN public.pandit_temples.staged_offerings IS
    'Staged ritual offerings and proposed Dakshina prices for post-onboarding temple affiliation requests. Stored as {"<puja_service_id>": <price>}. Cleared upon administrative approval.';


-- -----------------------------------------------------------------------------
-- 2. Align RLS Policies on pandit_temples: Require Dedicated RPC for Affiliation Requests
-- -----------------------------------------------------------------------------

-- Restrict direct PostgREST table INSERTs to administrators.
-- Regular Pandits must use the SECURITY DEFINER RPC public.request_pandit_temple_affiliation()
-- which validates Pandit eligibility, temple status, capability registry, and staged pricing.
-- Initial onboarding associations are safely created by public.approve_pandit_application().
DROP POLICY IF EXISTS "pandit_temples_insert" ON public.pandit_temples;
CREATE POLICY "pandit_temples_insert"
    ON public.pandit_temples FOR INSERT
    WITH CHECK (
        public.is_admin()
    );

-- Restrict direct PostgREST table UPDATEs to administrators.
-- Pandits resubmitting rejected requests must use public.request_pandit_temple_affiliation().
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
-- 3. Dedicated Request RPC: public.request_pandit_temple_affiliation
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.request_pandit_temple_affiliation(
    p_temple_id UUID,
    p_staged_offerings JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_caller_id UUID;
    v_pandit RECORD;
    v_temple RECORD;
    v_existing_assoc RECORD;
    v_assoc_id UUID;
    v_is_resubmission BOOLEAN := false;
    v_puja_key TEXT;
    v_price_val JSONB;
    v_puja_id UUID;
    v_price NUMERIC(12,2);
    v_puja_rec RECORD;
    v_offering_count INTEGER := 0;
BEGIN
    -- 1. Authentication Check
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: Authentication required.';
    END IF;

    -- 2. Resolve & Validate Pandit Profile
    SELECT * INTO v_pandit
    FROM public.pandit_profiles
    WHERE user_id = v_caller_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pandit profile not found for authenticated user.';
    END IF;

    -- Verify Pandit account is approved
    IF v_pandit.verification_status <> 'approved'::public.pandit_verification_status THEN
        RAISE EXCEPTION 'Pandit profile is not approved (status: %). Only approved Pandits may request additional temple affiliations.',
            v_pandit.verification_status;
    END IF;

    -- Verify Profile is active
    IF EXISTS (
        SELECT 1 FROM public.profiles 
        WHERE id = v_caller_id AND status <> 'active'::public.profile_status
    ) THEN
        RAISE EXCEPTION 'User profile is not active.';
    END IF;

    -- 3. Temple Validation
    IF p_temple_id IS NULL THEN
        RAISE EXCEPTION 'Temple ID is mandatory.';
    END IF;

    SELECT * INTO v_temple
    FROM public.temples
    WHERE id = p_temple_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Temple not found with id: %', p_temple_id;
    END IF;

    IF v_temple.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'Temple "%" is inactive and cannot accept affiliation requests.', v_temple.name;
    END IF;

    -- 4. Staged Offerings Validation
    IF p_staged_offerings IS NULL 
       OR jsonb_typeof(p_staged_offerings) <> 'object' 
       OR p_staged_offerings = '{}'::jsonb THEN
        RAISE EXCEPTION 'At least one ritual offering with a positive Dakshina must be provided for a temple affiliation request.';
    END IF;

    FOR v_puja_key, v_price_val IN SELECT * FROM jsonb_each(p_staged_offerings) LOOP
        -- Validate UUID format
        IF v_puja_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            RAISE EXCEPTION 'Invalid ritual UUID in staged offerings: %', v_puja_key;
        END IF;
        v_puja_id := v_puja_key::uuid;

        -- Validate numeric price type
        IF jsonb_typeof(v_price_val) <> 'number' THEN
            RAISE EXCEPTION 'Invalid price type for ritual % in staged offerings: %', 
                v_puja_id, jsonb_typeof(v_price_val);
        END IF;

        BEGIN
            v_price := (v_price_val#>>'{}')::numeric;
        EXCEPTION WHEN OTHERS THEN
            RAISE EXCEPTION 'Invalid price amount for ritual % in staged offerings', v_puja_id;
        END;

        IF v_price <= 0 OR v_price > 9999999999.99 THEN
            RAISE EXCEPTION 'Price % for ritual % in staged offerings violates positive bounds', 
                v_price, v_puja_id;
        END IF;

        -- Verify Puja exists and is active in master catalog
        SELECT * INTO v_puja_rec 
        FROM public.puja_services 
        WHERE id = v_puja_id;

        IF NOT FOUND OR v_puja_rec.is_active IS NOT TRUE THEN
            RAISE EXCEPTION 'Ritual % is inactive or missing from master catalog', v_puja_id;
        END IF;

        -- Verify Puja catalog allows Temple mode
        IF NOT ('temple'::public.service_mode = ANY(v_puja_rec.allowed_modes)) THEN
            RAISE EXCEPTION 'Ritual "%" does not allow Temple mode', v_puja_rec.name;
        END IF;

        -- Verify active capability in pandit_puja_services for this Pandit
        IF NOT EXISTS (
            SELECT 1 FROM public.pandit_puja_services
            WHERE pandit_id = v_pandit.id
              AND puja_service_id = v_puja_id
              AND is_active = true
        ) THEN
            RAISE EXCEPTION 'Pandit is not authorized or qualified to offer ritual "%" (base capability is missing or inactive for this Pandit)', 
                v_puja_rec.name;
        END IF;

        v_offering_count := v_offering_count + 1;
    END LOOP;

    -- 5. Lock and Inspect Existing Association State
    SELECT * INTO v_existing_assoc
    FROM public.pandit_temples
    WHERE pandit_id = v_pandit.id
      AND temple_id = p_temple_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_existing_assoc.status = 'pending'::public.pandit_temple_association_status THEN
            RAISE EXCEPTION 'An affiliation request for temple "%" is already pending review.', v_temple.name;
        ELSIF v_existing_assoc.status = 'approved'::public.pandit_temple_association_status THEN
            RAISE EXCEPTION 'Affiliation with temple "%" is already approved. Offerings must be managed through the approved temple management dashboard.', v_temple.name;
        ELSIF v_existing_assoc.status = 'rejected'::public.pandit_temple_association_status THEN
            -- Resubmission: update the existing association row
            UPDATE public.pandit_temples
            SET status = 'pending'::public.pandit_temple_association_status,
                is_active = true,
                staged_offerings = p_staged_offerings,
                originating_application_id = NULL,
                rejection_reason = NULL,
                reviewed_by = NULL,
                reviewed_at = NULL,
                updated_at = now()
            WHERE id = v_existing_assoc.id
            RETURNING id INTO v_assoc_id;

            v_is_resubmission := true;
        ELSE
            RAISE EXCEPTION 'Unknown association status "%" for temple %', v_existing_assoc.status, v_temple.name;
        END IF;
    ELSE
        -- Brand new affiliation request
        INSERT INTO public.pandit_temples (
            pandit_id,
            temple_id,
            status,
            is_active,
            staged_offerings,
            originating_application_id,
            reviewed_by,
            reviewed_at,
            rejection_reason,
            created_at,
            updated_at
        ) VALUES (
            v_pandit.id,
            p_temple_id,
            'pending'::public.pandit_temple_association_status,
            true,
            p_staged_offerings,
            NULL,
            NULL,
            NULL,
            NULL,
            now(),
            now()
        )
        RETURNING id INTO v_assoc_id;

        v_is_resubmission := false;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'association_id', v_assoc_id,
        'pandit_id', v_pandit.id,
        'temple_id', p_temple_id,
        'status', 'pending',
        'is_resubmission', v_is_resubmission,
        'staged_offerings_count', v_offering_count
    );
END;
$$;

COMMENT ON FUNCTION public.request_pandit_temple_affiliation(UUID, JSONB) IS
    'Allows an approved Pandit to request affiliation with an additional temple, staging proposed Pujas and Dakshina prices.';

REVOKE ALL ON FUNCTION public.request_pandit_temple_affiliation(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_pandit_temple_affiliation(UUID, JSONB) TO authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 4. Dual-Path Administrative Review Engine: public.admin_review_pandit_temple
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_review_pandit_temple(
    p_association_id UUID,
    p_status TEXT,
    p_rejection_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_assoc RECORD;
    v_app RECORD;
    v_caller_id UUID;
    v_staged_temple_offerings JSONB;
    v_puja_key TEXT;
    v_price_val JSONB;
    v_puja_id UUID;
    v_price NUMERIC(12,2);
    v_puja_rec RECORD;
    v_transferred_count INTEGER := 0;
BEGIN
    -- 1. Administrator Authorization Check
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Administrator privileges required.';
    END IF;

    v_caller_id := auth.uid();

    IF p_status NOT IN ('approved', 'rejected') THEN
        RAISE EXCEPTION 'Invalid review status. Must be "approved" or "rejected".';
    END IF;

    IF p_status = 'rejected' AND (p_rejection_reason IS NULL OR trim(p_rejection_reason) = '') THEN
        RAISE EXCEPTION 'Rejection reason is mandatory when rejecting a temple association.';
    END IF;

    -- 2. Fetch and Lock Association Record
    SELECT * INTO v_assoc
    FROM public.pandit_temples
    WHERE id = p_association_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pandit temple association not found with id: %', p_association_id;
    END IF;

    -- 3. Handle Idempotent Re-review Check
    -- If already approved and review is 'approved', return immediately without re-importing
    IF v_assoc.status = 'approved'::public.pandit_temple_association_status AND p_status = 'approved' THEN
        RETURN jsonb_build_object(
            'success', true,
            'association_id', p_association_id,
            'status', 'approved',
            'already_approved', true,
            'offerings_transferred_count', 0,
            'message', 'Temple association has already been approved'
        );
    END IF;

    -- 4. Branch: APPROVED
    IF p_status = 'approved' THEN
        -- 4A: Update association status to approved
        UPDATE public.pandit_temples
        SET status = 'approved'::public.pandit_temple_association_status,
            is_active = true,
            rejection_reason = NULL,
            reviewed_by = v_caller_id,
            reviewed_at = now(),
            updated_at = now()
        WHERE id = p_association_id;

        -- 4B: Dual-Path Staged Offerings Transfer
        IF v_assoc.originating_application_id IS NOT NULL THEN
            -- =================================================================
            -- PATH A: Initial Onboarding Association (Migration 092 Engine)
            -- =================================================================
            SELECT * INTO v_app
            FROM public.pandit_applications
            WHERE id = v_assoc.originating_application_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Originating application % not found for association %', 
                    v_assoc.originating_application_id, p_association_id;
            END IF;

            -- Provenance isolation: verify application belongs to the same Pandit
            IF v_app.user_id <> (SELECT user_id FROM public.pandit_profiles WHERE id = v_assoc.pandit_id) THEN
                RAISE EXCEPTION 'Provenance security failure: Application applicant mismatch with pandit profile';
            END IF;

            -- Extract staged offerings specifically for this temple from application
            v_staged_temple_offerings := v_app.temple_offerings->v_assoc.temple_id::text;

            IF v_staged_temple_offerings IS NOT NULL 
               AND jsonb_typeof(v_staged_temple_offerings) = 'object' 
               AND v_staged_temple_offerings <> '{}'::jsonb THEN

                FOR v_puja_key, v_price_val IN SELECT * FROM jsonb_each(v_staged_temple_offerings) LOOP
                    IF v_puja_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                        RAISE EXCEPTION 'Invalid puja UUID in staged offerings for temple %: %', 
                            v_assoc.temple_id, v_puja_key;
                    END IF;
                    v_puja_id := v_puja_key::uuid;

                    IF jsonb_typeof(v_price_val) <> 'number' THEN
                        RAISE EXCEPTION 'Invalid price type for ritual % in staged offerings: %', 
                            v_puja_id, jsonb_typeof(v_price_val);
                    END IF;

                    BEGIN
                        v_price := (v_price_val#>>'{}')::numeric;
                    EXCEPTION WHEN OTHERS THEN
                        RAISE EXCEPTION 'Invalid price amount for ritual % in staged offerings', v_puja_id;
                    END;

                    IF v_price <= 0 OR v_price > 9999999999.99 THEN
                        RAISE EXCEPTION 'Price % for ritual % in staged offerings violates positive bounds', 
                            v_price, v_puja_id;
                    END IF;

                    -- Verify Puja exists, is active in master catalog, and allows Temple mode
                    SELECT * INTO v_puja_rec FROM public.puja_services WHERE id = v_puja_id;
                    IF NOT FOUND OR v_puja_rec.is_active IS NOT TRUE THEN
                        RAISE EXCEPTION 'Cannot transfer temple offering: Ritual % is inactive or missing from catalog', 
                            v_puja_id;
                    END IF;

                    IF NOT ('temple'::public.service_mode = ANY(v_puja_rec.allowed_modes)) THEN
                        RAISE EXCEPTION 'Cannot transfer temple offering: Ritual "%" does not allow Temple mode', 
                            v_puja_rec.name;
                    END IF;

                    -- Verify active base Puja capability exists in pandit_puja_services
                    IF NOT EXISTS (
                        SELECT 1 FROM public.pandit_puja_services
                        WHERE pandit_id = v_assoc.pandit_id
                          AND puja_service_id = v_puja_id
                          AND is_active = true
                    ) THEN
                        RAISE EXCEPTION 'Cannot transfer temple offering: Base ritual capability for "%" is not active for pandit %', 
                            v_puja_rec.name, v_assoc.pandit_id;
                    END IF;

                    -- Upsert into public.pandit_temple_puja_offerings
                    -- Invariant: For first-time approval, inserts staged price.
                    -- On conflict (reapproval or subsequent review), reactivates is_active = true
                    -- while strictly preserving the established Pandit's price (pandit_temple_puja_offerings.temple_price).
                    INSERT INTO public.pandit_temple_puja_offerings (
                        pandit_id,
                        temple_id,
                        puja_service_id,
                        temple_price,
                        currency,
                        is_active
                    ) VALUES (
                        v_assoc.pandit_id,
                        v_assoc.temple_id,
                        v_puja_id,
                        v_price,
                        'INR',
                        true
                    )
                    ON CONFLICT (pandit_id, temple_id, puja_service_id) DO UPDATE
                    SET is_active = true,
                        temple_price = pandit_temple_puja_offerings.temple_price,
                        updated_at = now();

                    v_transferred_count := v_transferred_count + 1;
                END LOOP;
            END IF;

        ELSE
            -- =================================================================
            -- PATH B: Post-Onboarding Temple Request (originating_application_id IS NULL)
            -- =================================================================
            v_staged_temple_offerings := v_assoc.staged_offerings;

            IF v_staged_temple_offerings IS NOT NULL 
               AND jsonb_typeof(v_staged_temple_offerings) = 'object' 
               AND v_staged_temple_offerings <> '{}'::jsonb THEN

                FOR v_puja_key, v_price_val IN SELECT * FROM jsonb_each(v_staged_temple_offerings) LOOP
                    IF v_puja_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                        RAISE EXCEPTION 'Invalid puja UUID in staged offerings for temple %: %', 
                            v_assoc.temple_id, v_puja_key;
                    END IF;
                    v_puja_id := v_puja_key::uuid;

                    IF jsonb_typeof(v_price_val) <> 'number' THEN
                        RAISE EXCEPTION 'Invalid price type for ritual % in staged offerings: %', 
                            v_puja_id, jsonb_typeof(v_price_val);
                    END IF;

                    BEGIN
                        v_price := (v_price_val#>>'{}')::numeric;
                    EXCEPTION WHEN OTHERS THEN
                        RAISE EXCEPTION 'Invalid price amount for ritual % in staged offerings', v_puja_id;
                    END;

                    IF v_price <= 0 OR v_price > 9999999999.99 THEN
                        RAISE EXCEPTION 'Price % for ritual % in staged offerings violates positive bounds', 
                            v_price, v_puja_id;
                    END IF;

                    -- Verify Puja exists, is active in master catalog, and allows Temple mode
                    SELECT * INTO v_puja_rec FROM public.puja_services WHERE id = v_puja_id;
                    IF NOT FOUND OR v_puja_rec.is_active IS NOT TRUE THEN
                        RAISE EXCEPTION 'Cannot transfer temple offering: Ritual % is inactive or missing from catalog', 
                            v_puja_id;
                    END IF;

                    IF NOT ('temple'::public.service_mode = ANY(v_puja_rec.allowed_modes)) THEN
                        RAISE EXCEPTION 'Cannot transfer temple offering: Ritual "%" does not allow Temple mode', 
                            v_puja_rec.name;
                    END IF;

                    -- Verify active base Puja capability exists in pandit_puja_services
                    IF NOT EXISTS (
                        SELECT 1 FROM public.pandit_puja_services
                        WHERE pandit_id = v_assoc.pandit_id
                          AND puja_service_id = v_puja_id
                          AND is_active = true
                    ) THEN
                        RAISE EXCEPTION 'Cannot transfer temple offering: Base ritual capability for "%" is not active for pandit %', 
                            v_puja_rec.name, v_assoc.pandit_id;
                    END IF;

                    -- Upsert into public.pandit_temple_puja_offerings
                    -- Invariant: For post-onboarding requests, the prices explicitly submitted
                    -- in the latest request are the proposed prices for this approval.
                    -- On conflict, updates temple_price = EXCLUDED.temple_price to reflect the latest agreed Dakshina.
                    INSERT INTO public.pandit_temple_puja_offerings (
                        pandit_id,
                        temple_id,
                        puja_service_id,
                        temple_price,
                        currency,
                        is_active
                    ) VALUES (
                        v_assoc.pandit_id,
                        v_assoc.temple_id,
                        v_puja_id,
                        v_price,
                        'INR',
                        true
                    )
                    ON CONFLICT (pandit_id, temple_id, puja_service_id) DO UPDATE
                    SET is_active = true,
                        temple_price = EXCLUDED.temple_price,
                        updated_at = now();

                    v_transferred_count := v_transferred_count + 1;
                END LOOP;

                -- Ensure ONLY the requested offerings become active for this specific temple
                UPDATE public.pandit_temple_puja_offerings
                SET is_active = false,
                    updated_at = now()
                WHERE pandit_id = v_assoc.pandit_id
                  AND temple_id = v_assoc.temple_id
                  AND puja_service_id NOT IN (
                      SELECT (jsonb_object_keys(v_assoc.staged_offerings))::uuid
                  );

                -- Finalize and clear staging data after successful atomic transfer
                UPDATE public.pandit_temples
                SET staged_offerings = '{}'::jsonb,
                    updated_at = now()
                WHERE id = p_association_id;
            END IF;
        END IF;

    -- 5. Branch: REJECTED
    ELSIF p_status = 'rejected' THEN
        -- 5A: Update association status to rejected
        UPDATE public.pandit_temples
        SET status = 'rejected'::public.pandit_temple_association_status,
            is_active = false,
            rejection_reason = trim(p_rejection_reason),
            reviewed_by = v_caller_id,
            reviewed_at = now(),
            updated_at = now()
        WHERE id = p_association_id;

        -- 5B: Deactivate any live offerings for this specific temple association
        -- Preserves pricing history without deleting records
        UPDATE public.pandit_temple_puja_offerings
        SET is_active = false,
            updated_at = now()
        WHERE pandit_id = v_assoc.pandit_id
          AND temple_id = v_assoc.temple_id
          AND is_active = true;
    END IF;

    -- 6. Audit Log
    INSERT INTO public.admin_audit_logs (
        actor_user_id,
        action,
        entity_type,
        entity_id,
        after_json
    ) VALUES (
        v_caller_id,
        'pandit_temple_reviewed',
        'pandit_temples',
        p_association_id::text,
        jsonb_build_object(
            'pandit_id', v_assoc.pandit_id,
            'temple_id', v_assoc.temple_id,
            'status', p_status,
            'originating_application_id', v_assoc.originating_application_id,
            'rejection_reason', CASE WHEN p_status = 'rejected' THEN trim(p_rejection_reason) ELSE NULL END,
            'offerings_transferred_count', v_transferred_count
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'association_id', p_association_id,
        'status', p_status,
        'offerings_transferred_count', v_transferred_count
    );
END;
$$;

COMMENT ON FUNCTION public.admin_review_pandit_temple(UUID, TEXT, TEXT) IS
    'Reviews a pandit temple association. Supports initial onboarding transfer (Path A) and post-onboarding staging transfer (Path B).';

REVOKE ALL ON FUNCTION public.admin_review_pandit_temple(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_pandit_temple(UUID, TEXT, TEXT) TO authenticated, service_role;
