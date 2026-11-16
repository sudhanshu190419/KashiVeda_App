-- ============================================================================
-- Migration 066: Fix Reviewer Label Reference in get_customer_pandit_detail
--
-- Description:
--   Remediates a runtime defect in public.get_customer_pandit_detail(UUID)
--   where query referenced non-existent column "r.reviewer_label" in public.reviews,
--   causing PostgreSQL error 42703 (undefined_column).
--
-- Corrections Applied:
--   - Replaces COALESCE(r.reviewer_label, 'Verified Devotee') with 'Verified Devotee'::text
--   - Preserves devotee anonymity as established in Migration 044
--   - Maintains SECURITY DEFINER with fixed search_path = public, extensions
--   - Preserves explicit ACL: REVOKE from PUBLIC, GRANT to anon, authenticated, service_role
-- ============================================================================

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
    -- 1. Validate Pandit existence, approval status, and active devotee profile
    -- Security requirement: unapproved, pending, or suspended/deleted profiles cannot be viewed by customers
    IF NOT EXISTS (
        SELECT 1 
        FROM public.pandit_profiles pp
        JOIN public.profiles pr ON pr.id = pp.user_id
        WHERE pp.id = p_pandit_id 
          AND pp.verification_status = 'approved'
          AND pr.status = 'active'::public.profile_status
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
    -- Restrict to active devotee/pandit profiles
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
    JOIN public.profiles pr ON pr.id = pp.user_id AND pr.status = 'active'::public.profile_status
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
    -- Fix: reviewer_label is static 'Verified Devotee' to maintain devotee anonymity without referencing non-existent column
    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', r.id,
                'rating', r.rating,
                'comment', r.comment,
                'visibility_status', r.visibility_status,
                'created_at', r.created_at,
                'reviewer_label', 'Verified Devotee'::text,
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

