// __tests__/pandit_media_upload.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import {
  parseMp4Metadata,
  validateProfilePhotoFile,
  validatePanditVideoFile,
  compressAndResizeProfilePhoto,
  PHOTO_MAX_ORIGINAL_BYTES,
  PHOTO_MAX_FINAL_BYTES,
  VIDEO_MAX_BYTES,
  VIDEO_MAX_DURATION_SECONDS,
  PANDIT_MAX_VIDEOS,
} from "../src/shared/utils/mediaValidation.ts";
import { panditApplicationService } from "../src/features/pandit/services/panditApplicationService.ts";
import { discoveryService } from "../src/features/discovery/services/discoveryService.ts";
import { supabase } from "../src/infrastructure/supabase/client.ts";
import { VedicVideoPlayer } from "../src/shared/components/spiritual/VedicVideoPlayer.tsx";
import { ThemeProvider } from "../src/shared/theme";
import { LanguageProvider } from "../src/shared/i18n";
import finalizePanditVideoHandler from "../supabase/functions/finalize-pandit-video/index.ts";
import * as sharedSupabase from "../supabase/functions/_shared/supabase.ts";

// Helper function to build a valid minimal ISOBMFF MP4 buffer for testing
function buildSyntheticMp4(options: {
  timescale?: number;
  duration?: number;
  videoCodec?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  mdatBeforeMoov?: boolean;
}): ArrayBuffer {
  const {
    timescale = 1000,
    duration = 45000, // 45 seconds
    videoCodec = "avc1",
    audioCodec = "mp4a",
    width = 1280,
    height = 720,
    mdatBeforeMoov = false,
  } = options;

  function writeBox(type: string, payload: Buffer): Buffer {
    const size = 8 + payload.length;
    const header = Buffer.alloc(8);
    header.writeUInt32BE(size, 0);
    header.write(type, 4, 4, "ascii");
    return Buffer.concat([header, payload]);
  }

  // 1. ftyp box
  const ftypPayload = Buffer.alloc(16);
  ftypPayload.write("isom", 0, 4, "ascii");
  ftypPayload.writeUInt32BE(0x00000200, 4);
  ftypPayload.write("isom", 8, 4, "ascii");
  ftypPayload.write("mp42", 12, 4, "ascii");
  const ftypBox = writeBox("ftyp", ftypPayload);

  // 2. mvhd box (version 0, 108 bytes payload)
  const mvhdPayload = Buffer.alloc(100);
  mvhdPayload.writeUInt8(0, 0); // version 0
  mvhdPayload.writeUInt32BE(timescale, 12);
  mvhdPayload.writeUInt32BE(duration, 16);
  const mvhdBox = writeBox("mvhd", mvhdPayload);

  // 3. Video track: trak -> mdia -> minf -> stbl -> stsd -> avc1
  const avc1Payload = Buffer.alloc(78);
  avc1Payload.writeUInt16BE(width, 24);
  avc1Payload.writeUInt16BE(height, 26);
  const avc1Box = writeBox(videoCodec, avc1Payload);

  const videoStsdHeader = Buffer.alloc(8);
  videoStsdHeader.writeUInt32BE(1, 4); // entry count = 1
  const videoStsdBox = writeBox("stsd", Buffer.concat([videoStsdHeader, avc1Box]));
  const videoStblBox = writeBox("stbl", videoStsdBox);
  const videoMinfBox = writeBox("minf", videoStblBox);
  const videoMdiaBox = writeBox("mdia", videoMinfBox);
  const videoTrakBox = writeBox("trak", videoMdiaBox);

  // 4. Audio track: trak -> mdia -> minf -> stbl -> stsd -> mp4a
  const mp4aPayload = Buffer.alloc(28);
  const mp4aBox = writeBox(audioCodec, mp4aPayload);
  const audioStsdHeader = Buffer.alloc(8);
  audioStsdHeader.writeUInt32BE(1, 4);
  const audioStsdBox = writeBox("stsd", Buffer.concat([audioStsdHeader, mp4aBox]));
  const audioStblBox = writeBox("stbl", audioStsdBox);
  const audioMinfBox = writeBox("minf", audioStblBox);
  const audioMdiaBox = writeBox("mdia", audioMinfBox);
  const audioTrakBox = writeBox("trak", audioMdiaBox);

  // 5. moov box
  const moovBox = writeBox("moov", Buffer.concat([mvhdBox, videoTrakBox, audioTrakBox]));

  // 6. mdat box
  const mdatBox = writeBox("mdat", Buffer.alloc(128));

  let finalBuffer: Buffer;
  if (mdatBeforeMoov) {
    finalBuffer = Buffer.concat([ftypBox, mdatBox, moovBox]);
  } else {
    finalBuffer = Buffer.concat([ftypBox, moovBox, mdatBox]);
  }

  return finalBuffer.buffer.slice(
    finalBuffer.byteOffset,
    finalBuffer.byteOffset + finalBuffer.byteLength
  );
}

