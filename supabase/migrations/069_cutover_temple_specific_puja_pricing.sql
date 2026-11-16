-- =============================================================================
-- Migration: 069_cutover_temple_specific_puja_pricing.sql
-- Description: Cutover Migration for Temple-Specific Puja Pricing (Option B)
--              Updates get_customer_pandits() and create_or_validate_booking()
--              to strictly enforce authoritative Temple-specific pricing.
-- Source of Truth: Kashi Veda Phase 14 Mode-Specific Pricing & 061 Booking Lifecycle
-- NOTE: CREATED ONLY. DO NOT APPLY OR PUSH AUTOMATICALLY.
--       APPLY ONLY AFTER Pandit Temple Pricing Readiness has been confirmed
--       using the diagnostic readiness query.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Update Discovery RPC: public.get_customer_pandits
-- -----------------------------------------------------------------------------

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

    -- 3. Return Filtered Pandit Directory with Temple-Specific Isolation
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
            -- Authoritative Puja Price Resolution (Zero cross-leakage or silent fallback)
            CASE p_service_mode
                WHEN 'home' THEN pps_target.home_price
                WHEN 'temple' THEN ptpo_target.temple_price
                WHEN 'remote' THEN pps_target.remote_price
                ELSE COALESCE(
                    pps_target.price,
                    pps_target.home_price,
                    pps_target.remote_price
                )
            END AS puja_price,
            psa_nearest.distance_km,
            pp.kundli_enabled,
            pp.kundli_price,
            pps_target.home_price,
            -- Temple Price: Never expose legacy global price when temple context is absent
            CASE 
                WHEN p_service_mode = 'temple' AND p_temple_id IS NOT NULL 
                THEN ptpo_target.temple_price 
                ELSE NULL 
            END AS temple_price,
            pps_target.remote_price,
            psa_nearest.city AS city,
            pp.approved_at
        FROM public.pandit_profiles pp
        -- Devotee & Pandit account must be active
        JOIN public.profiles pr ON pr.id = pp.user_id AND pr.status = 'active'::public.profile_status
        -- 1. Active offerings summary
        LEFT JOIN LATERAL (
            SELECT array_agg(ps.name ORDER BY ps.name) AS names
            FROM public.pandit_puja_services pps_all
            JOIN public.puja_services ps ON ps.id = pps_all.puja_service_id
            WHERE pps_all.pandit_id = pp.id 
              AND pps_all.is_active = true 
              AND ps.is_active = true
        ) offerings ON true
        -- 2. Base puja offering join
        LEFT JOIN (
            SELECT pps_sub.*
            FROM public.pandit_puja_services pps_sub
            JOIN public.puja_services ps_sub ON ps_sub.id = pps_sub.puja_service_id
            WHERE pps_sub.is_active = true 
              AND ps_sub.is_active = true
        ) pps_target 
            ON pps_target.pandit_id = pp.id 
           AND pps_target.puja_service_id = p_puja_service_id
        -- 3. Temple-Specific offering join (strictly scoped to p_temple_id and validated allowed_modes)
        LEFT JOIN (
            SELECT ptpo_sub.*, ps_temple.allowed_modes
            FROM public.pandit_temple_puja_offerings ptpo_sub
            JOIN public.puja_services ps_temple ON ps_temple.id = ptpo_sub.puja_service_id
            WHERE ptpo_sub.temple_id = p_temple_id
              AND ptpo_sub.is_active = true
              AND ptpo_sub.temple_price IS NOT NULL
              AND ptpo_sub.temple_price > 0
              AND ps_temple.is_active = true
              AND 'temple'::public.service_mode = ANY(ps_temple.allowed_modes)
        ) ptpo_target
            ON ptpo_target.pandit_id = pp.id
           AND ptpo_target.puja_service_id = p_puja_service_id
        -- 4. Published review aggregation
        LEFT JOIN LATERAL (
            SELECT 
                ROUND(AVG(r.rating)::numeric, 2) AS rating_avg,
                COUNT(r.id)::bigint AS rating_count
            FROM public.reviews r
            WHERE r.pandit_id = pp.id 
              AND r.visibility_status = 'published'
        ) rev ON true
        -- 5. Qualifying service-area selection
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
                      WHEN p_latitude IS NOT NULL AND p_longitude IS NOT NULL THEN
                          psa.latitude IS NOT NULL 
                          AND psa.longitude IS NOT NULL 
                          AND extensions.st_dwithin(
                              extensions.st_setsrid(extensions.st_makepoint(psa.longitude, psa.latitude), 4326)::extensions.geography,
                              extensions.st_setsrid(extensions.st_makepoint(p_longitude, p_latitude), 4326)::extensions.geography,
                              psa.radius_km * 1000
                          )
                      WHEN (p_city IS NOT NULL AND trim(p_city) != '') AND (p_pincode IS NOT NULL AND trim(p_pincode) != '') THEN
                          lower(trim(psa.city)) = lower(trim(p_city))
                          AND (
                              trim(psa.pincode) = trim(p_pincode)
                              OR psa.pincode IS NULL
                          )
                      WHEN p_city IS NOT NULL AND trim(p_city) != '' THEN
                          lower(trim(psa.city)) = lower(trim(p_city))
                      WHEN p_pincode IS NOT NULL AND trim(p_pincode) != '' THEN
                          trim(psa.pincode) = trim(p_pincode)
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
          -- General availability check
          AND (
              p_booking_eligible_only = false
              OR pp.public_status = 'available'::public.pandit_public_status
          )
          -- Specific Temple mode booking discovery strictly requires Pandit to be currently available
          AND (
              p_service_mode IS NULL
              OR p_service_mode != 'temple'
              OR pp.public_status = 'available'::public.pandit_public_status
          )
          AND (
              p_puja_service_id IS NULL 
              OR pps_target.id IS NOT NULL
          )
          -- Service-mode qualification check with strict allowed_modes validation
          AND (
              p_service_mode IS NULL
              OR (
                  p_puja_service_id IS NOT NULL AND (
                      CASE p_service_mode
                          WHEN 'home' THEN (
                              pps_target.home_price IS NOT NULL 
                              AND pps_target.home_price > 0
                          )
                          WHEN 'temple' THEN (
                              p_temple_id IS NOT NULL 
                              AND ptpo_target.id IS NOT NULL 
                              AND ptpo_target.temple_price IS NOT NULL 
                              AND ptpo_target.temple_price > 0
                              AND 'temple'::public.service_mode = ANY(ptpo_target.allowed_modes)
                          )
                          WHEN 'remote' THEN (
                              pps_target.remote_price IS NOT NULL 
                              AND pps_target.remote_price > 0
                          )
                          ELSE false
                      END
                  )
              )
              OR (
                  p_puja_service_id IS NULL AND (
                      CASE p_service_mode
                          WHEN 'home' THEN EXISTS (
                              SELECT 1 FROM public.pandit_puja_services pps_mode_chk
                              JOIN public.puja_services ps_chk ON ps_chk.id = pps_mode_chk.puja_service_id
                              WHERE pps_mode_chk.pandit_id = pp.id
                                AND pps_mode_chk.is_active = true
                                AND pps_mode_chk.home_price IS NOT NULL
                                AND pps_mode_chk.home_price > 0
                                AND ps_chk.is_active = true
                                AND 'home'::public.service_mode = ANY(ps_chk.allowed_modes)
                          )
                          WHEN 'temple' THEN (
                              p_temple_id IS NOT NULL AND EXISTS (
                                  SELECT 1 FROM public.pandit_temple_puja_offerings ptpo_chk
                                  JOIN public.puja_services ps_chk ON ps_chk.id = ptpo_chk.puja_service_id
                                  WHERE ptpo_chk.pandit_id = pp.id
                                    AND ptpo_chk.temple_id = p_temple_id
                                    AND ptpo_chk.is_active = true
                                    AND ptpo_chk.temple_price IS NOT NULL
                                    AND ptpo_chk.temple_price > 0
                                    AND ps_chk.is_active = true
                                    AND 'temple'::public.service_mode = ANY(ps_chk.allowed_modes)
                              )
                          )
                          WHEN 'remote' THEN EXISTS (
                              SELECT 1 FROM public.pandit_puja_services pps_mode_chk
                              JOIN public.puja_services ps_chk ON ps_chk.id = pps_mode_chk.puja_service_id
                              WHERE pps_mode_chk.pandit_id = pp.id
                                AND pps_mode_chk.is_active = true
                                AND pps_mode_chk.remote_price IS NOT NULL
                                AND pps_mode_chk.remote_price > 0
                                AND ps_chk.is_active = true
                                AND 'remote'::public.service_mode = ANY(ps_chk.allowed_modes)
                          )
                          ELSE false
                      END
                  )
              )
          )
          -- Geographic filtering for Home service mode (Preserved unchanged)
          AND (
              p_service_mode IS NULL 
              OR p_service_mode != 'home'
              OR (
                  CASE 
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
                      WHEN p_city IS NOT NULL AND trim(p_city) != '' THEN
                          EXISTS (
                              SELECT 1 
                              FROM public.pandit_service_areas psa_chk
                              WHERE psa_chk.pandit_id = pp.id
                                AND psa_chk.is_active = true
                                AND lower(trim(psa_chk.city)) = lower(trim(p_city))
                          )
                      WHEN p_pincode IS NOT NULL AND trim(p_pincode) != '' THEN
                          EXISTS (
                              SELECT 1 
                              FROM public.pandit_service_areas psa_chk
                              WHERE psa_chk.pandit_id = pp.id
                                AND psa_chk.is_active = true
                                AND trim(psa_chk.pincode) = trim(p_pincode)
                          )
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
        CASE 
            WHEN p_latitude IS NOT NULL AND p_longitude IS NOT NULL 
                 AND (p_service_mode IS NULL OR p_service_mode != 'remote') 
            THEN raw.distance_km 
            ELSE NULL 
        END ASC NULLS LAST,
        (
            COALESCE(raw.rating_avg, 4.2) * 15.0
            + LEAST(COALESCE(raw.years_experience, 5), 25) * 1.0
            + CASE 
                WHEN raw.approved_at >= (now() - INTERVAL '30 days') OR COALESCE(raw.rating_count, 0) = 0 
                THEN 15.0 + (abs(hashtext(raw.id::text)::bigint) % 10)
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

REVOKE ALL ON FUNCTION public.get_customer_pandits(
    public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN, TEXT, TEXT
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.get_customer_pandits(
    public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN, TEXT, TEXT
) TO anon, authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 2. Update Booking Creation RPC: public.create_or_validate_booking
--    Full authoritative replacement preserving all Migration 061 lifecycle invariants
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_or_validate_booking(
    p_pandit_id UUID,
    p_puja_service_id UUID,
    p_service_mode public.service_mode,
    p_scheduled_start_at TIMESTAMPTZ,
    p_address_id UUID DEFAULT NULL,
    p_temple_id UUID DEFAULT NULL,
    p_samagri_package_id UUID DEFAULT NULL,
    p_custom_samagri_item_ids UUID[] DEFAULT NULL,
    p_custom_samagri_quantities NUMERIC[] DEFAULT NULL,
    p_prasad_item_ids UUID[] DEFAULT NULL,
    p_prasad_quantities NUMERIC[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_customer_id UUID;
    v_pandit RECORD;
    v_puja RECORD;
    v_pandit_puja RECORD;
    v_policy RECORD;
    v_address RECORD;
    v_temple RECORD;
    v_package RECORD;
    v_samagri_item RECORD;
    v_prasad_item RECORD;

    v_duration_minutes INTEGER;
    v_scheduled_end_at TIMESTAMPTZ;
    v_dow INTEGER;
    v_start_time TIME;
    v_end_time TIME;

    v_puja_price NUMERIC(12,2);
    v_samagri_total NUMERIC(12,2) := 0.00;
    v_prasad_total NUMERIC(12,2) := 0.00;
    v_advance_percent NUMERIC(5,2);
    v_advance_amount NUMERIC(12,2);
    v_balance_amount NUMERIC(12,2);
    v_total_amount NUMERIC(12,2);

    v_booking_id UUID;
    v_booking_number TEXT;
    v_payment_order_id UUID;

    v_idx INTEGER;
    v_pkg_item_count INTEGER;
    v_item_qty NUMERIC(12,3);
    v_item_price NUMERIC(12,2);
    v_item_total NUMERIC(12,2);
BEGIN
    -- 1. Authenticate Caller & Active Profile Verification
    v_customer_id := auth.uid();
    IF v_customer_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to create a booking.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_customer_id AND status = 'active'::public.profile_status
    ) THEN
        RAISE EXCEPTION 'Authenticated customer account is not active.';
    END IF;

    -- Validate scheduled start timestamp in future
    IF p_scheduled_start_at IS NULL OR p_scheduled_start_at <= now() THEN
        RAISE EXCEPTION 'Scheduled booking time must be in the future.';
    END IF;

    -- 2. Concurrency Protection & Pandit Status Validation
    SELECT * INTO v_pandit
    FROM public.pandit_profiles
    WHERE id = p_pandit_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected Pandit does not exist.';
    END IF;

    -- Verify Pandit's primary profile is active
    IF NOT EXISTS (
        SELECT 1 FROM public.profiles pr
        WHERE pr.id = v_pandit.user_id AND pr.status = 'active'::public.profile_status
    ) THEN
        RAISE EXCEPTION 'Selected Pandit account is not active.';
    END IF;

    -- Canonical verification_status check: must be 'approved'
    IF v_pandit.verification_status != 'approved' THEN
        RAISE EXCEPTION 'Selected Pandit is not currently approved for bookings.';
    END IF;

    -- Canonical public_status check: must be 'available'
    IF v_pandit.public_status != 'available' THEN
        RAISE EXCEPTION 'Selected Pandit is currently unavailable and cannot receive new bookings.';
    END IF;

    -- 3. Validate Master Puja Service & Catalog Mode Support
    SELECT * INTO v_puja
    FROM public.puja_services
    WHERE id = p_puja_service_id AND is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected Puja ritual is not active or does not exist.';
    END IF;

    -- Canonical allowed_modes column check
    IF NOT (p_service_mode = ANY(v_puja.allowed_modes)) THEN
        RAISE EXCEPTION 'Service mode % is not supported for this Puja in catalog.', p_service_mode;
    END IF;

    -- 4. Validate Pandit Offering & Mode-Specific Dakshina Pricing
    SELECT * INTO v_pandit_puja
    FROM public.pandit_puja_services
    WHERE pandit_id = p_pandit_id 
      AND puja_service_id = p_puja_service_id 
      AND is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pandit does not offer the requested Puja service.';
    END IF;

    -- Authoritative Mode-Specific Price Resolution
    IF p_service_mode = 'home' THEN
        v_puja_price := v_pandit_puja.home_price;
        IF v_puja_price IS NULL OR v_puja_price <= 0 THEN
            RAISE EXCEPTION 'Selected Pandit does not offer "%" in Home mode.', v_puja.name;
        END IF;

    ELSIF p_service_mode = 'remote' THEN
        v_puja_price := v_pandit_puja.remote_price;
        IF v_puja_price IS NULL OR v_puja_price <= 0 THEN
            RAISE EXCEPTION 'Selected Pandit does not offer "%" in Remote mode.', v_puja.name;
        END IF;

    ELSIF p_service_mode = 'temple' THEN
        -- Revalidate the entire Pandit-Temple-Puja triad authoritatively
        IF p_temple_id IS NULL THEN
            RAISE EXCEPTION 'Temple selection is required for Temple Puja bookings.';
        END IF;

        SELECT * INTO v_temple
        FROM public.temples
        WHERE id = p_temple_id AND is_active = true;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Selected Temple is not active or does not exist.';
        END IF;

        -- Temple association check: Pandit must have an approved, active association with this exact temple
        IF NOT EXISTS (
            SELECT 1 
            FROM public.pandit_temples pt
            WHERE pt.pandit_id = p_pandit_id
              AND pt.temple_id = p_temple_id
              AND pt.status = 'approved'::public.pandit_temple_association_status
              AND pt.is_active = true
        ) THEN
            RAISE EXCEPTION 'Selected Pandit is not authorized to perform rituals at the selected Temple.';
        END IF;

        -- Authoritative Temple-Specific Price Resolution from pandit_temple_puja_offerings
        -- Explicit safeguard: Strict match on (pandit_id, temple_id, puja_service_id, is_active)
        SELECT ptpo.temple_price INTO v_puja_price
        FROM public.pandit_temple_puja_offerings ptpo
        WHERE ptpo.pandit_id = p_pandit_id
          AND ptpo.temple_id = p_temple_id
          AND ptpo.puja_service_id = p_puja_service_id
          AND ptpo.is_active = true;

        IF NOT FOUND OR v_puja_price IS NULL OR v_puja_price <= 0 THEN
            RAISE EXCEPTION 'Selected Pandit has not configured active pricing for "%" at %.', v_puja.name, v_temple.name;
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid service mode: %', p_service_mode;
    END IF;

    -- Authoritative Duration Resolution: Pandit override or Master Catalog default
    v_duration_minutes := COALESCE(v_pandit_puja.duration_minutes, v_puja.default_duration_minutes);
    IF v_duration_minutes IS NULL OR v_duration_minutes <= 0 THEN
        v_duration_minutes := 60;
    END IF;

    v_scheduled_end_at := p_scheduled_start_at + (v_duration_minutes || ' minutes')::interval;

    -- 5. Service Mode Specific Validation & Geographic Coverage
    IF p_service_mode = 'home' THEN
        IF p_address_id IS NULL THEN
            RAISE EXCEPTION 'Customer address is required for Home Puja bookings.';
        END IF;

        SELECT * INTO v_address
        FROM public.customer_addresses
        WHERE id = p_address_id AND customer_id = v_customer_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Provided address does not belong to the authenticated customer.';
        END IF;

        IF v_address.latitude IS NULL OR v_address.longitude IS NULL THEN
            RAISE EXCEPTION 'Customer address must have valid geographical coordinates for Home service validation.';
        END IF;

        -- Authoritative Service Radius Check via PostGIS against pandit_service_areas
        IF NOT EXISTS (
            SELECT 1 
            FROM public.pandit_service_areas psa
            WHERE psa.pandit_id = p_pandit_id
              AND psa.is_active = true
              AND psa.latitude IS NOT NULL 
              AND psa.longitude IS NOT NULL
              AND extensions.st_dwithin(
                  extensions.st_setsrid(extensions.st_makepoint(psa.longitude, psa.latitude), 4326)::extensions.geography,
                  extensions.st_setsrid(extensions.st_makepoint(v_address.longitude, v_address.latitude), 4326)::extensions.geography,
                  psa.radius_km * 1000
              )
        ) THEN
            RAISE EXCEPTION 'Customer address is outside the Pandit''s active operational service radius.';
        END IF;

    ELSIF p_service_mode = 'remote' THEN
        IF p_address_id IS NOT NULL THEN
            RAISE EXCEPTION 'Address is not applicable for Remote Puja bookings.';
        END IF;

        IF p_temple_id IS NOT NULL THEN
            RAISE EXCEPTION 'Temple selection is not applicable for Remote Puja bookings.';
        END IF;
    END IF;

    -- 6. Availability Schedule Verification (Day of week & Operating Hours in Asia/Kolkata)
    v_dow := EXTRACT(DOW FROM (p_scheduled_start_at AT TIME ZONE 'Asia/Kolkata'))::INTEGER;
    v_start_time := (p_scheduled_start_at AT TIME ZONE 'Asia/Kolkata')::TIME;
    v_end_time := (v_scheduled_end_at AT TIME ZONE 'Asia/Kolkata')::TIME;

    IF NOT EXISTS (
        SELECT 1 
        FROM public.pandit_availability_rules par
        WHERE par.pandit_id = p_pandit_id
          AND par.day_of_week = v_dow
          AND par.is_active = true
          AND par.start_time <= v_start_time
          AND par.end_time >= v_end_time
    ) THEN
        RAISE EXCEPTION 'Booking time is outside the Pandit''s configured weekly operating hours.';
    END IF;

    -- 7. Unavailability Blocks Check
    IF EXISTS (
        SELECT 1 
        FROM public.pandit_unavailability_blocks pub
        WHERE pub.pandit_id = p_pandit_id
          AND p_scheduled_start_at < pub.ends_at
          AND v_scheduled_end_at > pub.starts_at
    ) THEN
        RAISE EXCEPTION 'Selected Pandit is unavailable during the requested time window.';
    END IF;

    -- 8. Existing Overlapping Bookings Check (Deadline-Aware Active Reservation Filter)
    IF EXISTS (
        SELECT 1 
        FROM public.bookings b
        WHERE b.pandit_id = p_pandit_id
          AND (
              b.status IN ('confirmed', 'upcoming', 'in_progress', 'rescheduled')
              OR (
                  b.status = 'payment_pending'
                  AND EXISTS (
                      SELECT 1 FROM public.payment_orders po
                      WHERE po.booking_id = b.id
                        AND po.purpose = 'booking_advance'::public.payment_order_purpose
                        AND po.status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status)
                        AND COALESCE(po.due_at, po.created_at + interval '30 minutes') > now()
                  )
              )
          )
          AND p_scheduled_start_at < b.scheduled_end_at
          AND v_scheduled_end_at > b.scheduled_start_at
    ) THEN
        RAISE EXCEPTION 'Selected Pandit already has a booking or pending reservation during this time window.';
    END IF;

    -- 9. Samagri Selection & Pricing Verification
    -- Mutual Exclusivity: Prohibit simultaneous selection of package and custom items
    IF p_samagri_package_id IS NOT NULL AND p_custom_samagri_item_ids IS NOT NULL AND array_length(p_custom_samagri_item_ids, 1) > 0 THEN
        RAISE EXCEPTION 'Simultaneous selection of Samagri package and custom Samagri items is not permitted. Please choose either a package or custom items.';
    END IF;

    IF p_service_mode = 'remote' THEN
        IF p_samagri_package_id IS NOT NULL OR (p_custom_samagri_item_ids IS NOT NULL AND array_length(p_custom_samagri_item_ids, 1) > 0) THEN
            RAISE EXCEPTION 'Samagri selections are not permitted for Remote Puja bookings. The sanctum provides all necessary ritual offerings.';
        END IF;

        IF p_prasad_item_ids IS NOT NULL AND array_length(p_prasad_item_ids, 1) > 0 THEN
            RAISE EXCEPTION 'Prasad selections are not permitted for Remote Puja bookings.';
        END IF;

    ELSIF p_samagri_package_id IS NOT NULL THEN
        SELECT * INTO v_package
        FROM public.samagri_packages
        WHERE id = p_samagri_package_id 
          AND puja_service_id = p_puja_service_id 
          AND is_active = true;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Selected Samagri Package does not exist for this Puja service.';
        END IF;

        -- Verify package component items: must exist, be active, and priced > 0
        IF EXISTS (
            SELECT 1
            FROM public.samagri_package_items spi
            JOIN public.samagri_items si ON si.id = spi.samagri_item_id
            WHERE spi.samagri_package_id = p_samagri_package_id
              AND (si.is_active = false OR si.unit_price <= 0 OR spi.quantity <= 0)
        ) THEN
            RAISE EXCEPTION 'Selected Samagri package contains invalid, inactive, or unpriced component items.';
        END IF;

        SELECT COUNT(*) INTO v_pkg_item_count
        FROM public.samagri_package_items
        WHERE samagri_package_id = p_samagri_package_id;

        IF v_pkg_item_count = 0 THEN
            RAISE EXCEPTION 'Selected Samagri Package has no configured items.';
        END IF;

        SELECT COALESCE(SUM(ROUND(spi.quantity * si.unit_price, 2)), 0.00) INTO v_samagri_total
        FROM public.samagri_package_items spi
        JOIN public.samagri_items si ON si.id = spi.samagri_item_id
        WHERE spi.samagri_package_id = p_samagri_package_id AND si.is_active = true;

        IF v_samagri_total <= 0.00 THEN
            RAISE EXCEPTION 'Selected Samagri package has an invalid total or contains no items.';
        END IF;

    ELSIF p_custom_samagri_item_ids IS NOT NULL AND array_length(p_custom_samagri_item_ids, 1) > 0 THEN
        IF p_custom_samagri_quantities IS NULL OR array_length(p_custom_samagri_item_ids, 1) != array_length(p_custom_samagri_quantities, 1) THEN
            RAISE EXCEPTION 'Mismatch between custom Samagri item IDs and quantities array length.';
        END IF;

        FOR v_idx IN 1..array_length(p_custom_samagri_item_ids, 1) LOOP
            v_item_qty := p_custom_samagri_quantities[v_idx];
            IF v_item_qty <= 0 THEN
                RAISE EXCEPTION 'Quantity for Samagri item must be strictly greater than zero.';
            END IF;

            SELECT * INTO v_samagri_item
            FROM public.samagri_items
            WHERE id = p_custom_samagri_item_ids[v_idx] AND is_active = true;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Samagri item % is inactive or does not exist.', p_custom_samagri_item_ids[v_idx];
            END IF;

            IF v_samagri_item.unit_price <= 0 THEN
                RAISE EXCEPTION 'Samagri item "%" has invalid unit pricing.', v_samagri_item.name;
            END IF;

            v_item_total := ROUND(v_item_qty * v_samagri_item.unit_price, 2);
            v_samagri_total := v_samagri_total + v_item_total;
        END LOOP;
    END IF;

    -- 10. Prasad Selection & Item-Level Unit Pricing Verification
    IF p_prasad_item_ids IS NOT NULL AND array_length(p_prasad_item_ids, 1) > 0 AND p_service_mode != 'remote' THEN
        IF p_prasad_quantities IS NULL OR array_length(p_prasad_quantities, 1) != array_length(p_prasad_item_ids, 1) THEN
            RAISE EXCEPTION 'Mismatch between Prasad item IDs and quantities array length.';
        END IF;

        FOR v_idx IN 1..array_length(p_prasad_item_ids, 1) LOOP
            v_item_qty := p_prasad_quantities[v_idx];
            IF v_item_qty <= 0 THEN
                RAISE EXCEPTION 'Quantity for Prasad item must be strictly greater than zero.';
            END IF;

            SELECT * INTO v_prasad_item
            FROM public.prasad_items
            WHERE id = p_prasad_item_ids[v_idx] AND is_active = true;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Prasad item % is inactive or does not exist.', p_prasad_item_ids[v_idx];
            END IF;

            v_item_price := v_prasad_item.unit_price;
            IF v_item_price IS NULL OR v_item_price <= 0 THEN
                RAISE EXCEPTION 'Unit price for Prasad item "%" is not properly configured.', v_prasad_item.name;
            END IF;

            v_item_total := ROUND(v_item_qty * v_item_price, 2);
            v_prasad_total := v_prasad_total + v_item_total;
        END LOOP;
    END IF;

    -- 11. Authoritative Financial Policy Calculation (Canonical booking_policy_settings WHERE id = 1)
    SELECT * INTO v_policy
    FROM public.booking_policy_settings
    WHERE id = 1;

    -- Authoritative 24-Hour Cutoff:
    -- If ritual is scheduled <= 24 hours from current server time (now()), require 100% full payment upfront.
    IF p_scheduled_start_at <= (now() + interval '24 hours') THEN
        v_advance_percent := 100.00;
    ELSIF p_service_mode = 'home' THEN
        v_advance_percent := COALESCE(v_policy.home_advance_percent, 10.00);
    ELSIF p_service_mode = 'remote' THEN
        v_advance_percent := COALESCE(v_policy.remote_advance_percent, 50.00);
    ELSIF p_service_mode = 'temple' THEN
        v_advance_percent := COALESCE(v_policy.temple_advance_percent, 10.00);
    ELSE
        v_advance_percent := 10.00;
    END IF;

    IF v_advance_percent < 0 OR v_advance_percent > 100 THEN
        v_advance_percent := 10.00;
    END IF;

    -- Financial Totals (Rupees)
    -- Advance % applies to dakshina (puja_price); Samagri & Prasad are physical goods paid 100% upfront.
    v_total_amount := v_puja_price + v_samagri_total + v_prasad_total;

    IF v_advance_percent = 100.00 THEN
        v_advance_amount := v_total_amount;
        v_balance_amount := 0.00;
    ELSE
        v_advance_amount := ROUND(((v_puja_price * v_advance_percent) / 100.0) + v_samagri_total + v_prasad_total, 2);
        v_balance_amount := v_total_amount - v_advance_amount;

        IF v_advance_amount > v_total_amount THEN
            v_advance_amount := v_total_amount;
            v_balance_amount := 0.00;
        END IF;
    END IF;

    -- 12. Create Authoritative Booking Record
    v_booking_number := 'KV-BK-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(gen_random_uuid()::text, 1, 6));

    INSERT INTO public.bookings (
        booking_number,
        customer_id,
        pandit_id,
        puja_service_id,
        service_mode,
        status,
        scheduled_start_at,
        scheduled_end_at,
        price_snapshot,
        currency,
        advance_percent,
        advance_amount,
        balance_amount,
        total_amount,
        reschedule_count
    ) VALUES (
        v_booking_number,
        v_customer_id,
        p_pandit_id,
        p_puja_service_id,
        p_service_mode,
        'payment_pending'::public.booking_status,
        p_scheduled_start_at,
        v_scheduled_end_at,
        v_puja_price,
        'INR',
        v_advance_percent,
        v_advance_amount,
        v_balance_amount,
        v_total_amount,
        0
    ) RETURNING id INTO v_booking_id;

    -- 13. Create Historical Service Location Snapshot
    IF p_service_mode = 'home' THEN
        INSERT INTO public.booking_service_locations (
            booking_id,
            location_type,
            address_id,
            address_snapshot,
            city,
            state,
            pincode,
            latitude,
            longitude
        ) VALUES (
            v_booking_id,
            'home'::public.service_mode,
            v_address.id,
            v_address.address_line1 || COALESCE(', ' || v_address.address_line2, ''),
            v_address.city,
            v_address.state,
            v_address.pincode,
            v_address.latitude,
            v_address.longitude
        );
    ELSIF p_service_mode = 'temple' THEN
        INSERT INTO public.booking_service_locations (
            booking_id,
            location_type,
            temple_id,
            temple_name_snapshot,
            address_snapshot,
            city,
            state,
            pincode,
            latitude,
            longitude
        ) VALUES (
            v_booking_id,
            'temple'::public.service_mode,
            v_temple.id,
            v_temple.name,
            v_temple.address,
            v_temple.city,
            v_temple.state,
            NULL,
            v_temple.latitude,
            v_temple.longitude
        );
    ELSIF p_service_mode = 'remote' THEN
        INSERT INTO public.booking_service_locations (
            booking_id,
            location_type,
            city,
            state
        ) VALUES (
            v_booking_id,
            'remote'::public.service_mode,
            'Varanasi',
            'Uttar Pradesh'
        );
    END IF;

    -- 14. Create Historical Line Items Snapshots
    -- 14.1 Ritual dakshina fee
    INSERT INTO public.booking_line_items (
        booking_id,
        item_type,
        name_snapshot,
        unit_price,
        total_price,
        is_refundable
    ) VALUES (
        v_booking_id,
        'puja'::public.line_item_type,
        v_puja.name || ' (' || p_service_mode || ')',
        v_puja_price,
        v_puja_price,
        true
    );

    -- 14.2 Predefined Samagri Package Breakdown
    IF p_samagri_package_id IS NOT NULL AND p_service_mode != 'remote' THEN
        FOR v_samagri_item IN
            SELECT 
                si.id AS item_id,
                si.name,
                si.unit,
                si.unit_price,
                spi.quantity,
                ROUND(spi.quantity * si.unit_price, 2) AS line_total
            FROM public.samagri_package_items spi
            JOIN public.samagri_items si ON si.id = spi.samagri_item_id
            WHERE spi.samagri_package_id = p_samagri_package_id AND si.is_active = true
        LOOP
            INSERT INTO public.booking_line_items (
                booking_id,
                item_type,
                samagri_item_id,
                samagri_package_id,
                name_snapshot,
                unit,
                quantity,
                unit_price,
                total_price,
                is_refundable
            ) VALUES (
                v_booking_id,
                'samagri_item'::public.line_item_type,
                v_samagri_item.item_id,
                p_samagri_package_id,
                v_samagri_item.name,
                v_samagri_item.unit,
                v_samagri_item.quantity,
                v_samagri_item.unit_price,
                v_samagri_item.line_total,
                false
            );
        END LOOP;

    -- 14.3 Custom Individual Samagri Items Breakdown
    ELSIF p_custom_samagri_item_ids IS NOT NULL AND array_length(p_custom_samagri_item_ids, 1) > 0 AND p_service_mode != 'remote' THEN
        FOR v_idx IN 1..array_length(p_custom_samagri_item_ids, 1) LOOP
            SELECT * INTO v_samagri_item
            FROM public.samagri_items
            WHERE id = p_custom_samagri_item_ids[v_idx];

            v_item_qty := p_custom_samagri_quantities[v_idx];
            v_item_total := ROUND(v_item_qty * v_samagri_item.unit_price, 2);

            INSERT INTO public.booking_line_items (
                booking_id,
                item_type,
                samagri_item_id,
                name_snapshot,
                unit,
                quantity,
                unit_price,
                total_price,
                is_refundable
            ) VALUES (
                v_booking_id,
                'samagri_item'::public.line_item_type,
                v_samagri_item.id,
                v_samagri_item.name,
                v_samagri_item.unit,
                v_item_qty,
                v_samagri_item.unit_price,
                v_item_total,
                false
            );
        END LOOP;
    END IF;

    -- 14.4 Prasad Items Breakdown
    IF p_prasad_item_ids IS NOT NULL AND array_length(p_prasad_item_ids, 1) > 0 AND p_service_mode != 'remote' THEN
        FOR v_idx IN 1..array_length(p_prasad_item_ids, 1) LOOP
            SELECT * INTO v_prasad_item
            FROM public.prasad_items
            WHERE id = p_prasad_item_ids[v_idx];

            v_item_qty := p_prasad_quantities[v_idx];
            v_item_price := v_prasad_item.unit_price;
            v_item_total := ROUND(v_item_qty * v_item_price, 2);

            INSERT INTO public.booking_line_items (
                booking_id,
                item_type,
                prasad_item_id,
                name_snapshot,
                unit,
                quantity,
                unit_price,
                total_price,
                is_refundable
            ) VALUES (
                v_booking_id,
                'prasad'::public.line_item_type,
                v_prasad_item.id,
                v_prasad_item.name,
                v_prasad_item.unit,
                v_item_qty,
                v_item_price,
                v_item_total,
                false
            );
        END LOOP;
    END IF;

    -- 15. Create Initial Payment Order Record in Canonical payment_orders Table
    INSERT INTO public.payment_orders (
        booking_id,
        purpose,
        amount,
        currency,
        status,
        provider,
        due_at
    ) VALUES (
        v_booking_id,
        'booking_advance'::public.payment_order_purpose,
        v_advance_amount,
        'INR',
        'created'::public.payment_order_status,
        'razorpay',
        now() + interval '30 minutes'
    ) RETURNING id INTO v_payment_order_id;

    -- 16. Return Authoritative Response Payload
    RETURN jsonb_build_object(
        'success', true,
        'booking_id', v_booking_id,
        'booking_number', v_booking_number,
        'status', 'payment_pending'::public.booking_status,
        'service_mode', p_service_mode,
        'scheduled_start_at', p_scheduled_start_at,
        'scheduled_end_at', v_scheduled_end_at,
        'total_amount', v_total_amount,
        'advance_amount', v_advance_amount,
        'balance_amount', v_balance_amount,
        'advance_percent', v_advance_percent,
        'puja_price', v_puja_price,
        'samagri_total', v_samagri_total,
        'prasad_total', v_prasad_total,
        'payment_order_id', v_payment_order_id,
        'currency', 'INR',
        'due_at', (now() + interval '30 minutes'),
        'expires_at', (now() + interval '30 minutes'),
        'total_amount_paise', ROUND(v_total_amount * 100)::bigint,
        'advance_amount_paise', ROUND(v_advance_amount * 100)::bigint,
        'balance_amount_paise', ROUND(v_balance_amount * 100)::bigint
    );
END;
$$;

-- Explicit Execution ACLs for create_or_validate_booking
REVOKE ALL ON FUNCTION public.create_or_validate_booking(
    UUID, UUID, public.service_mode, TIMESTAMPTZ, UUID, UUID, UUID, UUID[], NUMERIC[], UUID[], NUMERIC[]
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_or_validate_booking(
    UUID, UUID, public.service_mode, TIMESTAMPTZ, UUID, UUID, UUID, UUID[], NUMERIC[], UUID[], NUMERIC[]
) TO authenticated, service_role;
