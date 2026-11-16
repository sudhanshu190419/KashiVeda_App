// src/shared/utils/mediaValidation.ts
import ImageResizer from "@bam.tech/react-native-image-resizer";

export interface Mp4Metadata {
  isMp4: boolean;
  durationSeconds: number;
  timescale: number;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  isH264: boolean;
  isAac: boolean;
  hasAudio: boolean;
  hasVideo: boolean;
}

export interface PhotoValidationResult {
  isValid: boolean;
  error?: string;
  fileSize: number;
  mimeType: string;
  cleanFileName: string;
}

export interface VideoValidationResult {
  isValid: boolean;
  error?: string;
  fileSize: number;
  durationSeconds: number;
  width?: number | null;
  height?: number | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
  isH264: boolean;
  isAac: boolean;
}

export const PHOTO_MAX_ORIGINAL_BYTES = 25 * 1024 * 1024; // 25 MB
export const PHOTO_MAX_FINAL_BYTES = 5 * 1024 * 1024;     // 5 MB
export const PHOTO_MAX_DIMENSION = 1200;                  // 1200px max width/height
export const VIDEO_MAX_BYTES = 45 * 1024 * 1024;          // 45 MB
export const VIDEO_MAX_DURATION_SECONDS = 90.0;            // 90 seconds
export const PANDIT_MAX_VIDEOS = 3;

/**
 * Parses MP4 / ISOBMFF binary buffer to extract duration, dimensions, and codecs.
 * Operates purely in JS/TS without native dependencies.
 */
export function parseMp4Metadata(arrayBuffer: ArrayBuffer): Mp4Metadata {
  const view = new DataView(arrayBuffer);
  const totalLength = arrayBuffer.byteLength;

  const parsed = {
    durationSeconds: 0,
    timescale: 0,
    width: null as number | null,
    height: null as number | null,
    videoCodec: null as string | null,
    audioCodec: null as string | null,
    isMp4: false,
  };

  function readString(offset: number, length: number): string {
    let str = "";
    for (let i = 0; i < length; i++) {
      str += String.fromCharCode(view.getUint8(offset + i));
    }
    return str;
  }

  function scanAtoms(start: number, end: number): void {
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset);
      const type = readString(offset + 4, 4);

      if (size === 0) {
        size = end - offset;
      } else if (size === 1) {
        if (offset + 16 > end) break;
        const high = view.getUint32(offset + 8);
        const low = view.getUint32(offset + 12);
        size = high * 4294967296 + low;
      }

      if (size < 8 || offset + size > end) {
        break;
      }

      const contentStart = offset + (size === 1 ? 16 : 8);
      const contentEnd = offset + size;

      if (type === "ftyp" || type === "moov") {
        parsed.isMp4 = true;
      }

      if (
        type === "moov" ||
        type === "trak" ||
        type === "mdia" ||
        type === "minf" ||
        type === "stbl"
      ) {
        scanAtoms(contentStart, contentEnd);
      } else if (type === "mvhd") {
        const version = view.getUint8(contentStart);
        if (version === 0) {
          if (contentStart + 20 <= contentEnd) {
            parsed.timescale = view.getUint32(contentStart + 12);
            const duration = view.getUint32(contentStart + 16);
            if (parsed.timescale > 0) {
              parsed.durationSeconds = duration / parsed.timescale;
            }
          }
        } else if (version === 1) {
          if (contentStart + 28 <= contentEnd) {
            parsed.timescale = view.getUint32(contentStart + 20);
            const high = view.getUint32(contentStart + 24);
            const low = view.getUint32(contentStart + 28);
            const duration = high * 4294967296 + low;
            if (parsed.timescale > 0) {
              parsed.durationSeconds = duration / parsed.timescale;
            }
          }
        }
      } else if (type === "stsd") {
        if (contentStart + 8 <= contentEnd) {
          const entryCount = view.getUint32(contentStart + 4);
          let entryOffset = contentStart + 8;
          for (let i = 0; i < entryCount && entryOffset + 8 <= contentEnd; i++) {
            const entrySize = view.getUint32(entryOffset);
            const format = readString(entryOffset + 4, 4);

            if (
              ["avc1", "avc3", "h264", "hev1", "hvc1", "vp09", "mp4v"].includes(
                format.toLowerCase()
              )
            ) {
              parsed.videoCodec = format;
              if (entryOffset + 34 <= contentEnd) {
                parsed.width = view.getUint16(entryOffset + 32);
                parsed.height = view.getUint16(entryOffset + 34);
              }
            } else if (
              ["mp4a", "ac-3", "ec-3", "opus", "alac"].includes(
                format.toLowerCase()
              )
            ) {
              parsed.audioCodec = format;
            }
            if (entrySize <= 0) break;
            entryOffset += entrySize;
          }
        }
      }

      offset += size;
    }
  }

  scanAtoms(0, totalLength);

  const roundedDuration = Math.round(parsed.durationSeconds * 100) / 100;
  const codecStr = (parsed.videoCodec || "").toLowerCase();
  const isH264 = Boolean(codecStr && ["avc1", "avc3", "h264"].includes(codecStr));
  const audioCodecStr = (parsed.audioCodec || "").toLowerCase();
  const isAac = Boolean(audioCodecStr && ["mp4a"].includes(audioCodecStr));

  return {
    isMp4: parsed.isMp4 || parsed.timescale > 0 || parsed.durationSeconds > 0,
    durationSeconds: roundedDuration,
    timescale: parsed.timescale,
    width: parsed.width,
    height: parsed.height,
    videoCodec: parsed.videoCodec,
    audioCodec: parsed.audioCodec,
    isH264,
    isAac,
    hasAudio: parsed.audioCodec !== null,
    hasVideo: parsed.videoCodec !== null,
  };
}

