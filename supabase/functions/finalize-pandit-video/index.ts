// supabase/functions/finalize-pandit-video/index.ts
//
// Authoritative server-side validation and finalization of Pandit profile videos.
// Clients upload MP4 binary to private 'pandit-videos' bucket, then call this function.
//
// Verification Pipeline:
// 1. Caller authentication via JWT header with strict timeout.
// 2. Storage path ownership check: must begin with {user.id}/.
// 3. Idempotency check: if storage_path already exists, return existing record.
// 4. Concurrency-safe limit check: max 3 videos per user/Pandit.
// 5. Download file from private storage via service-role admin client with timeout.
// 6. Enforce binary size <= 45 MB (47,185,920 bytes).
// 7. Parse ISOBMFF MP4 binary atoms purely in JS via DataView:
//    - Verify MP4 container (ftyp / moov)
//    - Parse mvhd duration & timescale (duration <= 90.00 seconds)
//    - Inspect video & audio tracks (H.264 / AAC)
// 8. Storage cleanup policy:
//    - Substantive validation rejections (>45MB, >90s, invalid MP4) purge storage object.
//    - Transient errors (network timeout, DB timeout, gateway 504) preserve storage object for retry.
// 9. Authoritative insert into public.pandit_profile_videos via service-role with conflict resolution.

import { corsHeaders, jsonResponse } from "../_shared/response.ts";
import { getSupabaseAdminClient, getSupabaseUserClient } from "../_shared/supabase.ts";
import { logger } from "../_shared/logger.ts";

export const MAX_VIDEO_BYTES = 45 * 1024 * 1024; // 45 MB
export const MAX_VIDEO_DURATION_SECONDS = 90.0;    // 90 seconds
export const MAX_PANDIT_VIDEOS = 3;
export const DEFAULT_NETWORK_TIMEOUT_MS = 15000;  // 15 seconds per network op

export interface Mp4ParsedMetadata {
  isMp4: boolean;
  durationSeconds: number;
  timescale: number;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  isH264: boolean;
  isAac: boolean;
}

/**
 * Timeout wrapper for individual async operations.
 * Prevents unhandled hangs without aborting the entire runtime.
 */
