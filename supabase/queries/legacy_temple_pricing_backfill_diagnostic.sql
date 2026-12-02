-- =============================================================================
-- Query: legacy_temple_pricing_backfill_diagnostic.sql
-- Description: Strictly read-only diagnostic query analyzing legacy global Temple pricing
--              (pandit_puja_services.temple_price) distribution to approved active temples.
--
-- Safety Guarantees:
--   - 100% READ-ONLY: ZERO INSERTs, ZERO UPDATEs, ZERO DELETEs, ZERO DDL.
--   - Does NOT modify live per-temple offerings.
--   - Preserves historical booking snapshots.
--   - Identifies existing conflicts, potential overwrites, and multi-temple distributions.
--
-- Usage: Run directly in Supabase SQL Editor or psql to evaluate backfill impact
--        prior to any explicit administrative migration or data backfill.
-- =============================================================================

WITH 
-- 1. Approved Active Pandit-Temple Associations
approved_associations AS (
    SELECT 
        pt.id AS association_id,
        pt.pandit_id,
        pt.temple_id,
        t.name AS temple_name,
        t.city AS temple_city,
        pr.display_name AS pandit_name,
        pr.phone AS pandit_phone
    FROM public.pandit_temples pt
    JOIN public.pandit_profiles pp ON pp.id = pt.pandit_id
    JOIN public.profiles pr ON pr.id = pp.user_id
    JOIN public.temples t ON t.id = pt.temple_id
    WHERE pt.status = 'approved'::public.pandit_temple_association_status
      AND pt.is_active = true
      AND pp.verification_status = 'approved'::public.pandit_verification_status
      AND t.is_active = true
),

-- 2. Legacy Base Offerings with Active Global temple_price
legacy_temple_offerings AS (
    SELECT 
        pps.id AS base_offering_id,
        pps.pandit_id,
        pps.puja_service_id,
        pps.temple_price AS legacy_temple_price,
        ps.name AS puja_name,
        ps.allowed_modes
    FROM public.pandit_puja_services pps
    JOIN public.puja_services ps ON ps.id = pps.puja_service_id
    WHERE pps.is_active = true
      AND ps.is_active = true
      AND pps.temple_price IS NOT NULL
      AND pps.temple_price > 0
      AND 'temple'::public.service_mode = ANY(ps.allowed_modes)
),

-- 3. Existing Authoritative Per-Temple Offerings
existing_ptpo AS (
    SELECT 
        ptpo.id AS existing_offering_id,
        ptpo.pandit_id,
        ptpo.temple_id,
        ptpo.puja_service_id,
        ptpo.temple_price AS current_live_temple_price,
        ptpo.is_active AS live_is_active
    FROM public.pandit_temple_puja_offerings ptpo
),

-- 4. Candidate Distribution Matrix: (Approved Temple) x (Legacy Base Offering)
candidate_matrix AS (
    SELECT 
        aa.pandit_id,
        aa.pandit_name,
        aa.pandit_phone,
        aa.temple_id,
        aa.temple_name,
        aa.temple_city,
        lto.puja_service_id,
        lto.puja_name,
        lto.legacy_temple_price,
        epo.existing_offering_id,
        epo.current_live_temple_price,
        epo.live_is_active,
        CASE 
            WHEN epo.existing_offering_id IS NOT NULL THEN true 
            ELSE false 
        END AS is_conflict
    FROM approved_associations aa
    JOIN legacy_temple_offerings lto 
        ON lto.pandit_id = aa.pandit_id
    LEFT JOIN existing_ptpo epo 
        ON epo.pandit_id = aa.pandit_id 
       AND epo.temple_id = aa.temple_id 
       AND epo.puja_service_id = lto.puja_service_id
),

-- 5. Pandits with Legacy Prices Distributed to Multiple Approved Temples
multi_temple_distribution_pandits AS (
    SELECT 
        cm.pandit_id,
        cm.pandit_name,
        COUNT(DISTINCT cm.temple_id) AS approved_temple_count,
        COUNT(DISTINCT cm.puja_service_id) AS distinct_puja_count,
        COUNT(*) AS total_candidate_offerings,
        jsonb_agg(DISTINCT jsonb_build_object('temple_id', cm.temple_id, 'temple_name', cm.temple_name)) AS temple_list
    FROM candidate_matrix cm
    GROUP BY cm.pandit_id, cm.pandit_name
    HAVING COUNT(DISTINCT cm.temple_id) >= 2
)

-- -----------------------------------------------------------------------------
-- Diagnostic Output Summary
-- -----------------------------------------------------------------------------
SELECT
    -- Core Metric 1: Number of affected Pandits with legacy prices and approved temples
    (SELECT COUNT(DISTINCT pandit_id) FROM candidate_matrix) 
        AS affected_pandits_count,

    -- Core Metric 2: Number of approved active associations for affected Pandits
    (SELECT COUNT(DISTINCT (pandit_id, temple_id)) FROM candidate_matrix) 
        AS approved_active_associations_count,

    -- Core Metric 3: Number of legacy Temple prices in pandit_puja_services
    (SELECT COUNT(*) FROM legacy_temple_offerings) 
        AS legacy_temple_prices_count,

    -- Core Metric 4: Number of existing per-temple offerings already in pandit_temple_puja_offerings
    (SELECT COUNT(*) FROM existing_ptpo) 
        AS existing_per_temple_offerings_count,

    -- Core Metric 5: Number of conflicting records (already configured; must NEVER be overwritten)
    (SELECT COUNT(*) FROM candidate_matrix WHERE is_conflict = true) 
        AS conflicting_records_count,

    -- Core Metric 6: Number of proposed rows to safely insert (no existing record)
    (SELECT COUNT(*) FROM candidate_matrix WHERE is_conflict = false) 
        AS proposed_rows_to_insert_count,

    -- Core Metric 7: Number of Pandits whose legacy price would distribute to multiple temples
    (SELECT COUNT(*) FROM multi_temple_distribution_pandits) 
        AS pandits_distributing_to_multiple_temples_count,

    -- Itemized Breakdown 1: Multi-temple distribution details
    (SELECT COALESCE(jsonb_agg(to_jsonb(m.*)), '[]'::jsonb) 
     FROM multi_temple_distribution_pandits m) 
        AS multi_temple_distribution_details,

    -- Itemized Breakdown 2: Conflicting records that would be protected against overwriting
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'pandit_id', cm.pandit_id,
        'pandit_name', cm.pandit_name,
        'temple_id', cm.temple_id,
        'temple_name', cm.temple_name,
        'puja_service_id', cm.puja_service_id,
        'puja_name', cm.puja_name,
        'current_live_price', cm.current_live_temple_price,
        'legacy_global_price', cm.legacy_temple_price,
        'action_taken', 'PROTECTED_NO_CHANGE'
     )), '[]'::jsonb)
     FROM candidate_matrix cm 
     WHERE cm.is_conflict = true) 
        AS protected_conflicts_preview,

    -- Itemized Breakdown 3: Proposed new rows (first 100 preview)
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'pandit_id', cm.pandit_id,
        'pandit_name', cm.pandit_name,
        'temple_id', cm.temple_id,
        'temple_name', cm.temple_name,
        'puja_service_id', cm.puja_service_id,
        'puja_name', cm.puja_name,
        'proposed_price', cm.legacy_temple_price
     )), '[]'::jsonb)
     FROM (
         SELECT * FROM candidate_matrix 
         WHERE is_conflict = false 
         LIMIT 100
     ) cm) 
        AS proposed_new_rows_preview;
