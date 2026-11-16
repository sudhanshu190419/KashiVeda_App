// __tests__/pandit_video_backfill.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { ThemeProvider } from "../src/shared/theme";
import { LanguageProvider } from "../src/shared/i18n";
import { PanditDetailScreen } from "../src/features/discovery/screens/PanditDetailScreen";
import { panditApplicationService } from "../src/features/pandit/services/panditApplicationService";
import { discoveryService } from "../src/features/discovery/services/discoveryService";
import { extractVideoThumbnail } from "../src/shared/utils/videoThumbnail";
import { supabase } from "../src/infrastructure/supabase/client";

// Navigation Mocks
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: mockGoBack,
  }),
  useRoute: () => ({
    params: { panditId: "pandit-test-1", panditName: "Acharya Shastri" },
  }),
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// Mock Pandit Detail hook
let mockPanditData: any = null;
jest.mock("../src/features/discovery/hooks/usePanditDetail", () => ({
  usePanditDetail: () => ({
    pandit: mockPanditData,
    offerings: [],
    reviews: [],
    loading: false,
    error: null,
    refresh: jest.fn(),
  }),
}));

import { NativeModules } from "react-native";

// Mock NativeModules
const mockGetThumbnail = jest.fn();
NativeModules.VideoThumbnailModule = {
  getThumbnail: mockGetThumbnail,
};

// Mock Global Fetch
const originalFetch = global.fetch;