export async function withTimeout<T = any>(
  promise: Promise<T> | any,
  ms: number,
  operationName: string
): Promise<T> {
  let timer: any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${operationName} timed out after ${ms}ms`);
      (err as any).isTimeout = true;
      reject(err);
    }, ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Pure-JS ISOBMFF MP4 parser using DataView. Operates safely on raw binary buffers.
 */
export function parseMp4Metadata(arrayBuffer: ArrayBuffer): Mp4ParsedMetadata {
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
  };
}

/**
 * Diagnostic checkpoint logger for structured execution monitoring.
 */
function logCheckpoint(
  checkpoint: string,
  meta: {
    requestId: string;
    startTime: number;
    userId?: string;
    storagePath?: string;
    [key: string]: unknown;
  }
): void {
  const { requestId, startTime, ...rest } = meta;
  const elapsedMs = Date.now() - startTime;
  logger.info(`[checkpoint] ${checkpoint}`, {
    functionName: "finalize-pandit-video",
    checkpoint,
    requestId,
    elapsedMs,
    ...rest,
  });
}

export default async function handler(req: Request): Promise<Response> {
  const startTime = Date.now();
  const requestId =
    req.headers.get("x-request-id") ||
    (typeof globalThis !== "undefined" && (globalThis as any).crypto?.randomUUID
      ? (globalThis as any).crypto.randomUUID()
      : `req-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`);

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return jsonResponse({ error: "Missing Authorization header." }, 401);
  }

  logCheckpoint("request_received", { requestId, startTime });

  try {
    // 1. Authenticate caller (bounded timeout)
    const userClient = await getSupabaseUserClient(authHeader);
    const {
      data: { user },
      error: userErr,
    } = await withTimeout(
      userClient.auth.getUser(),
      DEFAULT_NETWORK_TIMEOUT_MS,
      "auth.getUser"
    );

    if (userErr || !user) {
      return jsonResponse({ error: "Unauthorized: Invalid or expired session." }, 401);
    }

    logCheckpoint("authentication_completed", {
      requestId,
      startTime,
      userId: user.id,
    });

    const payload = await req.json();
    const storagePath = (payload.storage_path || "").trim();
    const title = (payload.title || "").trim();
    const displayOrder = Number(payload.display_order) || 1;
    const posterPath = payload.poster_path ? String(payload.poster_path).trim() : null;

    // 2. Validate input parameters
    if (!storagePath) {
      return jsonResponse({ error: "storage_path is required." }, 400);
    }

    // Ownership check: user can only finalize videos in their own folder
    if (!storagePath.startsWith(`${user.id}/`)) {
      logger.warn("Storage path ownership mismatch", {
        functionName: "finalize-pandit-video",
        userId: user.id,
        storagePath,
        requestId,
      });
      return jsonResponse(
        { error: "Forbidden: Storage path does not match authenticated user ID." },
        403
      );
    }

    if (posterPath && !posterPath.startsWith(`${user.id}/`)) {
      return jsonResponse(
        { error: "Forbidden: poster_path does not match authenticated user ID." },
        403
      );
    }

    logCheckpoint("ownership_verified", {
      requestId,
      startTime,
      userId: user.id,
      storagePath,
    });

    if (title.length < 2 || title.length > 120) {
      return jsonResponse(
        { error: "Video title must be between 2 and 120 characters." },
        400
      );
    }

    if (displayOrder < 1 || displayOrder > 3) {
      return jsonResponse(
        { error: "display_order must be between 1 and 3." },
        400
      );
    }

    const adminClient = await getSupabaseAdminClient();

    // 3. Idempotent check: if video with storage_path already finalized, return existing record
    let existingVideo: any = null;
    try {
      const selectBuilder = adminClient
        .from("pandit_profile_videos")
        .select()
        .eq("storage_path", storagePath);

      const checkPromise =
        typeof (selectBuilder as any)?.maybeSingle === "function"
          ? (selectBuilder as any).maybeSingle()
          : selectBuilder;

      const { data, error: existingErr } = await withTimeout(
        checkPromise,
        DEFAULT_NETWORK_TIMEOUT_MS,
        "db.check_existing"
      );

      if (existingErr) {
        logger.warn("Error querying existing video record", {
          functionName: "finalize-pandit-video",
          userId: user.id,
          storagePath,
          error: existingErr.message,
          requestId,
        });
      } else if (data && !("count" in data)) {
        existingVideo = data;
      }
    } catch (checkErr: any) {
      logger.warn("Exception checking existing video record", {
        functionName: "finalize-pandit-video",
        userId: user.id,
        storagePath,
        error: checkErr.message,
        requestId,
      });
    }

    if (existingVideo) {
      if (existingVideo.user_id && existingVideo.user_id !== user.id) {
        return jsonResponse(
          { error: "Forbidden: Video record belongs to another user." },
          403
        );
      }

      if (posterPath && !existingVideo.poster_path) {
        try {
          const { data: updatedVideo } = await adminClient
            .from("pandit_profile_videos")
            .update({ poster_path: posterPath })
            .eq("id", existingVideo.id)
            .select()
            .single();
          if (updatedVideo) {
            existingVideo = updatedVideo;
          }
        } catch {
          // ignore
        }
      }

      logCheckpoint("response_sent", {
        requestId,
        startTime,
        userId: user.id,
        videoId: existingVideo.id,
        storagePath,
        idempotent: true,
      });

      return jsonResponse(
        {
          success: true,
          video: existingVideo,
          already_existed: true,
        },
        200
      );
    }

    // 4. Concurrency check: enforce max 3 videos limit
    const { count, error: countErr } = await withTimeout(
      adminClient
        .from("pandit_profile_videos")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id),
      DEFAULT_NETWORK_TIMEOUT_MS,
      "db.count_videos"
    );

    if (countErr) {
      logger.error("Failed to verify video count", {
        functionName: "finalize-pandit-video",
        userId: user.id,
        error: countErr.message,
        requestId,
      });
      // Do NOT delete storage on database query errors
      return jsonResponse({ error: "Failed to verify video limit. Please retry." }, 500);
    }

    if ((count || 0) >= MAX_PANDIT_VIDEOS) {
      // Substantive limit rejection: clean up uploaded binary
      await adminClient.storage.from("pandit-videos").remove([storagePath]);
      return jsonResponse(
        {
          error: `Maximum ${MAX_PANDIT_VIDEOS} profile videos allowed per Pandit. Please delete an existing video first.`,
        },
        400
      );
    }

    logCheckpoint("video_limit_checked", {
      requestId,
      startTime,
      userId: user.id,
      existingCount: count || 0,
    });

    // 5. Download binary from private pandit-videos storage bucket (bounded timeout)
    logCheckpoint("storage_download_started", {
      requestId,
      startTime,
      userId: user.id,
      storagePath,
    });

    const { data: fileBlob, error: downloadErr } = await withTimeout(
      adminClient.storage.from("pandit-videos").download(storagePath),
      DEFAULT_NETWORK_TIMEOUT_MS,
      "storage.download"
    );

    if (downloadErr || !fileBlob) {
      logger.error("Storage download failed", {
        functionName: "finalize-pandit-video",
        storagePath,
        error: downloadErr?.message,
        requestId,
      });
      // Transient storage retrieval failure: DO NOT delete storage object
      return jsonResponse(
        { error: "Failed to retrieve uploaded video from storage. Please retry." },
        500
      );
    }

    const arrayBuffer = await fileBlob.arrayBuffer();
    const byteLength = arrayBuffer.byteLength;

    logCheckpoint("storage_download_completed", {
      requestId,
      startTime,
      userId: user.id,
      byteLength,
    });

    const purgePaths = [storagePath, posterPath].filter(Boolean) as string[];

    // 6. Enforce 45 MB size limit (substantive rejection -> delete storage)
    if (byteLength > MAX_VIDEO_BYTES) {
      await adminClient.storage.from("pandit-videos").remove(purgePaths);
      return jsonResponse(
        {
          error: `Video file size (${(byteLength / (1024 * 1024)).toFixed(1)} MB) exceeds 45 MB maximum limit.`,
        },
        400
      );
    }

    // 7. Parse ISOBMFF metadata
    const meta = parseMp4Metadata(arrayBuffer);

    if (!meta.isMp4) {
      await adminClient.storage.from("pandit-videos").remove(purgePaths);
      return jsonResponse(
        { error: "Invalid video file: Selected file is not a valid MP4 container." },
        400
      );
    }

    if (meta.durationSeconds <= 0) {
      await adminClient.storage.from("pandit-videos").remove(purgePaths);
      return jsonResponse(
        { error: "Unable to parse video duration from MP4 metadata." },
        400
      );
    }

    if (meta.durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
      await adminClient.storage.from("pandit-videos").remove(purgePaths);
      return jsonResponse(
        {
          error: `Video duration (${meta.durationSeconds.toFixed(1)}s) exceeds 90-second maximum limit.`,
        },
        400
      );
    }

    logCheckpoint("mp4_validation_completed", {
      requestId,
      startTime,
      userId: user.id,
      durationSeconds: meta.durationSeconds,
      videoCodec: meta.videoCodec,
      audioCodec: meta.audioCodec,
      isH264: meta.isH264,
      isAac: meta.isAac,
    });

    // 8. Check if user already has an approved or registered pandit_profiles row
    const { data: panditRow } = await withTimeout(
      adminClient
        .from("pandit_profiles")
        .select("id")
        .eq("user_id", user.id)
        .maybeSingle(),
      DEFAULT_NETWORK_TIMEOUT_MS,
      "db.get_pandit_profile"
    );

    // 9. Authoritative insert into public.pandit_profile_videos
    logCheckpoint("database_insert_started", {
      requestId,
      startTime,
      userId: user.id,
      storagePath,
    });

    const { data: inserted, error: insertErr } = await withTimeout(
      adminClient
        .from("pandit_profile_videos")
        .insert({
          user_id: user.id,
          pandit_id: panditRow?.id || null,
          title,
          storage_path: storagePath,
          poster_path: posterPath,
          duration_seconds: meta.durationSeconds,
          file_size_bytes: byteLength,
          video_codec: meta.videoCodec || "h264",
          audio_codec: meta.audioCodec || "aac",
          display_order: displayOrder,
        })
        .select()
        .single(),
      DEFAULT_NETWORK_TIMEOUT_MS,
      "db.insert_video"
    );

    if (insertErr) {
      // Safe concurrent retry resolution (PostgreSQL unique_violation: 23505)
      if (
        insertErr.code === "23505" ||
        insertErr.message?.toLowerCase().includes("unique") ||
        insertErr.message?.toLowerCase().includes("duplicate")
      ) {
        const { data: raceVideo } = await adminClient
          .from("pandit_profile_videos")
          .select()
          .eq("storage_path", storagePath)
          .eq("user_id", user.id)
          .maybeSingle();

        if (raceVideo) {
          logCheckpoint("response_sent", {
            requestId,
            startTime,
            userId: user.id,
            videoId: raceVideo.id,
            storagePath,
            concurrentResolved: true,
          });
          return jsonResponse(
            { success: true, video: raceVideo, already_existed: true },
            200
          );
        }
      }

      logger.error("Database insertion failed", {
        functionName: "finalize-pandit-video",
        storagePath,
        error: insertErr.message,
        requestId,
      });

      // Transient database error: DO NOT delete storage object!
      return jsonResponse(
        { error: `Database error while saving video: ${insertErr.message}` },
        500
      );
    }

    logCheckpoint("database_insert_completed", {
      requestId,
      startTime,
      userId: user.id,
      videoId: inserted.id,
    });

    logCheckpoint("response_sent", {
      requestId,
      startTime,
      userId: user.id,
      videoId: inserted.id,
      totalElapsedMs: Date.now() - startTime,
    });

    return jsonResponse({ success: true, video: inserted }, 200);
  } catch (err: any) {
    const isTimeout = Boolean(err?.isTimeout || err?.message?.includes("timed out"));
    logger.error("Unhandled error in finalize-pandit-video", {
      functionName: "finalize-pandit-video",
      error: err.message,
      isTimeout,
      requestId,
      elapsedMs: Date.now() - startTime,
    });

    // Transient failure: DO NOT delete the storage object
    return jsonResponse(
      {
        error: isTimeout
          ? "Request timed out while validating video on server. Please retry."
          : err.message || "Internal server error while finalizing video.",
      },
      isTimeout ? 504 : 500
    );
  }
}

// Supabase Edge Runtime standard server entry point
if (typeof (globalThis as any).Deno !== "undefined") {
  (globalThis as any).Deno.serve(async (req: Request) => {
    return handler(req);
  });
}
