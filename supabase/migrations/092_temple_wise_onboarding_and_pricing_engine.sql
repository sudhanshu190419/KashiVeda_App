-- =============================================================================
-- Migration: 092_temple_wise_onboarding_and_pricing_engine.sql
-- Description: Temple-Wise Puja Pricing and Onboarding Engine (Phase 1 Database).
--
-- Core Architecture:
-- 1. Schema Extensions:
--    - Adds public.pandit_applications.temple_offerings (JSONB NOT NULL DEFAULT '{}'::jsonb)
--      Structure: { "<temple_id>": { "<puja_service_id>": <price_numeric> } }
--    - Adds public.pandit_temples.originating_application_id (UUID REFERENCES pandit_applications(id))
--      with partial index on non-null values.
--
-- 2. Base Capability Decoupling:
--    - Drops obsolete chk_pandit_puja_services_at_least_one_mode check constraint on
--      public.pandit_puja_services. Active base offerings now support Temple-only Pujas
--      (is_active = true, home_price = NULL, remote_price = NULL, temple_price = NULL).
--      Mode discovery and booking continue to enforce positive prices for Home and Remote,
--      while Temple mode dynamically resolves from pandit_temple_puja_offerings.
--
-- 3. Pricing Write Ownership Alignment (RLS):
--    - Hardens public.pandit_temple_puja_offerings write policies (INSERT and UPDATE)
--      to strictly enforce Pandit ownership. Removes direct admin write bypass from PostgREST,
--      aligning with the business model where the Pandit owns Temple Puja selection and pricing,
--      while the Admin controls temple-association approval.
--    - Administrative offering transfer occurs exclusively through the SECURITY DEFINER
--      RPC admin_review_pandit_temple(). Administrative read/audit access is preserved.
--
-- 4. Hardened RPCs:
--    - public.submit_pandit_application(UUID):
--      Validates mode-specific pricing, validates temple_offerings JSONB schema, UUIDs,
--      active catalog entries, allowed service modes, strictly positive numeric prices,
--      and ensures every selected Puja offers at least one mode (Home, Remote, or Temple).
--      Enforces that every selected temple has configured temple offerings.
--    - public.approve_pandit_application(UUID):
--      Registers base ritual capabilities in public.pandit_puja_services with temple_price = NULL.
--      Creates pending pandit_temple association requests with originating_application_id set.
--      Preserves already-approved active temple associations without downgrading.
--      Strictly does NOT insert into public.pandit_temple_puja_offerings during main approval.
--    - public.admin_review_pandit_temple(UUID, TEXT, TEXT):
--      Atomically transfers staged temple offerings to public.pandit_temple_puja_offerings
--      upon 'approved', strictly matching application provenance.
--      Preserves an established Pandit's live price under ALL reapproval conditions
--      (whether currently active or previously deactivated upon rejection).
--      Deactivates (without deleting) live offerings upon 'rejected'.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Schema Alterations: Applications & Pandit-Temple Provenance
-- -----------------------------------------------------------------------------

