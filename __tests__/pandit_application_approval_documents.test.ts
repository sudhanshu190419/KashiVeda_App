/**
 * Test Suite: Migration 063 Document Handling inside approve_pandit_application()
 * 
 * IMPORTANT ARCHITECTURAL NOTE:
 * The behavioral tests in this suite are TypeScript decision-tree UNIT SIMULATIONS
 * verifying the PL/pgSQL business logic rules, not live PostgreSQL integration tests.
 * Static AST tests verify that the actual SQL migration file adheres to all mandatory
 * structural invariants.
 * 
 * Verifies:
 * 1. SQL Structural AST Invariants (locking, declarations, validation, canonical enum).
 * 2. 8 Core Document Handling Decision-Tree Scenarios (Unit Simulations).
 * 3. Validation Edge Cases (non-array JSONB, non-object elements, empty/blank types and paths).
 * 4. Document Type Consistency (conflict detection on re-uploaded path with mismatched type).
 * 5. Intra-Payload Idempotency (duplicate identical entries in one application JSONB array).
 */

export {};

declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

type VerificationStatus = "pending" | "approved" | "rejected";

interface PanditDocumentRow {
  id: string;
  pandit_id: string;
  document_type: string;
  storage_path: string;
  verification_status: VerificationStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
}

interface ApplicationDocInput {
  document_type?: any;
  storage_path?: any;
  [key: string]: any;
}

/**
 * UNIT SIMULATION:
 * Simulates the PL/pgSQL document processing loop inside approve_pandit_application()
 */
function simulateProcessApplicationDocuments(
  panditId: string,
  reviewerId: string,
  topLevelDocuments: any,
  existingDb: PanditDocumentRow[]
): { updatedDb: PanditDocumentRow[]; insertedCount: number; updatedCount: number } {
  const db = [...existingDb];
  let insertedCount = 0;
  let updatedCount = 0;

  // Step 1: Top-level documents JSONB validation
  if (topLevelDocuments === null || topLevelDocuments === undefined) {
    return { updatedDb: db, insertedCount: 0, updatedCount: 0 };
  }

  if (typeof topLevelDocuments !== "object" || !Array.isArray(topLevelDocuments)) {
    throw new Error(
      `Cannot approve application: documents field must be a JSON array, got ${typeof topLevelDocuments}`
    );
  }

  if (topLevelDocuments.length === 0) {
    return { updatedDb: db, insertedCount: 0, updatedCount: 0 };
  }

  // Step 2: Iterate and process each document
  for (const rawDoc of topLevelDocuments) {
    // 2.1 Validate element is an object
    if (typeof rawDoc !== "object" || rawDoc === null || Array.isArray(rawDoc)) {
      throw new Error("Cannot approve application: documents array element is not a JSON object");
    }

    const docType = typeof rawDoc.document_type === "string" ? rawDoc.document_type.trim() : "";
    // Note: docPath preserves original string exactly; only checked for blankness
    const rawPath = typeof rawDoc.storage_path === "string" ? rawDoc.storage_path : "";
    const isPathBlank = rawPath.trim() === "";

    if (!docType) {
      throw new Error("Cannot approve application: document entry contains missing or empty document_type");
    }

    if (rawDoc.storage_path === null || rawDoc.storage_path === undefined || isPathBlank) {
      throw new Error(`Cannot approve application: document "${docType}" contains missing or empty storage_path`);
    }

    const docPath = rawPath;

    // 2.2 Exact-path aggregate lookup:
    // SELECT count(*), (array_agg(pd.id))[1], (array_agg(pd.verification_status))[1], (array_agg(pd.document_type))[1]
    // FROM public.pandit_documents pd WHERE pd.pandit_id = v_pandit_id AND pd.storage_path = v_doc.doc_path;
    const matchingDocs = db.filter(
      (pd) => pd.pandit_id === panditId && pd.storage_path === docPath
    );
    const existingDocCount = matchingDocs.length;
    const existingDocId = matchingDocs.length > 0 ? matchingDocs[0].id : null;
    const existingDocStatus = matchingDocs.length > 0 ? matchingDocs[0].verification_status : null;
    const existingDocType = matchingDocs.length > 0 ? matchingDocs[0].document_type : null;

    if (existingDocCount > 1) {
      throw new Error(
        `Data inconsistency: multiple document records (${existingDocCount}) found for pandit ${panditId} with storage path ${docPath}`
      );
    } else if (existingDocCount === 1) {
      // 2.3 Document type consistency check (evaluated BEFORE status transitions)
      if (existingDocType !== docType) {
        throw new Error(
          `Document metadata conflict for storage path "${docPath}": existing record is registered as "${existingDocType}", but application specifies "${docType}"`
        );
      }

      if (existingDocStatus === "rejected") {
        throw new Error(
          `Cannot approve application: document "${docType}" (path: ${docPath}) has previously been rejected. A replacement document must be uploaded with a new storage path.`
        );
      } else if (existingDocStatus === "pending") {
        const docIndex = db.findIndex((pd) => pd.id === existingDocId);
        db[docIndex] = {
          ...db[docIndex],
          verification_status: "approved",
          reviewed_by: reviewerId,
          reviewed_at: "2026-11-10T12:00:00Z",
        };
        updatedCount++;
      }
      // If already 'approved' with matching document_type, leave unchanged (preserves original audit metadata)
    } else {
      // Insert new document as approved
      db.push({
        id: `doc-${db.length + 1}`,
        pandit_id: panditId,
        document_type: docType,
        storage_path: docPath,
        verification_status: "approved",
        reviewed_by: reviewerId,
        reviewed_at: "2026-11-10T12:00:00Z",
      });
      insertedCount++;
    }
  }

  return { updatedDb: db, insertedCount, updatedCount };
}