describe("Pandit Video Thumbnail Backfill & Diagnostic Pipeline", () => {
  const userId = "cffdad3b-4f4c-4a98-826b-b8ab2f1cfbb6";

  beforeEach(() => {
    jest.clearAllMocks();

    // Default fetch mock returning simulated JPEG array buffer
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (url.includes(".jpg") || url.includes("thumb")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).buffer,
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(1024),
      });
    });

    mockGetThumbnail.mockResolvedValue({
      path: "file:///mock/cache/thumb_abc123.jpg",
      width: 640,
      height: 360,
      size: 45000,
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  describe("1. Backfill for existing videos with NULL poster_path", () => {
    it("successfully backfills thumbnails for all 3 existing videos", async () => {
      const existingVideos = [
        {
          id: "vid-1-gayatri",
          user_id: userId,
          storage_path: `${userId}/gayatri.mp4`,
          poster_path: null,
          title: "Gayatri",
          duration_seconds: 18.0,
          display_order: 1,
        },
        {
          id: "vid-2-rudra",
          user_id: userId,
          storage_path: `${userId}/rudra.mp4`,
          poster_path: null,
          title: "Rudra",
          duration_seconds: 18.0,
          display_order: 2,
        },
        {
          id: "vid-3-none",
          user_id: userId,
          storage_path: `${userId}/none.mp4`,
          poster_path: null,
          title: "None",
          duration_seconds: 2.1,
          display_order: 3,
        },
      ];

      // Mock database queries
      const mockSelect = jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          order: jest.fn().mockResolvedValue({ data: existingVideos, error: null }),
        }),
      });

      const updatedRecords: Record<string, string> = {};
      const mockUpdate = jest.fn().mockImplementation((payload: any) => ({
        eq: jest.fn().mockImplementation((field: string, val: string) => ({
          eq: jest.fn().mockImplementation(() => {
            if (field === "id") {
              updatedRecords[val] = payload.poster_path;
            }
            return Promise.resolve({ error: null });
          }),
        })),
      }));

      // Mock verify single select
      const mockVerifySelect = jest.fn().mockImplementation(() => ({
        eq: jest.fn().mockImplementation((_field: string, vid: string) => ({
          single: jest.fn().mockImplementation(() =>
            Promise.resolve({
              data: { poster_path: updatedRecords[vid] || `${userId}/${vid}_thumb.jpg` },
              error: null,
            })
          ),
        })),
      }));

      const mockFrom = jest.fn().mockImplementation((table: string) => {
        if (table === "pandit_profile_videos") {
          return {
            select: (cols: string) => (cols === "poster_path" ? mockVerifySelect() : mockSelect()),
            update: mockUpdate,
          };
        }
        return {};
      });

      const mockStorageUpload = jest.fn().mockResolvedValue({ error: null });
      const mockCreateSignedUrl = jest.fn().mockImplementation((path: string) =>
        Promise.resolve({
          data: { signedUrl: `https://storage.kashiveda.org/signed/${path}?token=abc` },
          error: null,
        })
      );

      jest.spyOn(supabase, "from").mockImplementation(mockFrom as any);
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        createSignedUrl: mockCreateSignedUrl,
        upload: mockStorageUpload,
      } as any);

      const progressSteps: any[] = [];
      const summary = await panditApplicationService.backfillMissingVideoThumbnails(
        userId,
        (progress) => progressSteps.push({ ...progress })
      );

      expect(summary.total).toBe(3);
      expect(summary.processed).toBe(3);
      expect(summary.succeeded).toBe(3);
      expect(summary.failed).toBe(0);
      expect(summary.skipped).toBe(0);

      // Verify each video got a unique thumbnail path matching convention
      expect(summary.items[0].posterPath).toBe(`${userId}/vid-1-gayatri_thumb.jpg`);
      expect(summary.items[1].posterPath).toBe(`${userId}/vid-2-rudra_thumb.jpg`);
      expect(summary.items[2].posterPath).toBe(`${userId}/vid-3-none_thumb.jpg`);

      // Verify native thumbnail extraction was called with signed URL
      expect(mockGetThumbnail).toHaveBeenCalledTimes(3);

      // Verify storage uploads were attempted with correct path and MIME type
      expect(mockStorageUpload).toHaveBeenCalledTimes(3);
      expect(mockStorageUpload).toHaveBeenCalledWith(
        `${userId}/vid-1-gayatri_thumb.jpg`,
        expect.any(ArrayBuffer),
        expect.objectContaining({ contentType: "image/jpeg", upsert: true })
      );
    });

    it("is completely idempotent on second execution (skips all already backfilled videos)", async () => {
      const alreadyBackfilledVideos = [
        {
          id: "vid-1-gayatri",
          user_id: userId,
          storage_path: `${userId}/gayatri.mp4`,
          poster_path: `${userId}/vid-1-gayatri_thumb.jpg`,
          title: "Gayatri",
          duration_seconds: 18.0,
          display_order: 1,
        },
        {
          id: "vid-2-rudra",
          user_id: userId,
          storage_path: `${userId}/rudra.mp4`,
          poster_path: `${userId}/vid-2-rudra_thumb.jpg`,
          title: "Rudra",
          duration_seconds: 18.0,
          display_order: 2,
        },
        {
          id: "vid-3-none",
          user_id: userId,
          storage_path: `${userId}/none.mp4`,
          poster_path: `${userId}/vid-3-none_thumb.jpg`,
          title: "None",
          duration_seconds: 2.1,
          display_order: 3,
        },
      ];

      jest.spyOn(supabase, "from").mockReturnValue({
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            order: jest.fn().mockResolvedValue({ data: alreadyBackfilledVideos, error: null }),
          }),
        }),
      } as any);

      const mockStorageUpload = jest.fn();
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        upload: mockStorageUpload,
      } as any);

      const summary = await panditApplicationService.backfillMissingVideoThumbnails(userId);

      expect(summary.total).toBe(3);
      expect(summary.processed).toBe(0);
      expect(summary.skipped).toBe(3);
      expect(summary.succeeded).toBe(0);
      expect(summary.failed).toBe(0);

      // No native extraction, no storage upload
      expect(mockGetThumbnail).not.toHaveBeenCalled();
      expect(mockStorageUpload).not.toHaveBeenCalled();
    });

    it("handles partial failure gracefully and allows safe retry", async () => {
      const mixedVideos = [
        {
          id: "vid-1-gayatri",
          user_id: userId,
          storage_path: `${userId}/gayatri.mp4`,
          poster_path: `${userId}/vid-1-gayatri_thumb.jpg`, // already has poster
          title: "Gayatri",
          duration_seconds: 18.0,
          display_order: 1,
        },
        {
          id: "vid-2-rudra",
          user_id: userId,
          storage_path: `${userId}/rudra.mp4`,
          poster_path: null, // needs backfill
          title: "Rudra",
          duration_seconds: 18.0,
          display_order: 2,
        },
      ];

      jest.spyOn(supabase, "from").mockReturnValue({
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            order: jest.fn().mockResolvedValue({ data: mixedVideos, error: null }),
          }),
        }),
      } as any);

      // Simulate extraction failure on vid-2
      mockGetThumbnail.mockRejectedValueOnce(new Error("Native codec failure"));

      jest.spyOn(supabase.storage, "from").mockReturnValue({
        createSignedUrl: jest.fn().mockResolvedValue({
          data: { signedUrl: "https://storage.kashiveda.org/signed/rudra.mp4" },
          error: null,
        }),
        upload: jest.fn().mockResolvedValue({ error: null }),
      } as any);

      const summary = await panditApplicationService.backfillMissingVideoThumbnails(userId);

      expect(summary.total).toBe(2);
      expect(summary.skipped).toBe(1);
      expect(summary.processed).toBe(1);
      expect(summary.succeeded).toBe(0);
      expect(summary.failed).toBe(1);
      expect(summary.items[1].status).toBe("FAILED");
      expect(summary.items[1].error).toContain("Native codec failure");
    });
  });

  describe("2. Discovery Service Signed URL & Diagnostic Flags", () => {
    it("attaches signed poster URLs and sets correct diagnostic flags", async () => {
      const rawDbVideos = [
        {
          id: "vid-1",
          title: "Gayatri",
          storage_path: "user-1/vid-1.mp4",
          poster_path: "user-1/vid-1_thumb.jpg",
          duration_seconds: 75,
        },
        {
          id: "vid-2",
          title: "Rudra",
          storage_path: "user-1/vid-2.mp4",
          poster_path: null, // Missing poster
          duration_seconds: 90,
        },
        {
          id: "vid-3",
          title: "Shanti",
          storage_path: "user-1/vid-3.mp4",
          poster_path: "user-1/vid-3_thumb.jpg", // Has poster, but signing fails
          duration_seconds: 45,
        },
      ];

      jest.spyOn(supabase, "rpc").mockResolvedValue({ data: rawDbVideos, error: null } as any);
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        createSignedUrl: jest.fn().mockImplementation((path: string) => {
          if (path === "user-1/vid-3_thumb.jpg") {
            return Promise.resolve({ data: null, error: { message: "Storage auth expired" } });
          }
          return Promise.resolve({
            data: { signedUrl: `https://storage.kashiveda.org/signed/${path}` },
            error: null,
          });
        }),
      } as any);

      const items = await discoveryService.fetchPanditVideos("pandit-test-1");

      expect(items.length).toBe(3);

      // Video 1: healthy poster
      expect(items[0].posterUrl).toBe("https://storage.kashiveda.org/signed/user-1/vid-1_thumb.jpg");
      expect(items[0].hasPosterPath).toBe(true);
      expect(items[0].posterSignError).toBe(false);

      // Video 2: no poster path
      expect(items[1].posterUrl).toBeUndefined();
      expect(items[1].hasPosterPath).toBe(false);
      expect(items[1].posterSignError).toBe(false);

      // Video 3: poster path present, but sign failed
      expect(items[2].posterUrl).toBeUndefined();
      expect(items[2].hasPosterPath).toBe(true);
      expect(items[2].posterSignError).toBe(true);
    });
  });

  describe("3. UI Diagnostic Distinction in PanditDetailScreen", () => {
    it("renders distinct fallbacks for No Poster vs Sign Error vs Image Load Error", () => {
      mockPanditData = {
        id: "pandit-test-1",
        display_name: "Acharya Shastri",
        avatar_url: "https://storage.kashiveda.org/avatars/shastri.jpg",
        videos: [
          {
            id: "vid-no-poster",
            title: "Gayatri",
            durationLabel: "01:15",
            posterUrl: undefined,
            hasPosterPath: false,
            posterSignError: false,
          },
          {
            id: "vid-sign-err",
            title: "Rudra",
            durationLabel: "01:30",
            posterUrl: undefined,
            hasPosterPath: true,
            posterSignError: true, // Auth error
          },
          {
            id: "vid-load-err",
            title: "Shanti",
            durationLabel: "00:45",
            posterUrl: "https://storage.kashiveda.org/broken-link.jpg",
            hasPosterPath: true,
            posterSignError: false,
          },
        ],
      };

      let renderer: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(
          <ThemeProvider>
            <LanguageProvider>
              <PanditDetailScreen />
            </LanguageProvider>
          </ThemeProvider>
        );
      });

      const root = renderer!.root;

      // Confirm neutral recitation placeholder for vid-no-poster
      const recitationTexts = root.findAll(
        (node) => node.type === "Text" && node.props.children === "Recitation"
      );
      expect(recitationTexts.length).toBeGreaterThanOrEqual(1);

      // Confirm auth error placeholder for vid-sign-err
      const authTexts = root.findAll(
        (node) => node.type === "Text" && node.props.children === "Auth Error"
      );
      expect(authTexts.length).toBeGreaterThanOrEqual(1);

      // Simulate image load error for vid-load-err
      const images = root.findAllByType("Image" as any);
      const brokenImage = images.find(
        (img) => img.props.source?.uri === "https://storage.kashiveda.org/broken-link.jpg"
      );
      expect(brokenImage).toBeDefined();

      act(() => {
        brokenImage!.props.onError({ nativeEvent: { error: "Network timeout 504" } });
      });

      // Confirm image load error placeholder appears
      const loadErrorTexts = root.findAll(
        (node) => node.type === "Text" && node.props.children === "Load Error"
      );
      expect(loadErrorTexts.length).toBeGreaterThanOrEqual(1);
    });
  });
});
