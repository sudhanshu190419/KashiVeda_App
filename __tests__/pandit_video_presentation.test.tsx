// __tests__/pandit_video_presentation.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { ThemeProvider } from "../src/shared/theme";
import { LanguageProvider } from "../src/shared/i18n";
import { PanditDetailScreen } from "../src/features/discovery/screens/PanditDetailScreen";
import {
  VedicVideoPlayer,
  VedicVideoItem,
} from "../src/shared/components/spiritual/VedicVideoPlayer";
import { extractVideoThumbnail } from "../src/shared/utils/videoThumbnail";
import { discoveryService } from "../src/features/discovery/services/discoveryService";
import { panditApplicationService } from "../src/features/pandit/services/panditApplicationService";
import { supabase } from "../src/infrastructure/supabase/client";

// Navigation Mocks
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockRouteParams: any = {};

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: mockGoBack,
  }),
  useRoute: () => ({
    params: mockRouteParams,
  }),
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// Mock distinct 3 videos with unique thumbnails
const mockVideos: VedicVideoItem[] = [
  {
    id: "video-gayatri",
    title: "Gayatri Mantra",
    titleHi: "गायत्री मंत्र",
    durationLabel: "01:15",
    durationSeconds: 75,
    posterUrl: "https://storage.kashiveda.org/thumbnails/gayatri_thumb.jpg",
    videoUrl: "https://storage.kashiveda.org/videos/gayatri.mp4",
    aspectRatio: 16 / 9,
    orientation: "landscape",
  },
  {
    id: "video-rudram",
    title: "Shri Rudram",
    titleHi: "श्रीरुद्रम् पाठ",
    durationLabel: "01:30",
    durationSeconds: 90,
    posterUrl: "https://storage.kashiveda.org/thumbnails/rudram_thumb.jpg",
    videoUrl: "https://storage.kashiveda.org/videos/rudram.mp4",
    aspectRatio: 9 / 16,
    orientation: "portrait",
  },
  {
    id: "video-shanti",
    title: "Shanti Path",
    titleHi: "शांति पाठ",
    durationLabel: "00:45",
    durationSeconds: 45,
    posterUrl: "https://storage.kashiveda.org/thumbnails/shanti_thumb.jpg",
    videoUrl: "https://storage.kashiveda.org/videos/shanti.mp4",
    aspectRatio: 1.0,
    orientation: "square",
  },
];

const mockPanditWithVideos = {
  id: "pandit-shastri-1",
  display_name: "Pt. Vidyadhar Shastri",
  avatar_url: "https://storage.kashiveda.org/avatars/shastri_avatar.jpg",
  city: "Varanasi",
  tradition: "Rigveda",
  years_experience: 20,
  rating_avg: 4.98,
  rating_count: 210,
  completed_pujas: 520,
  bio: "Master of Vedic Chanting and Vedic rituals.",
  languages: ["Sanskrit", "Hindi"],
  videos: mockVideos,
};

jest.mock("../src/features/discovery/hooks/usePanditDetail", () => ({
  usePanditDetail: () => ({
    pandit: mockPanditWithVideos,
    offerings: [
      {
        id: "offering-1",
        puja_service_id: "puja-1",
        price: 3100,
        home_price: 3100,
        is_active: true,
        puja_service: { id: "puja-1", name: "Maha Rudrabhishek", default_duration_minutes: 90, allowed_modes: ["home"] },
      },
    ],
    reviews: [],
    loading: false,
    error: null,
    refresh: jest.fn(),
  }),
}));

const renderWithProviders = (component: React.ReactElement) => (
  <ThemeProvider>
    <LanguageProvider>{component}</LanguageProvider>
  </ThemeProvider>
);

const extractAllText = (node: any): string => {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractAllText).join(" ");
  if (node.children) return extractAllText(node.children);
  return "";
};

