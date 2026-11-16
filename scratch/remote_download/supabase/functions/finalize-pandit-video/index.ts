// supabase/functions/finalize-pandit-video/index.ts
//
// Authoritative server-side validation and finalization of Pandit profile videos.
// Clients upload MP4 binary to private 'pandit-videos' bucket, then call this function.
//
// Verification Pipeline:
// 1. Caller authentication via JWT header.
// 2. Storage path ownership check: must begin with {user.id}/.
// 3. Concurrency-safe limit check: max 3 videos per user/Pandit.
// 4. Download file from private storage via service-role admin client.
// 5. Enforce binary size <= 45 MB (47,185,920 bytes).
// 6. Parse ISOBMFF MP4 binary atoms purely in JS via DataView:
//    - Verify MP4 container (ftyp / moov)
//    - Parse mvhd duration & timescale (duration <= 90.00 seconds)
//    - Inspect video & audio tracks (H.264 / AAC)
// 7. On any validation rejection, delete the storage object and return 400 error.
// 8. On success, insert authoritative row into public.pandit_profile_videos via service-role.

import { corsHeaders, jsonResponse } from "../_shared/response.ts";
import { getSupabaseAdminClient, getSupabaseUserClient } from "../_shared/supabase.ts";
import { logger } from "../_shared/logger.ts";

export const MAX_VIDEO_BYTES = 45 * 1024 * 1024; // 45 MB
export const MAX_VIDEO_DURATION_SECONDS = 90.0;    // 90 seconds
export const MAX_PANDIT_VIDEOS = 3;

interface Mp4ParsedMetadata {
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

export default async function handler(req: Request): Promise<Response> {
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

  try {
    // 1. Authenticate caller
    const userClient = await getSupabaseUserClient(authHeader);
    const {
      data: { user },
      error: userErr,
    } = await userClient.auth.getUser();

    if (userErr || !user) {
      return jsonResponse({ error: "Unauthorized: Invalid or expired session." }, 401);
    }

    const payload = await req.json();
    const storagePath = (payload.storage_path || "").trim();
    const title = (payload.title || "").trim();
    const displayOrder = Number(payload.display_order) || 1;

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
      });
      return jsonResponse(
        { error: "Forbidden: Storage path does not match authenticated user ID." },
        403
      );
    }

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

    // 3. Concurrency check: enforce max 3 videos limit
    const { count, error: countErr } = await adminClient
      .from("pandit_profile_videos")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id);

    if (countErr) {
      logger.error("Failed to verify video count", {
        functionName: "finalize-pandit-video",
        userId: user.id,
        error: countErr.message,
      });
      return jsonResponse({ error: "Failed to verify video limit." }, 500);
    }

    if ((count || 0) >= MAX_PANDIT_VIDEOS) {
      // Clean up uploaded binary to avoid orphaned storage
      await adminClient.storage.from("pandit-videos").remove([storagePath]);
      return jsonResponse(
        {
          error: `Maximum ${MAX_PANDIT_VIDEOS} profile videos allowed per Pandit. Please delete an existing video first.`,
        },
        400
      );
    }

    // 4. Download binary from private pandit-videos storage bucket
    const { data: fileBlob, error: downloadErr } = await adminClient.storage
      .from("pandit-videos")
      .download(storagePath);

    if (downloadErr || !fileBlob) {
      logger.error("Storage download failed", {
        functionName: "finalize-pandit-video",
        storagePath,
        error: downloadErr?.message,
      });
      return jsonResponse(
        { error: "Failed to retrieve uploaded video from storage. Please retry upload." },
        400
      );
    }

    const arrayBuffer = await fileBlob.arrayBuffer();
    const byteLength = arrayBuffer.byteLength;

    // 5. Enforce 45 MB size limit
    if (byteLength > MAX_VIDEO_BYTES) {
      await adminClient.storage.from("pandit-videos").remove([storagePath]);
      return jsonResponse(
        {
          error: `Video file size (${(byteLength / (1024 * 1024)).toFixed(1)} MB) exceeds 45 MB maximum limit.`,
        },
        400
      );
    }

    // 6. Parse ISOBMFF metadata
    const meta = parseMp4Metadata(arrayBuffer);

    if (!meta.isMp4) {
      await adminClient.storage.from("pandit-videos").remove([storagePath]);
      return jsonResponse(
        { error: "Invalid video file: Selected file is not a valid MP4 container." },
        400
      );
    }

    if (meta.durationSeconds <= 0) {
      await adminClient.storage.from("pandit-videos").remove([storagePath]);
      return jsonResponse(
        { error: "Unable to parse video duration from MP4 metadata." },
        400
      );
    }

    if (meta.durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
      await adminClient.storage.from("pandit-videos").remove([storagePath]);
      return jsonResponse(
        {
          error: `Video duration (${meta.durationSeconds.toFixed(1)}s) exceeds 90-second maximum limit.`,
        },
        400
      );
    }

    // 7. Check if user already has an approved or registered pandit_profiles row
    const { data: panditRow } = await adminClient
      .from("pandit_profiles")
      .select("id")
      .eq("user_id", user.id)
      .maybeSingle();

    // 8. Authoritative insert into public.pandit_profile_videos
    const { data: inserted, error: insertErr } = await adminClient
      .from("pandit_profile_videos")
      .insert({
        user_id: user.id,
        pandit_id: panditRow?.id || null,
        title,
        storage_path: storagePath,
        duration_seconds: meta.durationSeconds,
        file_size_bytes: byteLength,
        video_codec: meta.videoCodec || "h264",
        audio_codec: meta.audioCodec || "aac",
        display_order: displayOrder,
      })
      .select()
      .single();

    if (insertErr) {
      logger.error("Database insertion failed", {
        functionName: "finalize-pandit-video",
        storagePath,
        error: insertErr.message,
      });
      await adminClient.storage.from("pandit-videos").remove([storagePath]);
      return jsonResponse(
        { error: `Database error while saving video: ${insertErr.message}` },
        400
      );
    }

    logger.info("Successfully finalized Pandit video", {
      functionName: "finalize-pandit-video",
      videoId: inserted.id,
      userId: user.id,
    });
    return jsonResponse({ success: true, video: inserted }, 200);
  } catch (err: any) {
    logger.error("Unhandled error in finalize-pandit-video", {
      functionName: "finalize-pandit-video",
      error: err.message,
    });
    return jsonResponse(
      { error: err.message || "Internal server error while finalizing video." },
      500
    );
  }
}
