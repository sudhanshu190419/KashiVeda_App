/**
 * Test Suite: Migration 063 approval hardening + Migration 064 uniqueness (static SQL invariants)
 *
 * IMPORTANT ARCHITECTURAL NOTE:
 * These are STATIC assertions over the checked-in migration text. They cannot and do not prove
 * PostgreSQL semantics (locking, RLS, catalog resolution at first execution, unique-index build).
 * They exist to lock in the correction round so a later edit cannot silently regress it.
 *
 * Verifies:
 * D1. Profile bio is preserved on re-approval when the application supplies NULL/empty/blank bio.
 * D2. Every selected ritual is validated against the current active Puja catalog before offerings
 *     are written; the audited puja count reflects offerings actually approved.
 * D4. Document storage_path must belong to the applicant folder (applications/{user_id}/) while
 *     exact-path identity and the untrimmed stored value are preserved.
 * D5. document_type / storage_path must be JSON strings and document_type must be allow-listed.
 * D6. Suspended/deleted profiles are excluded from both customer RPCs, using only real enum values.
 * D7. Only previously rejected temple associations are reopened; approved/pending are untouched.
 * D8. No code path downgrades an approved document or rejects an already-approved application.
 * D9. Discovery hash uses a bigint cast before abs().
 * Migration 064 stays a standalone, DML-free unique index on (pandit_id, storage_path).
 * Preserved behaviour: the established three-branch service-area resolution is unchanged.
 */

export {};

declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

const MIGRATIONS = path.join(__dirname, "..", "supabase", "migrations");

const readMigration = (file: string): string =>
  fs.readFileSync(path.join(MIGRATIONS, file), "utf8");

const sql065 = readMigration("065_finalize_pandit_approval_hardening.sql");
const sql064 = readMigration("064_pandit_documents_storage_path_uniqueness.sql");
const sql001 = readMigration("001_extensions_and_enums.sql");
const sql022 = readMigration("022_pandit_onboarding_applications.sql");

/** Collapse all whitespace so multi-line PL/pgSQL can be asserted as single logical lines. */
const flat = (value: string): string => value.replace(/\s+/g, " ");

/** Strip `--` comment lines so documentation prose cannot satisfy or break an assertion. */
const stripComments = (value: string): string =>
  value
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

const flat065 = flat(sql065);
const flat064Body = flat(stripComments(sql064));

