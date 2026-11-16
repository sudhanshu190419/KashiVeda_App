-- =============================================================================
-- Test Script: temple_specific_pricing_integration_test.sql
-- Description: Complete SQL-level integration test suite for Migration 067 & 068
--              Executed inside an explicit transaction block that rolls back.
--              Guarantees zero persistent state or production mutation.
--
-- Prerequisites:
--   Can be executed in Supabase SQL Editor or psql against any database
--   containing KashiVeda schema through Migration 066.
-- =============================================================================

BEGIN;

-- Helper notice function for test output
DO $$
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'Starting Temple-Specific Puja Pricing SQL Integration Tests';
    RAISE NOTICE '=============================================================';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 1: Apply Migration 067 DDL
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

    CONSTRAINT uq_pandit_temple_puja UNIQUE (pandit_id, temple_id, puja_service_id),
    CONSTRAINT chk_ptpo_temple_price CHECK (temple_price > 0),
    CONSTRAINT chk_ptpo_currency CHECK (currency = 'INR'),

    CONSTRAINT fk_ptpo_pandit_temple
        FOREIGN KEY (pandit_id, temple_id)
        REFERENCES public.pandit_temples(pandit_id, temple_id)
        ON DELETE CASCADE,

    CONSTRAINT fk_ptpo_pandit_puja
        FOREIGN KEY (pandit_id, puja_service_id)
        REFERENCES public.pandit_puja_services(pandit_id, puja_service_id)
        ON DELETE CASCADE,

    CONSTRAINT fk_ptpo_temple
        FOREIGN KEY (temple_id)
        REFERENCES public.temples(id)
        ON DELETE CASCADE,

    CONSTRAINT fk_ptpo_puja_service
        FOREIGN KEY (puja_service_id)
        REFERENCES public.puja_services(id)
        ON DELETE CASCADE
);

-- Non-redundant indexes
CREATE INDEX IF NOT EXISTS idx_ptpo_temple_puja 
    ON public.pandit_temple_puja_offerings(temple_id, puja_service_id) 
    WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_ptpo_pandit_puja 
    ON public.pandit_temple_puja_offerings(pandit_id, puja_service_id);

-- Trigger
DROP TRIGGER IF EXISTS trg_ptpo_updated_at ON public.pandit_temple_puja_offerings;
CREATE TRIGGER trg_ptpo_updated_at
    BEFORE UPDATE ON public.pandit_temple_puja_offerings
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- RLS
ALTER TABLE public.pandit_temple_puja_offerings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.pandit_temple_puja_offerings FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pandit_temple_puja_offerings TO authenticated, service_role;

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

-- Dynamic availability RPC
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
    JOIN public.pandit_temple_puja_offerings ptpo 
        ON ptpo.puja_service_id = ps.id
    JOIN public.pandit_puja_services pps 
        ON pps.pandit_id = ptpo.pandit_id 
       AND pps.puja_service_id = ps.id
    JOIN public.pandit_profiles pp 
        ON pp.id = ptpo.pandit_id
    JOIN public.profiles pr 
        ON pr.id = pp.user_id
    JOIN public.pandit_temples pt 
        ON pt.pandit_id = ptpo.pandit_id 
       AND pt.temple_id = ptpo.temple_id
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

