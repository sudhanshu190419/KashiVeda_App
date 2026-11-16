-- Migration 082: Distance-First Pandit Discovery Ranking
-- Replaces public.get_customer_pandits() with distance-first ranking when customer coordinates are supplied.
-- Preserves 100% of Migration 069 security invariants, temple isolation, and Home service-radius validation.
-- Distance determines ordering, not visibility: all verified Pandits remain visible in All Formats discovery.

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

    -- 3. Return Filtered Pandit Directory with Distance-First Proximity Ranking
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
        -- When p_service_mode is 'home', strictly validates the service radius boundary.
        -- When in general discovery (All Formats, Remote), computes proximity distance across all active areas without filtering out distant pandits.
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
              AND (
                  -- When Home service mode is specifically selected, ONLY match within service radius
                  (p_service_mode = 'home' AND (
                      (p_latitude IS NOT NULL AND p_longitude IS NOT NULL 
                       AND psa.latitude IS NOT NULL AND psa.longitude IS NOT NULL
                       AND extensions.st_dwithin(
                           extensions.st_setsrid(extensions.st_makepoint(psa.longitude, psa.latitude), 4326)::extensions.geography,
                           extensions.st_setsrid(extensions.st_makepoint(p_longitude, p_latitude), 4326)::extensions.geography,
                           psa.radius_km * 1000
                       ))
                      OR (p_latitude IS NULL AND p_longitude IS NULL AND (
                          CASE 
                              WHEN (p_city IS NOT NULL AND trim(p_city) != '') AND (p_pincode IS NOT NULL AND trim(p_pincode) != '') THEN
                                  lower(trim(psa.city)) = lower(trim(p_city)) AND (trim(psa.pincode) = trim(p_pincode) OR psa.pincode IS NULL)
                              WHEN p_city IS NOT NULL AND trim(p_city) != '' THEN
                                  lower(trim(psa.city)) = lower(trim(p_city))
                              WHEN p_pincode IS NOT NULL AND trim(p_pincode) != '' THEN
                                  trim(psa.pincode) = trim(p_pincode)
                              ELSE false
                          END
                      ))
                  ))
                  -- When in general discovery (All Formats, Remote, Temple), match all active service areas for proximity distance calculation
                  OR (p_service_mode IS NULL OR p_service_mode != 'home')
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
        -- 1. Primary Ranking Criterion: Distance in ascending order (closest pandit first)
        -- Pandits with missing coordinates are placed after pandits with known distance (NULLS LAST)
        CASE 
            WHEN p_latitude IS NOT NULL AND p_longitude IS NOT NULL 
                 AND (p_service_mode IS NULL OR p_service_mode != 'remote') 
            THEN raw.distance_km 
            ELSE NULL 
        END ASC NULLS LAST,
        -- 2. Secondary Ranking Criterion: Devotee Rating
        COALESCE(raw.rating_avg, 4.2) DESC,
        -- 3. Tertiary Ranking Criterion: Review Count
        raw.rating_count DESC,
        -- 4. Quaternary Ranking Criterion: Experience
        COALESCE(raw.years_experience, 0) DESC,
        -- 5. Deterministic tie-breakers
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