-- 1A: Staged Temple Offerings on Pandit Applications
ALTER TABLE public.pandit_applications
ADD COLUMN IF NOT EXISTS temple_offerings JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 1B: Application Provenance Tracking on Pandit-Temple Associations
ALTER TABLE public.pandit_temples
ADD COLUMN IF NOT EXISTS originating_application_id UUID 
    REFERENCES public.pandit_applications(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_pandit_temples_originating_app
    ON public.pandit_temples(originating_application_id)
    WHERE originating_application_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Base Capability Decoupling & RLS Ownership Alignment
-- -----------------------------------------------------------------------------

-- 2A: Drop Obsolete At-Least-One-Mode Constraint on pandit_puja_services
-- In Migration 029, chk_pandit_puja_services_at_least_one_mode required an active
-- offering to have at least one non-null scalar price (home_price, temple_price, remote_price).
-- Under the authoritative temple-specific pricing architecture (Migration 067/068),
-- per-temple prices live in public.pandit_temple_puja_offerings.
-- pandit_puja_services serves as the Pandit's Ritual Capability Registry.
-- A Temple-only Puja has home_price = NULL, remote_price = NULL, temple_price = NULL,
-- while being active (is_active = true) to satisfy composite foreign key fk_ptpo_pandit_puja.
-- Dropping this constraint permits Temple-only base capabilities while individual
-- column check constraints (price >= 0, home_price > 0, etc.) continue to be enforced.

ALTER TABLE public.pandit_puja_services
DROP CONSTRAINT IF EXISTS chk_pandit_puja_services_at_least_one_mode;

-- 2B: Align RLS Write Policies: Pandit-Only Pricing Ownership
-- Removes direct admin INSERT and UPDATE permissions from PostgREST table policies.
-- Direct table pricing writes are strictly restricted to the authenticated Pandit owner
-- who holds an approved, active association for that temple.
-- Administrative creation occurs safely via the SECURITY DEFINER admin_review_pandit_temple() RPC.
-- Administrative read access remains granted under ptpo_select_policy.

DROP POLICY IF EXISTS "ptpo_insert_pandit" ON public.pandit_temple_puja_offerings;

CREATE POLICY "ptpo_insert_pandit"
    ON public.pandit_temple_puja_offerings FOR INSERT
    WITH CHECK (
        -- 1. Caller is authenticated Pandit and owns the record
        EXISTS (
            SELECT 1 FROM public.pandit_profiles pp
            WHERE pp.id = pandit_temple_puja_offerings.pandit_id 
              AND pp.user_id = auth.uid()
        )
        -- 2. Pandit–Temple association exists, is approved, and active
        AND EXISTS (
            SELECT 1 FROM public.pandit_temples pt
            WHERE pt.pandit_id = pandit_temple_puja_offerings.pandit_id
              AND pt.temple_id = pandit_temple_puja_offerings.temple_id
              AND pt.status = 'approved'::public.pandit_temple_association_status
              AND pt.is_active = true
        )
        -- 3. Base Pandit–Puja offering exists and is active
        AND EXISTS (
            SELECT 1 FROM public.pandit_puja_services pps
            WHERE pps.pandit_id = pandit_temple_puja_offerings.pandit_id
              AND pps.puja_service_id = pandit_temple_puja_offerings.puja_service_id
              AND pps.is_active = true
        )
        -- 4. Puja catalog entry exists, is active, and allowed_modes includes 'temple'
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
-- 3. Hardened RPC: submit_pandit_application
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.submit_pandit_application(
    p_application_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_app RECORD;
    v_puja_rec RECORD;
    v_temple_rec RECORD;
    v_puja_id UUID;
    v_temple_id UUID;
    v_temple_key TEXT;
    v_temple_val JSONB;
    v_puja_key TEXT;
    v_price_val JSONB;
    v_price NUMERIC(12,2);
    v_pricing JSONB;
    v_temple_offerings JSONB;
    v_has_home BOOLEAN;
    v_has_remote BOOLEAN;
    v_has_temple BOOLEAN;
BEGIN
    -- 1. Fetch application and verify ownership
    SELECT * INTO v_app
    FROM public.pandit_applications
    WHERE id = p_application_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Application not found with id: %', p_application_id;
    END IF;

    IF v_app.user_id != auth.uid() THEN
        RAISE EXCEPTION 'Unauthorized: You can only submit your own application';
    END IF;

    -- 2. Verify state transition is valid
    IF v_app.status NOT IN ('draft', 'rejected') THEN
        RAISE EXCEPTION 'Application cannot be submitted from status: %', v_app.status;
    END IF;

    -- 3. Validate mandatory profile fields
    IF trim(COALESCE(v_app.full_name, '')) = '' THEN
        RAISE EXCEPTION 'Full name is required for submission';
    END IF;

    IF trim(COALESCE(v_app.primary_city, '')) = '' THEN
        RAISE EXCEPTION 'Primary service city is required for submission';
    END IF;

    IF v_app.years_experience IS NULL OR v_app.years_experience < 0 THEN
        RAISE EXCEPTION 'Valid years of experience is required';
    END IF;

    IF array_length(v_app.languages, 1) IS NULL OR array_length(v_app.languages, 1) = 0 THEN
        RAISE EXCEPTION 'At least one spoken language must be selected';
    END IF;

    -- 4. Validate Operational Service Location Coordinates if provided
    IF v_app.base_latitude IS NOT NULL THEN
        IF v_app.base_latitude < -90.0 OR v_app.base_latitude > 90.0 THEN
            RAISE EXCEPTION 'Service base latitude must be between -90 and 90 degrees';
        END IF;
    END IF;

    IF v_app.base_longitude IS NOT NULL THEN
        IF v_app.base_longitude < -180.0 OR v_app.base_longitude > 180.0 THEN
            RAISE EXCEPTION 'Service base longitude must be between -180 and 180 degrees';
        END IF;
    END IF;

    -- 5. Validate document uploads (Identity proof and qualification)
    IF v_app.documents IS NULL OR jsonb_typeof(v_app.documents) <> 'array' OR jsonb_array_length(v_app.documents) < 2 THEN
        RAISE EXCEPTION 'At least 2 verification documents (Identity Proof and Vedic Qualification) are required';
    END IF;

    -- 6. Validate Ritual Offerings: At least one ritual must be selected
    IF v_app.selected_puja_ids IS NULL OR array_length(v_app.selected_puja_ids, 1) IS NULL OR array_length(v_app.selected_puja_ids, 1) = 0 THEN
        RAISE EXCEPTION 'At least one sacred Puja ritual must be selected for offering';
    END IF;

    -- 7. Initialize and validate temple_offerings JSONB
    v_temple_offerings := COALESCE(v_app.temple_offerings, '{}'::jsonb);
    IF jsonb_typeof(v_temple_offerings) <> 'object' THEN
        RAISE EXCEPTION 'temple_offerings must be a JSON object';
    END IF;

    -- 7A: Cross-validate selected_temple_ids and temple_offerings
    -- If no temples are selected, temple_offerings must be empty.
    -- If temples are selected, every selected temple must have configured offerings.
    IF v_app.selected_temple_ids IS NULL OR array_length(v_app.selected_temple_ids, 1) IS NULL OR array_length(v_app.selected_temple_ids, 1) = 0 THEN
        IF v_temple_offerings <> '{}'::jsonb THEN
            RAISE EXCEPTION 'temple_offerings must be empty when no temples are selected';
        END IF;
    ELSE
        -- Verify each selected temple exists, is active, and has configured offerings
        FOREACH v_temple_id IN ARRAY v_app.selected_temple_ids LOOP
            SELECT * INTO v_temple_rec FROM public.temples WHERE id = v_temple_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Selected temple % does not exist', v_temple_id;
            END IF;
            IF v_temple_rec.is_active IS NOT TRUE THEN
                RAISE EXCEPTION 'Selected temple "%" (%) is inactive', v_temple_rec.name, v_temple_id;
            END IF;

            -- Invariant: Every selected temple must have configured offerings with positive prices
            IF NOT (v_temple_offerings ? v_temple_id::text) 
               OR jsonb_typeof(v_temple_offerings->v_temple_id::text) <> 'object' 
               OR (v_temple_offerings->v_temple_id::text = '{}'::jsonb) THEN
                RAISE EXCEPTION 'At least one valid Temple Puja offering is required for selected temple "%" (%)', 
                    v_temple_rec.name, v_temple_id;
            END IF;
        END LOOP;

        -- Validate each temple entry in temple_offerings JSONB
        FOR v_temple_key, v_temple_val IN SELECT * FROM jsonb_each(v_temple_offerings) LOOP
            IF v_temple_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                RAISE EXCEPTION 'Invalid temple UUID in temple_offerings: %', v_temple_key;
            END IF;
            v_temple_id := v_temple_key::uuid;

            IF NOT (v_temple_id = ANY(v_app.selected_temple_ids)) THEN
                RAISE EXCEPTION 'Temple % in temple_offerings is not included in selected_temple_ids', v_temple_id;
            END IF;

            IF jsonb_typeof(v_temple_val) <> 'object' THEN
                RAISE EXCEPTION 'Offerings for temple % must be a JSON object', v_temple_id;
            END IF;

            IF v_temple_val = '{}'::jsonb THEN
                RAISE EXCEPTION 'Temple % has empty offerings object', v_temple_id;
            END IF;

            -- Validate each Puja ritual offering at this temple
            FOR v_puja_key, v_price_val IN SELECT * FROM jsonb_each(v_temple_val) LOOP
                IF v_puja_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                    RAISE EXCEPTION 'Invalid puja UUID in temple_offerings for temple %: %', v_temple_id, v_puja_key;
                END IF;
                v_puja_id := v_puja_key::uuid;

                IF NOT (v_puja_id = ANY(v_app.selected_puja_ids)) THEN
                    RAISE EXCEPTION 'Puja ritual % in temple_offerings is not included in selected_puja_ids', v_puja_id;
                END IF;

                SELECT * INTO v_puja_rec FROM public.puja_services WHERE id = v_puja_id;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Puja ritual % in temple_offerings does not exist in catalog', v_puja_id;
                END IF;

                IF v_puja_rec.is_active IS NOT TRUE THEN
                    RAISE EXCEPTION 'Puja ritual "%" (%) in temple_offerings is inactive in catalog', v_puja_rec.name, v_puja_id;
                END IF;

                IF NOT ('temple'::public.service_mode = ANY(v_puja_rec.allowed_modes)) THEN
                    RAISE EXCEPTION 'Puja ritual "%" does not allow Temple mode', v_puja_rec.name;
                END IF;

                IF jsonb_typeof(v_price_val) <> 'number' THEN
                    RAISE EXCEPTION 'Price for ritual "%" at temple % must be a numeric value, got %', 
                        v_puja_rec.name, v_temple_id, jsonb_typeof(v_price_val);
                END IF;

                BEGIN
                    v_price := (v_price_val#>>'{}')::numeric;
                EXCEPTION WHEN OTHERS THEN
                    RAISE EXCEPTION 'Price for ritual "%" at temple % must be a valid numeric amount', v_puja_rec.name, v_temple_id;
                END;

                IF v_price <= 0 THEN
                    RAISE EXCEPTION 'Price for ritual "%" at temple % must be strictly greater than zero', v_puja_rec.name, v_temple_id;
                END IF;

                IF v_price > 9999999999.99 THEN
                    RAISE EXCEPTION 'Price for ritual "%" at temple % exceeds maximum allowed amount', v_puja_rec.name, v_temple_id;
                END IF;
            END LOOP;
        END LOOP;
    END IF;

    -- 8. Validate ritual offerings coverage across all selected Pujas
    -- Every selected Puja must offer at least one valid mode: Home, Remote, or Temple.
    FOREACH v_puja_id IN ARRAY v_app.selected_puja_ids LOOP
        SELECT * INTO v_puja_rec FROM public.puja_services WHERE id = v_puja_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Selected Puja ritual % does not exist in catalog', v_puja_id;
        END IF;

        IF v_puja_rec.is_active IS NOT TRUE THEN
            RAISE EXCEPTION 'Selected Puja ritual "%" (%) is inactive in catalog', v_puja_rec.name, v_puja_id;
        END IF;

        v_has_home := false;
        v_has_remote := false;
        v_has_temple := false;

        v_pricing := v_app.puja_prices->v_puja_id::text;
        IF v_pricing IS NOT NULL THEN
            IF jsonb_typeof(v_pricing) = 'object' THEN
                -- Home mode pricing check
                IF (v_pricing ? 'home') THEN
                    IF jsonb_typeof(v_pricing->'home') <> 'number' THEN
                        RAISE EXCEPTION 'Home price for ritual "%" must be a numeric value', v_puja_rec.name;
                    END IF;
                    v_price := (v_pricing->>'home')::numeric;
                    IF v_price <= 0 THEN
                        RAISE EXCEPTION 'Home price for ritual "%" must be strictly greater than zero', v_puja_rec.name;
                    END IF;
                    IF NOT ('home'::public.service_mode = ANY(v_puja_rec.allowed_modes)) THEN
                        RAISE EXCEPTION 'Ritual "%" does not allow Home mode', v_puja_rec.name;
                    END IF;
                    v_has_home := true;
                END IF;

                -- Remote mode pricing check
                IF (v_pricing ? 'remote') THEN
                    IF jsonb_typeof(v_pricing->'remote') <> 'number' THEN
                        RAISE EXCEPTION 'Remote price for ritual "%" must be a numeric value', v_puja_rec.name;
                    END IF;
                    v_price := (v_pricing->>'remote')::numeric;
                    IF v_price <= 0 THEN
                        RAISE EXCEPTION 'Remote price for ritual "%" must be strictly greater than zero', v_puja_rec.name;
                    END IF;
                    IF NOT ('remote'::public.service_mode = ANY(v_puja_rec.allowed_modes)) THEN
                        RAISE EXCEPTION 'Ritual "%" does not allow Remote mode', v_puja_rec.name;
                    END IF;
                    v_has_remote := true;
                END IF;
            ELSE
                -- Scalar price format fallback for non-temple pricing
                BEGIN
                    v_price := (v_pricing #>> '{}')::numeric;
                    IF v_price > 0 THEN
                        IF 'home'::public.service_mode = ANY(v_puja_rec.allowed_modes) THEN v_has_home := true; END IF;
                        IF 'remote'::public.service_mode = ANY(v_puja_rec.allowed_modes) THEN v_has_remote := true; END IF;
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    RAISE EXCEPTION 'Price for ritual "%" must be a valid numeric amount', v_puja_rec.name;
                END;
            END IF;
        END IF;

        -- Check temple offering coverage in v_temple_offerings
        IF EXISTS (
            SELECT 1
            FROM jsonb_each(v_temple_offerings) t(t_id, pujas)
            WHERE pujas ? v_puja_id::text
              AND jsonb_typeof(pujas->v_puja_id::text) = 'number'
              AND (pujas->>v_puja_id::text)::numeric > 0
        ) THEN
            v_has_temple := true;
        END IF;

        IF NOT (v_has_home OR v_has_remote OR v_has_temple) THEN
            RAISE EXCEPTION 'At least one valid service mode offering (Home, Remote, or Temple Puja) is required for ritual "%"', 
                v_puja_rec.name;
        END IF;
    END LOOP;

    -- 9. Validate Kundli Commercial Offering if enabled
    IF v_app.kundli_enabled = true THEN
        IF v_app.kundli_price IS NULL OR v_app.kundli_price <= 0 THEN
            RAISE EXCEPTION 'Kundli Dakshina fee must be strictly greater than zero when Kundli services are enabled';
        END IF;

        IF v_app.kundli_turnaround_days IS NOT NULL AND v_app.kundli_turnaround_days <= 0 THEN
            RAISE EXCEPTION 'Kundli turnaround days must be greater than zero';
        END IF;
    END IF;

    -- 10. Transition status to submitted with validated temple_offerings
    UPDATE public.pandit_applications
    SET status = 'submitted'::public.pandit_application_status,
        submitted_at = now(),
        rejection_reason = NULL,
        temple_offerings = v_temple_offerings,
        updated_at = now()
    WHERE id = p_application_id;

    RETURN jsonb_build_object(
        'success', true,
        'application_id', p_application_id,
        'status', 'submitted',
        'message', 'Pandit application submitted successfully for administrator verification.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_pandit_application(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_pandit_application(UUID) TO authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 4. Hardened RPC: approve_pandit_application
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.approve_pandit_application(
    p_application_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_app RECORD;
    v_pandit_id UUID;
    v_doc RECORD;
    v_puja RECORD;
    v_pricing JSONB;
    v_home_price NUMERIC(12,2);
    v_remote_price NUMERIC(12,2);
    v_legacy_price NUMERIC(12,2);
    v_temple_id UUID;
    v_primary_service_area_id UUID;
    v_pincode TEXT;
    v_has_valid_coords BOOLEAN := false;
    v_existing_doc_count INTEGER;
    v_existing_doc_id UUID;
    v_existing_doc_status public.document_verification_status;
    v_existing_doc_type TEXT;
    v_unavailable_puja RECORD;
    v_offerings_approved_count INTEGER := 0;
    v_temple_rows INTEGER;
    v_temples_activated_count INTEGER := 0;
    v_has_temple_offering BOOLEAN;
BEGIN
    -- 1. Authorization check: strict admin role enforcement
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Administrator privileges required to approve Pandit applications.';
    END IF;

    -- 2. Lock application row
    SELECT * INTO v_app
    FROM public.pandit_applications
    WHERE id = p_application_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Application not found with id: %', p_application_id;
    END IF;

    -- 3. Verify application state
    -- If already approved, return idempotent success
    IF v_app.status = 'approved' THEN
        SELECT id INTO v_pandit_id
        FROM public.pandit_profiles
        WHERE user_id = v_app.user_id;

        IF v_pandit_id IS NULL THEN
            RAISE EXCEPTION 'Application marked approved but pandit profile not found for user: %', v_app.user_id;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'application_id', p_application_id,
            'pandit_id', v_pandit_id,
            'status', 'approved',
            'already_approved', true,
            'message', 'Application has already been approved'
        );
    END IF;

    -- Strict state transition: only 'submitted' or 'under_review' applications can be approved
    IF v_app.status NOT IN ('submitted', 'under_review') THEN
        RAISE EXCEPTION 'Only submitted or under_review applications can be approved (current: %)', v_app.status;
    END IF;

    -- 4. Validate core requirements
    IF trim(COALESCE(v_app.full_name, '')) = '' OR trim(COALESCE(v_app.primary_city, '')) = '' THEN
        RAISE EXCEPTION 'Application contains incomplete profile data';
    END IF;

    -- 5. Inspect coordinate pair completeness
    IF v_app.base_latitude IS NOT NULL AND v_app.base_longitude IS NOT NULL THEN
        v_has_valid_coords := true;
    ELSE
        v_has_valid_coords := false;
    END IF;

    -- 6. Extract 6-digit Indian PIN code from base_address if present
    IF v_app.base_address IS NOT NULL THEN
        v_pincode := substring(v_app.base_address from '\m[1-9][0-9]{5}\M');
    ELSE
        v_pincode := NULL;
    END IF;

    -- 7. Mark application approved
    UPDATE public.pandit_applications
    SET status = 'approved'::public.pandit_application_status,
        approved_at = now(),
        reviewed_at = now(),
        reviewed_by = auth.uid(),
        updated_at = now()
    WHERE id = p_application_id;

    -- 8. Upsert public.pandit_profiles
    INSERT INTO public.pandit_profiles (
        user_id,
        verification_status,
        bio,
        years_experience,
        languages,
        service_radius_km,
        base_latitude,
        base_longitude,
        kundli_enabled,
        kundli_price,
        kundli_turnaround_days,
        public_status,
        approved_at,
        onboarding_completed_at
    ) VALUES (
        v_app.user_id,
        'approved'::public.pandit_verification_status,
        NULLIF(btrim(v_app.bio, E' \t\n\r'), ''),
        v_app.years_experience,
        v_app.languages,
        COALESCE(v_app.service_radius_km, 25),
        CASE WHEN v_has_valid_coords THEN v_app.base_latitude ELSE NULL END,
        CASE WHEN v_has_valid_coords THEN v_app.base_longitude ELSE NULL END,
        COALESCE(v_app.kundli_enabled, false),
        CASE WHEN v_app.kundli_enabled = true THEN v_app.kundli_price ELSE NULL END,
        CASE WHEN v_app.kundli_enabled = true THEN COALESCE(v_app.kundli_turnaround_days, 3) ELSE NULL END,
        'available'::public.pandit_public_status,
        now(),
        now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
        verification_status = 'approved'::public.pandit_verification_status,
        bio = COALESCE(NULLIF(btrim(EXCLUDED.bio, E' \t\n\r'), ''), pandit_profiles.bio),
        years_experience = EXCLUDED.years_experience,
        languages = EXCLUDED.languages,
        service_radius_km = EXCLUDED.service_radius_km,
        base_latitude = CASE 
            WHEN v_has_valid_coords THEN EXCLUDED.base_latitude 
            ELSE pandit_profiles.base_latitude 
        END,
        base_longitude = CASE 
            WHEN v_has_valid_coords THEN EXCLUDED.base_longitude 
            ELSE pandit_profiles.base_longitude 
        END,
        kundli_enabled = EXCLUDED.kundli_enabled,
        kundli_price = EXCLUDED.kundli_price,
        kundli_turnaround_days = CASE
            WHEN EXCLUDED.kundli_enabled = true THEN COALESCE(EXCLUDED.kundli_turnaround_days, 3)
            ELSE NULL
        END,
        public_status = COALESCE(pandit_profiles.public_status, 'available'::public.pandit_public_status),
        approved_at = now(),
        updated_at = now()
    RETURNING id INTO v_pandit_id;

    -- 9. Add pandit role in public.user_roles WITHOUT removing customer role
    INSERT INTO public.user_roles (
        user_id,
        role,
        assigned_by,
        assigned_at
    ) VALUES (
        v_app.user_id,
        'pandit'::public.user_role,
        auth.uid(),
        now()
    )
    ON CONFLICT (user_id, role) DO NOTHING;

    -- 10. Service Area Registration Sequence
    SELECT psa.id INTO v_primary_service_area_id
    FROM public.pandit_service_areas psa
    WHERE psa.pandit_id = v_pandit_id 
      AND psa.is_active = true
      AND lower(trim(psa.city)) = lower(trim(v_app.primary_city))
    ORDER BY psa.created_at ASC
    LIMIT 1;

    IF v_primary_service_area_id IS NULL THEN
        SELECT CASE
            WHEN count(*) = 1
            THEN (array_agg(psa.id ORDER BY psa.created_at))[1]
            ELSE NULL
        END
        INTO v_primary_service_area_id
        FROM public.pandit_service_areas psa
        WHERE psa.pandit_id = v_pandit_id
          AND psa.is_active = true;
    END IF;

    IF v_primary_service_area_id IS NOT NULL THEN
        UPDATE public.pandit_service_areas
        SET city = v_app.primary_city,
            radius_km = COALESCE(v_app.service_radius_km, radius_km),
            latitude = CASE WHEN v_has_valid_coords THEN v_app.base_latitude ELSE latitude END,
            longitude = CASE WHEN v_has_valid_coords THEN v_app.base_longitude ELSE longitude END,
            pincode = COALESCE(v_pincode, pincode)
        WHERE id = v_primary_service_area_id;
    ELSE
        INSERT INTO public.pandit_service_areas (
            pandit_id,
            city,
            latitude,
            longitude,
            radius_km,
            pincode,
            is_active
        ) VALUES (
            v_pandit_id,
            v_app.primary_city,
            CASE WHEN v_has_valid_coords THEN v_app.base_latitude ELSE NULL END,
            CASE WHEN v_has_valid_coords THEN v_app.base_longitude ELSE NULL END,
            COALESCE(v_app.service_radius_km, 25),
            v_pincode,
            true
        );
    END IF;

    -- 11. Validate and link selected Pujas in public.pandit_puja_services
    -- Registers base ritual capabilities with temple_price = NULL.
    -- Supports Temple-only capabilities (is_active = true, home_price = NULL, remote_price = NULL).
    IF v_app.selected_puja_ids IS NOT NULL AND array_length(v_app.selected_puja_ids, 1) > 0 THEN
        -- Catalog integrity check
        SELECT 
            sel.puja_id AS requested_id,
            ps.name AS puja_name,
            ps.id AS catalog_id
        INTO v_unavailable_puja
        FROM unnest(v_app.selected_puja_ids) AS sel(puja_id)
        LEFT JOIN public.puja_services ps ON ps.id = sel.puja_id
        WHERE sel.puja_id IS NULL 
           OR ps.id IS NULL 
           OR ps.is_active IS DISTINCT FROM true
        LIMIT 1;

        IF FOUND THEN
            IF v_unavailable_puja.requested_id IS NULL THEN
                RAISE EXCEPTION 'Cannot approve application: selected puja IDs array contains NULL element.';
            ELSIF v_unavailable_puja.catalog_id IS NULL THEN
                RAISE EXCEPTION 'Cannot approve application: ritual % no longer exists in the Puja catalog.',
                    v_unavailable_puja.requested_id;
            ELSE
                RAISE EXCEPTION 'Cannot approve application: ritual "%" (%) is no longer active in the Puja catalog.',
                    v_unavailable_puja.puja_name, v_unavailable_puja.requested_id;
            END IF;
        END IF;

        FOR v_puja IN
            SELECT ps.id, ps.name, ps.default_duration_minutes, ps.allowed_modes
            FROM public.puja_services ps
            WHERE ps.id = ANY(v_app.selected_puja_ids) AND ps.is_active = true
        LOOP
            v_pricing := v_app.puja_prices->v_puja.id::text;
            v_home_price := NULL;
            v_remote_price := NULL;

            IF jsonb_typeof(v_pricing) = 'object' THEN
                IF v_pricing ? 'home' AND 'home'::public.service_mode = ANY(v_puja.allowed_modes) THEN
                    BEGIN
                        v_home_price := (v_pricing->>'home')::numeric;
                        IF v_home_price <= 0 THEN v_home_price := NULL; END IF;
                    EXCEPTION WHEN OTHERS THEN v_home_price := NULL; END;
                END IF;

                IF v_pricing ? 'remote' AND 'remote'::public.service_mode = ANY(v_puja.allowed_modes) THEN
                    BEGIN
                        v_remote_price := (v_pricing->>'remote')::numeric;
                        IF v_remote_price <= 0 THEN v_remote_price := NULL; END IF;
                    EXCEPTION WHEN OTHERS THEN v_remote_price := NULL; END;
                END IF;
            ELSE
                -- Scalar price format fallback for Home and Remote
                BEGIN
                    v_legacy_price := (v_app.puja_prices->>v_puja.id::text)::numeric;
                EXCEPTION WHEN OTHERS THEN
                    v_legacy_price := NULL;
                END;

                IF v_legacy_price IS NOT NULL AND v_legacy_price > 0 THEN
                    v_home_price := CASE WHEN 'home'::public.service_mode = ANY(v_puja.allowed_modes) THEN v_legacy_price ELSE NULL END;
                    v_remote_price := CASE WHEN 'remote'::public.service_mode = ANY(v_puja.allowed_modes) THEN v_legacy_price ELSE NULL END;
                END IF;
            END IF;

            -- Check if ritual has staged temple offering
            v_has_temple_offering := EXISTS (
                SELECT 1
                FROM jsonb_each(COALESCE(v_app.temple_offerings, '{}'::jsonb)) t(temple_id, pujas)
                WHERE pujas ? v_puja.id::text
                  AND jsonb_typeof(pujas->v_puja.id::text) = 'number'
                  AND (pujas->>v_puja.id::text)::numeric > 0
            );

            IF v_home_price IS NULL AND v_remote_price IS NULL AND NOT v_has_temple_offering THEN
                RAISE EXCEPTION 'Cannot approve application: ritual "%" has no valid mode prices or temple offerings configured in application', 
                    v_puja.name;
            END IF;

            -- Insert or update base ritual capability record
            -- temple_price is always NULL in pandit_puja_services (per-temple prices live in pandit_temple_puja_offerings)
            INSERT INTO public.pandit_puja_services (
                pandit_id,
                puja_service_id,
                home_price,
                temple_price,
                remote_price,
                price,
                duration_minutes,
                is_active
            ) VALUES (
                v_pandit_id,
                v_puja.id,
                v_home_price,
                NULL,
                v_remote_price,
                COALESCE(v_home_price, v_remote_price),
                COALESCE(v_puja.default_duration_minutes, 60),
                true
            )
            ON CONFLICT (pandit_id, puja_service_id) DO UPDATE SET
                home_price = EXCLUDED.home_price,
                temple_price = NULL,
                remote_price = EXCLUDED.remote_price,
                price = EXCLUDED.price,
                duration_minutes = EXCLUDED.duration_minutes,
                is_active = true;

            v_offerings_approved_count := v_offerings_approved_count + 1;
        END LOOP;
    END IF;

    -- 12. Record documents in public.pandit_documents using canonical 'approved' enum value
    IF v_app.documents IS NOT NULL THEN
        IF jsonb_typeof(v_app.documents) <> 'array' THEN
            RAISE EXCEPTION 'Cannot approve application %: documents field must be a JSON array, got %',
                p_application_id, jsonb_typeof(v_app.documents);
        END IF;

        IF jsonb_array_length(v_app.documents) > 0 THEN
            PERFORM 1 FROM public.pandit_profiles WHERE id = v_pandit_id FOR UPDATE;

            FOR v_doc IN 
                SELECT 
                    elem,
                    trim(elem->>'document_type') AS doc_type,
                    (elem->>'storage_path')::text AS doc_path
                FROM jsonb_array_elements(v_app.documents) AS elem
            LOOP
                IF jsonb_typeof(v_doc.elem) <> 'object' THEN
                    RAISE EXCEPTION 'Cannot approve application %: documents array element is not a JSON object', p_application_id;
                END IF;

                IF jsonb_typeof(v_doc.elem->'document_type') IS DISTINCT FROM 'string' THEN
                    RAISE EXCEPTION 'Cannot approve application %: document_type must be a string', p_application_id;
                END IF;

                IF jsonb_typeof(v_doc.elem->'storage_path') IS DISTINCT FROM 'string' THEN
                    RAISE EXCEPTION 'Cannot approve application %: storage_path must be a string', p_application_id;
                END IF;

                IF v_doc.doc_type IS NULL OR v_doc.doc_type = '' OR v_doc.doc_type NOT IN ('identity_proof', 'vedic_qualification', 'other') THEN
                    RAISE EXCEPTION 'Cannot approve application %: document entry contains invalid or unsupported document_type "%"', p_application_id, v_doc.doc_type;
                END IF;

                IF v_doc.doc_path IS NULL OR btrim(v_doc.doc_path) = '' THEN
                    RAISE EXCEPTION 'Cannot approve application %: document "%" contains missing or empty storage_path', p_application_id, v_doc.doc_type;
                END IF;

                IF NOT starts_with(v_doc.doc_path, 'applications/' || v_app.user_id::text || '/') THEN
                    RAISE EXCEPTION 'Cannot approve application %: document storage_path "%" does not belong to applicant folder "applications/%/"',
                        p_application_id, v_doc.doc_path, v_app.user_id;
                END IF;

                SELECT 
                    count(*),
                    (array_agg(pd.id))[1],
                    (array_agg(pd.verification_status))[1],
                    (array_agg(pd.document_type))[1]
                INTO 
                    v_existing_doc_count,
                    v_existing_doc_id,
                    v_existing_doc_status,
                    v_existing_doc_type
                FROM public.pandit_documents pd
                WHERE pd.pandit_id = v_pandit_id
                  AND pd.storage_path = v_doc.doc_path;

                IF v_existing_doc_count > 1 THEN
                    RAISE EXCEPTION 'Data inconsistency: multiple document records (%) found for pandit % with storage path %',
                        v_existing_doc_count, v_pandit_id, v_doc.doc_path;
                ELSIF v_existing_doc_count = 1 THEN
                    IF v_existing_doc_type IS DISTINCT FROM v_doc.doc_type THEN
                        RAISE EXCEPTION 'Document metadata conflict for storage path "%": existing record is registered as "%", but application specifies "%"',
                            v_doc.doc_path, v_existing_doc_type, v_doc.doc_type;
                    END IF;

                    IF v_existing_doc_status = 'rejected'::public.document_verification_status THEN
                        RAISE EXCEPTION 'Cannot approve application: document "%" (path: %) has previously been rejected. A replacement document must be uploaded with a new storage path.',
                            v_doc.doc_type, v_doc.doc_path;
                    ELSIF v_existing_doc_status = 'pending'::public.document_verification_status THEN
                        UPDATE public.pandit_documents
                        SET verification_status = 'approved'::public.document_verification_status,
                            reviewed_by = auth.uid(),
                            reviewed_at = now()
                        WHERE id = v_existing_doc_id;
                    END IF;
                ELSE
                    INSERT INTO public.pandit_documents (
                        pandit_id,
                        document_type,
                        storage_path,
                        verification_status,
                        reviewed_by,
                        reviewed_at
                    ) VALUES (
                        v_pandit_id,
                        v_doc.doc_type,
                        v_doc.doc_path,
                        'approved'::public.document_verification_status,
                        auth.uid(),
                        now()
                    );
                END IF;
            END LOOP;
        END IF;
    END IF;

    -- 13. Convert Onboarding Temple Selections to Pending Associations with Application Provenance
    -- Invariant: Preserves already-approved active temple associations without downgrading.
    -- Records originating_application_id for staging transfer upon administrative temple review.
    -- Does NOT insert into pandit_temple_puja_offerings during main approval.
    IF v_app.selected_temple_ids IS NOT NULL AND array_length(v_app.selected_temple_ids, 1) > 0 THEN
        FOREACH v_temple_id IN ARRAY v_app.selected_temple_ids
        LOOP
            IF EXISTS (SELECT 1 FROM public.temples WHERE id = v_temple_id AND is_active = true) THEN
                INSERT INTO public.pandit_temples (
                    pandit_id,
                    temple_id,
                    status,
                    is_active,
                    originating_application_id
                ) VALUES (
                    v_pandit_id,
                    v_temple_id,
                    'pending'::public.pandit_temple_association_status,
                    true,
                    p_application_id
                )
                ON CONFLICT (pandit_id, temple_id) DO UPDATE
                SET status = 'pending'::public.pandit_temple_association_status,
                    is_active = true,
                    originating_application_id = EXCLUDED.originating_application_id,
                    rejection_reason = NULL,
                    reviewed_by = NULL,
                    reviewed_at = NULL,
                    updated_at = now()
                WHERE public.pandit_temples.status <> 'approved'::public.pandit_temple_association_status;

                GET DIAGNOSTICS v_temple_rows = ROW_COUNT;
                IF v_temple_rows > 0 THEN
                    v_temples_activated_count := v_temples_activated_count + 1;
                END IF;
            END IF;
        END LOOP;
    END IF;

    -- 14. Write immutable admin audit log
    INSERT INTO public.admin_audit_logs (
        actor_user_id,
        action,
        entity_type,
        entity_id,
        after_json
    ) VALUES (
        auth.uid(),
        'pandit_application_approved',
        'pandit_applications',
        p_application_id::text,
        jsonb_build_object(
            'pandit_id', v_pandit_id,
            'approved_at', now(),
            'puja_count', v_offerings_approved_count,
            'temples_pending_count', v_temples_activated_count,
            'kundli_enabled', v_app.kundli_enabled,
            'kundli_price', v_app.kundli_price,
            'role_assigned', 'pandit'
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'application_id', p_application_id,
        'pandit_id', v_pandit_id,
        'status', 'approved'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.approve_pandit_application(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_pandit_application(UUID) TO authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 5. Hardened RPC: admin_review_pandit_temple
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

        -- 4B: Atomically transfer staged offerings if originating_application_id is set
        IF v_assoc.originating_application_id IS NOT NULL THEN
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

            -- Extract staged offerings specifically for this temple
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
                    -- while strictly preserving the established Pandit's price (pandit_temple_puja_offerings.temple_price),
                    -- whether the offering was active or previously deactivated upon rejection.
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

REVOKE ALL ON FUNCTION public.admin_review_pandit_temple(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_pandit_temple(UUID, TEXT, TEXT) TO authenticated, service_role;
