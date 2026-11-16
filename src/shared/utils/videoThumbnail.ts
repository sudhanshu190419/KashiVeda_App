// src/shared/utils/videoThumbnail.ts
import { NativeModules } from "react-native";

export interface ThumbnailOptions {
  timeMs?: number;
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  throwOnError?: boolean;
}

export interface ThumbnailResult {
  path: string;
  width: number;
  height: number;
  size: number;
}

/**
 * Extracts a representative frame around the first second of playback (clamped for short videos),
 * preserves orientation and aspect ratio, compresses to JPEG (< 300 KB), and saves to cache.
 */
export async function extractVideoThumbnail(
  videoUri: string,
  options?: ThumbnailOptions
): Promise<ThumbnailResult | null> {
  if (!videoUri) return null;

  try {
    const videoThumbnailModule = NativeModules?.VideoThumbnailModule;
    if (videoThumbnailModule && typeof videoThumbnailModule.getThumbnail === "function") {
      const result = await videoThumbnailModule.getThumbnail(videoUri, {
        timeMs: options?.timeMs ?? 1000,
        maxWidth: options?.maxWidth ?? 640,
        maxHeight: options?.maxHeight ?? 640,
        quality: options?.quality ?? 80,
      });

      if (result && result.path) {
        return result as ThumbnailResult;
      }
    } else if (options?.throwOnError) {
      const unavailErr: any = new Error("VideoThumbnailModule native module is not registered or available in runtime.");
      unavailErr.code = "MODULE_UNAVAILABLE";
      throw unavailErr;
    }
  } catch (err: any) {
    console.warn("[videoThumbnail] Extraction error:", err?.message || err);
    if (options?.throwOnError) {
      throw err;
    }
  }

  return null;
}

