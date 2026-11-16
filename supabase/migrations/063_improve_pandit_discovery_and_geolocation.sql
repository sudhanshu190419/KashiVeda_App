-- =============================================================================
-- Migration 063: Improve Pandit Discovery, Geolocation, and Customer Experience
-- Description:
--   1. Fix approve_pandit_application:
--      - Safe Administrator Authorization: Uses authoritative public.is_admin() (STABLE SECURITY DEFINER).
--      - Application State Invariants: Idempotent response for already-approved applications; strictly enforces
--        ('submitted', 'under_review') for unapproved applications.
--      - Multi-Role Preservation: Inserts ('pandit'::public.user_role) into public.user_roles without altering
--        or removing existing customer role.
--      - Validates and enforces coordinate pair atomicity (never combines new latitude with old longitude).
--      - Safely preserves non-primary service areas when updating a multi-city pandit.
--      - Updates ONLY the designated primary service area or inserts a new one.
--      - Single-area fallback uses version-compatible PostgreSQL array aggregation:
--        SELECT CASE WHEN count(*) = 1 THEN (array_agg(psa.id ORDER BY psa.created_at))[1] ELSE NULL END
--      - Extracts 6-digit postal PIN from application base_address and persists it without overwriting with NULL.
--      - Preserves existing pandit's public_status on reapproval.
--      - Canonical Document Verification: Uses 'approved'::public.document_verification_status and records reviewed_by/at.
--      - Pending Temple Associations: Creates pending association requests in public.pandit_temples.
--      - Comprehensive Admin Audit: Records full audit entry in public.admin_audit_logs.
--      - Hardened role-based execution permissions (REVOKE FROM PUBLIC, anon).
--   2. Rebuild get_customer_pandits RPC:
--      - Drops all obsolete function overloads (6, 7, 8, 9, 10 parameter signatures).
--      - Rejects partial/incomplete coordinate pairs with explicit exception.
--      - Returns authoritative primary city without fabricated fallbacks (NULL if no qualifying service area).
--      - Displays city and calculates distance ONLY from the specific service area that qualifies the pandit.
--      - Complete derived-table architecture (raw) so distance_km is an authoritative column in the outer ORDER BY.
--      - Clean single-definition inner query with single active offerings summary, single target puja join,
--        single review aggregation, and single qualifying service-area selection.
--      - Mutually exclusive location matching: GPS radius -> City+PIN -> City -> PIN -> None.
--      - Strict location validation when p_booking_eligible_only = true for Home service.
--      - Mode qualification check: requires active ritual offering with positive price on active catalog puja.
--      - Does NOT apply physical proximity as a preference for Remote/Online service discovery.
--      - Removed internal user_id to prevent auth ID leakage to anonymous customers.
--      - Hardened role-based execution permissions (REVOKE FROM PUBLIC).
--   3. Create get_customer_pandit_detail RPC:
--      - Atomic, secure, single-pandit retrieval with no PII or unnecessary internal identifiers.
--      - Excludes user_id, booking_id, and internal pandit_id from public review payloads.
--      - Returns distinct city representation, full service_areas array, and approved temples without fabricated defaults.
--      - Hardened role-based execution permissions (REVOKE FROM PUBLIC).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Fix approve_pandit_application Geolocation & Service Area Preservation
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
    v_temple_price NUMERIC(12,2);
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
    -- Security/Integrity: Both coordinates must be present as an atomic pair.
    -- Never combine a new latitude with an unrelated old longitude.
    IF v_app.base_latitude IS NOT NULL AND v_app.base_longitude IS NOT NULL THEN
        v_has_valid_coords := true;
    ELSE
        v_has_valid_coords := false;
    END IF;

    -- 6. Extract 6-digit Indian PIN code from base_address if present
    -- Validates word boundaries: \m start-of-word, [1-9] non-zero first digit, [0-9]{5}, \M end-of-word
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
    -- Exactly 14 columns matching 14 values
    -- Preserves existing public_status on conflict (does not reset explicitly unavailable pandits to available)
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
        v_app.bio,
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
        bio = EXCLUDED.bio,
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

    -- 10. Service Area Registration Sequence:
    -- Step 1: Look for an active service area matching the application's primary city
    SELECT psa.id INTO v_primary_service_area_id
    FROM public.pandit_service_areas psa
    WHERE psa.pandit_id = v_pandit_id 
      AND psa.is_active = true
      AND lower(trim(psa.city)) = lower(trim(v_app.primary_city))
    ORDER BY psa.created_at ASC
    LIMIT 1;

    -- Step 2 & 3: If none exists, check whether exactly one active service area exists.
    -- Uses version-compatible PostgreSQL array aggregation:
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

    -- Step 4, 5, 6: Update the resolved primary area, or insert a new one
    -- If multiple areas exist and none matches, v_primary_service_area_id is NULL -> INSERT new area without touching existing areas.
    -- If no active area exists, v_primary_service_area_id is NULL -> INSERT new area.
    -- If a primary area was found or sole area exists, v_primary_service_area_id is set -> UPDATE ONLY that record.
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

    -- 11. Link selected pujas in public.pandit_puja_services using Pandit's mode-specific prices
    IF v_app.selected_puja_ids IS NOT NULL AND array_length(v_app.selected_puja_ids, 1) > 0 THEN
        FOR v_puja IN
            SELECT ps.id, ps.name, ps.default_duration_minutes, ps.allowed_modes
            FROM public.puja_services ps
            WHERE ps.id = ANY(v_app.selected_puja_ids)
        LOOP
            v_pricing := v_app.puja_prices->v_puja.id::text;
            v_home_price := NULL;
            v_temple_price := NULL;
            v_remote_price := NULL;

            IF jsonb_typeof(v_pricing) = 'object' THEN
                IF v_pricing ? 'home' AND 'home'::public.service_mode = ANY(v_puja.allowed_modes) THEN
                    BEGIN
                        v_home_price := (v_pricing->>'home')::numeric;
                        IF v_home_price <= 0 THEN v_home_price := NULL; END IF;
                    EXCEPTION WHEN OTHERS THEN v_home_price := NULL; END;
                END IF;

                IF v_pricing ? 'temple' AND 'temple'::public.service_mode = ANY(v_puja.allowed_modes) THEN
                    BEGIN
                        v_temple_price := (v_pricing->>'temple')::numeric;
                        IF v_temple_price <= 0 THEN v_temple_price := NULL; END IF;
                    EXCEPTION WHEN OTHERS THEN v_temple_price := NULL; END;
                END IF;

                IF v_pricing ? 'remote' AND 'remote'::public.service_mode = ANY(v_puja.allowed_modes) THEN
                    BEGIN
                        v_remote_price := (v_pricing->>'remote')::numeric;
                        IF v_remote_price <= 0 THEN v_remote_price := NULL; END IF;
                    EXCEPTION WHEN OTHERS THEN v_remote_price := NULL; END;
                END IF;
            ELSE
                -- Legacy scalar backfill: assign across all catalog-allowed modes
                BEGIN
                    v_legacy_price := (v_app.puja_prices->>v_puja.id::text)::numeric;
                EXCEPTION WHEN OTHERS THEN
                    v_legacy_price := NULL;
                END;

                IF v_legacy_price IS NOT NULL AND v_legacy_price > 0 THEN
                    v_home_price := CASE WHEN 'home'::public.service_mode = ANY(v_puja.allowed_modes) THEN v_legacy_price ELSE NULL END;
                    v_temple_price := CASE WHEN 'temple'::public.service_mode = ANY(v_puja.allowed_modes) THEN v_legacy_price ELSE NULL END;
                    v_remote_price := CASE WHEN 'remote'::public.service_mode = ANY(v_puja.allowed_modes) THEN v_legacy_price ELSE NULL END;
                END IF;
            END IF;

            IF v_home_price IS NULL AND v_temple_price IS NULL AND v_remote_price IS NULL THEN
                RAISE EXCEPTION 'Cannot approve application: ritual "%" has no valid mode prices configured in application', v_puja.name;
            END IF;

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
                v_temple_price,
                v_remote_price,
                COALESCE(v_home_price, v_temple_price, v_remote_price),
                COALESCE(v_puja.default_duration_minutes, 60),
                true
            )
            ON CONFLICT (pandit_id, puja_service_id) DO UPDATE SET
                home_price = EXCLUDED.home_price,
                temple_price = EXCLUDED.temple_price,
                remote_price = EXCLUDED.remote_price,
                price = EXCLUDED.price,
                duration_minutes = EXCLUDED.duration_minutes,
                is_active = true;
        END LOOP;
    END IF;

    -- 12. Record documents in public.pandit_documents using canonical 'approved' enum value
    IF v_app.documents IS NOT NULL THEN
        -- Explicitly verify that documents is a JSON array; reject non-array JSONB values
        IF jsonb_typeof(v_app.documents) <> 'array' THEN
            RAISE EXCEPTION 'Cannot approve application %: documents field must be a JSON array, got %',
                p_application_id, jsonb_typeof(v_app.documents);
        END IF;

        IF jsonb_array_length(v_app.documents) > 0 THEN
            -- Serialize document updates for this pandit against concurrent administrative operations
            PERFORM 1 FROM public.pandit_profiles WHERE id = v_pandit_id FOR UPDATE;

            FOR v_doc IN 
                SELECT 
                    elem,
                    trim(elem->>'document_type') AS doc_type,
                    (elem->>'storage_path')::text AS doc_path
                FROM jsonb_array_elements(v_app.documents) AS elem
            LOOP
                -- 1. Explicit document element & metadata validation
                IF jsonb_typeof(v_doc.elem) <> 'object' THEN
                    RAISE EXCEPTION 'Cannot approve application %: documents array element is not a JSON object', p_application_id;
                END IF;

                IF v_doc.doc_type IS NULL OR v_doc.doc_type = '' THEN
                    RAISE EXCEPTION 'Cannot approve application %: document entry contains missing or empty document_type', p_application_id;
                END IF;

                -- Note: doc_path is preserved exactly as supplied without trimming; btrim() is used strictly for blank testing
                IF v_doc.doc_path IS NULL OR btrim(v_doc.doc_path) = '' THEN
                    RAISE EXCEPTION 'Cannot approve application %: document "%" contains missing or empty storage_path', p_application_id, v_doc.doc_type;
                END IF;

                -- 2. Safe file-identity conflict resolution (Option 3):
                -- Identify existing record strictly by exact file identity: (pandit_id, storage_path)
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
                    -- 3. Document type consistency check (evaluated before status transitions)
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
                    -- If already 'approved' with matching document_type, leave unchanged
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

    -- 13. Convert Onboarding Temple Selections to Pending Pandit-Temple Association Requests
    IF v_app.selected_temple_ids IS NOT NULL AND array_length(v_app.selected_temple_ids, 1) > 0 THEN
        FOREACH v_temple_id IN ARRAY v_app.selected_temple_ids
        LOOP
            IF EXISTS (SELECT 1 FROM public.temples WHERE id = v_temple_id AND is_active = true) THEN
                INSERT INTO public.pandit_temples (
                    pandit_id,
                    temple_id,
                    status,
                    is_active
                ) VALUES (
                    v_pandit_id,
                    v_temple_id,
                    'pending'::public.pandit_temple_association_status,
                    true
                )
                ON CONFLICT (pandit_id, temple_id) DO NOTHING;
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
            'puja_count', COALESCE(array_length(v_app.selected_puja_ids, 1), 0),
            'temples_requested_count', COALESCE(array_length(v_app.selected_temple_ids, 1), 0),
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