describe("Migration 065 approval hardening + Migration 064 uniqueness", () => {
  describe("D1 - profile bio preservation", () => {
    it("preserves the existing bio when the new application supplies NULL", () => {
      expect(flat065).toContain(
        "bio = COALESCE(NULLIF(btrim(EXCLUDED.bio, E' \\t\\n\\r'), ''), pandit_profiles.bio)"
      );
    });

    it("treats empty and whitespace-only bio as absent on insert", () => {
      expect(flat065).toContain("NULLIF(btrim(v_app.bio, E' \\t\\n\\r'), '')");
    });

    it("no longer blindly overwrites bio with the excluded value", () => {
      expect(flat065).not.toContain("bio = EXCLUDED.bio");
    });

    it("leaves mandatory-validated fields untouched", () => {
      expect(flat065).toContain("years_experience = EXCLUDED.years_experience");
      expect(flat065).toContain("languages = EXCLUDED.languages");
    });
  });

  describe("D2 - active puja catalog consistency", () => {
    it("validates every selected ritual against the active catalog before writing offerings using DISTINCT FROM true", () => {
      expect(flat065).toContain(
        "LEFT JOIN public.puja_services ps ON ps.id = sel.puja_id WHERE sel.puja_id IS NULL OR ps.id IS NULL OR ps.is_active IS DISTINCT FROM true"
      );
    });

    it("uses IF FOUND to detect missing, inactive, or NULL ritual entries", () => {
      expect(flat065).toContain("INTO v_unavailable_puja");
      expect(flat065).toContain("IF FOUND THEN");
    });

    it("explicitly detects and rejects NULL elements in selected_puja_ids", () => {
      expect(flat065).toContain("IF v_unavailable_puja.requested_id IS NULL THEN");
      expect(flat065).toContain("selected puja IDs array contains NULL element");
    });

    it("explains which ritual is unavailable for both deactivated and deleted rituals", () => {
      expect(flat065).toContain("is no longer active in the Puja catalog");
      expect(flat065).toContain("no longer exists in the Puja catalog");
      expect(flat065).toContain("v_unavailable_puja.requested_id");
    });

    it("never creates an active offering for an inactive ritual", () => {
      expect(flat065).toContain(
        "WHERE ps.id = ANY(v_app.selected_puja_ids) AND ps.is_active = true"
      );
    });

    it("audits the number of offerings actually approved", () => {
      expect(flat065).toContain("'puja_count', v_offerings_approved_count");
      expect(flat065).not.toContain("'puja_count', COALESCE(array_length");
    });
  });

  describe("D4/D5 - document metadata hardening", () => {
    it("requires document_type and storage_path to be JSON strings", () => {
      expect(flat065).toContain(
        "jsonb_typeof(v_doc.elem->'document_type') IS DISTINCT FROM 'string'"
      );
      expect(flat065).toContain(
        "jsonb_typeof(v_doc.elem->'storage_path') IS DISTINCT FROM 'string'"
      );
    });

    it("allow-lists document_type to the client type union", () => {
      expect(flat065).toContain(
        "v_doc.doc_type NOT IN ('identity_proof', 'vedic_qualification', 'other')"
      );
    });

    it("enforces the applications/{user_id}/ upload convention", () => {
      expect(flat065).toContain(
        "starts_with(v_doc.doc_path, 'applications/' || v_app.user_id::text || '/')"
      );
    });

    it("preserves exact-path identity and stores the path untrimmed", () => {
      expect(flat065).toContain("pd.storage_path = v_doc.doc_path");
      expect(flat065).toContain(
        "v_doc.doc_type, v_doc.doc_path, 'approved'::public.document_verification_status"
      );
      // btrim() may only be used for the blank test, never for the stored or matched value
      expect(flat065).not.toContain("v_doc.doc_type, btrim(v_doc.doc_path)");
    });

    it("retains the document_type consistency check", () => {
      expect(flat065).toContain("v_existing_doc_type IS DISTINCT FROM v_doc.doc_type");
    });
  });

  describe("D6 - suspended/deleted profiles", () => {
    it("uses only real profile_status enum values", () => {
      const casts = flat065.match(/'[a-z_]+'::public\.profile_status/g) || [];
      expect(casts.length).toBeGreaterThan(0);
      expect(new Set(casts)).toEqual(new Set(["'active'::public.profile_status"]));
    });

    it("matches the enum definition in migration 001", () => {
      expect(flat(sql001)).toContain("CREATE TYPE public.profile_status AS ENUM ( 'active', 'suspended', 'deleted' )");
    });

    it("filters discovery and both detail lookups by active profile status", () => {
      const filters = flat065.match(/pr\.status = 'active'::public\.profile_status/g) || [];
      expect(filters.length).toBeGreaterThanOrEqual(3);
    });
  });

  describe("D7 - temple association reopening", () => {
    it("reopens only rejected associations", () => {
      expect(flat065).toContain("ON CONFLICT (pandit_id, temple_id) DO UPDATE");
      expect(flat065).toContain(
        "WHERE public.pandit_temples.status = 'rejected'::public.pandit_temple_association_status"
      );
      expect(flat065).not.toContain("ON CONFLICT (pandit_id, temple_id) DO NOTHING");
    });

    it("clears previous rejection metadata", () => {
      expect(flat065).toContain("rejection_reason = NULL");
      expect(flat065).toContain("reviewed_by = NULL");
      expect(flat065).toContain("reviewed_at = NULL");
    });

    it("audits actual temple state transitions", () => {
      expect(flat065).toContain("GET DIAGNOSTICS v_temple_rows = ROW_COUNT");
      expect(flat065).toContain("'temples_pending_count', v_temples_activated_count");
    });
  });

  describe("D8 - no undocumented lifecycle downgrade", () => {
    it("never assigns a rejected document status inside the approval function", () => {
      expect(flat065).not.toContain("verification_status = 'rejected'");
    });

    it("keeps rejection limited to submitted/under_review applications", () => {
      const rejectFn = flat(
        sql022.slice(sql022.indexOf("CREATE OR REPLACE FUNCTION public.reject_pandit_application"))
      );
      expect(rejectFn).toContain(
        "IF v_app.status NOT IN ('submitted', 'under_review') THEN"
      );
    });
  });

  describe("D9 - discovery hash overflow", () => {
    it("casts to bigint before abs()", () => {
      expect(flat065).toContain("abs(hashtext(raw.id::text)::bigint)");
    });

    it("no longer uses the overflow-prone integer form", () => {
      expect(flat065).not.toContain("abs(hashtext(raw.id::text))");
    });
  });

  describe("Preserved service-area behaviour", () => {
    it("keeps the matching-city update branch", () => {
      expect(flat065).toContain(
        "WHERE psa.pandit_id = v_pandit_id AND psa.is_active = true AND lower(trim(psa.city)) = lower(trim(v_app.primary_city))"
      );
    });

    it("keeps the exactly-one-active-area fallback", () => {
      expect(flat065).toContain(
        "WHEN count(*) = 1 THEN (array_agg(psa.id ORDER BY psa.created_at))[1] ELSE NULL END"
      );
    });

    it("keeps the insert-new-area branch and never deletes areas", () => {
      expect(flat065).toContain("ELSE INSERT INTO public.pandit_service_areas");
      expect(flat065).toContain("WHERE id = v_primary_service_area_id");
      expect(flat065).not.toContain("DELETE FROM public.pandit_service_areas");
    });
  });

  describe("Migration 064 - unique business key", () => {
    it("creates the unique index on (pandit_id, storage_path)", () => {
      expect(flat064Body).toContain(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_pandit_documents_pandit_storage_path ON public.pandit_documents (pandit_id, storage_path);"
      );
    });

    it("is not deferrable, not partial and not CONCURRENTLY", () => {
      expect(flat064Body).not.toMatch(/DEFERRABLE/i);
      expect(flat064Body).not.toMatch(/CONCURRENTLY/i);
    });

    it("performs no data repair, dedup or policy change", () => {
      expect(flat064Body).not.toMatch(/\bDELETE\s+FROM\b/i);
      expect(flat064Body).not.toMatch(/\bUPDATE\s+public\./i);
      expect(flat064Body).not.toMatch(/\bINSERT\s+INTO\b/i);
      expect(flat064Body).not.toMatch(/DROP\s+POLICY|CREATE\s+POLICY|\bGRANT\b|\bREVOKE\b/i);
    });

    it("leaves the direct pandit document policies intact in migration 012", () => {
      const sql012 = readMigration("012_rls_and_permissions.sql");
      expect(flat(sql012)).toContain('CREATE POLICY "pandit_documents_insert_own"');
      expect(flat(sql012)).toContain('CREATE POLICY "pandit_documents_update_own"');
    });
  });
});
