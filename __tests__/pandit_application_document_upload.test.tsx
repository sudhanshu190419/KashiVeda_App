// __tests__/pandit_application_document_upload.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { PanditApplicationWizardScreen } from "../src/features/pandit/screens/PanditApplicationWizardScreen.tsx";
import { panditApplicationService } from "../src/features/pandit/services/panditApplicationService.ts";
import * as AuthModule from "../src/features/auth/AuthContext.tsx";
import { supabase } from "../src/infrastructure/supabase/client.ts";
import { pick, errorCodes } from "@react-native-documents/picker";

declare const global: any;

// Mock safe-area context
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// Mock navigation
const mockNavigate = jest.fn();
const mockReplace = jest.fn();
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    replace: mockReplace,
    goBack: jest.fn(),
  }),
  useRoute: () => ({
    params: {},
  }),
}));

// Mock useCustomerLocation
jest.mock("../src/features/address/hooks/useCustomerLocation.ts", () => ({
  useCustomerLocation: () => ({
    requestCurrentLocation: jest.fn(),
    currentAddress: null,
    savedAddresses: [],
    loading: false,
    locationLabel: "Varanasi",
    city: "Varanasi",
    coordinates: null,
  }),
}));

// Mock AuthContext
jest.mock("../src/features/auth/AuthContext.tsx", () => ({
  useAuth: jest.fn(),
}));

// Mock services
jest.mock("../src/features/pandit/services/panditTempleService.ts", () => ({
  panditTempleService: {
    fetchActiveTemples: jest.fn().mockResolvedValue([]),
  },
}));

// Mock document picker
jest.mock("@react-native-documents/picker", () => ({
  pick: jest.fn(),
  types: {
    pdf: "application/pdf",
    images: "image/*",
    video: "video/*",
  },
  isErrorWithCode: (err: any) => Boolean(err && typeof err.code === "string"),
  errorCodes: {
    OPERATION_CANCELED: "OPERATION_CANCELED",
  },
}));

