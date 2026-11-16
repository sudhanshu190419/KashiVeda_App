-- =============================================================================
-- Query: temple_pricing_readiness_audit.sql
-- Description: Read-only diagnostic query to assess Temple-Specific Puja Pricing
--              (Option B) operational rollout readiness before applying cutover (068/069).
--
-- Reports:
--   1. Approved Pandit–Temple associations.
--   2. Active Temple-capable base offerings.
--   3. Configured Temple-specific offerings.
--   4. Missing pricing combinations (Pandit + Temple associations where
--      an approved Pandit has not yet configured any Temple-specific price).
--   5. Pandits ready for Temple discovery.
--   6. Existing eligible Temple booking combinations affected by cutover
--      (currently bookable under legacy global price, but missing temple-specific price).
--   7. JSON detail breakdown of missing associations and affected combinations.
--
-- Usage: Run directly in the Supabase SQL Editor as a single statement.
--        Zero writes, zero schema modifications, zero side-effects.
-- =============================================================================

WITH approved_assocs AS (
    -- Approved, active associations between active Pandits and active Temples
    SELECT 
        pt.pandit_id,
        pt.temple_id,
        pp.user_id,
        pr.display_name AS pandit_name,
        t.name AS temple_name,
        t.city AS temple_city
    FROM public.pandit_temples pt
    JOIN public.pandit_profiles pp ON pp.id = pt.pandit_id
    JOIN public.profiles pr ON pr.id = pp.user_id
    JOIN public.temples t ON t.id = pt.temple_id
    WHERE pt.status = 'approved'::public.pandit_temple_association_status
      AND pt.is_active = true
      AND pp.verification_status = 'approved'::public.pandit_verification_status
      AND pp.public_status = 'available'::public.pandit_public_status
      AND pr.status = 'active'::public.profile_status
      AND t.is_active = true
),
active_temple_pujas AS (
    -- Active base offerings that allow 'temple' service mode
    SELECT 
        pps.pandit_id,
        pps.puja_service_id,
        pps.temple_price AS legacy_global_temple_price,
        ps.name AS puja_name
    FROM public.pandit_puja_services pps
    JOIN public.puja_services ps ON ps.id = pps.puja_service_id
    WHERE pps.is_active = true
      AND ps.is_active = true
      AND 'temple'::public.service_mode = ANY(ps.allowed_modes)
),
configured_offerings AS (
    -- Configured temple-specific offerings meeting all eligibility invariants
    SELECT 
        ptpo.id AS offering_id,
        ptpo.pandit_id,
        ptpo.temple_id,
        ptpo.puja_service_id,
        ptpo.temple_price,
        ptpo.currency,
        ptpo.is_active,
        aa.pandit_name,
        aa.temple_name,
        atp.puja_name
    FROM public.pandit_temple_puja_offerings ptpo
    JOIN approved_assocs aa 
        ON aa.pandit_id = ptpo.pandit_id 
       AND aa.temple_id = ptpo.temple_id
    JOIN active_temple_pujas atp 
        ON atp.pandit_id = ptpo.pandit_id 
       AND atp.puja_service_id = ptpo.puja_service_id
    WHERE ptpo.is_active = true
      AND ptpo.temple_price IS NOT NULL
      AND ptpo.temple_price > 0
),
legacy_active_combinations AS (
    -- Currently bookable combinations under legacy global pricing:
    -- Pandit is approved at Temple, offers the Puja, and has legacy global temple_price > 0
    SELECT
        aa.pandit_id,
        aa.pandit_name,
        aa.temple_id,
        aa.temple_name,
        atp.puja_service_id,
        atp.puja_name,
        atp.legacy_global_temple_price
    FROM approved_assocs aa
    JOIN active_temple_pujas atp ON atp.pandit_id = aa.pandit_id
    WHERE atp.legacy_global_temple_price IS NOT NULL 
      AND atp.legacy_global_temple_price > 0
)
-- -----------------------------------------------------------------------------
-- High-Level Rollout Readiness Summary & Itemized JSON Details (Single Query)
-- -----------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM approved_assocs) AS total_approved_pandit_temple_associations,
    (SELECT COUNT(*) FROM active_temple_pujas) AS total_active_temple_capable_base_offerings,
    (SELECT COUNT(*) FROM configured_offerings) AS total_configured_temple_specific_offerings,
    (
        SELECT COUNT(*)
        FROM approved_assocs aa
        WHERE NOT EXISTS (
            SELECT 1 
            FROM configured_offerings co 
            WHERE co.pandit_id = aa.pandit_id 
              AND co.temple_id = aa.temple_id
        )
    ) AS approved_associations_missing_pricing,
    (
        SELECT COUNT(DISTINCT co.pandit_id) 
        FROM configured_offerings co
    ) AS pandits_ready_for_temple_discovery,
    (
        SELECT COUNT(*)
        FROM legacy_active_combinations lac
        WHERE NOT EXISTS (
            SELECT 1 
            FROM configured_offerings co 
            WHERE co.pandit_id = lac.pandit_id 
              AND co.temple_id = lac.temple_id 
              AND co.puja_service_id = lac.puja_service_id
        )
    ) AS legacy_combinations_affected_at_cutover,
    COALESCE(
        (
            SELECT json_agg(
                json_build_object(
                    'pandit_id', aa.pandit_id,
                    'pandit_name', aa.pandit_name,
                    'temple_id', aa.temple_id,
                    'temple_name', aa.temple_name,
                    'temple_city', aa.temple_city
                ) ORDER BY aa.temple_name, aa.pandit_name
            )
            FROM approved_assocs aa
            WHERE NOT EXISTS (
                SELECT 1 
                FROM configured_offerings co 
                WHERE co.pandit_id = aa.pandit_id 
                  AND co.temple_id = aa.temple_id
            )
        ),
        '[]'::json
    ) AS missing_associations_detail,
    COALESCE(
        (
            SELECT json_agg(
                json_build_object(
                    'pandit_id', lac.pandit_id,
                    'pandit_name', lac.pandit_name,
                    'temple_id', lac.temple_id,
                    'temple_name', lac.temple_name,
                    'puja_service_id', lac.puja_service_id,
                    'puja_name', lac.puja_name,
                    'legacy_price', lac.legacy_global_temple_price
                ) ORDER BY lac.temple_name, lac.pandit_name, lac.puja_name
            )
            FROM legacy_active_combinations lac
            WHERE NOT EXISTS (
                SELECT 1 
                FROM configured_offerings co 
                WHERE co.pandit_id = lac.pandit_id 
              AND co.temple_id = lac.temple_id 
              AND co.puja_service_id = lac.puja_service_id
            )
        ),
        '[]'::json
    ) AS affected_legacy_combinations_detail;