-- Explicit ACL hardening: Revoke from PUBLIC and anon; grant only to authenticated and service_role
REVOKE ALL ON FUNCTION public.approve_pandit_application(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_pandit_application(UUID) TO authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 2. Authoritative get_customer_pandits RPC (Rebuilt Clean Implementation)
-- -----------------------------------------------------------------------------

-- Drop all previous function overloads to prevent ambiguous PostgREST RPC dispatch
DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID);
DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN, TEXT);
DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN, TEXT, TEXT);

-- NOTE on p_booking_eligible_only:
-- When false (default): Returns publicly discoverable approved pandits.
-- When true: Enforces that the pandit profile is actively available (public_status = 'available').
--   For Home mode, location verification against the pandit's service areas is strictly required.
-- CRITICAL CONCURRENCY NOTICE:
--   This flag filters profile discoverability and general service-area qualification.
--   It does NOT guarantee temporal schedule slot availability or acquire row locks.
--   Authoritative calendar slot reservation, row-level locking, and concurrency protection
--   remain strictly enforced by get_pandit_available_slots and create_or_validate_booking.

CREATE OR REPLACE FUNCTION public.get_customer_pandits(
    p_service_mode public.service_mode DEFAULT NULL,
    p_latitude NUMERIC DEFAULT NULL,
    p_longitude NUMERIC DEFAULT NULL,
    p_puja_service_id UUID DEFAULT NULL,
    p_limit INTEGER DEFAULT 20,
    p_offset INTEGER DEFAULT 0,
    p_temple_id UUID DEFAULT NULL,
    p_booking_eligible_only BOOLEAN DEFAULT false,
    p_city TEXT DEFAULT NULL,
    p_pincode TEXT DEFAULT NULL
)
RETURNS TABLE (
    id UUID,
    display_name TEXT,
    avatar_url TEXT,
    bio TEXT,
    years_experience INTEGER,
    languages TEXT[],
    public_status public.pandit_public_status,
    rating_avg NUMERIC(3,2),
    rating_count BIGINT,
    offering_names TEXT[],
    puja_price NUMERIC(12,2),
    distance_km NUMERIC(6,2),
    kundli_enabled BOOLEAN,
    kundli_price NUMERIC(12,2),
    home_price NUMERIC(12,2),
    temple_price NUMERIC(12,2),
    remote_price NUMERIC(12,2),
    city TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_clamped_limit INTEGER;
    v_clamped_offset INTEGER;
BEGIN
    -- 1. Validate Coordinate Pairs and Ranges when supplied
    -- Reject partial coordinate pairs explicitly: both must be supplied or both omitted.
    IF (p_latitude IS NOT NULL AND p_longitude IS NULL) OR (p_latitude IS NULL AND p_longitude IS NOT NULL) THEN
        RAISE EXCEPTION 'Both latitude and longitude must be provided together, or both omitted.';
    END IF;

    IF p_latitude IS NOT NULL AND (p_latitude < -90 OR p_latitude > 90) THEN
        RAISE EXCEPTION 'Latitude must be between -90 and 90 degrees.';
    END IF;

    IF p_longitude IS NOT NULL AND (p_longitude < -180 OR p_longitude > 180) THEN
        RAISE EXCEPTION 'Longitude must be between -180 and 180 degrees.';
    END IF;

    -- 2. Safe Pagination Clamping
    v_clamped_limit := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
    v_clamped_offset := GREATEST(COALESCE(p_offset, 0), 0);

    -- 3. Return Filtered Pandit Directory with Proximity & Balanced Discovery
    -- Uses clean derived-table architecture (raw) so distance_km, rating_avg, and approved_at
    -- are authoritative input columns in the outer ORDER BY without alias-resolution failures.
    RETURN QUERY
    SELECT 
        raw.id,
        raw.display_name,
        raw.avatar_url,
        raw.bio,
        raw.years_experience,
        raw.languages,
        raw.public_status,
        raw.rating_avg,
        raw.rating_count,
        raw.offering_names,
        raw.puja_price,
        raw.distance_km,
        raw.kundli_enabled,
        raw.kundli_price,
        raw.home_price,
        raw.temple_price,
        raw.remote_price,
        raw.city
    FROM (
        SELECT 
            pp.id,
            pr.display_name,
            pr.avatar_url,
            pp.bio,
            pp.years_experience,
            pp.languages,
            pp.public_status,
            rev.rating_avg,
            COALESCE(rev.rating_count, 0::bigint) AS rating_count,
            offerings.names AS offering_names,
            -- Effective price resolved from requested service_mode, falling back to lowest available mode price.
            -- UI & Ritual Pricing Invariant:
            --   When p_puja_service_id IS NULL (general directory or home discovery), pps_target is NULL,
            --   so puja_price evaluates to NULL. The UI intentionally hides pricing until a specific Vedic
            --   ritual is selected because ritual complexities and samagri requirements vary fundamentally.
            --   When p_puja_service_id is provided, puja_price resolves to the exact ritual price for the requested mode.
            CASE p_service_mode
                WHEN 'home' THEN pps_target.home_price
                WHEN 'temple' THEN pps_target.temple_price
                WHEN 'remote' THEN pps_target.remote_price
                ELSE COALESCE(
                    pps_target.price,
                    pps_target.home_price,
                    pps_target.temple_price,
                    pps_target.remote_price
                )
            END AS puja_price,
            psa_nearest.distance_km,
            pp.kundli_enabled,
            pp.kundli_price,
            pps_target.home_price,
            pps_target.temple_price,
            pps_target.remote_price,
            -- Authoritative primary city from qualifying service area (NULL if none; NO fabricated default)
            psa_nearest.city AS city,
            pp.approved_at
        FROM public.pandit_profiles pp
        JOIN public.profiles pr ON pr.id = pp.user_id
        -- 1. Active offerings summary (exactly one active offerings summary)
        LEFT JOIN LATERAL (
            SELECT array_agg(ps.name ORDER BY ps.name) AS names
            FROM public.pandit_puja_services pps_all
            JOIN public.puja_services ps ON ps.id = pps_all.puja_service_id
            WHERE pps_all.pandit_id = pp.id 
              AND pps_all.is_active = true 
              AND ps.is_active = true
        ) offerings ON true
        -- 2. Target puja offering join (exactly one target puja offering join)
        LEFT JOIN (
            SELECT pps_sub.*
            FROM public.pandit_puja_services pps_sub
            JOIN public.puja_services ps_sub ON ps_sub.id = pps_sub.puja_service_id
            WHERE pps_sub.is_active = true 
              AND ps_sub.is_active = true
        ) pps_target 
            ON pps_target.pandit_id = pp.id 
           AND pps_target.puja_service_id = p_puja_service_id
        -- 3. Published review aggregation (exactly one published-review aggregation)
        LEFT JOIN LATERAL (
            SELECT 
                ROUND(AVG(r.rating)::numeric, 2) AS rating_avg,
                COUNT(r.id)::bigint AS rating_count
            FROM public.reviews r
            WHERE r.pandit_id = pp.id 
              AND r.visibility_status = 'published'
        ) rev ON true
        -- 4. Qualifying service-area selection (exactly one qualifying service-area selection)
        -- Calculates distance_km exactly once.
        -- Mutually exclusive location matching:
        --   1. If GPS coordinates supplied: ONLY service areas within configured GPS radius qualify.
        --   2. If no GPS, but both city and pincode supplied: combined city + pincode rule.
        --   3. If only city supplied: match city.
        --   4. If only pincode supplied: match pincode.
        --   5. If no location supplied (or remote mode): do not select an arbitrary physical area (city & distance_km evaluate to NULL).
        -- The returned city and distance come from the EXACT SAME service area that qualified the pandit.
        LEFT JOIN LATERAL (
            SELECT 
                psa.city,
                psa.latitude,
                psa.longitude,
                psa.radius_km,
                CASE 
                    WHEN p_service_mode = 'remote' THEN NULL
                    WHEN p_latitude IS NOT NULL 
                         AND p_longitude IS NOT NULL 
                         AND psa.latitude IS NOT NULL 
                         AND psa.longitude IS NOT NULL THEN
                        ROUND((extensions.st_distance(
                            extensions.st_setsrid(extensions.st_makepoint(psa.longitude, psa.latitude), 4326)::extensions.geography,
                            extensions.st_setsrid(extensions.st_makepoint(p_longitude, p_latitude), 4326)::extensions.geography
                        ) / 1000.0)::numeric, 2)
                    ELSE NULL
                END AS distance_km
            FROM public.pandit_service_areas psa
            WHERE psa.pandit_id = pp.id 
              AND psa.is_active = true
              AND (p_service_mode IS NULL OR p_service_mode != 'remote')
              AND (
                  CASE 
                      -- 1. Precise GPS coordinates supplied: ONLY service areas within configured GPS radius qualify
                      WHEN p_latitude IS NOT NULL AND p_longitude IS NOT NULL THEN
                          psa.latitude IS NOT NULL 
                          AND psa.longitude IS NOT NULL 
                          AND extensions.st_dwithin(
                              extensions.st_setsrid(extensions.st_makepoint(psa.longitude, psa.latitude), 4326)::extensions.geography,
                              extensions.st_setsrid(extensions.st_makepoint(p_longitude, p_latitude), 4326)::extensions.geography,
                              psa.radius_km * 1000
                          )
                      -- 2. Combined City AND Pincode provided (no GPS)
                      WHEN (p_city IS NOT NULL AND trim(p_city) != '') AND (p_pincode IS NOT NULL AND trim(p_pincode) != '') THEN
                          lower(trim(psa.city)) = lower(trim(p_city))
                          AND (
                              trim(psa.pincode) = trim(p_pincode)
                              OR psa.pincode IS NULL
                          )
                      -- 3. City-only provided (no GPS)
                      WHEN p_city IS NOT NULL AND trim(p_city) != '' THEN
                          lower(trim(psa.city)) = lower(trim(p_city))
                      -- 4. Pincode-only provided (no GPS)
                      WHEN p_pincode IS NOT NULL AND trim(p_pincode) != '' THEN
                          trim(psa.pincode) = trim(p_pincode)
                      -- 5. No location supplied: do not match any arbitrary service area
                      ELSE false
                  END
              )
            ORDER BY 
                CASE 
                    WHEN p_latitude IS NOT NULL AND p_longitude IS NOT NULL 
                         AND psa.latitude IS NOT NULL AND psa.longitude IS NOT NULL THEN
                        extensions.st_distance(
                            extensions.st_setsrid(extensions.st_makepoint(psa.longitude, psa.latitude), 4326)::extensions.geography,
                            extensions.st_setsrid(extensions.st_makepoint(p_longitude, p_latitude), 4326)::extensions.geography
                        )
                    ELSE NULL 
                END ASC NULLS LAST,
                psa.created_at ASC
            LIMIT 1
        ) psa_nearest ON true
        WHERE pp.verification_status = 'approved'
          -- Booking eligibility filter: if true, only return actively available pandits
          AND (
              p_booking_eligible_only = false
              OR pp.public_status = 'available'::public.pandit_public_status
          )
          -- When specific puja is requested, Pandit must offer that active ritual
          AND (
              p_puja_service_id IS NULL 
              OR pps_target.id IS NOT NULL
          )
          -- Service-mode qualification check (single logically complete predicate)
          AND (
              p_service_mode IS NULL
              OR (
                  p_puja_service_id IS NOT NULL AND (
                      CASE p_service_mode
                          WHEN 'home' THEN pps_target.home_price IS NOT NULL AND pps_target.home_price > 0
                          WHEN 'temple' THEN pps_target.temple_price IS NOT NULL AND pps_target.temple_price > 0
                          WHEN 'remote' THEN pps_target.remote_price IS NOT NULL AND pps_target.remote_price > 0
                          ELSE false
                      END
                  )
              )
              OR (
                  p_puja_service_id IS NULL AND EXISTS (
                      SELECT 1 
                      FROM public.pandit_puja_services pps_mode_chk
                      JOIN public.puja_services ps_mode_chk ON ps_mode_chk.id = pps_mode_chk.puja_service_id
                      WHERE pps_mode_chk.pandit_id = pp.id
                        AND pps_mode_chk.is_active = true
                        AND ps_mode_chk.is_active = true
                        AND (
                            CASE p_service_mode
                                WHEN 'home' THEN pps_mode_chk.home_price IS NOT NULL AND pps_mode_chk.home_price > 0
                                WHEN 'temple' THEN pps_mode_chk.temple_price IS NOT NULL AND pps_mode_chk.temple_price > 0
                                WHEN 'remote' THEN pps_mode_chk.remote_price IS NOT NULL AND pps_mode_chk.remote_price > 0
                                ELSE false
                            END
                        )
                  )
              )
          )
          -- Geographic filtering for Home service mode:
          -- Supports GPS coordinates, city-only, pincode-only, and combined city+pincode matching.
          -- When p_booking_eligible_only = true, missing location is strictly rejected.
          AND (
              p_service_mode IS NULL 
              OR p_service_mode != 'home'
              OR (
                  CASE 
                      -- 1. Precise GPS coordinates supplied
                      WHEN p_latitude IS NOT NULL AND p_longitude IS NOT NULL THEN
                          EXISTS (
                              SELECT 1 
                              FROM public.pandit_service_areas psa_chk
                              WHERE psa_chk.pandit_id = pp.id
                                AND psa_chk.is_active = true
                                AND psa_chk.latitude IS NOT NULL 
                                AND psa_chk.longitude IS NOT NULL
                                AND extensions.st_dwithin(
                                    extensions.st_setsrid(extensions.st_makepoint(psa_chk.longitude, psa_chk.latitude), 4326)::extensions.geography,
                                    extensions.st_setsrid(extensions.st_makepoint(p_longitude, p_latitude), 4326)::extensions.geography,
                                    psa_chk.radius_km * 1000
                                )
                          )
                      -- 2. Combined City AND Pincode provided
                      WHEN (p_city IS NOT NULL AND trim(p_city) != '') AND (p_pincode IS NOT NULL AND trim(p_pincode) != '') THEN
                          EXISTS (
                              SELECT 1 
                              FROM public.pandit_service_areas psa_chk
                              WHERE psa_chk.pandit_id = pp.id
                                AND psa_chk.is_active = true
                                AND lower(trim(psa_chk.city)) = lower(trim(p_city))
                                AND (
                                    trim(psa_chk.pincode) = trim(p_pincode)
                                    OR psa_chk.pincode IS NULL
                                )
                          )
                      -- 3. City-only provided
                      WHEN p_city IS NOT NULL AND trim(p_city) != '' THEN
                          EXISTS (
                              SELECT 1 
                              FROM public.pandit_service_areas psa_chk
                              WHERE psa_chk.pandit_id = pp.id
                                AND psa_chk.is_active = true
                                AND lower(trim(psa_chk.city)) = lower(trim(p_city))
                          )
                      -- 4. Pincode-only provided
                      WHEN p_pincode IS NOT NULL AND trim(p_pincode) != '' THEN
                          EXISTS (
                              SELECT 1 
                              FROM public.pandit_service_areas psa_chk
                              WHERE psa_chk.pandit_id = pp.id
                                AND psa_chk.is_active = true
                                AND trim(psa_chk.pincode) = trim(p_pincode)
                          )
                      -- 5. No location supplied:
                      ELSE
                          (p_booking_eligible_only = false) AND EXISTS (
                              SELECT 1 
                              FROM public.pandit_service_areas psa_chk
                              WHERE psa_chk.pandit_id = pp.id
                                AND psa_chk.is_active = true
                          )
                  END
              )
          )
          -- Temple association filtering for Temple service mode
          AND (
              p_service_mode IS NULL
              OR p_service_mode != 'temple'
              OR p_temple_id IS NULL
              OR EXISTS (
                  SELECT 1
                  FROM public.pandit_temples pt
                  JOIN public.temples t ON t.id = pt.temple_id
                  WHERE pt.pandit_id = pp.id
                    AND pt.temple_id = p_temple_id
                    AND pt.status = 'approved'::public.pandit_temple_association_status
                    AND pt.is_active = true
                    AND t.is_active = true
              )
          )
    ) AS raw
    ORDER BY 
        -- 1. Proximity first ONLY when coordinates supplied AND mode is NOT remote
        CASE 
            WHEN p_latitude IS NOT NULL AND p_longitude IS NOT NULL 
                 AND (p_service_mode IS NULL OR p_service_mode != 'remote') 
            THEN raw.distance_km 
            ELSE NULL 
        END ASC NULLS LAST,
        -- 2. Balanced discovery score: balances established high ratings with new pandit visibility
        (
            COALESCE(raw.rating_avg, 4.2) * 15.0
            + LEAST(COALESCE(raw.years_experience, 5), 25) * 1.0
            + CASE 
                WHEN raw.approved_at >= (now() - INTERVAL '30 days') OR COALESCE(raw.rating_count, 0) = 0 
                THEN 15.0 + (abs(hashtext(raw.id::text)) % 10)
                ELSE 0.0 
              END
        ) DESC,
        raw.rating_count DESC NULLS LAST,
        raw.approved_at DESC NULLS LAST,
        raw.display_name ASC
    LIMIT v_clamped_limit
    OFFSET v_clamped_offset;
END;
$$;

-- Explicit ACL hardening: Revoke from PUBLIC, grant only to anon, authenticated, service_role
REVOKE ALL ON FUNCTION public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN, TEXT, TEXT) TO anon, authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 3. Create get_customer_pandit_detail Dedicated RPC
-- -----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.get_customer_pandit_detail(UUID);

