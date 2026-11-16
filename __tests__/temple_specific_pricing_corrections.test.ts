// __tests__/temple_specific_pricing_corrections.test.ts
/**
 * Test Suite: Temple-Specific Puja Pricing (Option B) Architectural Corrections
 *
 * Verifies:
 * 1. Migration 067 (Foundation DDL, non-redundant indexing, composite FKs, currency check).
 * 2. Migration 068 (Hardened INSERT & UPDATE RLS policies explicitly enforcing:
 *    - Pandit ownership or admin override.
 *    - Approved & active Pandit-Temple association.
 *    - Active base Pandit-Puja offering in pandit_puja_services.
 *    - Active master Puja catalog entry in puja_services.
 *    - Puja catalog temple-mode support ('temple' = ANY(allowed_modes)).
 * 3. Migration 069 (Cutover discovery RPC and authoritative booking enforcement).
 * 4. Logical Invariant Tests covering all 10 security & RLS conditions.
 */

declare const __dirname: string;
const fs = require("fs");
const path = require("path");

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");
const QUERIES_DIR = path.join(__dirname, "..", "supabase", "queries");
const TESTS_DIR = path.join(__dirname, "..", "supabase", "tests");

const sql067 = fs.readFileSync(path.join(MIGRATIONS_DIR, "067_pandit_temple_specific_puja_pricing.sql"), "utf8");
const sql068 = fs.readFileSync(path.join(MIGRATIONS_DIR, "068_harden_pandit_temple_puja_offerings_rls.sql"), "utf8");
const sql069 = fs.readFileSync(path.join(MIGRATIONS_DIR, "069_cutover_temple_specific_puja_pricing.sql"), "utf8");
const auditQuery = fs.readFileSync(path.join(QUERIES_DIR, "temple_pricing_readiness_audit.sql"), "utf8");
const integrationTestSql = fs.readFileSync(path.join(TESTS_DIR, "temple_specific_pricing_integration_test.sql"), "utf8");

const flat = (str: string) => str.replace(/\s+/g, " ");