-- =============================================================================
-- OPTIONAL DRILL-DOWN QUERIES (Flat Table Rows)
-- If you prefer a traditional tabular view of individual records instead of JSON,
-- highlight and run either query below separately in the SQL Editor:
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Detail Query A: Approved Associations Still Missing Any Temple Pricing
-- -----------------------------------------------------------------------------
/*
WITH approved_assocs AS (
    SELECT 
        pt.pandit_id,
        pt.temple_id,
        pp.user_id,
        pr.display_name AS pandit_name,
        t.name AS temple_name,
        t.city AS temple_city
    FROM public.pandit_temples pt
    JOIN public.pandit_profiles pp ON pp.id = pt.pandit_id
    JOIN public.profiles pr ON pr.id = pp.user_id
    JOIN public.temples t ON t.id = pt.temple_id
    WHERE pt.status = 'approved'::public.pandit_temple_association_status
      AND pt.is_active = true
      AND pp.verification_status = 'approved'::public.pandit_verification_status
      AND pp.public_status = 'available'::public.pandit_public_status
      AND pr.status = 'active'::public.profile_status
      AND t.is_active = true
)
SELECT 
    aa.pandit_id,
    aa.pandit_name,
    aa.temple_id,
    aa.temple_name,
    aa.temple_city
FROM approved_assocs aa
WHERE NOT EXISTS (
    SELECT 1 
    FROM public.pandit_temple_puja_offerings ptpo 
    WHERE ptpo.pandit_id = aa.pandit_id 
      AND ptpo.temple_id = aa.temple_id
      AND ptpo.is_active = true
      AND ptpo.temple_price > 0
)
ORDER BY aa.temple_name, aa.pandit_name;
*/

-- -----------------------------------------------------------------------------
-- Detail Query B: Legacy Combinations Affected by Cutover
-- (Currently active under legacy global price, but missing temple-specific price)
-- -----------------------------------------------------------------------------
/*
WITH approved_assocs AS (
    SELECT 
        pt.pandit_id,
        pt.temple_id,
        pp.user_id,
        pr.display_name AS pandit_name,
        t.name AS temple_name,
        t.city AS temple_city
    FROM public.pandit_temples pt
    JOIN public.pandit_profiles pp ON pp.id = pt.pandit_id
    JOIN public.profiles pr ON pr.id = pp.user_id
    JOIN public.temples t ON t.id = pt.temple_id
    WHERE pt.status = 'approved'::public.pandit_temple_association_status
      AND pt.is_active = true
      AND pp.verification_status = 'approved'::public.pandit_verification_status
      AND pp.public_status = 'available'::public.pandit_public_status
      AND pr.status = 'active'::public.profile_status
      AND t.is_active = true
),
active_temple_pujas AS (
    SELECT 
        pps.pandit_id,
        pps.puja_service_id,
        pps.temple_price AS legacy_global_temple_price,
        ps.name AS puja_name
    FROM public.pandit_puja_services pps
    JOIN public.puja_services ps ON ps.id = pps.puja_service_id
    WHERE pps.is_active = true
      AND ps.is_active = true
      AND 'temple'::public.service_mode = ANY(ps.allowed_modes)
)
SELECT
    aa.pandit_id,
    aa.pandit_name,
    aa.temple_id,
    aa.temple_name,
    atp.puja_service_id,
    atp.puja_name,
    atp.legacy_global_temple_price
FROM approved_assocs aa
JOIN active_temple_pujas atp ON atp.pandit_id = aa.pandit_id
WHERE atp.legacy_global_temple_price IS NOT NULL 
  AND atp.legacy_global_temple_price > 0
  AND NOT EXISTS (
    SELECT 1 
    FROM public.pandit_temple_puja_offerings ptpo 
    WHERE ptpo.pandit_id = aa.pandit_id 
      AND ptpo.temple_id = aa.temple_id 
      AND ptpo.puja_service_id = atp.puja_service_id
      AND ptpo.is_active = true
      AND ptpo.temple_price > 0
)
ORDER BY aa.temple_name, aa.pandit_name, atp.puja_name;
*/