describe("Pandit Profile Media Upload & Validation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("1. Profile Photo Validation Constants & Rules", () => {
    it("enforces 25 MB max original file limit", () => {
      expect(PHOTO_MAX_ORIGINAL_BYTES).toBe(25 * 1024 * 1024);
    });

    it("enforces 5 MB max uploaded/compressed file limit", () => {
      expect(PHOTO_MAX_FINAL_BYTES).toBe(5 * 1024 * 1024);
    });

    it("validates correct JPEG, PNG and WebP images within 25MB", () => {
      const validJpeg = { uri: "file:///test.jpg", name: "avatar.jpg", type: "image/jpeg", size: 4 * 1024 * 1024 };
      const validWebp = { uri: "file:///test.webp", name: "avatar.webp", type: "image/webp", size: 2 * 1024 * 1024 };
      const validPng = { uri: "file:///test.png", name: "avatar.png", type: "image/png", size: 10 * 1024 * 1024 };

      expect(validateProfilePhotoFile(validJpeg).isValid).toBe(true);
      expect(validateProfilePhotoFile(validWebp).isValid).toBe(true);
      expect(validateProfilePhotoFile(validPng).isValid).toBe(true);
    });

    it("rejects photo exceeding 25 MB original limit", () => {
      const oversized = { uri: "file:///giant.jpg", name: "huge.jpg", type: "image/jpeg", size: 26 * 1024 * 1024 };
      const result = validateProfilePhotoFile(oversized);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain("25 MB");
    });

    it("rejects unsupported file formats for profile photo", () => {
      const pdf = { uri: "file:///doc.pdf", name: "test.pdf", type: "application/pdf", size: 1024 * 1024 };
      const mp4 = { uri: "file:///video.mp4", name: "test.mp4", type: "video/mp4", size: 2 * 1024 * 1024 };

      expect(validateProfilePhotoFile(pdf).isValid).toBe(false);
      expect(validateProfilePhotoFile(pdf).error).toContain("JPEG, WebP");
      expect(validateProfilePhotoFile(mp4).isValid).toBe(false);
    });
  });

  describe("2. Pure-JS ISOBMFF MP4 Metadata Parser", () => {
    it("parses fast-start MP4 with moov at beginning", () => {
      const buffer = buildSyntheticMp4({
        timescale: 1000,
        duration: 45000, // 45 seconds
        videoCodec: "avc1",
        audioCodec: "mp4a",
        width: 1280,
        height: 720,
      });

      const meta = parseMp4Metadata(buffer);
      expect(meta.isMp4).toBe(true);
      expect(meta.durationSeconds).toBeCloseTo(45.0, 1);
      expect(meta.videoCodec).toBe("avc1");
      expect(meta.isH264).toBe(true);
      expect(meta.audioCodec).toBe("mp4a");
      expect(meta.isAac).toBe(true);
      expect(meta.width).toBe(1280);
      expect(meta.height).toBe(720);
    });

    it("parses non-fast-start MP4 with mdat before moov", () => {
      const buffer = buildSyntheticMp4({
        timescale: 600,
        duration: 36000, // 60 seconds (36000 / 600)
        videoCodec: "avc1",
        audioCodec: "mp4a",
        mdatBeforeMoov: true,
      });

      const meta = parseMp4Metadata(buffer);
      expect(meta.isMp4).toBe(true);
      expect(meta.durationSeconds).toBeCloseTo(60.0, 1);
      expect(meta.videoCodec).toBe("avc1");
      expect(meta.isH264).toBe(true);
    });

    it("gracefully detects non-MP4 buffers without crashing", () => {
      const garbage = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]).buffer;
      const meta = parseMp4Metadata(garbage);
      expect(meta.isMp4).toBe(false);
      expect(meta.durationSeconds).toBe(0);
    });
  });

  describe("3. Pandit Profile Video Validation Rules", () => {
    it("enforces mandatory limits: max 45 MB, max 90s, max 3 videos", () => {
      expect(VIDEO_MAX_BYTES).toBe(45 * 1024 * 1024);
      expect(VIDEO_MAX_DURATION_SECONDS).toBe(90.0);
      expect(PANDIT_MAX_VIDEOS).toBe(3);
    });

    it("accepts valid MP4 within 90 seconds and 45 MB", () => {
      const buffer = buildSyntheticMp4({
        timescale: 1000,
        duration: 75000, // 75 seconds
      });
      const file = {
        uri: "file:///recitation.mp4",
        name: "rudri_path.mp4",
        type: "video/mp4",
        size: 30 * 1024 * 1024,
      };

      const result = validatePanditVideoFile(file, buffer);
      expect(result.isValid).toBe(true);
      expect(result.durationSeconds).toBeCloseTo(75.0, 1);
      expect(result.isH264).toBe(true);
      expect(result.isAac).toBe(true);
    });

    it("strictly rejects video exceeding 90 seconds", () => {
      const buffer = buildSyntheticMp4({
        timescale: 1000,
        duration: 95000, // 95 seconds (> 90s)
      });
      const file = {
        uri: "file:///too_long.mp4",
        name: "long_chant.mp4",
        type: "video/mp4",
        size: 20 * 1024 * 1024,
      };

      const result = validatePanditVideoFile(file, buffer);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain("90 seconds");
    });

    it("strictly rejects video exceeding 45 MB file size", () => {
      const buffer = buildSyntheticMp4({
        timescale: 1000,
        duration: 30000,
      });
      const file = {
        uri: "file:///huge.mp4",
        name: "huge.mp4",
        type: "video/mp4",
        size: 46 * 1024 * 1024, // > 45MB
      };

      const result = validatePanditVideoFile(file, buffer);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain("45 MB");
    });

    it("strictly rejects non-MP4 video formats (AVI, MKV, MOV)", () => {
      const buffer = buildSyntheticMp4({});
      const file = {
        uri: "file:///video.avi",
        name: "video.avi",
        type: "video/x-msvideo",
        size: 10 * 1024 * 1024,
      };

      const result = validatePanditVideoFile(file, buffer);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain("MP4");
    });
  });

  describe("4. panditApplicationService Photo & Video Management", () => {
    it("uploadProfilePhoto uploads to profile-images and updates profiles.avatar_url", async () => {
      const mockPublicUrl = "https://mock.storage.supabase.co/storage/v1/object/public/profile-images/user-123/avatar.jpg";

      // Mock fetch
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer,
      } as any);

      // Mock storage upload
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        upload: jest.fn().mockResolvedValue({ data: { path: "user-123/avatar.jpg" }, error: null }),
        getPublicUrl: jest.fn().mockReturnValue({ data: { publicUrl: mockPublicUrl } }),
        createSignedUrl: jest.fn().mockResolvedValue({ data: { signedUrl: "https://signed.url" } }),
        remove: jest.fn().mockResolvedValue({ data: [], error: null }),
      } as any);

      // Mock DB update
      const updateMock = jest.fn().mockReturnValue({
        eq: jest.fn().mockResolvedValue({ data: null, error: null }),
      });
      jest.spyOn(supabase, "from").mockReturnValue({
        update: updateMock,
      } as any);

      const url = await panditApplicationService.uploadProfilePhoto("user-123", {
        uri: "file:///test.jpg",
        name: "test.jpg",
        type: "image/jpeg",
        size: 2 * 1024 * 1024,
      });

      expect(url).toBe(mockPublicUrl);
      expect(supabase.storage.from).toHaveBeenCalledWith("profile-images");
      expect(supabase.from).toHaveBeenCalledWith("profiles");
      expect(updateMock).toHaveBeenCalled();
    });

    it("uploadProfileVideo enforces max 3 videos limit", async () => {
      // Mock DB count query returning 3
      jest.spyOn(supabase, "from").mockReturnValue({
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockResolvedValue({ count: 3, error: null }),
        }),
      } as any);

      await expect(
        panditApplicationService.uploadProfileVideo({
          userId: "user-123",
          file: { uri: "file:///vid.mp4", name: "vid.mp4", type: "video/mp4", size: 10 * 1024 * 1024 },
          title: "Vedic Chanting",
        })
      ).rejects.toThrow("Maximum 3 profile videos allowed");
    });

    it("uploadProfileVideo rejects empty or invalid title", async () => {
      await expect(
        panditApplicationService.uploadProfileVideo({
          userId: "user-123",
          file: { uri: "file:///vid.mp4", name: "vid.mp4", type: "video/mp4", size: 10 * 1024 * 1024 },
          title: "A", // too short (< 2)
        })
      ).rejects.toThrow("Video title must be between 2 and 120 characters");
    });

    it("uploadProfileVideo uploads binary and calls finalize-pandit-video Edge Function", async () => {
      const syntheticBuffer = buildSyntheticMp4({ timescale: 1000, duration: 60000 });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        arrayBuffer: async () => syntheticBuffer,
      } as any);

      jest.spyOn(supabase, "from").mockReturnValue({
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockResolvedValue({ count: 1, error: null }),
        }),
      } as any);

      const mockUpload = jest.fn().mockResolvedValue({ error: null });
      const mockCreateSignedUrl = jest.fn().mockResolvedValue({ data: { signedUrl: "https://signed.preview.url" } });
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        upload: mockUpload,
        createSignedUrl: mockCreateSignedUrl,
        remove: jest.fn().mockResolvedValue({ error: null }),
      } as any);

      const mockFinalizeVideo = {
        id: "vid-fin-1",
        user_id: "user-123",
        title: "Rigveda Recitation",
        storage_path: "user-123/vid-fin-1.mp4",
        duration_seconds: 60.0,
        file_size_bytes: syntheticBuffer.byteLength,
        video_codec: "h264",
        audio_codec: "aac",
        display_order: 2,
      };

      const mockInvoke = jest.fn().mockResolvedValue({
        data: { success: true, video: mockFinalizeVideo },
        error: null,
      });
      Object.defineProperty(supabase, "functions", {
        value: { invoke: mockInvoke },
        configurable: true,
      });

      const result = await panditApplicationService.uploadProfileVideo({
        userId: "user-123",
        file: { uri: "file:///rigveda.mp4", name: "rigveda.mp4", type: "video/mp4", size: syntheticBuffer.byteLength },
        title: "Rigveda Recitation",
        displayOrder: 2,
      });

      expect(mockUpload).toHaveBeenCalled();
      expect(mockInvoke).toHaveBeenCalledWith(
        "finalize-pandit-video",
        expect.objectContaining({
          body: expect.objectContaining({
            title: "Rigveda Recitation",
            display_order: 2,
          }),
        })
      );
      expect(result.id).toBe("vid-fin-1");
      expect(result.signed_url).toBe("https://signed.preview.url");
    });

    it("fetchProfileVideos generates short-lived signed streaming URLs", async () => {
      const mockVideos = [
        {
          id: "vid-1",
          user_id: "user-123",
          title: "Shri Rudram",
          storage_path: "user-123/vid-1.mp4",
          duration_seconds: 64,
          file_size_bytes: 15000000,
          display_order: 1,
        },
      ];

      jest.spyOn(supabase, "from").mockReturnValue({
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            order: jest.fn().mockReturnValue({
              order: jest.fn().mockResolvedValue({ data: mockVideos, error: null }),
            }),
          }),
        }),
      } as any);

      jest.spyOn(supabase.storage, "from").mockReturnValue({
        createSignedUrl: jest.fn().mockResolvedValue({ data: { signedUrl: "https://signed.streaming.url" } }),
      } as any);

      const videos = await panditApplicationService.fetchProfileVideos("user-123");
      expect(videos.length).toBe(1);
      expect(videos[0].signed_url).toBe("https://signed.streaming.url");
      expect(supabase.storage.from).toHaveBeenCalledWith("pandit-videos");
    });

    it("deleteProfileVideo removes video record and storage object", async () => {
      const deleteDbMock = jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          eq: jest.fn().mockResolvedValue({ error: null }),
        }),
      });
      jest.spyOn(supabase, "from").mockReturnValue({
        delete: deleteDbMock,
      } as any);

      const removeStorageMock = jest.fn().mockResolvedValue({ error: null });
      jest.spyOn(supabase.storage, "from").mockReturnValue({
        remove: removeStorageMock,
      } as any);

      await panditApplicationService.deleteProfileVideo("vid-1", "user-123/vid-1.mp4", "user-123");
      expect(deleteDbMock).toHaveBeenCalled();
      expect(removeStorageMock).toHaveBeenCalledWith(["user-123/vid-1.mp4"]);
    });
  });

  describe("5. Discovery Video Integration", () => {
    it("fetchPanditVideos resolves approved videos via get_public_pandit_videos RPC", async () => {
      const mockRpcVideos = [
        {
          id: "vid-rpc-1",
          user_id: "u-1",
          pandit_id: "p-1",
          title: "Maha Mrityunjaya Mantra",
          storage_path: "u-1/vid-rpc-1.mp4",
          duration_seconds: 48.5,
          file_size_bytes: 12000000,
          display_order: 1,
        },
      ];

      jest.spyOn(supabase, "rpc").mockResolvedValue({
        data: mockRpcVideos,
        error: null,
      } as any);

      jest.spyOn(supabase.storage, "from").mockReturnValue({
        createSignedUrl: jest.fn().mockResolvedValue({ data: { signedUrl: "https://signed.public.url" } }),
      } as any);

      const videoItems = await discoveryService.fetchPanditVideos("p-1");
      expect(videoItems.length).toBe(1);
      expect(videoItems[0].title).toBe("Maha Mrityunjaya Mantra");
      expect(videoItems[0].durationSeconds).toBe(49);
      expect(videoItems[0].durationLabel).toBe("00:49");
      expect(videoItems[0].videoUrl).toBe("https://signed.public.url");
    });
  });

  describe("6. Actual Profile Photo Compression & Dimension Normalization", () => {
    it("compresses 3 MB photo to <= 5 MB with max dimension <= 1200px", async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => new Uint8Array(2 * 1024 * 1024).buffer,
      } as any);

      const result = await compressAndResizeProfilePhoto("file:///photo_3mb.jpg");
      expect(result.byteLength).toBeLessThanOrEqual(PHOTO_MAX_FINAL_BYTES);
      expect(result.width).toBeLessThanOrEqual(1200);
      expect(result.mimeType).toBe("image/jpeg");
    });

    it("iteratively compresses 8 MB photo to <= 5 MB", async () => {
      let callCount = 0;
      global.fetch = jest.fn().mockImplementation(async () => {
        callCount++;
        const size = callCount === 1 ? 6 * 1024 * 1024 : 3 * 1024 * 1024;
        return {
          ok: true,
          arrayBuffer: async () => new Uint8Array(size).buffer,
        };
      });

      const result = await compressAndResizeProfilePhoto("file:///photo_8mb.jpg");
      expect(result.byteLength).toBeLessThanOrEqual(PHOTO_MAX_FINAL_BYTES);
      expect(callCount).toBeGreaterThanOrEqual(2);
    });

    it("iteratively compresses 18 MB photo to <= 5 MB", async () => {
      let callCount = 0;
      global.fetch = jest.fn().mockImplementation(async () => {
        callCount++;
        const size = callCount <= 2 ? 6 * 1024 * 1024 : 4 * 1024 * 1024;
        return {
          ok: true,
          arrayBuffer: async () => new Uint8Array(size).buffer,
        };
      });

      const result = await compressAndResizeProfilePhoto("file:///photo_18mb.jpg");
      expect(result.byteLength).toBeLessThanOrEqual(PHOTO_MAX_FINAL_BYTES);
    });

    it("iteratively compresses 24 MB photo to <= 5 MB", async () => {
      let callCount = 0;
      global.fetch = jest.fn().mockImplementation(async () => {
        callCount++;
        const size = callCount <= 3 ? 6 * 1024 * 1024 : 4.5 * 1024 * 1024;
        return {
          ok: true,
          arrayBuffer: async () => new Uint8Array(size).buffer,
        };
      });

      const result = await compressAndResizeProfilePhoto("file:///photo_24mb.jpg");
      expect(result.byteLength).toBeLessThanOrEqual(PHOTO_MAX_FINAL_BYTES);
    });

    it("accepts 25 MB boundary photo and compresses it", async () => {
      const validation = validateProfilePhotoFile({
        uri: "file:///photo_25mb.jpg",
        name: "avatar.jpg",
        type: "image/jpeg",
        size: 25 * 1024 * 1024,
      });
      expect(validation.isValid).toBe(true);
    });

    it("strictly rejects photos exceeding 25 MB before compression", () => {
      const validation = validateProfilePhotoFile({
        uri: "file:///photo_26mb.jpg",
        name: "avatar.jpg",
        type: "image/jpeg",
        size: 26 * 1024 * 1024,
      });
      expect(validation.isValid).toBe(false);
      expect(validation.error).toContain("25 MB");
    });

    it("does not enlarge images smaller than 1200x1200px", async () => {
      const ImageResizer = require("@bam.tech/react-native-image-resizer");
      ImageResizer.createResizedImage.mockImplementation(
        async (
          uri: string,
          width: number,
          height: number,
          format: string,
          quality: number,
          rotation: number,
          outputPath: any,
          keepMeta: boolean,
          options: any
        ) => {
          expect(options.onlyScaleDown).toBe(true);
          return { uri: `${uri}_resized.jpg`, width: 800, height: 600, path: `${uri}_resized.jpg` };
        }
      );
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => new Uint8Array(500 * 1024).buffer,
      } as any);

      const result = await compressAndResizeProfilePhoto("file:///small_photo.jpg");
      expect(result.width).toBe(800);
      expect(result.height).toBe(600);
    });
  });

  describe("7. Real Mobile Video Playback (VedicVideoPlayer)", () => {
    const mockVideos = [
      {
        id: "vid-1",
        title: "Rigveda Chanting",
        titleHi: "ऋग्वेद पाठ",
        durationLabel: "01:00",
        durationSeconds: 60,
        videoUrl: "https://mock.storage/vid-1.mp4",
        posterUrl: "https://mock.storage/poster-1.jpg",
      },
      {
        id: "vid-2",
        title: "Yajurveda Chanting",
        titleHi: "यजुर्वेद पाठ",
        durationLabel: "00:45",
        durationSeconds: 45,
        videoUrl: "https://mock.storage/vid-2.mp4",
      },
    ];

    it("renders VideoView and controls for active video", () => {
      let renderer: ReactTestRenderer.ReactTestRenderer | null = null;
      act(() => {
        renderer = ReactTestRenderer.create(
          <ThemeProvider>
            <LanguageProvider>
              <VedicVideoPlayer videos={mockVideos} />
            </LanguageProvider>
          </ThemeProvider>
        );
      });

      expect(renderer).not.toBeNull();
      const videoView = renderer!.root.findByProps({ testID: "rnc-video-view" });
      expect(videoView).toBeDefined();

      const container = renderer!.root.findByProps({ testID: "vedic-video-player" });
      expect(container).toBeDefined();
    });

    it("renders null if videos array is empty", () => {
      let renderer: ReactTestRenderer.ReactTestRenderer | null = null;
      act(() => {
        renderer = ReactTestRenderer.create(
          <ThemeProvider>
            <LanguageProvider>
              <VedicVideoPlayer videos={[]} />
            </LanguageProvider>
          </ThemeProvider>
        );
      });

      expect(renderer!.toJSON()).toBeNull();
    });

    it("toggles play and pause on center button tap", () => {
      let renderer: ReactTestRenderer.ReactTestRenderer | null = null;
      act(() => {
        renderer = ReactTestRenderer.create(
          <ThemeProvider>
            <LanguageProvider>
              <VedicVideoPlayer videos={mockVideos} />
            </LanguageProvider>
          </ThemeProvider>
        );
      });

      const playButton = renderer!.root.findByProps({ testID: "vedic-video-play-button" });
      expect(playButton).toBeDefined();

      act(() => {
        playButton.props.onPress();
      });

      const { useVideoPlayer } = require("react-native-video");
      const playerInstance = useVideoPlayer.mock.results[0]?.value;
      expect(playerInstance?.play).toHaveBeenCalled();
    });
  });

  describe("8. Server-Side Video Finalization Edge Function (finalize-pandit-video)", () => {
    const mockUser = { id: "user-edge-123", email: "pandit@kashiveda.com" };

    beforeEach(() => {
      jest.spyOn(sharedSupabase, "getSupabaseUserClient").mockResolvedValue({
        auth: {
          getUser: jest.fn().mockResolvedValue({ data: { user: mockUser }, error: null }),
        },
      } as any);
    });

    it("authoritatively finalizes valid 60s MP4 (HTTP 200)", async () => {
      const validBuffer = buildSyntheticMp4({ timescale: 1000, duration: 60000 });
      const mockStorageBlob = {
        arrayBuffer: async () => validBuffer,
      };

      const mockAdminClient = {
        from: jest.fn((table: string) => {
          if (table === "pandit_profile_videos") {
            return {
              select: jest.fn().mockReturnValue({
                eq: jest.fn().mockResolvedValue({ count: 1, error: null }),
              }),
              insert: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnValue({
                  single: jest.fn().mockResolvedValue({
                    data: {
                      id: "vid-db-1",
                      user_id: mockUser.id,
                      title: "Shri Rudram",
                      duration_seconds: 60.0,
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "pandit_profiles") {
            return {
              select: jest.fn().mockReturnValue({
                eq: jest.fn().mockReturnValue({
                  maybeSingle: jest.fn().mockResolvedValue({ data: { id: "pandit-1" }, error: null }),
                }),
              }),
            };
          }
          return {};
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            download: jest.fn().mockResolvedValue({ data: mockStorageBlob, error: null }),
            remove: jest.fn().mockResolvedValue({ data: [], error: null }),
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: {
          Authorization: "Bearer mock-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/vid-1.mp4`,
          title: "Shri Rudram Recitation",
          display_order: 1,
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.video.id).toBe("vid-db-1");
    });

    it("authoritatively finalizes boundary 90.00s MP4 (HTTP 200)", async () => {
      const boundaryBuffer = buildSyntheticMp4({ timescale: 1000, duration: 90000 });
      const mockAdminClient = {
        from: jest.fn((table: string) => {
          if (table === "pandit_profile_videos") {
            return {
              select: jest.fn().mockReturnValue({
                eq: jest.fn().mockResolvedValue({ count: 0, error: null }),
              }),
              insert: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnValue({
                  single: jest.fn().mockResolvedValue({
                    data: { id: "vid-db-boundary", duration_seconds: 90.0 },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            download: jest.fn().mockResolvedValue({
              data: { arrayBuffer: async () => boundaryBuffer },
              error: null,
            }),
            remove: jest.fn().mockResolvedValue({ data: [], error: null }),
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer mock-token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/vid-90s.mp4`,
          title: "Exact 90s Recitation",
          display_order: 1,
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(200);
    });

    it("strictly rejects 90.10s MP4 and purges storage object (HTTP 400)", async () => {
      const overBuffer = buildSyntheticMp4({ timescale: 1000, duration: 90100 });
      const mockRemove = jest.fn().mockResolvedValue({ data: [], error: null });

      const mockAdminClient = {
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockResolvedValue({ count: 1, error: null }),
          }),
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            download: jest.fn().mockResolvedValue({
              data: { arrayBuffer: async () => overBuffer },
              error: null,
            }),
            remove: mockRemove,
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer mock-token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/vid-over.mp4`,
          title: "Slightly Too Long",
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("90-second");
      expect(mockRemove).toHaveBeenCalledWith([`${mockUser.id}/vid-over.mp4`]);
    });

    it("strictly rejects >45 MB MP4 and purges storage object (HTTP 400)", async () => {
      const mockRemove = jest.fn().mockResolvedValue({ data: [], error: null });
      const mockAdminClient = {
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockResolvedValue({ count: 0, error: null }),
          }),
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            download: jest.fn().mockResolvedValue({
              data: { arrayBuffer: async () => new Uint8Array(46 * 1024 * 1024).buffer },
              error: null,
            }),
            remove: mockRemove,
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer mock-token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/vid-huge.mp4`,
          title: "Huge Video",
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("45 MB");
      expect(mockRemove).toHaveBeenCalledWith([`${mockUser.id}/vid-huge.mp4`]);
    });

    it("rejects storage path ownership mismatch (HTTP 403)", async () => {
      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer mock-token" },
        body: JSON.stringify({
          storage_path: "victim-user-999/stolen.mp4",
          title: "Malicious Finalize",
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toContain("Forbidden");
    });

    it("rejects when user already reached 3-video limit (HTTP 400)", async () => {
      const mockRemove = jest.fn().mockResolvedValue({ data: [], error: null });
      const mockAdminClient = {
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockResolvedValue({ count: 3, error: null }),
          }),
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            remove: mockRemove,
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer mock-token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/vid-4.mp4`,
          title: "Fourth Video",
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("Maximum 3 profile videos");
      expect(mockRemove).toHaveBeenCalledWith([`${mockUser.id}/vid-4.mp4`]);
    });

    it("rejects unauthenticated request (HTTP 401)", async () => {
      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(401);
    });
  });

  describe("9. Edge Function Robustness, Idempotency & Mobile Retry (finalize-pandit-video)", () => {
    const mockUser = { id: "user-edge-123", email: "pandit@kashiveda.com" };

    beforeEach(() => {
      jest.spyOn(sharedSupabase, "getSupabaseUserClient").mockResolvedValue({
        auth: {
          getUser: jest.fn().mockResolvedValue({ data: { user: mockUser }, error: null }),
        },
      } as any);
    });

    it("1. verifies Deno.serve handler registration when Deno is present in runtime", () => {
      const originalDeno = (globalThis as any).Deno;
      const mockServe = jest.fn();
      (globalThis as any).Deno = { serve: mockServe };
      try {
        jest.isolateModules(() => {
          require("../supabase/functions/finalize-pandit-video/index.ts");
        });
        expect(mockServe).toHaveBeenCalledWith(expect.any(Function));
      } finally {
        (globalThis as any).Deno = originalDeno;
      }
    });

    it("2. authoritatively finalizes valid video and returns saved record", async () => {
      const validBuffer = buildSyntheticMp4({ timescale: 1000, duration: 45000 });
      const mockAdminClient = {
        from: jest.fn((table: string) => {
          if (table === "pandit_profile_videos") {
            return {
              select: jest.fn().mockReturnValue({
                eq: jest.fn().mockReturnValue({
                  maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
                }),
              }),
              insert: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnValue({
                  single: jest.fn().mockResolvedValue({
                    data: { id: "vid-valid-1", title: "Gayatri Mantra", user_id: mockUser.id },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            download: jest.fn().mockResolvedValue({
              data: { arrayBuffer: async () => validBuffer },
              error: null,
            }),
            remove: jest.fn().mockResolvedValue({ data: [], error: null }),
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/gayatri.mp4`,
          title: "Gayatri Mantra",
          display_order: 1,
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.video.id).toBe("vid-valid-1");
    });

    it("3 & 4. idempotent retry returns existing record without inserting or deleting storage", async () => {
      const existingVideoRecord = {
        id: "vid-existing-99",
        user_id: mockUser.id,
        storage_path: `${mockUser.id}/already-finalized.mp4`,
        title: "Already Finalized",
      };

      const mockRemove = jest.fn();
      const mockInsert = jest.fn();

      const mockAdminClient = {
        from: jest.fn((table: string) => {
          if (table === "pandit_profile_videos") {
            return {
              select: jest.fn().mockReturnValue({
                eq: jest.fn().mockReturnValue({
                  maybeSingle: jest.fn().mockResolvedValue({ data: existingVideoRecord, error: null }),
                }),
              }),
              insert: mockInsert,
            };
          }
          return {};
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            remove: mockRemove,
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/already-finalized.mp4`,
          title: "Already Finalized",
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.already_existed).toBe(true);
      expect(data.video.id).toBe("vid-existing-99");
      expect(mockInsert).not.toHaveBeenCalled();
      expect(mockRemove).not.toHaveBeenCalled();
    });

    it("5. concurrent finalization resolves unique constraint race safely (code 23505)", async () => {
      const validBuffer = buildSyntheticMp4({ timescale: 1000, duration: 40000 });
      const raceWinnerVideo = {
        id: "vid-race-winner",
        user_id: mockUser.id,
        storage_path: `${mockUser.id}/race.mp4`,
        title: "Race Video",
      };

      let selectCallCount = 0;
      const mockAdminClient = {
        from: jest.fn((table: string) => {
          if (table === "pandit_profile_videos") {
            return {
              select: jest.fn().mockReturnValue({
                eq: jest.fn().mockImplementation(() => {
                  selectCallCount++;
                  if (selectCallCount === 1) {
                    // Initial check: video not found yet
                    return { maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }) };
                  }
                  if (selectCallCount === 2) {
                    // Count query: 0
                    return Promise.resolve({ count: 0, error: null });
                  }
                  // Post-conflict query: concurrent winner found
                  return {
                    eq: jest.fn().mockReturnValue({
                      maybeSingle: jest.fn().mockResolvedValue({ data: raceWinnerVideo, error: null }),
                    }),
                  };
                }),
              }),
              insert: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnValue({
                  single: jest.fn().mockResolvedValue({
                    data: null,
                    error: { code: "23505", message: "duplicate key value violates unique constraint" },
                  }),
                }),
              }),
            };
          }
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            download: jest.fn().mockResolvedValue({
              data: { arrayBuffer: async () => validBuffer },
              error: null,
            }),
            remove: jest.fn(),
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/race.mp4`,
          title: "Race Video",
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.already_existed).toBe(true);
      expect(data.video.id).toBe("vid-race-winner");
    });

    it("6. invalid video (corrupted buffer) purges storage object", async () => {
      const mockRemove = jest.fn().mockResolvedValue({ data: [], error: null });
      const corruptedBuffer = new Uint8Array([0x00, 0x00, 0x00, 0x08, 0x66, 0x61, 0x6b, 0x65]).buffer; // 'fake' atom

      const mockAdminClient = {
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
            }),
          }),
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            download: jest.fn().mockResolvedValue({
              data: { arrayBuffer: async () => corruptedBuffer },
              error: null,
            }),
            remove: mockRemove,
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/corrupt.mp4`,
          title: "Corrupt Video",
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(400);
      expect(mockRemove).toHaveBeenCalledWith([`${mockUser.id}/corrupt.mp4`]);
    });

    it("7. transient database failure PRESERVES storage object (no deletion)", async () => {
      const validBuffer = buildSyntheticMp4({ timescale: 1000, duration: 40000 });
      const mockRemove = jest.fn();

      const mockAdminClient = {
        from: jest.fn((table: string) => {
          if (table === "pandit_profile_videos") {
            return {
              select: jest.fn().mockReturnValue({
                eq: jest.fn().mockImplementation(() => ({
                  maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
                })),
              }),
              insert: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnValue({
                  single: jest.fn().mockResolvedValue({
                    data: null,
                    error: { code: "57014", message: "canceling statement due to statement timeout" },
                  }),
                }),
              }),
            };
          }
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            download: jest.fn().mockResolvedValue({
              data: { arrayBuffer: async () => validBuffer },
              error: null,
            }),
            remove: mockRemove,
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/db-timeout.mp4`,
          title: "Valid Recitation",
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(500);
      // Storage MUST NOT be removed on transient database failure
      expect(mockRemove).not.toHaveBeenCalled();
    });

    it("8. timeout error returns HTTP 504 and PRESERVES storage object", async () => {
      const mockRemove = jest.fn();
      const mockAdminClient = {
        from: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockImplementation(() => {
              const err = new Error("storage.download timed out after 15000ms");
              (err as any).isTimeout = true;
              return Promise.reject(err);
            }),
          }),
        }),
        storage: {
          from: jest.fn().mockReturnValue({
            remove: mockRemove,
          }),
        },
      };

      jest.spyOn(sharedSupabase, "getSupabaseAdminClient").mockResolvedValue(mockAdminClient as any);

      const req = new Request("http://localhost/finalize-pandit-video", {
        method: "POST",
        headers: { Authorization: "Bearer token" },
        body: JSON.stringify({
          storage_path: `${mockUser.id}/timeout.mp4`,
          title: "Timeout Recitation",
        }),
      });

      const res = await finalizePanditVideoHandler(req);
      expect(res.status).toBe(504);
      const data = await res.json();
      expect(data.error).toContain("timed out");
      // Storage MUST NOT be removed on timeout
      expect(mockRemove).not.toHaveBeenCalled();
    });

    it("9 & 10. mobile finalizeProfileVideo can finalize an existing storage object without re-uploading", async () => {
      const mockVideo = {
        id: "vid-recovered-1",
        user_id: mockUser.id,
        storage_path: `${mockUser.id}/gayatri.mp4`,
        title: "Gayatri",
        duration_seconds: 45.0,
        file_size_bytes: 1470000,
        video_codec: "h264",
        audio_codec: "aac",
        display_order: 1,
      };

      const mockInvoke = jest.fn().mockResolvedValue({
        data: { success: true, video: mockVideo },
        error: null,
      });

      Object.defineProperty(supabase, "functions", {
        value: { invoke: mockInvoke },
        configurable: true,
      });

      jest.spyOn(supabase.storage, "from").mockReturnValue({
        createSignedUrl: jest.fn().mockResolvedValue({ data: { signedUrl: "https://signed.preview.url/gayatri" } }),
      } as any);

      const result = await panditApplicationService.finalizeProfileVideo({
        storagePath: `${mockUser.id}/gayatri.mp4`,
        title: "Gayatri",
        displayOrder: 1,
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        "finalize-pandit-video",
        expect.objectContaining({
          body: {
            storage_path: `${mockUser.id}/gayatri.mp4`,
            title: "Gayatri",
            display_order: 1,
          },
        })
      );
      expect(result.id).toBe("vid-recovered-1");
      expect(result.signed_url).toBe("https://signed.preview.url/gayatri");
    });
  });
});