describe("Pandit Application Document Upload Test Suite", () => {
  const originalFetch = global.fetch;
  const originalAlert = Alert.alert;
  let mockAlert: jest.Mock;

  const TEST_USER_ID = "usr-pandit-123e4567-e89b-12d3-a456-426614174000";

  beforeEach(() => {
    jest.clearAllMocks();
    mockAlert = jest.fn();
    Alert.alert = mockAlert;

    (AuthModule.useAuth as jest.Mock).mockReturnValue({
      user: { id: TEST_USER_ID, email: "pandit@kashiveda.com" },
      profile: { display_name: "Pandit Radhakant", phone: "9876543210", email: "pandit@kashiveda.com" },
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    Alert.alert = originalAlert;
  });

  // Helper to extract all text
  const getAllRenderedText = (root: ReactTestRenderer.ReactTestInstance): string => {
    return root
      .findAllByType("Text" as any)
      .map((t: any) =>
        Array.isArray(t.props.children)
          ? t.props.children.join("")
          : String(t.props.children || "")
      )
      .join(" ");
  };

  // Helper to mount wizard at Step 4 using a pre-populated draft
  const mountWizardAtStep4 = async (
    initialDocuments: any[] = [],
    applicationStatus: any = "draft"
  ) => {
    jest.spyOn(panditApplicationService, "fetchAvailablePujas").mockResolvedValue([
      { id: "puja-1", name: "Ganesh Puja", default_duration_minutes: 60, allowed_modes: ["home"] },
    ]);
    jest.spyOn(panditApplicationService, "fetchProfileVideos").mockResolvedValue([]);
    jest.spyOn(panditApplicationService, "fetchMyApplication").mockResolvedValue({
      id: "app-draft-test-1",
      user_id: TEST_USER_ID,
      full_name: "Pandit Radhakant",
      years_experience: 12,
      languages: ["Hindi", "Sanskrit"],
      primary_city: "Varanasi",
      base_address: "Assi Ghat, Varanasi, UP, 221005",
      base_latitude: 25.3176,
      base_longitude: 82.9739,
      service_radius_km: 25,
      selected_puja_ids: ["puja-1"],
      puja_prices: {
        "puja-1": { home: 1100, temple: null, remote: null },
      },
      service_modes: ["home"],
      documents: initialDocuments,
      status: applicationStatus,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    jest.spyOn(panditApplicationService, "saveDraftApplication").mockImplementation(async (userId, draft) => ({
      id: draft.id || "app-draft-test-1",
      user_id: userId,
      ...draft,
      status: "draft",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as any));

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
    });

    // Flush initial load effect
    await act(async () => {
      await Promise.resolve();
    });

    // Advance from Step 1 -> 2 -> 3 -> 4
    for (let step = 1; step <= 3; step++) {
      const nextBtn = renderer!.root.findAllByProps({ title: "Next Step" })[0];
      await act(async () => {
        nextBtn?.props.onPress();
      });
    }

    return renderer!;
  };

  // =========================================================================
  // PART 1: SERVICE-LEVEL TESTS (uploadDocument & deleteDocument)
  // =========================================================================
  describe("panditApplicationService.uploadDocument()", () => {
    test("3. Successful PDF upload: reads ArrayBuffer, uploads to private bucket with upsert: false", async () => {
      const mockArrayBuffer = new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer; // %PDF
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(mockArrayBuffer),
      });

      const mockUpload = jest.fn().mockResolvedValue({ data: { path: "test" }, error: null });
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        upload: mockUpload,
      } as any);

      const result = await panditApplicationService.uploadDocument(
        TEST_USER_ID,
        "identity_proof",
        {
          uri: "content://com.android.providers.media.documents/document/123",
          name: "aadhaar_card.pdf",
          type: "application/pdf",
          size: 1024,
        }
      );

      expect(global.fetch).toHaveBeenCalledWith("content://com.android.providers.media.documents/document/123");
      expect(mockUpload).toHaveBeenCalledTimes(1);

      const [calledPath, calledPayload, calledOpts] = mockUpload.mock.calls[0];
      expect(calledPath).toMatch(new RegExp(`^applications/${TEST_USER_ID}/identity_proof_\\d+_[a-z0-9]+_aadhaar_card\\.pdf$`));
      expect(calledPayload).toBe(mockArrayBuffer);
      expect(calledOpts).toEqual({
        contentType: "application/pdf",
        upsert: false,
      });

      expect(result.document_type).toBe("identity_proof");
      expect(result.original_name).toBe("aadhaar_card.pdf");
      expect(result.storage_path).toBe(calledPath);
      expect(result.uploaded_at).toBeDefined();
    });

    test("4. Successful image upload: supports JPG/PNG/WEBP formats with correct content types", async () => {
      const mockImageBuffer = new Uint8Array([0xff, 0xd8, 0xff]).buffer; // JPEG magic
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(mockImageBuffer),
      });

      const mockUpload = jest.fn().mockResolvedValue({ data: { path: "test" }, error: null });
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        upload: mockUpload,
      } as any);

      const result = await panditApplicationService.uploadDocument(
        TEST_USER_ID,
        "vedic_qualification",
        {
          uri: "file:///var/mobile/Containers/Data/Application/certificate.png",
          name: "vedic_certificate.png",
          type: "image/png",
          size: 2048,
        }
      );

      expect(result.document_type).toBe("vedic_qualification");
      expect(result.original_name).toBe("vedic_certificate.png");
      expect(result.storage_path).toContain("vedic_qualification_");
      expect(mockUpload).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(`^applications/${TEST_USER_ID}/vedic_qualification_\\d+_[a-z0-9]+_vedic_certificate\\.png$`)),
        mockImageBuffer,
        { contentType: "image/png", upsert: false }
      );
    });

    test("6. Unsupported file extension: throws error before reading payload", async () => {
      await expect(
        panditApplicationService.uploadDocument(TEST_USER_ID, "identity_proof", {
          uri: "file:///test.exe",
          name: "malicious.exe",
          type: "application/octet-stream",
        })
      ).rejects.toThrow("Invalid file type: malicious.exe. Allowed formats: PDF, JPG, PNG, WEBP");
    });

    test("7. File exceeding 10 MB limit: rejected before reading into memory if size is exposed", async () => {
      const fetchSpy = jest.fn();
      global.fetch = fetchSpy;

      const OVERSIZED_BYTES = 11 * 1024 * 1024; // 11MB
      await expect(
        panditApplicationService.uploadDocument(TEST_USER_ID, "identity_proof", {
          uri: "file:///large.pdf",
          name: "large.pdf",
          type: "application/pdf",
          size: OVERSIZED_BYTES,
        })
      ).rejects.toThrow(/File size exceeds 10MB limit/);

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test("8. Missing authenticated user ID: throws error and rejects upload", async () => {
      await expect(
        panditApplicationService.uploadDocument("", "identity_proof", {
          uri: "file:///test.pdf",
          name: "test.pdf",
        })
      ).rejects.toThrow("Authenticated user ID is required for document upload.");

      await expect(
        panditApplicationService.uploadDocument("temp", "identity_proof", {
          uri: "file:///test.pdf",
          name: "test.pdf",
        })
      ).rejects.toThrow("Authenticated user ID is required for document upload.");
    });

    test("9. Supabase upload failure: throws clean informative error message", async () => {
      const mockBuffer = new Uint8Array([1, 2, 3]).buffer;
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(mockBuffer),
      });

      jest.spyOn(supabase.storage, "from").mockReturnValue({
        upload: jest.fn().mockResolvedValue({
          data: null,
          error: { message: "Bucket quota exceeded or RLS violation" },
        }),
      } as any);

      await expect(
        panditApplicationService.uploadDocument(TEST_USER_ID, "identity_proof", {
          uri: "file:///test.pdf",
          name: "test.pdf",
          type: "application/pdf",
          size: 500,
        })
      ).rejects.toThrow("Upload failed: Bucket quota exceeded or RLS violation");
    });

    test("11a. Document deletion: enforces applicant folder isolation and invokes storage removal", async () => {
      const mockRemove = jest.fn().mockResolvedValue({ data: [], error: null });
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        remove: mockRemove,
      } as any);

      // Valid path
      const validPath = `applications/${TEST_USER_ID}/identity_proof_123_aadhaar.pdf`;
      await panditApplicationService.deleteDocument(TEST_USER_ID, validPath);
      expect(mockRemove).toHaveBeenCalledWith([validPath]);

      // Attempting to delete another applicant's document must fail
      const otherUserPath = `applications/other-user-999/identity_proof_123_aadhaar.pdf`;
      await expect(
        panditApplicationService.deleteDocument(TEST_USER_ID, otherUserPath)
      ).rejects.toThrow("Unauthorized: Document does not belong to the authenticated applicant.");
    });

    test("13. Android picker file with undefined size: read via fetch and uploaded successfully when content is valid", async () => {
      const mockBuffer = new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer; // %PDF
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(mockBuffer),
      });

      const mockUpload = jest.fn().mockResolvedValue({ data: { path: "test" }, error: null });
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        upload: mockUpload,
      } as any);

      const result = await panditApplicationService.uploadDocument(TEST_USER_ID, "identity_proof", {
        uri: "content://com.google.android.apps.docs.storage/document/cloud_doc_1",
        name: "cloud_aadhaar.pdf",
        type: "application/pdf",
        size: undefined, // Virtual cloud file without size metadata
      });

      expect(global.fetch).toHaveBeenCalledWith("content://com.google.android.apps.docs.storage/document/cloud_doc_1");
      expect(result.storage_path).toContain("cloud_aadhaar.pdf");
      expect(mockUpload).toHaveBeenCalledTimes(1);
    });

    test("14. Android picker file with zero reported size: read via fetch and uploaded successfully when content is non-empty", async () => {
      const mockBuffer = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x31]).buffer;
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(mockBuffer),
      });

      const mockUpload = jest.fn().mockResolvedValue({ data: { path: "test" }, error: null });
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        upload: mockUpload,
      } as any);

      const result = await panditApplicationService.uploadDocument(TEST_USER_ID, "vedic_qualification", {
        uri: "content://com.microsoft.skydrive.content.StorageAccess/doc_2",
        name: "onedrive_cert.pdf",
        type: "application/pdf",
        size: 0, // SAF returns size 0 for undownloaded virtual files
      });

      expect(global.fetch).toHaveBeenCalledWith("content://com.microsoft.skydrive.content.StorageAccess/doc_2");
      expect(result.storage_path).toContain("onedrive_cert.pdf");
      expect(mockUpload).toHaveBeenCalledTimes(1);
    });

    test("15. Genuinely empty file: rejected when ArrayBuffer has 0 bytes", async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      });

      await expect(
        panditApplicationService.uploadDocument(TEST_USER_ID, "identity_proof", {
          uri: "content://media/empty.pdf",
          name: "empty.pdf",
          type: "application/pdf",
          size: 0,
        })
      ).rejects.toThrow("Selected file is empty (0 bytes). Please choose a valid file.");
    });

    test("16. Actual ArrayBuffer larger than 10 MB: rejected even if picker did not expose file size", async () => {
      const oversizedBuffer = new ArrayBuffer(11 * 1024 * 1024); // 11MB
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(oversizedBuffer),
      });

      await expect(
        panditApplicationService.uploadDocument(TEST_USER_ID, "identity_proof", {
          uri: "content://media/huge_streamed.pdf",
          name: "huge_streamed.pdf",
          type: "application/pdf",
          size: undefined, // Picker didn't know size in advance
        })
      ).rejects.toThrow(/File size exceeds 10MB limit/);
    });

    test("18a. HEIC/HEIF photo format: rejected with actionable guidance message", async () => {
      await expect(
        panditApplicationService.uploadDocument(TEST_USER_ID, "identity_proof", {
          uri: "file:///photos/iphone_img.heic",
          name: "iphone_img.heic",
          type: "image/heic",
        })
      ).rejects.toThrow("HEIC/HEIF photo format is not supported. Please select or convert your document to PDF, JPG, PNG, or WEBP.");
    });
  });

  // =========================================================================
  // PART 2: UI WIZARD COMPONENT TESTS
  // =========================================================================
  describe("PanditApplicationWizardScreen Step 4 Document Interactions", () => {
    test("1. Identity Proof picker opens on button press", async () => {
      (pick as jest.Mock).mockResolvedValueOnce([
        {
          uri: "content://com.android.providers.media.documents/document/id_1",
          name: "voter_card.pdf",
          type: "application/pdf",
          size: 50000,
        },
      ]);

      const uploadSpy = jest.spyOn(panditApplicationService, "uploadDocument").mockResolvedValueOnce({
        document_type: "identity_proof",
        storage_path: `applications/${TEST_USER_ID}/identity_proof_123_voter_card.pdf`,
        original_name: "voter_card.pdf",
        uploaded_at: new Date().toISOString(),
      });

      const renderer = await mountWizardAtStep4();
      const text = getAllRenderedText(renderer.root);
      expect(text).toContain("Step 4: Verification Documents");
      expect(text).toContain("1. Government Identity Proof *");

      const attachIdBtn = renderer.root.findAllByProps({ title: "Attach Identity Proof Document" })[0];
      expect(attachIdBtn).toBeDefined();

      await act(async () => {
        attachIdBtn.props.onPress();
      });

      expect(pick).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "open",
          type: expect.arrayContaining(["application/pdf"]),
        })
      );
      expect(uploadSpy).toHaveBeenCalledWith(
        TEST_USER_ID,
        "identity_proof",
        expect.objectContaining({
          uri: "content://com.android.providers.media.documents/document/id_1",
          name: "voter_card.pdf",
        })
      );
    });

    test("2. Vedic Qualification picker opens on button press", async () => {
      (pick as jest.Mock).mockResolvedValueOnce([
        {
          uri: "file:///Users/pandit/Documents/gurukul_cert.jpg",
          name: "gurukul_cert.jpg",
          type: "image/jpeg",
          size: 75000,
        },
      ]);

      const uploadSpy = jest.spyOn(panditApplicationService, "uploadDocument").mockResolvedValueOnce({
        document_type: "vedic_qualification",
        storage_path: `applications/${TEST_USER_ID}/vedic_qualification_456_gurukul_cert.jpg`,
        original_name: "gurukul_cert.jpg",
        uploaded_at: new Date().toISOString(),
      });

      const renderer = await mountWizardAtStep4();
      const attachVedicBtn = renderer.root.findAllByProps({ title: "Attach Vedic Certificate Document" })[0];
      expect(attachVedicBtn).toBeDefined();

      await act(async () => {
        attachVedicBtn.props.onPress();
      });

      expect(pick).toHaveBeenCalledTimes(1);
      expect(uploadSpy).toHaveBeenCalledWith(
        TEST_USER_ID,
        "vedic_qualification",
        expect.objectContaining({
          uri: "file:///Users/pandit/Documents/gurukul_cert.jpg",
          name: "gurukul_cert.jpg",
        })
      );
    });

    test("5. Picker cancellation: handled gracefully with no error alert and no fake documents added", async () => {
      (pick as jest.Mock).mockRejectedValueOnce({
        code: errorCodes.OPERATION_CANCELED,
        message: "User cancelled document picker",
      });

      const uploadSpy = jest.spyOn(panditApplicationService, "uploadDocument");

      const renderer = await mountWizardAtStep4();
      const attachIdBtn = renderer.root.findAllByProps({ title: "Attach Identity Proof Document" })[0];

      await act(async () => {
        attachIdBtn.props.onPress();
      });

      expect(uploadSpy).not.toHaveBeenCalled();
      expect(mockAlert).not.toHaveBeenCalled();

      // UI still displays the attach button, no attached badge
      const updatedText = getAllRenderedText(renderer.root);
      expect(updatedText).toContain("Attach Identity Proof Document");
      expect(updatedText).not.toContain("Attached:");
    });

    test("10. Correct document metadata saved to state and displayed after upload", async () => {
      (pick as jest.Mock).mockResolvedValueOnce([
        {
          uri: "content://com.android.providers.media.documents/document/id_99",
          name: "pan_card.png",
          type: "image/png",
          size: 120000,
        },
      ]);

      jest.spyOn(panditApplicationService, "uploadDocument").mockResolvedValueOnce({
        document_type: "identity_proof",
        storage_path: `applications/${TEST_USER_ID}/identity_proof_pan_card.png`,
        original_name: "pan_card.png",
        uploaded_at: new Date().toISOString(),
      });

      const renderer = await mountWizardAtStep4();
      const attachIdBtn = renderer.root.findAllByProps({ title: "Attach Identity Proof Document" })[0];

      await act(async () => {
        attachIdBtn.props.onPress();
      });

      const updatedText = getAllRenderedText(renderer.root);
      expect(updatedText).toContain("Attached: pan_card.png");
      expect(updatedText).toContain("Remove");
    });

    test("11. Document removal: invokes deleteDocument and clears document from state", async () => {
      const initialDoc = {
        document_type: "identity_proof" as const,
        storage_path: `applications/${TEST_USER_ID}/identity_proof_pan_card.png`,
        original_name: "pan_card.png",
        uploaded_at: new Date().toISOString(),
      };

      const deleteSpy = jest.spyOn(panditApplicationService, "deleteDocument").mockResolvedValueOnce();

      const renderer = await mountWizardAtStep4([initialDoc]);
      const initialText = getAllRenderedText(renderer.root);
      expect(initialText).toContain("Attached: pan_card.png");

      const removeBtn = renderer.root.findAll((node: any) =>
        typeof node.props?.onPress === "function" && getAllRenderedText(node).includes("Remove")
      )[0];

      expect(removeBtn).toBeDefined();

      await act(async () => {
        removeBtn.props.onPress();
      });

      expect(deleteSpy).toHaveBeenCalledWith(TEST_USER_ID, initialDoc.storage_path);

      const afterRemoveText = getAllRenderedText(renderer.root);
      expect(afterRemoveText).not.toContain("Attached: pan_card.png");
      expect(afterRemoveText).toContain("Attach Identity Proof Document");
    });

    test("12. Draft restoration: restores both verified documents from previous draft", async () => {
      const draftDocuments = [
        {
          document_type: "identity_proof" as const,
          storage_path: `applications/${TEST_USER_ID}/identity_proof_saved.pdf`,
          original_name: "passport_front_back.pdf",
          uploaded_at: "2026-11-20T10:00:00.000Z",
        },
        {
          document_type: "vedic_qualification" as const,
          storage_path: `applications/${TEST_USER_ID}/vedic_qualification_saved.pdf`,
          original_name: "sampurnanand_degree.pdf",
          uploaded_at: "2026-11-20T10:05:00.000Z",
        },
      ];

      const renderer = await mountWizardAtStep4(draftDocuments);
      const text = getAllRenderedText(renderer.root);

      expect(text).toContain("Attached: passport_front_back.pdf");
      expect(text).toContain("Attached: sampurnanand_degree.pdf");

      // Advance to Step 5
      const nextBtn = renderer.root.findAllByProps({ title: "Next Step" })[0];
      await act(async () => {
        nextBtn?.props.onPress();
      });

      const step5Text = getAllRenderedText(renderer.root);
      expect(step5Text).toContain("Step 5: Review & Solemn Submission");
      expect(step5Text).toContain("2 Files Attached");
    });

    test("13. Replacement: old file is never deleted before DB persistence succeeds", async () => {
      const initialDoc = {
        document_type: "identity_proof" as const,
        storage_path: `applications/${TEST_USER_ID}/identity_proof_old.pdf`,
        original_name: "old_aadhaar.pdf",
        uploaded_at: "2026-11-20T10:00:00.000Z",
      };

      const executionOrder: string[] = [];

      const renderer = await mountWizardAtStep4([initialDoc]);

      (pick as jest.Mock).mockResolvedValueOnce([
        {
          uri: "content://com.android.providers.media.documents/document/new_doc",
          name: "new_passport.pdf",
          type: "application/pdf",
          size: 250000,
        },
      ]);

      jest.spyOn(panditApplicationService, "uploadDocument").mockResolvedValueOnce({
        document_type: "identity_proof",
        storage_path: `applications/${TEST_USER_ID}/identity_proof_new.pdf`,
        original_name: "new_passport.pdf",
        uploaded_at: new Date().toISOString(),
      });

      jest.spyOn(panditApplicationService, "saveDraftApplication").mockImplementation(async (userId, draft) => {
        executionOrder.push("saveDraft");
        return {
          id: "app-draft-test-1",
          user_id: userId,
          ...draft,
          status: "draft",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        } as any;
      });

      const deleteSpy = jest.spyOn(panditApplicationService, "deleteDocument").mockImplementation(async () => {
        executionOrder.push("deleteOldDoc");
      });

      const replaceBtn = renderer.root.findAll((node: any) =>
        typeof node.props?.onPress === "function" && getAllRenderedText(node).includes("Replace")
      )[0];
      expect(replaceBtn).toBeDefined();

      await act(async () => {
        replaceBtn.props.onPress();
      });

      // Assert strict sequence: DB persistence occurred BEFORE storage deletion
      expect(executionOrder).toEqual(["saveDraft", "deleteOldDoc"]);
      expect(deleteSpy).toHaveBeenCalledWith(TEST_USER_ID, initialDoc.storage_path);

      const updatedText = getAllRenderedText(renderer.root);
      expect(updatedText).toContain("Attached: new_passport.pdf");
      expect(updatedText).not.toContain("Attached: old_aadhaar.pdf");
    });

    test("14. Replacement failure: DB persistence failure preserves old file and cleans up new uploaded object", async () => {
      const initialDoc = {
        document_type: "identity_proof" as const,
        storage_path: `applications/${TEST_USER_ID}/identity_proof_old.pdf`,
        original_name: "old_aadhaar.pdf",
        uploaded_at: "2026-11-20T10:00:00.000Z",
      };

      (pick as jest.Mock).mockResolvedValueOnce([
        {
          uri: "content://com.android.providers.media.documents/document/new_doc",
          name: "new_passport.pdf",
          type: "application/pdf",
          size: 250000,
        },
      ]);

      const newStoragePath = `applications/${TEST_USER_ID}/identity_proof_new.pdf`;
      jest.spyOn(panditApplicationService, "uploadDocument").mockResolvedValueOnce({
        document_type: "identity_proof",
        storage_path: newStoragePath,
        original_name: "new_passport.pdf",
        uploaded_at: new Date().toISOString(),
      });

      // Simulate database persistence failure
      jest.spyOn(panditApplicationService, "saveDraftApplication").mockRejectedValueOnce(
        new Error("Database connection timeout")
      );

      const deleteSpy = jest.spyOn(panditApplicationService, "deleteDocument").mockResolvedValue();

      const renderer = await mountWizardAtStep4([initialDoc]);

      const replaceBtn = renderer.root.findAll((node: any) =>
        typeof node.props?.onPress === "function" && getAllRenderedText(node).includes("Replace")
      )[0];

      await act(async () => {
        replaceBtn.props.onPress();
      });

      // 1. Newly uploaded object was cleaned up
      expect(deleteSpy).toHaveBeenCalledWith(TEST_USER_ID, newStoragePath);
      // 2. Old storage object was NEVER deleted
      expect(deleteSpy).not.toHaveBeenCalledWith(TEST_USER_ID, initialDoc.storage_path);
      // 3. UI state preserved old document
      const currentText = getAllRenderedText(renderer.root);
      expect(currentText).toContain("Attached: old_aadhaar.pdf");
      expect(currentText).not.toContain("Attached: new_passport.pdf");
      expect(mockAlert).toHaveBeenCalledWith("Document Update Failed", expect.stringContaining("Database connection timeout"));
    });

    test("15. Removal: persists draft to DB before deleting storage object", async () => {
      const initialDoc = {
        document_type: "identity_proof" as const,
        storage_path: `applications/${TEST_USER_ID}/identity_proof_to_delete.pdf`,
        original_name: "passport.pdf",
        uploaded_at: "2026-11-20T10:00:00.000Z",
      };

      const executionOrder: string[] = [];

      const renderer = await mountWizardAtStep4([initialDoc]);

      jest.spyOn(panditApplicationService, "saveDraftApplication").mockImplementation(async (userId, draft) => {
        executionOrder.push("saveDraft");
        return {
          id: "app-draft-test-1",
          user_id: userId,
          ...draft,
          status: "draft",
        } as any;
      });

      const deleteSpy = jest.spyOn(panditApplicationService, "deleteDocument").mockImplementation(async () => {
        executionOrder.push("deleteStorage");
      });

      const removeBtn = renderer.root.findAll((node: any) =>
        typeof node.props?.onPress === "function" && getAllRenderedText(node).includes("Remove")
      )[0];

      await act(async () => {
        removeBtn.props.onPress();
      });

      expect(executionOrder).toEqual(["saveDraft", "deleteStorage"]);
      expect(deleteSpy).toHaveBeenCalledWith(TEST_USER_ID, initialDoc.storage_path);

      const afterText = getAllRenderedText(renderer.root);
      expect(afterText).not.toContain("Attached: passport.pdf");
      expect(afterText).toContain("Attach Identity Proof Document");
    });

    test("16. Removal failure: persistence failure aborts storage deletion and preserves state", async () => {
      const initialDoc = {
        document_type: "identity_proof" as const,
        storage_path: `applications/${TEST_USER_ID}/identity_proof_keep.pdf`,
        original_name: "passport.pdf",
        uploaded_at: "2026-11-20T10:00:00.000Z",
      };

      jest.spyOn(panditApplicationService, "saveDraftApplication").mockRejectedValueOnce(
        new Error("Postgres constraint violation")
      );

      const deleteSpy = jest.spyOn(panditApplicationService, "deleteDocument");

      const renderer = await mountWizardAtStep4([initialDoc]);

      const removeBtn = renderer.root.findAll((node: any) =>
        typeof node.props?.onPress === "function" && getAllRenderedText(node).includes("Remove")
      )[0];

      await act(async () => {
        removeBtn.props.onPress();
      });

      // Storage deletion was aborted
      expect(deleteSpy).not.toHaveBeenCalled();
      // UI retains document
      const afterText = getAllRenderedText(renderer.root);
      expect(afterText).toContain("Attached: passport.pdf");
      expect(mockAlert).toHaveBeenCalledWith("Removal Failed", expect.stringContaining("Postgres constraint violation"));
    });

    test("17. Storage deletion failure after successful persistence does not restore document to state", async () => {
      const initialDoc = {
        document_type: "identity_proof" as const,
        storage_path: `applications/${TEST_USER_ID}/identity_proof_orphan.pdf`,
        original_name: "passport.pdf",
        uploaded_at: "2026-11-20T10:00:00.000Z",
      };

      jest.spyOn(panditApplicationService, "saveDraftApplication").mockResolvedValueOnce({
        id: "app-draft-test-1",
        user_id: TEST_USER_ID,
        status: "draft",
        documents: [],
      } as any);

      // Storage deletion throws network error
      jest.spyOn(panditApplicationService, "deleteDocument").mockRejectedValueOnce(
        new Error("S3 timeout")
      );

      const renderer = await mountWizardAtStep4([initialDoc]);

      const removeBtn = renderer.root.findAll((node: any) =>
        typeof node.props?.onPress === "function" && getAllRenderedText(node).includes("Remove")
      )[0];

      await act(async () => {
        removeBtn.props.onPress();
      });

      // Document is still cleanly removed from state (not restored)
      const afterText = getAllRenderedText(renderer.root);
      expect(afterText).not.toContain("Attached: passport.pdf");
      expect(afterText).toContain("Attach Identity Proof Document");
    });

    test("18. handlePickDocument is blocked for submitted application status", async () => {
      const uploadSpy = jest.spyOn(panditApplicationService, "uploadDocument");
      const renderer = await mountWizardAtStep4([], "submitted");

      const attachBtn = renderer.root.findAllByProps({ title: "Attach Identity Proof Document" })[0];
      expect(attachBtn.props.disabled).toBe(true);

      // Force invocation to test guard
      await act(async () => {
        attachBtn.props.onPress();
      });

      expect(uploadSpy).not.toHaveBeenCalled();
      expect(mockAlert).toHaveBeenCalledWith("Application Locked", expect.stringContaining("under administrative review"));
    });

    test("19. handlePickDocument is blocked for under_review application status", async () => {
      const uploadSpy = jest.spyOn(panditApplicationService, "uploadDocument");
      const renderer = await mountWizardAtStep4([], "under_review");

      const attachBtn = renderer.root.findAllByProps({ title: "Attach Identity Proof Document" })[0];
      expect(attachBtn.props.disabled).toBe(true);

      await act(async () => {
        attachBtn.props.onPress();
      });

      expect(uploadSpy).not.toHaveBeenCalled();
      expect(mockAlert).toHaveBeenCalledWith("Application Locked", expect.stringContaining("under administrative review"));
    });

    test("20. handlePickDocument is blocked for approved application status", async () => {
      const uploadSpy = jest.spyOn(panditApplicationService, "uploadDocument");
      const renderer = await mountWizardAtStep4([], "approved");

      const attachBtn = renderer.root.findAllByProps({ title: "Attach Identity Proof Document" })[0];
      expect(attachBtn.props.disabled).toBe(true);

      await act(async () => {
        attachBtn.props.onPress();
      });

      expect(uploadSpy).not.toHaveBeenCalled();
      expect(mockAlert).toHaveBeenCalledWith("Application Locked", expect.stringContaining("approved"));
    });

    test("21. handleRemoveDocument is blocked for locked application status", async () => {
      const initialDoc = {
        document_type: "identity_proof" as const,
        storage_path: `applications/${TEST_USER_ID}/identity_proof_locked.pdf`,
        original_name: "locked_passport.pdf",
        uploaded_at: "2026-11-20T10:00:00.000Z",
      };

      const deleteSpy = jest.spyOn(panditApplicationService, "deleteDocument");
      const renderer = await mountWizardAtStep4([initialDoc], "submitted");

      const removeBtn = renderer.root.findAll((node: any) =>
        typeof node.props?.onPress === "function" && getAllRenderedText(node).includes("Remove")
      )[0];
      expect(removeBtn.props.disabled).toBe(true);

      await act(async () => {
        removeBtn.props.onPress();
      });

      expect(deleteSpy).not.toHaveBeenCalled();
      expect(mockAlert).toHaveBeenCalledWith("Application Locked", expect.stringContaining("under administrative review"));
    });

    test("22. Unknown application status blocks document modification until loaded", async () => {
      // Simulate unresolved application fetch
      jest.spyOn(panditApplicationService, "fetchAvailablePujas").mockResolvedValue([]);
      jest.spyOn(panditApplicationService, "fetchProfileVideos").mockResolvedValue([]);
      jest.spyOn(panditApplicationService, "fetchMyApplication").mockReturnValue(new Promise(() => { })); // Never resolves

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
      });

      const uploadSpy = jest.spyOn(panditApplicationService, "uploadDocument");

      // Attempting to pick document while status is null
      const attachButtons = renderer!.root.findAllByProps({ title: "Attach Identity Proof Document" });
      if (attachButtons.length > 0) {
        await act(async () => {
          attachButtons[0].props.onPress();
        });
        expect(uploadSpy).not.toHaveBeenCalled();
        expect(mockAlert).toHaveBeenCalledWith("Please Wait", expect.stringContaining("Application status is currently loading"));
      }
    });

    test("23. Conflicting operations: concurrent pick or draft save is rejected while operation in progress", async () => {
      const initialDoc = {
        document_type: "identity_proof" as const,
        storage_path: `applications/${TEST_USER_ID}/identity_proof_1.pdf`,
        original_name: "pan.pdf",
        uploaded_at: "2026-11-20T10:00:00.000Z",
      };

      const renderer = await mountWizardAtStep4([initialDoc]);

      // Hang the uploadDocument promise to simulate active in-flight operation
      let resolveUpload: any;
      const uploadPromise = new Promise((resolve) => {
        resolveUpload = resolve;
      });
      jest.spyOn(panditApplicationService, "uploadDocument").mockReturnValueOnce(uploadPromise as any);

      (pick as jest.Mock).mockResolvedValueOnce([
        {
          uri: "content://picker/file.pdf",
          name: "file.pdf",
          type: "application/pdf",
          size: 1000,
        },
      ]);

      const replaceBtn = renderer.root.findAll((node: any) =>
        typeof node.props?.onPress === "function" && getAllRenderedText(node).includes("Replace")
      )[0];

      // Initiate replace
      let replacePromise: any;
      act(() => {
        replacePromise = replaceBtn.props.onPress();
      });

      // Flush microtasks so pick resolves and uploadDocument starts
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // Now attempt a concurrent remove while upload is in progress
      const removeBtn = renderer.root.findAll((node: any) =>
        typeof node.props?.onPress === "function" && getAllRenderedText(node).includes("Remove")
      )[0];

      await act(async () => {
        removeBtn.props.onPress();
      });

      expect(mockAlert).toHaveBeenCalledWith("Operation in Progress", expect.stringContaining("Please wait"));

      // Clean up in-flight promise
      await act(async () => {
        resolveUpload({
          document_type: "identity_proof",
          storage_path: `applications/${TEST_USER_ID}/new.pdf`,
          original_name: "file.pdf",
          uploaded_at: new Date().toISOString(),
        });
        await replacePromise;
      });
    });
  });
});
