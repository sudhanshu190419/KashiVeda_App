-- =============================================================================
-- Migration: 067_pandit_temple_specific_puja_pricing.sql
-- Description: Temple-Specific Puja Pricing (Option B) Data Architecture Foundation
--              Introduces public.pandit_temple_puja_offerings with composite
--              foreign keys, currency check, strengthened owner-only RLS, and
--              dynamic get_temple_pujas RPC with explicit execution ACLs.
-- Source of Truth: Kashi Veda Temple-Specific Puja Pricing Architecture Report
-- NOTE: CREATED ONLY. DO NOT APPLY OR PUSH AUTOMATICALLY.
--       Separates database deployment from customer discovery/booking cutover.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Create Table: public.pandit_temple_puja_offerings
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.pandit_temple_puja_offerings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pandit_id UUID NOT NULL,
    temple_id UUID NOT NULL,
    puja_service_id UUID NOT NULL,
    temple_price NUMERIC(12,2) NOT NULL,
    currency CHAR(3) NOT NULL DEFAULT 'INR',
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Invariant 1: Exactly one offering record per Pandit per Temple per Puja ritual
    CONSTRAINT uq_pandit_temple_puja UNIQUE (pandit_id, temple_id, puja_service_id),

    -- Invariant 2: Temple-specific price must be strictly positive (> 0)
    CONSTRAINT chk_ptpo_temple_price CHECK (temple_price > 0),

    -- Invariant 3: Strict currency consistency (KashiVeda booking & payment engine is INR)
    CONSTRAINT chk_ptpo_currency CHECK (currency = 'INR'),

    -- Invariant 4: Composite Foreign Key to Pandit-Temple Association
    -- Guarantees a temple price can ONLY exist if the Pandit has an association record for this Temple
    CONSTRAINT fk_ptpo_pandit_temple
        FOREIGN KEY (pandit_id, temple_id)
        REFERENCES public.pandit_temples(pandit_id, temple_id)
        ON DELETE CASCADE,

    -- Invariant 5: Composite Foreign Key to Base Pandit Puja Offering
    -- Guarantees a temple price can ONLY exist if the Pandit already has a registered offering for this Puja
    CONSTRAINT fk_ptpo_pandit_puja
        FOREIGN KEY (pandit_id, puja_service_id)
        REFERENCES public.pandit_puja_services(pandit_id, puja_service_id)
        ON DELETE CASCADE,

    -- Invariant 6: Standalone entity integrity references
    CONSTRAINT fk_ptpo_temple
        FOREIGN KEY (temple_id)
        REFERENCES public.temples(id)
        ON DELETE CASCADE,

    CONSTRAINT fk_ptpo_puja_service
        FOREIGN KEY (puja_service_id)
        REFERENCES public.puja_services(id)
        ON DELETE CASCADE
);

-- -----------------------------------------------------------------------------
-- 2. Performance Indexes (Non-Redundant)
-- Note: uq_pandit_temple_puja already provides a unique btree index on
-- (pandit_id, temple_id, puja_service_id) which also covers (pandit_id, temple_id).
-- -----------------------------------------------------------------------------

-- Index supporting get_temple_pujas RPC and temple catalog discovery
CREATE INDEX IF NOT EXISTS idx_ptpo_temple_puja 
    ON public.pandit_temple_puja_offerings(temple_id, puja_service_id) 
    WHERE is_active = true;

-- Dedicated index supporting composite FK (pandit_id, puja_service_id)
-- referencing public.pandit_puja_services on parent cascades
CREATE INDEX IF NOT EXISTS idx_ptpo_pandit_puja 
    ON public.pandit_temple_puja_offerings(pandit_id, puja_service_id);

-- -----------------------------------------------------------------------------
-- 3. Automatic updated_at Trigger
-- -----------------------------------------------------------------------------

DROP TRIGGER IF EXISTS trg_ptpo_updated_at ON public.pandit_temple_puja_offerings;
CREATE TRIGGER trg_ptpo_updated_at
    BEFORE UPDATE ON public.pandit_temple_puja_offerings
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Row Level Security (RLS) & Permissions
-- -----------------------------------------------------------------------------

ALTER TABLE public.pandit_temple_puja_offerings ENABLE ROW LEVEL SECURITY;

-- Deny raw public/anon table access; public customers discover via SECURITY DEFINER RPCs only.
REVOKE ALL ON TABLE public.pandit_temple_puja_offerings FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pandit_temple_puja_offerings TO authenticated, service_role;

