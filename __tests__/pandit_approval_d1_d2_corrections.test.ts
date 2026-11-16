/**
 * Test Suite: Dedicated SQL Invariant & Simulation Tests for Migration 065 D1 & D2 Corrections
 *
 * Verifies:
 * 1. D1: Whitespace normalization using btrim(value, E' \t\n\r') for both initial insert
 *    and conflict preservation update.
 * 2. D2: Catalog integrity validation using ps.is_active IS DISTINCT FROM true,
 *    explicit IF FOUND guard, and explicit rejection of NULL elements in selected_puja_ids.
 */

export {};

declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

const MIGRATIONS = path.join(__dirname, "..", "supabase", "migrations");
const sql065 = fs.readFileSync(
  path.join(MIGRATIONS, "065_finalize_pandit_approval_hardening.sql"),
  "utf8"
);

const flat = (value: string): string => value.replace(/\s+/g, " ");
const flat065 = flat(sql065);

describe("Migration 065 D1 & D2 Narrowly Scoped Corrections", () => {
  describe("D1 Whitespace Normalization (btrim with E' \\t\\n\\r')", () => {
    it("uses btrim(v_app.bio, E' \\t\\n\\r') on initial pandit_profiles insert", () => {
      expect(flat065).toContain("NULLIF(btrim(v_app.bio, E' \\t\\n\\r'), '')");
    });

    it("uses btrim(EXCLUDED.bio, E' \\t\\n\\r') in ON CONFLICT update expression", () => {
      expect(flat065).toContain(
        "bio = COALESCE(NULLIF(btrim(EXCLUDED.bio, E' \\t\\n\\r'), ''), pandit_profiles.bio)"
      );
    });

    it("correctly simulates bio normalization across whitespace variations", () => {
      const normalizeBio = (
        appBio: string | null | undefined,
        existingBio: string | null
      ) => {
        // Simulates PostgreSQL btrim(value, E' \t\n\r')
        const trimmed =
          appBio == null ? null : appBio.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
        const nullified = trimmed === "" || trimmed == null ? null : trimmed;
        return nullified != null ? nullified : existingBio;
      };

      // Case 1: Preserves existing bio when new app bio is null
      expect(normalizeBio(null, "Existing Pandit Bio")).toBe("Existing Pandit Bio");

      // Case 2: Preserves existing bio when new app bio is empty string
      expect(normalizeBio("", "Existing Pandit Bio")).toBe("Existing Pandit Bio");

      // Case 3: Preserves existing bio when new app bio is spaces only
      expect(normalizeBio("    ", "Existing Pandit Bio")).toBe("Existing Pandit Bio");

      // Case 4: Preserves existing bio when new app bio is mixed whitespace (\t, \n, \r)
      expect(normalizeBio(" \t\r\n \n\t ", "Existing Pandit Bio")).toBe(
        "Existing Pandit Bio"
      );

      // Case 5: Updates bio when new app bio has real content with surrounding whitespace
      expect(
        normalizeBio(" \t\n Varanasi Vedic Acharya \r\n ", "Old Bio")
      ).toBe("Varanasi Vedic Acharya");
    });
  });

  describe("D2 Catalog Validation with FOUND and NULL Element Detection", () => {
    it("uses ps.is_active IS DISTINCT FROM true in catalog validation WHERE clause", () => {
      expect(flat065).toContain("ps.is_active IS DISTINCT FROM true");
    });

    it("checks for sel.puja_id IS NULL in the query WHERE clause", () => {
      expect(flat065).toContain("sel.puja_id IS NULL");
    });

    it("uses explicit IF FOUND guard after SELECT INTO v_unavailable_puja", () => {
      expect(flat065).toMatch(
        /INTO\s+v_unavailable_puja[\s\S]+?LIMIT\s+1;\s+IF\s+FOUND\s+THEN/
      );
    });

    it("explicitly raises exception when requested_id is NULL", () => {
      expect(flat065).toContain("IF v_unavailable_puja.requested_id IS NULL THEN");
      expect(flat065).toContain(
        "Cannot approve application: selected puja IDs array contains NULL element."
      );
    });

    it("correctly simulates catalog integrity verification logic", () => {
      interface CatalogItem {
        id: string;
        name: string;
        is_active: boolean;
      }

      const catalog: Record<string, CatalogItem> = {
        "puja-1": { id: "puja-1", name: "Ganesh Puja", is_active: true },
        "puja-2": { id: "puja-2", name: "Satyanarayan Puja", is_active: true },
        "puja-inactive": { id: "puja-inactive", name: "Rudrabhishek", is_active: false },
      };

      const simulateCatalogCheck = (selectedPujaIds: (string | null)[]) => {
        // Simulates unnest and LEFT JOIN with WHERE condition
        const matches: Array<{
          requested_id: string | null;
          puja_name: string | null;
          catalog_id: string | null;
        }> = [];

        for (const id of selectedPujaIds) {
          const item = id ? catalog[id] : undefined;
          const isInactive = item ? item.is_active !== true : false;
          const isDeleted = id != null && !item;
          const isNull = id == null;

          if (isNull || isDeleted || isInactive) {
            matches.push({
              requested_id: id,
              puja_name: item ? item.name : null,
              catalog_id: item ? item.id : null,
            });
          }
        }

        const found = matches.length > 0;
        if (found) {
          const first = matches[0];
          if (first.requested_id === null) {
            throw new Error(
              "Cannot approve application: selected puja IDs array contains NULL element."
            );
          } else if (first.catalog_id === null) {
            throw new Error(
              `Cannot approve application: ritual ${first.requested_id} no longer exists in the Puja catalog.`
            );
          } else {
            throw new Error(
              `Cannot approve application: ritual "${first.puja_name}" (${first.requested_id}) is no longer active in the Puja catalog.`
            );
          }
        }

        return "OK";
      };

      // Test valid active pujas: succeeds
      expect(simulateCatalogCheck(["puja-1", "puja-2"])).toBe("OK");

      // Test NULL element in array: throws NULL element exception
      expect(() => simulateCatalogCheck(["puja-1", null])).toThrow(
        "Cannot approve application: selected puja IDs array contains NULL element."
      );

      // Test deleted puja ID: throws not exists exception
      expect(() => simulateCatalogCheck(["puja-1", "deleted-puja-999"])).toThrow(
        "Cannot approve application: ritual deleted-puja-999 no longer exists in the Puja catalog."
      );

      // Test inactive puja: throws inactive exception
      expect(() => simulateCatalogCheck(["puja-1", "puja-inactive"])).toThrow(
        'Cannot approve application: ritual "Rudrabhishek" (puja-inactive) is no longer active in the Puja catalog.'
      );

      // Test NULL element with inactive puja: cannot bypass validation
      expect(() => simulateCatalogCheck([null, "puja-inactive"])).toThrow();
    });
  });
});