CREATE OR REPLACE FUNCTION public.get_customer_pandit_detail(
    p_pandit_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_pandit_json JSONB;
    v_offerings_json JSONB;
    v_reviews_json JSONB;
    v_temples_json JSONB;
    v_service_areas_json JSONB;
    v_city_display TEXT;
BEGIN
    -- 1. Validate Pandit existence and approval status
    -- Security requirement: unapproved, pending, or suspended pandits cannot be viewed by customers
    IF NOT EXISTS (
        SELECT 1 FROM public.pandit_profiles
        WHERE id = p_pandit_id AND verification_status = 'approved'
    ) THEN
        RETURN NULL;
    END IF;

    -- 2. Build Service Areas Representation
    -- Returns all active service areas for this pandit, plus formatted distinct cities
    SELECT 
        COALESCE(
            jsonb_agg(
                jsonb_build_object(
                    'id', psa.id,
                    'city', psa.city,
                    'state', psa.state,
                    'pincode', psa.pincode,
                    'radius_km', psa.radius_km
                ) ORDER BY psa.created_at ASC
            ),
            '[]'::jsonb
        ),
        string_agg(DISTINCT psa.city, ', ' ORDER BY psa.city)
    INTO v_service_areas_json, v_city_display
    FROM public.pandit_service_areas psa
    WHERE psa.pandit_id = p_pandit_id AND psa.is_active = true;

    -- 3. Build Pandit Profile JSON (Strictly Public Fields, No PII, No Fabricated Defaults)
    -- Security requirement: Do not expose private auth user_id or PII to public customers
    SELECT jsonb_build_object(
        'id', pp.id,
        'display_name', pr.display_name,
        'avatar_url', pr.avatar_url,
        'bio', pp.bio,
        'years_experience', pp.years_experience,
        'languages', pp.languages,
        'public_status', pp.public_status,
        'verification_status', pp.verification_status,
        'service_radius_km', pp.service_radius_km,
        'kundli_enabled', pp.kundli_enabled,
        'kundli_price', pp.kundli_price,
        'city', v_city_display,
        'service_areas', v_service_areas_json,
        'rating_avg', rev.rating_avg,
        'rating_count', COALESCE(rev.rating_count, 0)
    ) INTO v_pandit_json
    FROM public.pandit_profiles pp
    JOIN public.profiles pr ON pr.id = pp.user_id
    LEFT JOIN LATERAL (
        SELECT 
            ROUND(AVG(r.rating)::numeric, 2) AS rating_avg,
            COUNT(r.id)::bigint AS rating_count
        FROM public.reviews r
        WHERE r.pandit_id = pp.id AND r.visibility_status = 'published'
    ) rev ON true
    WHERE pp.id = p_pandit_id;

    -- 4. Build Active Puja Offerings JSON (strictly active rituals and active offerings)
    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', pps.id,
                'pandit_id', pps.pandit_id,
                'puja_service_id', pps.puja_service_id,
                'price', pps.price,
                'home_price', pps.home_price,
                'temple_price', pps.temple_price,
                'remote_price', pps.remote_price,
                'currency', COALESCE(pps.currency, 'INR'),
                'duration_minutes', pps.duration_minutes,
                'is_active', pps.is_active,
                'puja_service', jsonb_build_object(
                    'id', ps.id,
                    'name', ps.name,
                    'default_duration_minutes', ps.default_duration_minutes,
                    'allowed_modes', ps.allowed_modes
                )
            ) ORDER BY ps.name ASC
        ),
        '[]'::jsonb
    ) INTO v_offerings_json
    FROM public.pandit_puja_services pps
    JOIN public.puja_services ps ON ps.id = pps.puja_service_id
    WHERE pps.pandit_id = p_pandit_id 
      AND pps.is_active = true 
      AND ps.is_active = true;

    -- 5. Build Published Reviews JSON
    -- Security requirement: Remove unnecessary internal identifiers (booking_id, pandit_id)
    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', r.id,
                'rating', r.rating,
                'comment', r.comment,
                'visibility_status', r.visibility_status,
                'created_at', r.created_at,
                'reviewer_label', COALESCE(r.reviewer_label, 'Verified Devotee'),
                'service_mode', b.service_mode,
                'puja_name', ps_rev.name
            ) ORDER BY r.created_at DESC
        ),
        '[]'::jsonb
    ) INTO v_reviews_json
    FROM (
        SELECT r_sub.*
        FROM public.reviews r_sub
        WHERE r_sub.pandit_id = p_pandit_id 
          AND r_sub.visibility_status = 'published'
        ORDER BY r_sub.created_at DESC
        LIMIT 20
    ) r
    LEFT JOIN public.bookings b ON b.id = r.booking_id
    LEFT JOIN public.puja_services ps_rev ON ps_rev.id = b.puja_service_id;

    -- 6. Build Approved Temple Associations JSON (if any)
    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'temple_id', t.id,
                'temple_name', t.name,
                'city', t.city
            ) ORDER BY t.name ASC
        ),
        '[]'::jsonb
    ) INTO v_temples_json
    FROM public.pandit_temples pt
    JOIN public.temples t ON t.id = pt.temple_id
    WHERE pt.pandit_id = p_pandit_id 
      AND pt.status = 'approved'::public.pandit_temple_association_status
      AND pt.is_active = true
      AND t.is_active = true;

    -- 7. Attach temples to pandit object and assemble final response
    v_pandit_json := jsonb_set(v_pandit_json, '{temples}', v_temples_json);

    RETURN jsonb_build_object(
        'pandit', v_pandit_json,
        'offerings', v_offerings_json,
        'reviews', v_reviews_json
    );
END;
$$;

-- Explicit ACL hardening: Revoke from PUBLIC, grant only to anon, authenticated, service_role
REVOKE ALL ON FUNCTION public.get_customer_pandit_detail(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_pandit_detail(UUID) TO anon, authenticated, service_role;