-- 4.1 SELECT Policy (Admin & Owner Only)
-- Prevents customers or third parties from directly reading stale, draft, or unbookable temple offering records.
DROP POLICY IF EXISTS "ptpo_select_policy" ON public.pandit_temple_puja_offerings;
CREATE POLICY "ptpo_select_policy"
    ON public.pandit_temple_puja_offerings FOR SELECT
    USING (
        public.is_admin()
        OR EXISTS (
            SELECT 1 FROM public.pandit_profiles pp
            WHERE pp.id = pandit_temple_puja_offerings.pandit_id 
              AND pp.user_id = auth.uid()
        )
    );

-- 4.2 INSERT Policy
-- A Pandit can ONLY insert pricing for an association that has already been APPROVED by an admin and is currently active.
DROP POLICY IF EXISTS "ptpo_insert_pandit" ON public.pandit_temple_puja_offerings;
CREATE POLICY "ptpo_insert_pandit"
    ON public.pandit_temple_puja_offerings FOR INSERT
    WITH CHECK (
        public.is_admin()
        OR (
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
        )
    );

-- 4.3 UPDATE Policy (STRENGTHENED)
-- A Pandit can modify or activate pricing ONLY if their temple association is currently APPROVED and ACTIVE.
-- If the association was rejected or made inactive, the Pandit cannot modify or reactivate pricing.
DROP POLICY IF EXISTS "ptpo_update_pandit" ON public.pandit_temple_puja_offerings;
CREATE POLICY "ptpo_update_pandit"
    ON public.pandit_temple_puja_offerings FOR UPDATE
    USING (
        public.is_admin()
        OR (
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
        )
    )
    WITH CHECK (
        public.is_admin()
        OR (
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
        )
    );

-- 4.4 DELETE Policy
DROP POLICY IF EXISTS "ptpo_delete_pandit" ON public.pandit_temple_puja_offerings;
CREATE POLICY "ptpo_delete_pandit"
    ON public.pandit_temple_puja_offerings FOR DELETE
    USING (
        public.is_admin()
        OR EXISTS (
            SELECT 1 FROM public.pandit_profiles pp
            WHERE pp.id = pandit_temple_puja_offerings.pandit_id AND pp.user_id = auth.uid()
        )
    );

-- -----------------------------------------------------------------------------
-- 5. RPC: public.get_temple_pujas (Dynamic Temple Puja Availability)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_temple_pujas(
    p_temple_id UUID
)
RETURNS TABLE (
    puja_id UUID,
    name TEXT,
    description TEXT,
    default_duration_minutes INTEGER,
    min_temple_price NUMERIC(12,2),
    max_temple_price NUMERIC(12,2),
    eligible_pandit_count INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
    SELECT
        ps.id AS puja_id,
        ps.name,
        ps.description,
        ps.default_duration_minutes,
        MIN(ptpo.temple_price) AS min_temple_price,
        MAX(ptpo.temple_price) AS max_temple_price,
        COUNT(DISTINCT pp.id)::INTEGER AS eligible_pandit_count
    FROM public.puja_services ps
    -- 1. Active temple-specific offering with positive price
    JOIN public.pandit_temple_puja_offerings ptpo 
        ON ptpo.puja_service_id = ps.id
    -- 2. Active base offering
    JOIN public.pandit_puja_services pps 
        ON pps.pandit_id = ptpo.pandit_id 
       AND pps.puja_service_id = ps.id
    -- 3. Approved and available Pandit with active profile
    JOIN public.pandit_profiles pp 
        ON pp.id = ptpo.pandit_id
    JOIN public.profiles pr 
        ON pr.id = pp.user_id
    -- 4. Approved and active temple association
    JOIN public.pandit_temples pt 
        ON pt.pandit_id = ptpo.pandit_id 
       AND pt.temple_id = ptpo.temple_id
    -- 5. Active Temple
    JOIN public.temples t 
        ON t.id = ptpo.temple_id
    WHERE
        t.id = p_temple_id
        AND t.is_active = true
        AND pt.status = 'approved'::public.pandit_temple_association_status
        AND pt.is_active = true
        AND pp.verification_status = 'approved'::public.pandit_verification_status
        AND pp.public_status = 'available'::public.pandit_public_status
        AND pr.status = 'active'::public.profile_status
        AND ps.is_active = true
        AND 'temple'::public.service_mode = ANY(ps.allowed_modes)
        AND pps.is_active = true
        AND ptpo.is_active = true
        AND ptpo.temple_price IS NOT NULL
        AND ptpo.temple_price > 0
    GROUP BY
        ps.id,
        ps.name,
        ps.description,
        ps.default_duration_minutes
    ORDER BY
        eligible_pandit_count DESC,
        min_temple_price ASC,
        ps.name ASC;
$$;

-- 5.1 Explicit Execution ACLs for get_temple_pujas
REVOKE ALL ON FUNCTION public.get_temple_pujas(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_temple_pujas(UUID) TO anon, authenticated, service_role;