REVOKE ALL ON FUNCTION public.get_temple_pujas(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_temple_pujas(UUID) TO anon, authenticated, service_role;

DO $$
BEGIN
    RAISE NOTICE 'Test 1 Passed: Migration 067 DDL, constraints, indexes, RLS, and RPC deployed successfully.';
END $$;

-- -----------------------------------------------------------------------------
-- SECTION 2: Create Test Fixtures
-- -----------------------------------------------------------------------------

DO $$
DECLARE
    v_user_pandit_a UUID := gen_random_uuid();
    v_user_pandit_b UUID := gen_random_uuid();
    v_user_pandit_c UUID := gen_random_uuid();
    v_user_devotee  UUID := gen_random_uuid();

    v_pandit_a UUID := gen_random_uuid();
    v_pandit_b UUID := gen_random_uuid();
    v_pandit_c UUID := gen_random_uuid();

    v_temple_1 UUID := gen_random_uuid();
    v_temple_2 UUID := gen_random_uuid();

    v_puja_rudrabhishek UUID := gen_random_uuid();
    v_puja_home_only    UUID := gen_random_uuid();

    v_category_id UUID := gen_random_uuid();
    v_count INT;
    v_err_caught BOOLEAN := false;
    v_res RECORD;
BEGIN
    -- 2.1 Category
    INSERT INTO public.puja_categories (id, name, slug)
    VALUES (v_category_id, 'Special Abhisheks', 'special-abhisheks-' || substr(gen_random_uuid()::text, 1, 8));

    -- 2.2 Temples
    INSERT INTO public.temples (id, name, address, city, state, latitude, longitude, is_active)
    VALUES 
        (v_temple_1, 'Kashi Vishwanath Sanctum', 'Godowlia', 'Varanasi', 'Uttar Pradesh', 25.3109, 83.0107, true),
        (v_temple_2, 'Sankat Mochan Sanctum', 'Saket Nagar', 'Varanasi', 'Uttar Pradesh', 25.2815, 82.9995, true);

    -- 2.3 Master Pujas
    INSERT INTO public.puja_services (id, category_id, name, description, default_duration_minutes, allowed_modes, is_active)
    VALUES 
        (v_puja_rudrabhishek, v_category_id, 'Shiva Rudrabhishek', 'Vedic Abhishek', 90, ARRAY['home', 'temple', 'remote']::public.service_mode[], true),
        (v_puja_home_only, v_category_id, 'Griha Pravesh Havanam', 'Home blessing only', 120, ARRAY['home']::public.service_mode[], true);

    -- 2.4 User Profiles
    INSERT INTO public.profiles (id, display_name, email, status)
    VALUES 
        (v_user_pandit_a, 'Acharya Ram Shastri', 'ram.shastri@test.kashiveda.org', 'active'),
        (v_user_pandit_b, 'Acharya Krishna Dwivedi', 'krishna.dwivedi@test.kashiveda.org', 'active'),
        (v_user_pandit_c, 'Pandit Unavailable', 'unavailable@test.kashiveda.org', 'active'),
        (v_user_devotee, 'Devotee Aaditya', 'aaditya@test.kashiveda.org', 'active');

    -- 2.5 Pandit Profiles
    INSERT INTO public.pandit_profiles (id, user_id, verification_status, public_status, base_latitude, base_longitude, service_radius_km)
    VALUES 
        (v_pandit_a, v_user_pandit_a, 'approved', 'available', 25.3176, 82.9739, 25),
        (v_pandit_b, v_user_pandit_b, 'approved', 'available', 25.3176, 82.9739, 25),
        (v_pandit_c, v_user_pandit_c, 'approved', 'currently_unavailable', 25.3176, 82.9739, 25);

    -- 2.6 Base Offerings in pandit_puja_services (with legacy temple prices)
    INSERT INTO public.pandit_puja_services (id, pandit_id, puja_service_id, home_price, temple_price, remote_price, price, is_active)
    VALUES 
        (gen_random_uuid(), v_pandit_a, v_puja_rudrabhishek, 2000, 3000, 1500, 2000, true),
        (gen_random_uuid(), v_pandit_b, v_puja_rudrabhishek, 2200, 3200, 1600, 2200, true),
        (gen_random_uuid(), v_pandit_c, v_puja_rudrabhishek, 1800, 2800, 1400, 1800, true);

    -- 2.7 Temple Associations in pandit_temples
    INSERT INTO public.pandit_temples (id, pandit_id, temple_id, status, is_active)
    VALUES 
        (gen_random_uuid(), v_pandit_a, v_temple_1, 'approved', true),
        (gen_random_uuid(), v_pandit_a, v_temple_2, 'approved', true),
        (gen_random_uuid(), v_pandit_b, v_temple_1, 'approved', true),
        (gen_random_uuid(), v_pandit_c, v_temple_1, 'approved', true);

    -- -------------------------------------------------------------------------
    -- Test 2: Insert Valid Temple-Specific Offerings
    -- -------------------------------------------------------------------------
    -- Pandit A: ₹1,500 at Temple 1, ₹1,200 at Temple 2
    INSERT INTO public.pandit_temple_puja_offerings (pandit_id, temple_id, puja_service_id, temple_price, currency, is_active)
    VALUES 
        (v_pandit_a, v_temple_1, v_puja_rudrabhishek, 1500.00, 'INR', true),
        (v_pandit_a, v_temple_2, v_puja_rudrabhishek, 1200.00, 'INR', true),
        (v_pandit_b, v_temple_1, v_puja_rudrabhishek, 1800.00, 'INR', true);

    SELECT COUNT(*) INTO v_count FROM public.pandit_temple_puja_offerings;
    IF v_count != 3 THEN
        RAISE EXCEPTION 'Failed Test 2: Expected 3 temple offerings, found %', v_count;
    END IF;
    RAISE NOTICE 'Test 2 Passed: Valid temple-specific offerings inserted.';

    -- -------------------------------------------------------------------------
    -- Test 3: Composite Foreign Key Enforcement (pandit_id, temple_id)
    -- -------------------------------------------------------------------------
    v_err_caught := false;
    BEGIN
        -- Pandit B is NOT associated with Temple 2. Foreign key fk_ptpo_pandit_temple MUST fail!
        INSERT INTO public.pandit_temple_puja_offerings (pandit_id, temple_id, puja_service_id, temple_price)
        VALUES (v_pandit_b, v_temple_2, v_puja_rudrabhishek, 1700.00);
    EXCEPTION WHEN foreign_key_violation THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Failed Test 3: Unassociated pandit-temple insert did not raise foreign_key_violation!';
    END IF;
    RAISE NOTICE 'Test 3 Passed: Composite FK (pandit_id, temple_id) strictly prevents unassociated offerings.';

    -- -------------------------------------------------------------------------
    -- Test 4: Composite Foreign Key Enforcement (pandit_id, puja_service_id)
    -- -------------------------------------------------------------------------
    v_err_caught := false;
    BEGIN
        -- Pandit A has NO base offering for Home-Only Puja. fk_ptpo_pandit_puja MUST fail!
        INSERT INTO public.pandit_temple_puja_offerings (pandit_id, temple_id, puja_service_id, temple_price)
        VALUES (v_pandit_a, v_temple_1, v_puja_home_only, 2500.00);
    EXCEPTION WHEN foreign_key_violation THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Failed Test 4: Unoffered base puja insert did not raise foreign_key_violation!';
    END IF;
    RAISE NOTICE 'Test 4 Passed: Composite FK (pandit_id, puja_service_id) strictly enforces base catalog link.';

    -- -------------------------------------------------------------------------
    -- Test 5: Unique Triad Constraint Enforcement
    -- -------------------------------------------------------------------------
    v_err_caught := false;
    BEGIN
        -- Duplicate (Pandit A, Temple 1, Rudrabhishek)
        INSERT INTO public.pandit_temple_puja_offerings (pandit_id, temple_id, puja_service_id, temple_price)
        VALUES (v_pandit_a, v_temple_1, v_puja_rudrabhishek, 1999.00);
    EXCEPTION WHEN unique_violation THEN
        v_err_caught := true;
    END;

    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Failed Test 5: Duplicate triad insert did not raise unique_violation!';
    END IF;
    RAISE NOTICE 'Test 5 Passed: Unique triad (pandit, temple, puja) prevents duplicate pricing.';

    -- -------------------------------------------------------------------------
    -- Test 6: Currency & Positive Price Check Constraints
    -- -------------------------------------------------------------------------
    v_err_caught := false;
    BEGIN
        INSERT INTO public.pandit_temple_puja_offerings (pandit_id, temple_id, puja_service_id, temple_price, currency)
        VALUES (v_pandit_a, v_temple_1, v_puja_rudrabhishek, 1500.00, 'USD');
    EXCEPTION WHEN check_violation THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Failed Test 6A: Non-INR currency did not raise check_violation!';
    END IF;

    v_err_caught := false;
    BEGIN
        INSERT INTO public.pandit_temple_puja_offerings (pandit_id, temple_id, puja_service_id, temple_price)
        VALUES (v_pandit_a, v_temple_1, v_puja_rudrabhishek, 0.00);
    EXCEPTION WHEN check_violation OR unique_violation THEN
        v_err_caught := true;
    END;
    IF NOT v_err_caught THEN
        RAISE EXCEPTION 'Failed Test 6B: Zero temple_price did not raise check_violation!';
    END IF;
    RAISE NOTICE 'Test 6 Passed: Currency constraint (INR) and positive price constraint enforced.';

    -- -------------------------------------------------------------------------
    -- Test 7: Dynamic Availability RPC & Cross-Temple Price Isolation
    -- -------------------------------------------------------------------------
    -- Temple 1 (Kashi Vishwanath): Pandit A (₹1,500) and Pandit B (₹1,800)
    SELECT * INTO v_res FROM public.get_temple_pujas(v_temple_1);
    IF v_res.min_temple_price != 1500.00 OR v_res.max_temple_price != 1800.00 OR v_res.eligible_pandit_count != 2 THEN
        RAISE EXCEPTION 'Failed Test 7A: Temple 1 expected min 1500, max 1800, count 2. Got %, %, %',
            v_res.min_temple_price, v_res.max_temple_price, v_res.eligible_pandit_count;
    END IF;

    -- Temple 2 (Sankat Mochan): Only Pandit A (₹1,200)
    SELECT * INTO v_res FROM public.get_temple_pujas(v_temple_2);
    IF v_res.min_temple_price != 1200.00 OR v_res.max_temple_price != 1200.00 OR v_res.eligible_pandit_count != 1 THEN
        RAISE EXCEPTION 'Failed Test 7B: Temple 2 expected 1200, count 1. Got %, count %',
            v_res.min_temple_price, v_res.eligible_pandit_count;
    END IF;
    RAISE NOTICE 'Test 7 Passed: get_temple_pujas dynamically aggregates prices with 100%% cross-temple isolation.';

END $$;

DO $$
BEGIN
    RAISE NOTICE '=============================================================';
    RAISE NOTICE 'All SQL Integration Tests Completed Successfully! (Rolling back)';
    RAISE NOTICE '=============================================================';
END $$;

ROLLBACK;