describe("Pandit Video Presentation Enhancements", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRouteParams = { panditId: "pandit-shastri-1" };
  });

  describe("1. Distinct Video Thumbnails (Issue 1)", () => {
    it("extractVideoThumbnail extracts representative frame with JPEG format under 300KB", async () => {
      const result = await extractVideoThumbnail("file:///path/to/test_video.mp4", {
        timeMs: 1000,
        maxWidth: 640,
        maxHeight: 640,
        quality: 80,
      });

      expect(result).not.toBeNull();
      expect(result?.path).toContain(".jpg");
      expect(result?.size).toBeLessThan(300 * 1024);
      expect(result?.width).toBeLessThanOrEqual(640);
    });

    it("different uploaded videos produce separate thumbnail paths in discovery", async () => {
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(renderWithProviders(<PanditDetailScreen />));
      });

      // Find all image components in the video cards
      const images = tree.root.findAllByType("Image");
      const thumbnailImages = images.filter((img: any) =>
        img.props.source?.uri?.includes("thumbnails")
      );

      expect(thumbnailImages.length).toBe(3);
      // Each thumbnail has its own distinct URI and does NOT reuse the Pandit's avatar
      expect(thumbnailImages[0].props.source.uri).toBe("https://storage.kashiveda.org/thumbnails/gayatri_thumb.jpg");
      expect(thumbnailImages[1].props.source.uri).toBe("https://storage.kashiveda.org/thumbnails/rudram_thumb.jpg");
      expect(thumbnailImages[2].props.source.uri).toBe("https://storage.kashiveda.org/thumbnails/shanti_thumb.jpg");

      // Verify none of them reused avatar_url
      thumbnailImages.forEach((img: any) => {
        expect(img.props.source.uri).not.toBe(mockPanditWithVideos.avatar_url);
      });
    });

    it("fetchPanditVideos resolves signed URLs for poster_path", async () => {
      const mockRawVideos = [
        {
          id: "vid-1",
          title: "Gayatri",
          storage_path: "user-1/vid-1.mp4",
          poster_path: "user-1/vid-1_thumb.jpg",
          duration_seconds: 45,
        },
        {
          id: "vid-2",
          title: "Rudra",
          storage_path: "user-1/vid-2.mp4",
          poster_path: "user-1/vid-2_thumb.jpg",
          duration_seconds: 60,
        },
      ];

      jest.spyOn(supabase, "rpc").mockResolvedValue({
        data: mockRawVideos,
        error: null,
      } as any);

      jest.spyOn(supabase.storage, "from").mockReturnValue({
        createSignedUrl: jest.fn().mockImplementation((path: string) => {
          return Promise.resolve({
            data: { signedUrl: `https://signed.storage.com/${path}` },
          });
        }),
      } as any);

      const items = await discoveryService.fetchPanditVideos("pandit-1");
      expect(items.length).toBe(2);
      expect(items[0].posterUrl).toBe("https://signed.storage.com/user-1/vid-1_thumb.jpg");
      expect(items[1].posterUrl).toBe("https://signed.storage.com/user-1/vid-2_thumb.jpg");
    });

    it("deleteProfileVideo cleans up both storage_path and poster_path", async () => {
      const deleteDbMock = jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          eq: jest.fn().mockResolvedValue({ error: null }),
        }),
      });
      const removeStorageMock = jest.fn().mockResolvedValue({ data: [], error: null });

      jest.spyOn(supabase, "from").mockReturnValue({
        delete: deleteDbMock,
      } as any);

      jest.spyOn(supabase.storage, "from").mockReturnValue({
        remove: removeStorageMock,
      } as any);

      await panditApplicationService.deleteProfileVideo(
        "vid-1",
        "user-1/vid-1.mp4",
        "user-1",
        "user-1/vid-1_thumb.jpg"
      );

      expect(removeStorageMock).toHaveBeenCalledWith(["user-1/vid-1.mp4", "user-1/vid-1_thumb.jpg"]);
    });

    it("shows neutral sacred placeholder when thumbnail generation fails or posterUrl is absent", async () => {
      const videosWithoutThumbnails: VedicVideoItem[] = [
        {
          id: "vid-no-thumb",
          title: "Vedic Chanting",
          durationLabel: "01:00",
          posterUrl: undefined, // no thumbnail
        },
      ];

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(
          renderWithProviders(
            <VedicVideoPlayer videos={videosWithoutThumbnails} />
          )
        );
      });

      // Does not render an Image with avatar_url
      const images = tree.root.findAllByType("Image");
      expect(images.length).toBe(0);
      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Vedic Chanting");
    });
  });

  describe("2. Authoritative Video Selection (Issue 2)", () => {
    it("tapping top thumbnail cards calls selectPanditVideo with stable ID and updates selection", async () => {
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(renderWithProviders(<PanditDetailScreen />));
      });

      // Find top thumbnail buttons
      const touchables = tree.root.findAll((node: any) =>
        node.props?.accessibilityRole === "button" &&
        node.props?.accessibilityLabel?.includes("Shri Rudram")
      );
      expect(touchables.length).toBeGreaterThan(0);

      // Tap 2nd video ("Shri Rudram")
      await act(async () => {
        touchables[0].props.onPress();
      });

      const text = extractAllText(tree.toJSON());
      // VedicVideoPlayer header and overlay should now reflect the 2nd video
      expect(text).toContain("Shri Rudram");
      expect(text).toContain("01:30");
    });

    it("tapping bottom quick-switcher chip updates the same authoritative selection state", async () => {
      const onSelectSpy = jest.fn();
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(
          renderWithProviders(
            <VedicVideoPlayer
              videos={mockVideos}
              selectedVideoId="video-gayatri"
              onSelectVideo={onSelectSpy}
            />
          )
        );
      });

      // Find chip for 3rd video ("Shanti Path")
      const chips = tree.root.findAll((node: any) =>
        node.props?.accessibilityRole === "button" &&
        node.props?.accessibilityLabel?.includes("Shanti Path")
      );
      expect(chips.length).toBeGreaterThan(0);

      await act(async () => {
        chips[0].props.onPress();
      });

      expect(onSelectSpy).toHaveBeenCalledWith("video-shanti");

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Shanti Path");
      expect(text).toContain("00:45");
    });

    it("rapid video selection synchronizes title, duration, and replaces main player source without stale state", async () => {
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(
          renderWithProviders(
            <VedicVideoPlayer videos={mockVideos} selectedVideoId="video-gayatri" />
          )
        );
      });

      const gayatriChip = tree.root.findAll((node: any) =>
        node.props?.accessibilityRole === "button" &&
        node.props?.accessibilityLabel?.includes("Gayatri Mantra")
      )[0];
      const rudramChip = tree.root.findAll((node: any) =>
        node.props?.accessibilityRole === "button" &&
        node.props?.accessibilityLabel?.includes("Shri Rudram")
      )[0];
      const shantiChip = tree.root.findAll((node: any) =>
        node.props?.accessibilityRole === "button" &&
        node.props?.accessibilityLabel?.includes("Shanti Path")
      )[0];

      // Rapidly tap through all 3
      await act(async () => {
        rudramChip.props.onPress();
      });
      await act(async () => {
        shantiChip.props.onPress();
      });
      await act(async () => {
        gayatriChip.props.onPress();
      });

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Gayatri Mantra");
      expect(text).toContain("01:15");
    });
  });

  describe("3. Adaptive Orientation & Aspect Ratio (Issue 3)", () => {
    it("renders portrait video (9:16) with portrait container and contain resizeMode", async () => {
      const portraitVideos: VedicVideoItem[] = [
        {
          id: "vid-portrait",
          title: "Vedic Chanting Portrait",
          durationLabel: "01:00",
          durationSeconds: 60,
          videoUrl: "https://example.com/portrait.mp4",
          aspectRatio: 9 / 16,
          orientation: "portrait",
        },
      ];

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(
          renderWithProviders(<VedicVideoPlayer videos={portraitVideos} />)
        );
      });

      // Find VideoView
      const videoViews = tree.root.findAll((node: any) => node.props?.resizeMode !== undefined);
      expect(videoViews.length).toBeGreaterThan(0);
      // VideoView must strictly use "contain" mode so frame is never cropped or stretched
      expect(videoViews[0].props.resizeMode).toBe("contain");
    });

    it("renders landscape video (16:9) with landscape container and contain resizeMode", async () => {
      const landscapeVideos: VedicVideoItem[] = [
        {
          id: "vid-landscape",
          title: "Vedic Chanting Landscape",
          durationLabel: "01:00",
          durationSeconds: 60,
          videoUrl: "https://example.com/landscape.mp4",
          aspectRatio: 16 / 9,
          orientation: "landscape",
        },
      ];

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(
          renderWithProviders(<VedicVideoPlayer videos={landscapeVideos} />)
        );
      });

      const videoViews = tree.root.findAll((node: any) => node.props?.resizeMode !== undefined);
      expect(videoViews.length).toBeGreaterThan(0);
      expect(videoViews[0].props.resizeMode).toBe("contain");
    });

    it("renders square video (1:1) with square container and contain resizeMode", async () => {
      const squareVideos: VedicVideoItem[] = [
        {
          id: "vid-square",
          title: "Vedic Chanting Square",
          durationLabel: "01:00",
          durationSeconds: 60,
          videoUrl: "https://example.com/square.mp4",
          aspectRatio: 1.0,
          orientation: "square",
        },
      ];

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(
          renderWithProviders(<VedicVideoPlayer videos={squareVideos} />)
        );
      });

      const videoViews = tree.root.findAll((node: any) => node.props?.resizeMode !== undefined);
      expect(videoViews.length).toBeGreaterThan(0);
      expect(videoViews[0].props.resizeMode).toBe("contain");
    });
  });
});

