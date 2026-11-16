-- =============================================================================
-- Migration: 068_harden_pandit_temple_puja_offerings_rls.sql
-- Description: Harden INSERT and UPDATE Row Level Security (RLS) policies on
--              public.pandit_temple_puja_offerings to explicitly enforce:
--              1. Pandit ownership or administrator override.
--              2. Approved and active Pandit–Temple association (pandit_temples).
--              3. Active base Pandit–Puja offering (pandit_puja_services.is_active = true).
--              4. Active master Puja catalog entry (puja_services.is_active = true).
--              5. Catalog Temple-mode support ('temple' = ANY(allowed_modes)).
-- Source of Truth: Kashi Veda Temple-Specific Puja Pricing Architecture
-- NOTE: CREATED ONLY. DO NOT APPLY OR PUSH AUTOMATICALLY.
--       Must be applied after Migration 067 and before Cutover Migration 069.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Harden INSERT Policy: ptpo_insert_pandit
-- -----------------------------------------------------------------------------

DROP POLICY IF EXISTS "ptpo_insert_pandit" ON public.pandit_temple_puja_offerings;

CREATE POLICY "ptpo_insert_pandit"
    ON public.pandit_temple_puja_offerings FOR INSERT
    WITH CHECK (
        public.is_admin()
        OR (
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
        )
    );

-- -----------------------------------------------------------------------------
-- 2. Harden UPDATE Policy: ptpo_update_pandit (Both USING and WITH CHECK)
-- -----------------------------------------------------------------------------

DROP POLICY IF EXISTS "ptpo_update_pandit" ON public.pandit_temple_puja_offerings;

CREATE POLICY "ptpo_update_pandit"
    ON public.pandit_temple_puja_offerings FOR UPDATE
    USING (
        public.is_admin()
        OR (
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
        )
    )
    WITH CHECK (
        public.is_admin()
        OR (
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
        )
    );

-- -----------------------------------------------------------------------------
-- Note: Existing ptpo_select_policy and ptpo_delete_pandit policies created in
--       Migration 067 remain preserved and unchanged.
-- -----------------------------------------------------------------------------