describe("Migration 063 Document Handling & Verification Invariants", () => {
  const sqlPath = path.resolve(__dirname, "../supabase/migrations/063_improve_pandit_discovery_and_geolocation.sql");
  let sqlContent: string;

  beforeAll(() => {
    sqlContent = fs.readFileSync(sqlPath, "utf-8");
  });

  describe("SQL Static AST & Code Structure Invariants", () => {
    it("declares v_existing_doc_count, v_existing_doc_id, v_existing_doc_status, and v_existing_doc_type in approve_pandit_application", () => {
      expect(sqlContent).toMatch(/v_existing_doc_count\s+INTEGER;/);
      expect(sqlContent).toMatch(/v_existing_doc_id\s+UUID;/);
      expect(sqlContent).toMatch(/v_existing_doc_status\s+public\.document_verification_status;/);
      expect(sqlContent).toMatch(/v_existing_doc_type\s+TEXT;/);
    });

    it("locks pandit_profiles for update to serialize document operations for that pandit", () => {
      expect(sqlContent).toMatch(/PERFORM\s+1\s+FROM\s+public\.pandit_profiles\s+WHERE\s+id\s*=\s*v_pandit_id\s+FOR\s+UPDATE;/);
    });

    it("uses separate IF blocks to explicitly validate that documents is a JSON array before calling jsonb_array_length", () => {
      expect(sqlContent).toMatch(/IF\s+v_app\.documents\s+IS\s+NOT\s+NULL\s+THEN/);
      expect(sqlContent).toMatch(/IF\s+jsonb_typeof\(v_app\.documents\)\s*<>\s*'array'\s+THEN\s+RAISE\s+EXCEPTION/);
      expect(sqlContent).toMatch(/documents field must be a JSON array/);
      expect(sqlContent).toMatch(/IF\s+jsonb_array_length\(v_app\.documents\)\s*>\s*0\s+THEN/);
    });

    it("validates individual document object structure and non-empty metadata without trimming storage_path", () => {
      expect(sqlContent).toMatch(/IF\s+jsonb_typeof\(v_doc\.elem\)\s*<>\s*'object'\s+THEN/);
      expect(sqlContent).toMatch(/v_doc\.doc_type\s+IS\s+NULL\s+OR\s+v_doc\.doc_type\s*=\s*''/);
      expect(sqlContent).toMatch(/btrim\(v_doc\.doc_path\)\s*=\s*''/);
      // Confirms storage_path itself is selected directly as text without trimming
      expect(sqlContent).toMatch(/\(elem->>'storage_path'\)::text\s+AS\s+doc_path/);
    });

    it("matches documents strictly by exact storage_path without matching by document_type", () => {
      expect(sqlContent).not.toMatch(/storage_path\s*=\s*v_doc\.doc_path\s+OR\s+document_type/i);
      expect(sqlContent).not.toMatch(/WHERE\s+pd\.pandit_id\s*=\s*v_pandit_id\s+AND\s+pd\.document_type/i);
      expect(sqlContent).toMatch(/WHERE\s+pd\.pandit_id\s*=\s*v_pandit_id\s+AND\s+pd\.storage_path\s*=\s*v_doc\.doc_path;/);
    });

    it("enforces document type consistency when an existing record is matched before status checks", () => {
      expect(sqlContent).toMatch(/IF\s+v_existing_doc_type\s+IS\s+DISTINCT\s+FROM\s+v_doc\.doc_type\s+THEN/);
      expect(sqlContent).toMatch(/Document metadata conflict for storage path/);
    });

    it("uses canonical enum value 'approved' and never the invalid 'verified' value", () => {
      expect(sqlContent).toMatch(/'approved'::public\.document_verification_status/);
      expect(sqlContent).not.toMatch(/'verified'::public\.document_verification_status/);
      expect(sqlContent).not.toMatch(/'verified'/);
    });

    it("guards against multiple duplicate rows with a data inconsistency exception", () => {
      expect(sqlContent).toMatch(/IF\s+v_existing_doc_count\s*>\s*1\s+THEN\s+RAISE\s+EXCEPTION/);
      expect(sqlContent).toMatch(/Data inconsistency: multiple document records/);
    });

    it("prevents re-approving a previously rejected document path", () => {
      expect(sqlContent).toMatch(/IF\s+v_existing_doc_status\s*=\s*'rejected'::public\.document_verification_status/);
      expect(sqlContent).toMatch(/has previously been rejected\. A replacement document must be uploaded/);
    });

    it("updates pending documents by their specific id", () => {
      expect(sqlContent).toMatch(/ELSIF\s+v_existing_doc_status\s*=\s*'pending'::public\.document_verification_status/);
      expect(sqlContent).toMatch(/WHERE\s+id\s*=\s*v_existing_doc_id;/);
    });

    it("preserves already-approved application idempotency guard", () => {
      expect(sqlContent).toMatch(/IF\s+v_app\.status\s*=\s*'approved'\s+THEN/);
      expect(sqlContent).toMatch(/SELECT\s+id\s+INTO\s+v_pandit_id\s+FROM\s+public\.pandit_profiles\s+WHERE\s+user_id\s*=\s*v_app\.user_id;/);
      expect(sqlContent).toMatch(/IF\s+v_pandit_id\s+IS\s+NULL\s+THEN/);
    });
  });

  describe("8 Behavioral Decision-Tree Unit Simulations", () => {
    const panditId = "pandit-uuid-123";
    const reviewerId = "admin-uuid-999";

    it("Scenario 1: New document insertion records document as approved", () => {
      const appDocs: ApplicationDocInput[] = [
        { document_type: "identity_proof", storage_path: "applications/u1/id_1700000000_aadhaar.pdf" },
      ];
      const initialDb: PanditDocumentRow[] = [];

      const result = simulateProcessApplicationDocuments(panditId, reviewerId, appDocs, initialDb);

      expect(result.insertedCount).toBe(1);
      expect(result.updatedCount).toBe(0);
      expect(result.updatedDb).toHaveLength(1);
      expect(result.updatedDb[0].verification_status).toBe("approved");
      expect(result.updatedDb[0].storage_path).toBe("applications/u1/id_1700000000_aadhaar.pdf");
      expect(result.updatedDb[0].reviewed_by).toBe(reviewerId);
    });

    it("Scenario 2: Two documents with same document_type but different storage_path are both approved", () => {
      const appDocs: ApplicationDocInput[] = [
        { document_type: "vedic_certificate", storage_path: "applications/u1/cert_1_shastri.pdf" },
        { document_type: "vedic_certificate", storage_path: "applications/u1/cert_2_acharya.pdf" },
      ];
      const initialDb: PanditDocumentRow[] = [];

      const result = simulateProcessApplicationDocuments(panditId, reviewerId, appDocs, initialDb);

      expect(result.insertedCount).toBe(2);
      expect(result.updatedCount).toBe(0);
      expect(result.updatedDb).toHaveLength(2);
      expect(result.updatedDb[0].storage_path).toBe("applications/u1/cert_1_shastri.pdf");
      expect(result.updatedDb[1].storage_path).toBe("applications/u1/cert_2_acharya.pdf");
      expect(result.updatedDb[0].verification_status).toBe("approved");
      expect(result.updatedDb[1].verification_status).toBe("approved");
    });

    it("Scenario 3: Existing exact-path pending document is updated to approved", () => {
      const pathStr = "applications/u1/pending_doc.pdf";
      const initialDb: PanditDocumentRow[] = [
        {
          id: "doc-1",
          pandit_id: panditId,
          document_type: "address_proof",
          storage_path: pathStr,
          verification_status: "pending",
          reviewed_by: null,
          reviewed_at: null,
        },
      ];
      const appDocs: ApplicationDocInput[] = [
        { document_type: "address_proof", storage_path: pathStr },
      ];

      const result = simulateProcessApplicationDocuments(panditId, reviewerId, appDocs, initialDb);

      expect(result.insertedCount).toBe(0);
      expect(result.updatedCount).toBe(1);
      expect(result.updatedDb).toHaveLength(1);
      expect(result.updatedDb[0].id).toBe("doc-1");
      expect(result.updatedDb[0].verification_status).toBe("approved");
      expect(result.updatedDb[0].reviewed_by).toBe(reviewerId);
    });

    it("Scenario 4: Existing exact-path approved document is left unchanged", () => {
      const pathStr = "applications/u1/already_approved.pdf";
      const originalReviewer = "earlier-admin-001";
      const originalTime = "2026-01-01T10:00:00Z";
      const initialDb: PanditDocumentRow[] = [
        {
          id: "doc-1",
          pandit_id: panditId,
          document_type: "identity_proof",
          storage_path: pathStr,
          verification_status: "approved",
          reviewed_by: originalReviewer,
          reviewed_at: originalTime,
        },
      ];
      const appDocs: ApplicationDocInput[] = [
        { document_type: "identity_proof", storage_path: pathStr },
      ];

      const result = simulateProcessApplicationDocuments(panditId, reviewerId, appDocs, initialDb);

      expect(result.insertedCount).toBe(0);
      expect(result.updatedCount).toBe(0);
      expect(result.updatedDb).toHaveLength(1);
      expect(result.updatedDb[0].reviewed_by).toBe(originalReviewer);
      expect(result.updatedDb[0].reviewed_at).toBe(originalTime);
      expect(result.updatedDb[0].verification_status).toBe("approved");
    });

    it("Scenario 5: Existing exact-path rejected document raises an exception", () => {
      const rejectedPath = "applications/u1/blurry_aadhaar.pdf";
      const initialDb: PanditDocumentRow[] = [
        {
          id: "doc-1",
          pandit_id: panditId,
          document_type: "identity_proof",
          storage_path: rejectedPath,
          verification_status: "rejected",
          reviewed_by: "prev-admin",
          reviewed_at: "2026-05-01T10:00:00Z",
        },
      ];
      const appDocs: ApplicationDocInput[] = [
        { document_type: "identity_proof", storage_path: rejectedPath },
      ];

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, appDocs, initialDb);
      }).toThrow(/Cannot approve application: document "identity_proof" .* has previously been rejected/);
    });

    it("Scenario 6: Replacement upload with new storage path after an older document was rejected succeeds", () => {
      const oldRejectedPath = "applications/u1/blurry_aadhaar.pdf";
      const newCleanPath = "applications/u1/clean_clear_aadhaar.pdf";
      const initialDb: PanditDocumentRow[] = [
        {
          id: "doc-1",
          pandit_id: panditId,
          document_type: "identity_proof",
          storage_path: oldRejectedPath,
          verification_status: "rejected",
          reviewed_by: "prev-admin",
          reviewed_at: "2026-05-01T10:00:00Z",
        },
      ];
      const appDocs: ApplicationDocInput[] = [
        { document_type: "identity_proof", storage_path: newCleanPath },
      ];

      const result = simulateProcessApplicationDocuments(panditId, reviewerId, appDocs, initialDb);

      expect(result.insertedCount).toBe(1);
      expect(result.updatedCount).toBe(0);
      expect(result.updatedDb).toHaveLength(2);
      expect(result.updatedDb[0].storage_path).toBe(oldRejectedPath);
      expect(result.updatedDb[0].verification_status).toBe("rejected");
      expect(result.updatedDb[1].storage_path).toBe(newCleanPath);
      expect(result.updatedDb[1].verification_status).toBe("approved");
    });

    it("Scenario 7: Multiple existing rows for same storage path raises data inconsistency exception", () => {
      const duplicatePath = "applications/u1/corrupt_duplicate.pdf";
      const initialDb: PanditDocumentRow[] = [
        {
          id: "doc-1",
          pandit_id: panditId,
          document_type: "identity_proof",
          storage_path: duplicatePath,
          verification_status: "pending",
          reviewed_by: null,
          reviewed_at: null,
        },
        {
          id: "doc-2",
          pandit_id: panditId,
          document_type: "identity_proof",
          storage_path: duplicatePath,
          verification_status: "pending",
          reviewed_by: null,
          reviewed_at: null,
        },
      ];
      const appDocs: ApplicationDocInput[] = [
        { document_type: "identity_proof", storage_path: duplicatePath },
      ];

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, appDocs, initialDb);
      }).toThrow(/Data inconsistency: multiple document records \(2\) found/);
    });

    it("Scenario 8: Repeated approval of an already-approved application returns idempotent response", () => {
      function approveApplicationIdempotent(
        app: { id: string; user_id: string; status: string },
        profiles: Array<{ id: string; user_id: string }>
      ) {
        if (app.status === "approved") {
          const profile = profiles.find((p) => p.user_id === app.user_id);
          if (!profile) {
            throw new Error(`Data inconsistency: application is approved but pandit profile not found for user ${app.user_id}`);
          }
          return {
            success: true,
            application_id: app.id,
            pandit_id: profile.id,
            status: "approved",
            message: "Application is already approved",
          };
        }
        throw new Error("Application status not approved in idempotent check");
      }

      const app = { id: "app-1", user_id: "u-1", status: "approved" };
      const profiles = [{ id: "pandit-1", user_id: "u-1" }];

      const res = approveApplicationIdempotent(app, profiles);
      expect(res.success).toBe(true);
      expect(res.pandit_id).toBe("pandit-1");
      expect(res.message).toBe("Application is already approved");

      expect(() => {
        approveApplicationIdempotent(app, []);
      }).toThrow(/Data inconsistency: application is approved but pandit profile not found/);
    });
  });

  describe("Validation Edge Cases & Intra-Payload Idempotency Unit Simulations", () => {
    const panditId = "pandit-uuid-123";
    const reviewerId = "admin-uuid-999";

    it("handles SQL NULL documents payload by skipping cleanly without errors", () => {
      const result = simulateProcessApplicationDocuments(panditId, reviewerId, null, []);
      expect(result.insertedCount).toBe(0);
      expect(result.updatedCount).toBe(0);
      expect(result.updatedDb).toHaveLength(0);
    });

    it("handles empty JSON array [] by returning cleanly without errors", () => {
      const result = simulateProcessApplicationDocuments(panditId, reviewerId, [], []);
      expect(result.insertedCount).toBe(0);
      expect(result.updatedCount).toBe(0);
      expect(result.updatedDb).toHaveLength(0);
    });

    it("rejects non-array top-level documents JSONB (e.g. object, string, number)", () => {
      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, { invalid: "object" }, []);
      }).toThrow(/documents field must be a JSON array/);

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, "string-not-array", []);
      }).toThrow(/documents field must be a JSON array/);

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, 12345, []);
      }).toThrow(/documents field must be a JSON array/);
    });

    it("rejects non-object array elements in documents payload", () => {
      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, ["not-an-object"], []);
      }).toThrow(/documents array element is not a JSON object/);

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, [["nested", "array"]], []);
      }).toThrow(/documents array element is not a JSON object/);

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, [123], []);
      }).toThrow(/documents array element is not a JSON object/);
    });

    it("rejects missing or empty document_type", () => {
      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, [{ storage_path: "applications/u1/doc.pdf" }], []);
      }).toThrow(/missing or empty document_type/);

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, [{ document_type: "", storage_path: "applications/u1/doc.pdf" }], []);
      }).toThrow(/missing or empty document_type/);

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, [{ document_type: "   ", storage_path: "applications/u1/doc.pdf" }], []);
      }).toThrow(/missing or empty document_type/);
    });

    it("rejects missing, null, or blank storage_path while preserving exact path identity", () => {
      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, [{ document_type: "identity_proof" }], []);
      }).toThrow(/missing or empty storage_path/);

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, [{ document_type: "identity_proof", storage_path: null }], []);
      }).toThrow(/missing or empty storage_path/);

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, [{ document_type: "identity_proof", storage_path: "" }], []);
      }).toThrow(/missing or empty storage_path/);

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, [{ document_type: "identity_proof", storage_path: "   " }], []);
      }).toThrow(/missing or empty storage_path/);
    });

    it("detects and rejects document_type inconsistency for an existing storage path", () => {
      const filePath = "applications/u1/identity_aadhaar.pdf";
      const initialDb: PanditDocumentRow[] = [
        {
          id: "doc-1",
          pandit_id: panditId,
          document_type: "identity_proof",
          storage_path: filePath,
          verification_status: "pending",
          reviewed_by: null,
          reviewed_at: null,
        },
      ];
      // Application specifies a conflicting document_type for the exact same file
      const conflictingDocs: ApplicationDocInput[] = [
        { document_type: "vedic_certificate", storage_path: filePath },
      ];

      expect(() => {
        simulateProcessApplicationDocuments(panditId, reviewerId, conflictingDocs, initialDb);
      }).toThrow(/Document metadata conflict for storage path.*existing record is registered as "identity_proof", but application specifies "vedic_certificate"/);
    });

    it("safely handles duplicate identical entries in one application JSONB array idempotently", () => {
      const filePath = "applications/u1/single_upload.pdf";
      // Array contains two identical document entries
      const duplicateEntries: ApplicationDocInput[] = [
        { document_type: "identity_proof", storage_path: filePath },
        { document_type: "identity_proof", storage_path: filePath },
      ];

      const result = simulateProcessApplicationDocuments(panditId, reviewerId, duplicateEntries, []);

      // First entry inserts; second entry detects the newly inserted row in the same transaction and leaves it unchanged
      expect(result.insertedCount).toBe(1);
      expect(result.updatedCount).toBe(0);
      expect(result.updatedDb).toHaveLength(1);
      expect(result.updatedDb[0].storage_path).toBe(filePath);
      expect(result.updatedDb[0].verification_status).toBe("approved");
    });
  });
});