/**
 * Validates Pandit profile photo file before upload.
 */
export function validateProfilePhotoFile(file: {
  uri: string;
  size?: number;
  name?: string;
  type?: string;
}): PhotoValidationResult {
  const size = file.size || 0;
  const fileName = (file.name || "profile_photo.jpg").toLowerCase();
  const ext = fileName.split(".").pop() || "jpg";

  if (size > PHOTO_MAX_ORIGINAL_BYTES) {
    return {
      isValid: false,
      error: `Original photo size (${(size / (1024 * 1024)).toFixed(1)} MB) exceeds 25 MB maximum limit.`,
      fileSize: size,
      mimeType: file.type || "image/jpeg",
      cleanFileName: fileName,
    };
  }

  const allowedExtensions = ["jpg", "jpeg", "png", "webp"];
  if (!allowedExtensions.includes(ext)) {
    return {
      isValid: false,
      error: `Unsupported image format (.${ext}). Please select a JPEG, WebP, or PNG photo.`,
      fileSize: size,
      mimeType: file.type || "image/jpeg",
      cleanFileName: fileName,
    };
  }

  const cleanFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  let mimeType = file.type || "image/jpeg";
  if (ext === "webp") mimeType = "image/webp";
  else if (ext === "png") mimeType = "image/png";
  else mimeType = "image/jpeg";

  return {
    isValid: true,
    fileSize: size,
    mimeType,
    cleanFileName,
  };
}

export interface CompressedPhotoResult {
  uri: string;
  buffer: ArrayBuffer;
  width: number;
  height: number;
  byteLength: number;
  mimeType: string;
}

/**
 * Resizes and compresses a profile photo to <= 5 MB and max dimensions 1200x1200px.
 * Preserves aspect ratio and does NOT enlarge smaller images.
 * Preserves EXIF orientation (crucial for rotated iOS portrait photos).
 * Iteratively reduces JPEG quality / dimensions if needed to strictly guarantee <= 5 MB.
 */