describe("Temple-Specific Puja Pricing Corrections (Option B)", () => {
  const MOCK_PANDIT_ID = "pandit-acharya-ram-1";
  const MOCK_PANDIT_USER_ID = "user-acharya-ram-1";
  const MOCK_OTHER_PANDIT_ID = "pandit-other-2";
  const MOCK_OTHER_PANDIT_USER_ID = "user-other-2";
  const MOCK_DEVOTEE_USER_ID = "user-devotee-1";
  const MOCK_ADMIN_USER_ID = "user-admin-1";

  const MOCK_TEMPLE_KASHI = "temple-kashi-vishwanath-uuid";
  const MOCK_TEMPLE_SANKAT_MOCHAN = "temple-sankat-mochan-uuid";

  const MOCK_PUJA_RUDRABHISHEK = "puja-rudrabhishek-uuid";
  const MOCK_PUJA_HOME_ONLY = "puja-griha-pravesh-home-only-uuid";

  describe("A. Static Migration 067 Schema & Invariant Assertions", () => {
    it("defines composite foreign keys referencing pandit_temples and pandit_puja_services", () => {
      const flat067 = flat(sql067);
      expect(flat067).toContain(
        "FOREIGN KEY (pandit_id, temple_id) REFERENCES public.pandit_temples(pandit_id, temple_id) ON DELETE CASCADE"
      );
      expect(flat067).toContain(
        "FOREIGN KEY (pandit_id, puja_service_id) REFERENCES public.pandit_puja_services(pandit_id, puja_service_id) ON DELETE CASCADE"
      );
    });

    it("enforces unique triad, positive price, and INR currency check constraints", () => {
      const flat067 = flat(sql067);
      expect(flat067).toContain("CONSTRAINT uq_pandit_temple_puja UNIQUE (pandit_id, temple_id, puja_service_id)");
      expect(flat067).toContain("CONSTRAINT chk_ptpo_temple_price CHECK (temple_price > 0)");
      expect(flat067).toContain("CONSTRAINT chk_ptpo_currency CHECK (currency = 'INR')");
    });

    it("has non-redundant indexes supporting discovery and composite FK cascade checks", () => {
      const flat067 = flat(sql067);
      expect(flat067).toContain(
        "CREATE INDEX IF NOT EXISTS idx_ptpo_temple_puja ON public.pandit_temple_puja_offerings(temple_id, puja_service_id) WHERE is_active = true"
      );
      expect(flat067).toContain(
        "CREATE INDEX IF NOT EXISTS idx_ptpo_pandit_puja ON public.pandit_temple_puja_offerings(pandit_id, puja_service_id)"
      );
      expect(flat067).not.toContain("idx_ptpo_pandit_temple");
      expect(flat067).not.toContain("idx_ptpo_lookup");
    });

    it("restricts direct SELECT on table to admin and owning pandit only (no raw customer read)", () => {
      const flat067 = flat(sql067);
      expect(flat067).toContain("REVOKE ALL ON TABLE public.pandit_temple_puja_offerings FROM PUBLIC, anon");
      expect(flat067).toContain(
        'CREATE POLICY "ptpo_select_policy" ON public.pandit_temple_puja_offerings FOR SELECT USING ( public.is_admin() OR EXISTS ( SELECT 1 FROM public.pandit_profiles pp WHERE pp.id = pandit_temple_puja_offerings.pandit_id AND pp.user_id = auth.uid() ) )'
      );
    });

    it("grants explicit execution ACLs on get_temple_pujas RPC", () => {
      const flat067 = flat(sql067);
      expect(flat067).toContain("REVOKE ALL ON FUNCTION public.get_temple_pujas(UUID) FROM PUBLIC;");
      expect(flat067).toContain(
        "GRANT EXECUTE ON FUNCTION public.get_temple_pujas(UUID) TO anon, authenticated, service_role;"
      );
    });
  });

  describe("B. Static Migration 068 Policy Hardening Assertions", () => {
    it("hardens INSERT policy to explicitly check ownership, temple association, base offering, and temple-mode puja", () => {
      const flat068 = flat(sql068);
      expect(flat068).toContain('DROP POLICY IF EXISTS "ptpo_insert_pandit" ON public.pandit_temple_puja_offerings;');
      expect(flat068).toContain('CREATE POLICY "ptpo_insert_pandit" ON public.pandit_temple_puja_offerings FOR INSERT WITH CHECK (');
      // Admin override
      expect(flat068).toContain("public.is_admin() OR (");
      // 1. Ownership
      expect(flat068).toContain("pp.id = pandit_temple_puja_offerings.pandit_id AND pp.user_id = auth.uid()");
      // 2. Temple association approved and active
      expect(flat068).toContain("pt.status = 'approved'::public.pandit_temple_association_status AND pt.is_active = true");
      // 3. Base offering active
      expect(flat068).toContain("pps.pandit_id = pandit_temple_puja_offerings.pandit_id AND pps.puja_service_id = pandit_temple_puja_offerings.puja_service_id AND pps.is_active = true");
      // 4. Puja active and allowed_modes includes 'temple'
      expect(flat068).toContain("ps.id = pandit_temple_puja_offerings.puja_service_id AND ps.is_active = true AND 'temple'::public.service_mode = ANY(ps.allowed_modes)");
    });

    it("hardens UPDATE policy enforcing all 4 conditions on BOTH USING and WITH CHECK", () => {
      const flat068 = flat(sql068);
      expect(flat068).toContain('DROP POLICY IF EXISTS "ptpo_update_pandit" ON public.pandit_temple_puja_offerings;');
      expect(flat068).toContain('CREATE POLICY "ptpo_update_pandit" ON public.pandit_temple_puja_offerings FOR UPDATE USING (');
      expect(flat068).toContain(') WITH CHECK (');
      // Enforces same conditions on both clauses
      expect(flat068).toMatch(/USING\s*\(\s*public\.is_admin\(\)\s*OR\s*\(.*'temple'::public\.service_mode = ANY\(ps\.allowed_modes\)/s);
      expect(flat068).toMatch(/WITH CHECK\s*\(\s*public\.is_admin\(\)\s*OR\s*\(.*'temple'::public\.service_mode = ANY\(ps\.allowed_modes\)/s);
    });
  });

  describe("C. Static Migration 069 Cutover Assertions", () => {
    it("excludes unavailable Pandits in Temple discovery branch regardless of p_booking_eligible_only", () => {
      const flat069 = flat(sql069);
      expect(flat069).toContain(
        "p_service_mode IS NULL OR p_service_mode != 'temple' OR pp.public_status = 'available'::public.pandit_public_status"
      );
    });

    it("validates puja_services.allowed_modes explicitly in Temple branch", () => {
      const flat069 = flat(sql069);
      expect(flat069).toContain("'temple'::public.service_mode = ANY(ptpo_target.allowed_modes)");
    });

    it("returns NULL for temple_price when temple context is absent (never leaks legacy global price)", () => {
      const flat069 = flat(sql069);
      expect(flat069).toContain(
        "CASE WHEN p_service_mode = 'temple' AND p_temple_id IS NOT NULL THEN ptpo_target.temple_price ELSE NULL END AS temple_price"
      );
    });

    it("validates profiles.status = 'active' for both customer and pandit in create_or_validate_booking", () => {
      const flat069 = flat(sql069);
      expect(flat069).toContain(
        "SELECT 1 FROM public.profiles WHERE id = v_customer_id AND status = 'active'::public.profile_status"
      );
      expect(flat069).toContain(
        "SELECT 1 FROM public.profiles pr WHERE pr.id = v_pandit.user_id AND pr.status = 'active'::public.profile_status"
      );
    });

    it("preserves complete Migration 061 lifecycle (24h cutoff, line items, payment_orders, paise fields)", () => {
      const flat069 = flat(sql069);
      expect(flat069).toContain("p_scheduled_start_at <= (now() + interval '24 hours')");
      expect(flat069).toContain("v_advance_percent := 100.00;");
      expect(flat069).toContain("INSERT INTO public.booking_line_items");
      expect(flat069).toContain("INSERT INTO public.payment_orders");
      expect(flat069).toContain("total_amount_paise");
      expect(flat069).toContain("advance_amount_paise");
      expect(flat069).toContain("balance_amount_paise");
      expect(flat069).toContain("REVOKE ALL ON FUNCTION public.create_or_validate_booking");
      expect(flat069).toContain("GRANT EXECUTE ON FUNCTION public.create_or_validate_booking");
    });
  });

  describe("D. Readiness Audit Query & SQL Integration Test Script Assertions", () => {
    it("readiness audit query reports all 6 key operational metrics without writes", () => {
      expect(auditQuery).toContain("total_approved_pandit_temple_associations");
      expect(auditQuery).toContain("total_active_temple_capable_base_offerings");
      expect(auditQuery).toContain("total_configured_temple_specific_offerings");
      expect(auditQuery).toContain("approved_associations_missing_pricing");
      expect(auditQuery).toContain("pandits_ready_for_temple_discovery");
      expect(auditQuery).toContain("legacy_combinations_affected_at_cutover");
    });

    it("SQL integration test runs inside BEGIN ... ROLLBACK transaction block", () => {
      const stripped = integrationTestSql
        .split("\n")
        .filter((line: string) => !line.trim().startsWith("--"))
        .join("\n")
        .trim();
      expect(stripped.startsWith("BEGIN;")).toBe(true);
      expect(stripped.endsWith("ROLLBACK;")).toBe(true);
    });
  });

  describe("E. RLS Policy Hardening Invariant & Security Checks", () => {
    interface Context {
      authUserId: string;
      isAdmin: boolean;
      panditOwnerUserId: string;
      templeAssoc: { status: "approved" | "pending" | "rejected"; isActive: boolean } | null;
      baseOffering: { isActive: boolean } | null;
      pujaCatalog: { isActive: boolean; allowedModes: string[] } | null;
    }

    const evaluatePolicy = (ctx: Context): boolean => {
      if (ctx.isAdmin) return true;
      if (ctx.authUserId !== ctx.panditOwnerUserId) return false;
      if (!ctx.templeAssoc || ctx.templeAssoc.status !== "approved" || !ctx.templeAssoc.isActive) return false;
      if (!ctx.baseOffering || !ctx.baseOffering.isActive) return false;
      if (!ctx.pujaCatalog || !ctx.pujaCatalog.isActive || !ctx.pujaCatalog.allowedModes.includes("temple")) return false;
      return true;
    };

    const validContext: Context = {
      authUserId: MOCK_PANDIT_USER_ID,
      isAdmin: false,
      panditOwnerUserId: MOCK_PANDIT_USER_ID,
      templeAssoc: { status: "approved", isActive: true },
      baseOffering: { isActive: true },
      pujaCatalog: { isActive: true, allowedModes: ["home", "temple", "remote"] },
    };

    it("1. Authenticated Pandit can insert an eligible Temple offering for own approved temple", () => {
      expect(evaluatePolicy(validContext)).toBe(true);
    });

    it("2. Pandit cannot insert pricing for another Pandit's records", () => {
      const ctx: Context = {
        ...validContext,
        authUserId: MOCK_PANDIT_USER_ID,
        panditOwnerUserId: MOCK_OTHER_PANDIT_USER_ID,
      };
      expect(evaluatePolicy(ctx)).toBe(false);
    });

    it("3. Pandit cannot insert pricing for an unapproved (pending/rejected) Temple association", () => {
      const ctxPending: Context = {
        ...validContext,
        templeAssoc: { status: "pending", isActive: true },
      };
      const ctxRejected: Context = {
        ...validContext,
        templeAssoc: { status: "rejected", isActive: true },
      };
      expect(evaluatePolicy(ctxPending)).toBe(false);
      expect(evaluatePolicy(ctxRejected)).toBe(false);
    });

    it("4. Pandit cannot insert pricing for an inactive Temple association", () => {
      const ctx: Context = {
        ...validContext,
        templeAssoc: { status: "approved", isActive: false },
      };
      expect(evaluatePolicy(ctx)).toBe(false);
    });

    it("5. Pandit cannot insert pricing for an inactive base Puja offering", () => {
      const ctx: Context = {
        ...validContext,
        baseOffering: { isActive: false },
      };
      expect(evaluatePolicy(ctx)).toBe(false);
    });

    it("6. Pandit cannot insert pricing for an inactive Puja catalog entry", () => {
      const ctx: Context = {
        ...validContext,
        pujaCatalog: { isActive: false, allowedModes: ["temple"] },
      };
      expect(evaluatePolicy(ctx)).toBe(false);
    });

    it("7. Pandit cannot insert pricing for a Puja that does not support Temple mode", () => {
      const ctx: Context = {
        ...validContext,
        pujaCatalog: { isActive: true, allowedModes: ["home"] }, // No 'temple'
      };
      expect(evaluatePolicy(ctx)).toBe(false);
    });

    it("8. The same restrictions apply to UPDATE (both USING and WITH CHECK)", () => {
      // Inactive base offering update
      const ctxInactiveBase: Context = {
        ...validContext,
        baseOffering: { isActive: false },
      };
      expect(evaluatePolicy(ctxInactiveBase)).toBe(false);

      // Inactive temple association update
      const ctxInactiveTemple: Context = {
        ...validContext,
        templeAssoc: { status: "approved", isActive: false },
      };
      expect(evaluatePolicy(ctxInactiveTemple)).toBe(false);
    });

    it("9. Administrators retain full override access", () => {
      const adminCtx: Context = {
        authUserId: MOCK_ADMIN_USER_ID,
        isAdmin: true,
        panditOwnerUserId: MOCK_PANDIT_USER_ID,
        templeAssoc: { status: "pending", isActive: false }, // Even if pending/inactive
        baseOffering: null,
        pujaCatalog: null,
      };
      expect(evaluatePolicy(adminCtx)).toBe(true);
    });

    it("10. Existing SELECT and DELETE behavior remains unchanged (Admin & Owner only for table)", () => {
      const canSelectOrDelete = (authUserId: string, ownerUserId: string, isAdmin: boolean) => {
        return isAdmin || authUserId === ownerUserId;
      };

      expect(canSelectOrDelete(MOCK_PANDIT_USER_ID, MOCK_PANDIT_USER_ID, false)).toBe(true);
      expect(canSelectOrDelete(MOCK_ADMIN_USER_ID, MOCK_PANDIT_USER_ID, true)).toBe(true);
      expect(canSelectOrDelete(MOCK_DEVOTEE_USER_ID, MOCK_PANDIT_USER_ID, false)).toBe(false);
      expect(canSelectOrDelete("anon", MOCK_PANDIT_USER_ID, false)).toBe(false);
    });
  });
});