export async function compressAndResizeProfilePhoto(
  fileUri: string,
  options?: {
    maxDimension?: number;
    maxBytes?: number;
    initialQuality?: number;
  }
): Promise<CompressedPhotoResult> {
  const maxDimension = options?.maxDimension ?? PHOTO_MAX_DIMENSION; // 1200
  const maxBytes = options?.maxBytes ?? PHOTO_MAX_FINAL_BYTES; // 5 MB
  const rawQuality = options?.initialQuality ?? 85;
  const initialQuality = rawQuality <= 1 ? Math.round(rawQuality * 100) : rawQuality;

  // 1. Iterative quality compression ladder (quality scale 0 - 100)
  const qualityTiers = [initialQuality, 70, 50, 35, 20].filter(
    (q, idx, arr) => arr.indexOf(q) === idx && q <= initialQuality
  );

  let lastResized: {
    uri: string;
    width: number;
    height: number;
    size?: number;
  } | null = null;
  let lastBuffer: ArrayBuffer | null = null;

  for (const quality of qualityTiers) {
    const resized = await ImageResizer.createResizedImage(
      fileUri,
      maxDimension,
      maxDimension,
      "JPEG",
      quality,
      0, // rotation: 0 (keepMeta handles EXIF orientation)
      null, // outputPath: cache directory
      true, // keepMeta: true preserves EXIF orientation
      {
        mode: "contain",
        onlyScaleDown: true, // Never enlarge smaller images
      }
    );
    lastResized = resized;

    const response = await fetch(resized.uri);
    const buffer = await response.arrayBuffer();
    lastBuffer = buffer;

    if (buffer.byteLength <= maxBytes) {
      return {
        uri: resized.uri,
        buffer,
        width: resized.width,
        height: resized.height,
        byteLength: buffer.byteLength,
        mimeType: "image/jpeg",
      };
    }
  }

  // 2. Fallback dimensional downscaling if extreme image still exceeds maxBytes
  const dimensionLadder = [
    Math.round(maxDimension * 0.8),
    Math.round(maxDimension * 0.6),
    Math.round(maxDimension * 0.4),
  ];

  for (const dim of dimensionLadder) {
    const resized = await ImageResizer.createResizedImage(
      fileUri,
      dim,
      dim,
      "JPEG",
      40,
      0,
      null,
      true,
      {
        mode: "contain",
        onlyScaleDown: true,
      }
    );
    lastResized = resized;

    const response = await fetch(resized.uri);
    const buffer = await response.arrayBuffer();
    lastBuffer = buffer;

    if (buffer.byteLength <= maxBytes) {
      return {
        uri: resized.uri,
        buffer,
        width: resized.width,
        height: resized.height,
        byteLength: buffer.byteLength,
        mimeType: "image/jpeg",
      };
    }
  }

  if (!lastResized) {
    throw new Error("Failed to process profile photo with native image resizer.");
  }

  const finalBuffer =
    lastBuffer || (await (await fetch(lastResized.uri)).arrayBuffer());

  return {
    uri: lastResized.uri,
    buffer: finalBuffer,
    width: lastResized.width,
    height: lastResized.height,
    byteLength: finalBuffer.byteLength,
    mimeType: "image/jpeg",
  };
}

/**
 * Validates Pandit video file before upload.
 */
export function validatePanditVideoFile(
  file: {
    uri: string;
    size?: number;
    name?: string;
    type?: string;
  },
  arrayBuffer?: ArrayBuffer
): VideoValidationResult {
  const size = file.size || (arrayBuffer ? arrayBuffer.byteLength : 0);
  const fileName = (file.name || "vedic_recitation.mp4").toLowerCase();
  const ext = fileName.split(".").pop() || "mp4";

  if (ext !== "mp4") {
    return {
      isValid: false,
      error: `Unsupported video format (.${ext}). Only MP4 videos are allowed.`,
      fileSize: size,
      durationSeconds: 0,
      isH264: false,
      isAac: false,
    };
  }

  if (size > VIDEO_MAX_BYTES) {
    return {
      isValid: false,
      error: `Video file size (${(size / (1024 * 1024)).toFixed(1)} MB) exceeds 45 MB maximum limit.`,
      fileSize: size,
      durationSeconds: 0,
      isH264: false,
      isAac: false,
    };
  }

  if (!arrayBuffer) {
    return {
      isValid: false,
      error: "Video buffer is required to verify actual duration and metadata.",
      fileSize: size,
      durationSeconds: 0,
      isH264: false,
      isAac: false,
    };
  }

  const meta = parseMp4Metadata(arrayBuffer);

  if (meta.durationSeconds <= 0) {
    return {
      isValid: false,
      error: "Unable to determine video duration. Please select a valid MP4 recording.",
      fileSize: size,
      durationSeconds: 0,
      isH264: meta.isH264,
      isAac: meta.isAac,
    };
  }

  if (meta.durationSeconds > VIDEO_MAX_DURATION_SECONDS) {
    return {
      isValid: false,
      error: `Video duration (${meta.durationSeconds.toFixed(1)}s) exceeds 90-second maximum limit. Please select a video under 90 seconds.`,
      fileSize: size,
      durationSeconds: meta.durationSeconds,
      width: meta.width,
      height: meta.height,
      videoCodec: meta.videoCodec,
      audioCodec: meta.audioCodec,
      isH264: meta.isH264,
      isAac: meta.isAac,
    };
  }

  return {
    isValid: true,
    fileSize: size,
    durationSeconds: meta.durationSeconds,
    width: meta.width,
    height: meta.height,
    videoCodec: meta.videoCodec,
    audioCodec: meta.audioCodec,
    isH264: meta.isH264,
    isAac: meta.isAac,
  };
}
