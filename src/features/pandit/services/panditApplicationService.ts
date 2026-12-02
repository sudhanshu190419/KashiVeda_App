// src/features/pandit/services/panditApplicationService.ts
import { supabase } from "../../../infrastructure/supabase/client.ts";
import {
  AvailablePujaService,
  PanditApplication,
  PanditApplicationDocument,
  PanditApplicationDocumentType,
  PanditProfileVideo,
  BackfillProgressInfo,
  BackfillSummary,
} from "../types/application.ts";
import {
  validateProfilePhotoFile,
  validatePanditVideoFile,
  compressAndResizeProfilePhoto,
  PHOTO_MAX_FINAL_BYTES,
  PANDIT_MAX_VIDEOS,
} from "../../../shared/utils/mediaValidation.ts";
import { extractVideoThumbnail } from "../../../shared/utils/videoThumbnail.ts";


export const panditApplicationService = {
  /**
   * Fetches the current user's latest Pandit application.
   */
  async fetchMyApplication(userId: string): Promise<PanditApplication | null> {
    try {
      const { data, error } = await supabase
        .from("pandit_applications")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        console.warn("Error fetching pandit application:", error.message);
        return null;
      }

      return data as PanditApplication | null;
    } catch (err) {
      console.warn("Unexpected error fetching pandit application:", err);
      return null;
    }
  },

  /**
   * Saves or updates a draft application.
   */
  async saveDraftApplication(
    userId: string,
    data: Partial<PanditApplication>
  ): Promise<PanditApplication> {
    const payload = {
      user_id: userId,
      full_name: data.full_name?.trim() || "",
      date_of_birth: data.date_of_birth || null,
      phone: data.phone?.trim() || null,
      email: data.email?.trim() || null,
      bio: data.bio?.trim() || null,
      years_experience: typeof data.years_experience === "number" ? data.years_experience : 0,
      languages: data.languages || [],
      vedic_tradition: data.vedic_tradition?.trim() || null,
      primary_city: data.primary_city?.trim() || "",
      base_address: data.base_address?.trim() || null,
      base_latitude: typeof data.base_latitude === "number" ? data.base_latitude : null,
      base_longitude: typeof data.base_longitude === "number" ? data.base_longitude : null,
      service_radius_km: data.service_radius_km || 25,
      selected_puja_ids: data.selected_puja_ids || [],
      puja_prices: data.puja_prices || {},
      kundli_enabled: Boolean(data.kundli_enabled),
      kundli_price: data.kundli_enabled && typeof data.kundli_price === "number" ? data.kundli_price : null,
      kundli_turnaround_days:
        data.kundli_enabled && typeof data.kundli_turnaround_days === "number"
          ? data.kundli_turnaround_days
          : null,
      service_modes: data.service_modes || ["in_person"],
      selected_temple_ids: data.selected_temple_ids || [],
      temple_offerings: data.temple_offerings || {},
      documents: data.documents || [],
      status: "draft",
      reviewed_by: null,
      reviewed_at: null,
      rejection_reason: null,
      approved_at: null,
      updated_at: new Date().toISOString(),
    };

    if (data.id) {
      const { data: updated, error } = await supabase
        .from("pandit_applications")
        .update(payload)
        .eq("id", data.id)
        .eq("user_id", userId)
        .select()
        .single();

      if (error) {
        throw new Error(error.message || "Failed to update draft application");
      }
      return updated as PanditApplication;
    } else {
      const { data: created, error } = await supabase
        .from("pandit_applications")
        .insert([payload])
        .select()
        .single();

      if (error) {
        throw new Error(error.message || "Failed to create draft application");
      }
      return created as PanditApplication;
    }
  },

  /**
   * Submits an application for administrative review via authoritative RPC.
   */
  async submitApplication(applicationId: string): Promise<PanditApplication> {
    const { error: rpcErr } = await supabase.rpc(
      "submit_pandit_application",
      { p_application_id: applicationId }
    );

    if (rpcErr) {
      throw new Error(rpcErr.message || "Failed to submit application for review");
    }

    // Fetch the updated application row
    const { data: updated, error: fetchErr } = await supabase
      .from("pandit_applications")
      .select("*")
      .eq("id", applicationId)
      .single();

    if (fetchErr || !updated) {
      throw new Error("Application submitted but failed to refresh status");
    }

    return updated as PanditApplication;
  },

  /**
   * Uploads an onboarding document to the private pandit-documents bucket.
   * Path convention: applications/{user_id}/{document_type}_{timestamp}_{random}_{filename}
   */
  async uploadDocument(
    userId: string,
    documentType: PanditApplicationDocumentType,
    file: { uri: string; name?: string | null; type?: string | null; size?: number | null }
  ): Promise<PanditApplicationDocument> {
    if (!userId || typeof userId !== "string" || userId.trim() === "" || userId === "temp") {
      throw new Error("Authenticated user ID is required for document upload.");
    }
    if (!file || !file.uri) {
      throw new Error("Invalid file: URI is required");
    }

    const MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

    // 1. Pre-check file size if exposed by document picker (>10MB limit).
    // Note: We do NOT reject size <= 0 or undefined at this stage because Android SAF virtual/cloud
    // providers (e.g. Google Drive, OneDrive) may report size as 0 or undefined before local streaming.
    // The authoritative file size is validated below on the actual ArrayBuffer.
    if (typeof file.size === "number" && file.size > MAX_SIZE_BYTES) {
      throw new Error(
        `File size exceeds 10MB limit (size: ${(file.size / (1024 * 1024)).toFixed(1)}MB)`
      );
    }

    // 2. Validate extension and MIME type
    const rawFileName = file.name || "";
    const rawExtension = (rawFileName.split(".").pop() || "").toLowerCase();
    const allowedExtensions = ["pdf", "jpg", "jpeg", "png", "webp"];

    // Explicit HEIC/HEIF check: Supabase Storage bucket 'pandit-documents' strictly restricts
    // allowed MIME types to PDF, JPG, PNG, and WEBP. Reject HEIC early with actionable guidance.
    if (
      rawExtension === "heic" ||
      rawExtension === "heif" ||
      file.type === "image/heic" ||
      file.type === "image/heif"
    ) {
      throw new Error(
        "HEIC/HEIF photo format is not supported. Please select or convert your document to PDF, JPG, PNG, or WEBP."
      );
    }

    if (rawFileName.includes(".") && !allowedExtensions.includes(rawExtension)) {
      throw new Error(
        `Invalid file type: ${rawFileName}. Allowed formats: PDF, JPG, PNG, WEBP`
      );
    }

    const allowedMimeTypes = [
      "application/pdf",
      "image/jpeg",
      "image/jpg",
      "image/png",
      "image/webp",
    ];

    if (file.type && file.type !== "application/octet-stream" && !allowedMimeTypes.includes(file.type.toLowerCase())) {
      throw new Error(
        `Invalid MIME type: ${file.type}. Allowed formats: PDF, JPG, PNG, WEBP`
      );
    }

    // If no valid extension found from filename, infer from MIME type
    let effectiveExt = rawExtension;
    if (!allowedExtensions.includes(effectiveExt)) {
      if (file.type === "application/pdf") effectiveExt = "pdf";
      else if (file.type === "image/png") effectiveExt = "png";
      else if (file.type === "image/webp") effectiveExt = "webp";
      else if (file.type === "image/jpeg" || file.type === "image/jpg") effectiveExt = "jpg";
      else {
        throw new Error("Could not determine valid document format. Allowed formats: PDF, JPG, PNG, WEBP");
      }
    }

    // 3. Read the file into ArrayBuffer using React Native-compatible fetch
    let response: Response;
    try {
      response = await fetch(file.uri);
    } catch {
      throw new Error(
        "Could not read the selected file from the document provider. If using cloud storage (e.g. Google Drive), please ensure the file is downloaded locally or try again."
      );
    }

    if (!response.ok) {
      throw new Error(`Failed to read document from provider: HTTP ${response.status}`);
    }

    let arrayBuffer: ArrayBuffer;
    try {
      arrayBuffer = await response.arrayBuffer();
    } catch {
      throw new Error("Failed to process document content. Please try another file.");
    }

    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      throw new Error("Selected file is empty (0 bytes). Please choose a valid file.");
    }
    if (arrayBuffer.byteLength > MAX_SIZE_BYTES) {
      throw new Error(
        `File size exceeds 10MB limit (size: ${(arrayBuffer.byteLength / (1024 * 1024)).toFixed(1)}MB)`
      );
    }

    // 4. Construct sanitized collision-resistant storage path
    const sanitizedBase = (file.name || `document.${effectiveExt}`)
      .replace(/[^a-zA-Z0-9._-]/g, "_");
    const randomSuffix = Math.random().toString(36).substring(2, 8);
    const storagePath = `applications/${userId}/${documentType}_${Date.now()}_${randomSuffix}_${sanitizedBase}`;

    // 5. Determine resolved MIME type for upload
    let contentType = file.type || "application/octet-stream";
    if (effectiveExt === "pdf") contentType = "application/pdf";
    else if (effectiveExt === "jpg" || effectiveExt === "jpeg") contentType = "image/jpeg";
    else if (effectiveExt === "png") contentType = "image/png";
    else if (effectiveExt === "webp") contentType = "image/webp";

    // 6. Upload binary ArrayBuffer to private 'pandit-documents' bucket
    const { error: uploadError } = await supabase.storage
      .from("pandit-documents")
      .upload(storagePath, arrayBuffer, {
        contentType,
        upsert: false,
      });

    if (uploadError) {
      throw new Error(`Upload failed: ${uploadError.message}`);
    }

    return {
      document_type: documentType,
      storage_path: storagePath,
      original_name: file.name || sanitizedBase,
      uploaded_at: new Date().toISOString(),
    };
  },

  /**
   * Safely deletes an onboarding document from the private pandit-documents bucket.
   * Enforces that the storagePath belongs to applications/{userId}/ to protect applicant isolation.
   */
  async deleteDocument(userId: string, storagePath: string): Promise<void> {
    if (!userId || typeof userId !== "string" || userId.trim() === "" || userId === "temp") {
      throw new Error("Authenticated user ID is required for document deletion.");
    }
    if (!storagePath || typeof storagePath !== "string") {
      throw new Error("Storage path is required for document deletion.");
    }

    const expectedPrefix = `applications/${userId}/`;
    if (!storagePath.startsWith(expectedPrefix)) {
      throw new Error("Unauthorized: Document does not belong to the authenticated applicant.");
    }

    const { error } = await supabase.storage
      .from("pandit-documents")
      .remove([storagePath]);

    if (error) {
      throw new Error(`Failed to delete document from storage: ${error.message}`);
    }
  },

  /**
   * Uploads and sets the Pandit's profile photo in public 'profile-images' bucket
   * and persists the URL to profiles.avatar_url.
   */
  async uploadProfilePhoto(
    userId: string,
    file: { uri: string; name?: string; type?: string; size?: number }
  ): Promise<string> {
    if (!userId) {
      throw new Error("Authenticated user ID is required for photo upload.");
    }
    if (!file || !file.uri) {
      throw new Error("Image file URI is required.");
    }

    const validation = validateProfilePhotoFile(file);
    if (!validation.isValid) {
      throw new Error(validation.error || "Invalid image file.");
    }

    // Compress and resize original photo (up to 25 MB) down to <= 5 MB and max 1200x1200px
    const compressed = await compressAndResizeProfilePhoto(file.uri);

    if (compressed.byteLength > PHOTO_MAX_FINAL_BYTES) {
      throw new Error(
        `Final photo file size (${(compressed.byteLength / (1024 * 1024)).toFixed(1)} MB) exceeds 5 MB limit. Please select a smaller photo.`
      );
    }

    const storagePath = `${userId}/${Date.now()}_avatar.jpg`;

    const { error: uploadError } = await supabase.storage
      .from("profile-images")
      .upload(storagePath, compressed.buffer, {
        contentType: "image/jpeg",
        upsert: true,
      });

    if (uploadError) {
      throw new Error(`Failed to upload photo to storage: ${uploadError.message}`);
    }

    const { data: urlData } = supabase.storage
      .from("profile-images")
      .getPublicUrl(storagePath);

    const publicUrl = urlData?.publicUrl;
    if (!publicUrl) {
      throw new Error("Failed to resolve public image URL from storage.");
    }

    // Update shared profile avatar_url (trg_profiles_updated_at handles updated_at automatically)
    const { error: profileErr } = await supabase
      .from("profiles")
      .update({ avatar_url: publicUrl })
      .eq("id", userId);

    if (profileErr) {
      throw new Error(`Failed to update profile avatar: ${profileErr.message}`);
    }

    return publicUrl;
  },

  /**
   * Fetches the Pandit's uploaded profile videos with short-lived signed streaming URLs.
   */
  async fetchProfileVideos(userId: string): Promise<PanditProfileVideo[]> {
    if (!userId) return [];

    const { data, error } = await supabase
      .from("pandit_profile_videos")
      .select("*")
      .eq("user_id", userId)
      .order("display_order", { ascending: true })
      .order("created_at", { ascending: true });

    if (error) {
      console.warn("Could not load pandit profile videos:", error.message);
      return [];
    }

    const videos = (data || []) as PanditProfileVideo[];

    // Generate signed URLs for private streaming
    const resolvedVideos = await Promise.all(
      videos.map(async (v) => {
        try {
          const { data: signData } = await supabase.storage
            .from("pandit-videos")
            .createSignedUrl(v.storage_path, 3600);
          return {
            ...v,
            signed_url: signData?.signedUrl || undefined,
          };
        } catch {
          return v;
        }
      })
    );

    return resolvedVideos;
  },

  /**
   * Validates duration (<= 90s) & file size (<= 45MB), uploads to 'pandit-videos' bucket,
   * and persists metadata to public.pandit_profile_videos.
   */
  async uploadProfileVideo(params: {
    userId: string;
    file: { uri: string; name?: string; type?: string; size?: number };
    title: string;
    displayOrder?: number;
  }): Promise<PanditProfileVideo> {
    const { userId, file, title, displayOrder = 1 } = params;

    if (!userId) {
      throw new Error("Authenticated user ID is required for video upload.");
    }
    if (!file || !file.uri) {
      throw new Error("Video file URI is required.");
    }
    const cleanTitle = (title || "").trim();
    if (cleanTitle.length < 2 || cleanTitle.length > 120) {
      throw new Error("Video title must be between 2 and 120 characters.");
    }

    // Check existing count
    const { count, error: countErr } = await supabase
      .from("pandit_profile_videos")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);

    if (countErr) {
      throw new Error(`Failed to verify video limit: ${countErr.message}`);
    }
    if ((count || 0) >= PANDIT_MAX_VIDEOS) {
      throw new Error(`Maximum ${PANDIT_MAX_VIDEOS} profile videos allowed per Pandit.`);
    }

    // Read video buffer for duration and metadata validation
    const response = await fetch(file.uri);
    if (!response.ok) {
      throw new Error(`Failed to read video file: HTTP ${response.status}`);
    }
    const arrayBuffer = await response.arrayBuffer();

    // Comprehensive validation (format, size <= 45MB, duration <= 90s, codecs)
    const validation = validatePanditVideoFile(file, arrayBuffer);
    if (!validation.isValid) {
      throw new Error(validation.error || "Video validation failed.");
    }

    const globalCrypto = typeof globalThis !== "undefined" ? (globalThis as any).crypto : null;
    const videoId =
      globalCrypto && typeof globalCrypto.randomUUID === "function"
        ? globalCrypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const storagePath = `${userId}/${videoId}.mp4`;

    // Upload to private pandit-videos bucket
    const { error: uploadError } = await supabase.storage
      .from("pandit-videos")
      .upload(storagePath, arrayBuffer, {
        contentType: "video/mp4",
        upsert: false,
      });

    if (uploadError) {
      throw new Error(`Failed to upload video to secure storage: ${uploadError.message}`);
    }

    // Generate representative thumbnail from video file (1.0s or clamped for short videos)
    let posterPath: string | undefined = undefined;
    try {
      const thumb = await extractVideoThumbnail(file.uri, {
        timeMs: 1000,
        maxWidth: 640,
        maxHeight: 640,
        quality: 80,
      });

      if (thumb?.path) {
        const thumbResp = await fetch(thumb.path);
        if (thumbResp.ok) {
          const thumbBuffer = await thumbResp.arrayBuffer();
          const candidatePosterPath = `${userId}/${videoId}_thumb.jpg`;
          const { error: thumbUploadErr } = await supabase.storage
            .from("pandit-videos")
            .upload(candidatePosterPath, thumbBuffer, {
              contentType: "image/jpeg",
              upsert: false,
            });

          if (!thumbUploadErr) {
            posterPath = candidatePosterPath;
          } else {
            console.warn("[uploadProfileVideo] Thumbnail upload warning:", thumbUploadErr.message);
          }
        }
      }
    } catch (thumbErr) {
      console.warn("[uploadProfileVideo] Thumbnail generation failed (continuing video finalization):", thumbErr);
    }

    // Authoritative server-side validation and database persistence via Edge Function
    try {
      return await this.finalizeProfileVideo({
        storagePath,
        title: cleanTitle,
        displayOrder,
        posterPath,
      });
    } catch (finalizeErr: any) {
      const status = finalizeErr.status || finalizeErr?.context?.status;
      const isSubstantive = status === 400;

      if (isSubstantive) {
        // Substantive invalid file rejection: clean up orphaned storage object(s)
        const toClean = [storagePath, posterPath].filter(Boolean) as string[];
        await supabase.storage.from("pandit-videos").remove(toClean);
      } else {
        // Transient error (504, 500, network error): PRESERVE the storage object for retry
        finalizeErr.storagePath = storagePath;
        finalizeErr.posterPath = posterPath;
        finalizeErr.canRetryFinalization = true;
      }
      throw finalizeErr;
    }
  },

  /**
   * Authoritatively finalizes an existing uploaded storage video via the Edge Function.
   * Does NOT upload binary again. Can be used for recovery or retrying failed finalization.
   */
  async finalizeProfileVideo(params: {
    storagePath: string;
    title: string;
    displayOrder?: number;
    posterPath?: string | null;
  }): Promise<PanditProfileVideo> {
    const { storagePath, title, displayOrder = 1, posterPath } = params;
    const cleanTitle = (title || "").trim();

    const { data: finalizeData, error: finalizeError } = await supabase.functions.invoke(
      "finalize-pandit-video",
      {
        body: {
          storage_path: storagePath,
          title: cleanTitle,
          display_order: displayOrder,
          ...(posterPath ? { poster_path: posterPath } : {}),
        },
      }
    );

    if (finalizeError || !finalizeData?.video) {
      const errMsg =
        finalizeData?.error || finalizeError?.message || "Failed to finalize video on server.";
      const err = new Error(errMsg);
      (err as any).storagePath = storagePath;
      (err as any).posterPath = posterPath;
      (err as any).status = finalizeError?.context?.status;
      throw err;
    }

    const inserted = finalizeData.video as PanditProfileVideo;

    // Obtain signed URL for immediate preview
    const { data: signData } = await supabase.storage
      .from("pandit-videos")
      .createSignedUrl(storagePath, 3600);

    let posterUrl: string | undefined = undefined;
    const targetPoster = inserted.poster_path || posterPath;
    if (targetPoster) {
      const { data: signPoster } = await supabase.storage
        .from("pandit-videos")
        .createSignedUrl(targetPoster, 3600);
      posterUrl = signPoster?.signedUrl;
    }

    return {
      ...inserted,
      signed_url: signData?.signedUrl || undefined,
      poster_url: posterUrl,
    };
  },

  /**
   * Deletes a profile video from database and storage bucket.
   */
  async deleteProfileVideo(
    videoId: string,
    storagePath: string,
    userId: string,
    posterPath?: string | null
  ): Promise<void> {
    if (!videoId || !userId) return;

    // Delete record from database
    const { error: dbError } = await supabase
      .from("pandit_profile_videos")
      .delete()
      .eq("id", videoId)
      .eq("user_id", userId);

    if (dbError) {
      throw new Error(`Failed to delete video record: ${dbError.message}`);
    }

    // Delete file(s) from storage
    const toDelete = [storagePath, posterPath].filter(Boolean) as string[];
    if (toDelete.length > 0) {
      await supabase.storage.from("pandit-videos").remove(toDelete);
    }
  },

  /**
   * Safe, idempotent one-time recovery mechanism for existing Pandit videos where poster_path is NULL.
   * Downloads existing MP4 from private storage into temporary file via signed URL,
   * invokes native thumbnail extractor, uploads JPEG to pandit-videos, updates poster_path,
   * and verifies persistence.
   */
  async backfillMissingVideoThumbnails(
    userId: string,
    onProgress?: (progress: BackfillProgressInfo) => void
  ): Promise<BackfillSummary> {
    if (!userId) {
      throw new Error("User ID is required for thumbnail backfill.");
    }

    // 1. Fetch current profile videos for this Pandit
    const { data: videos, error: fetchErr } = await supabase
      .from("pandit_profile_videos")
      .select("id, user_id, storage_path, poster_path, title, duration_seconds, display_order")
      .eq("user_id", userId)
      .order("display_order", { ascending: true });

    if (fetchErr) {
      throw new Error(`Failed to fetch profile videos for backfill: ${fetchErr.message}`);
    }

    const allVideos = videos || [];
    const summary: BackfillSummary = {
      total: allVideos.length,
      processed: 0,
      succeeded: 0,
      skipped: 0,
      failed: 0,
      items: [],
    };

    for (let i = 0; i < allVideos.length; i++) {
      const v = allVideos[i];

      // Idempotency check: Skip if video already has a valid poster_path
      if (v.poster_path && v.poster_path.trim().length > 0) {
        summary.skipped++;
        summary.items.push({
          videoId: v.id,
          title: v.title,
          posterPath: v.poster_path,
          status: "SKIPPED",
        });
        onProgress?.({
          videoId: v.id,
          title: v.title,
          step: "SKIPPED",
          index: i + 1,
          total: allVideos.length,
        });
        continue;
      }

      summary.processed++;
      onProgress?.({
        videoId: v.id,
        title: v.title,
        step: "STARTING",
        index: i + 1,
        total: allVideos.length,
      });

      try {
        // Step 2: Obtain short-lived signed URL for download/extraction
        onProgress?.({
          videoId: v.id,
          title: v.title,
          step: "DOWNLOADING",
          index: i + 1,
          total: allVideos.length,
        });

        const { data: signData, error: signErr } = await supabase.storage
          .from("pandit-videos")
          .createSignedUrl(v.storage_path, 300);

        if (signErr || !signData?.signedUrl) {
          const dlErr: any = new Error(
            `Failed to generate signed URL for video download: ${signErr?.message || "Unknown error"}`
          );
          dlErr.code = "DOWNLOAD_FAILED";
          throw dlErr;
        }

        // Step 3 & 4: Invoke native thumbnail extractor on the signed URL
        onProgress?.({
          videoId: v.id,
          title: v.title,
          step: "EXTRACTING",
          index: i + 1,
          total: allVideos.length,
        });

        const thumb = await extractVideoThumbnail(signData.signedUrl, {
          timeMs: 1000,
          maxWidth: 640,
          maxHeight: 640,
          quality: 80,
          throwOnError: true,
        });

        if (!thumb?.path) {
          const extractErr: any = new Error(`Native thumbnail extraction returned null for video: ${v.title}`);
          extractErr.code = "EXTRACTION_FAILED";
          throw extractErr;
        }

        // Step 5: Read extracted JPEG from local file
        const thumbResp = await fetch(thumb.path);
        if (!thumbResp.ok) {
          const readErr: any = new Error(`Failed to read extracted thumbnail from local cache (${thumbResp.status})`);
          readErr.code = "EXTRACTION_FAILED";
          throw readErr;
        }
        const thumbBuffer = await thumbResp.arrayBuffer();

        // Step 6: Upload to private pandit-videos bucket
        onProgress?.({
          videoId: v.id,
          title: v.title,
          step: "UPLOADING",
          index: i + 1,
          total: allVideos.length,
        });

        const targetPosterPath = `${v.user_id}/${v.id}_thumb.jpg`;
        const { error: uploadErr } = await supabase.storage
          .from("pandit-videos")
          .upload(targetPosterPath, thumbBuffer, {
            contentType: "image/jpeg",
            upsert: true,
          });

        if (uploadErr) {
          const upErr: any = new Error(`Failed to upload thumbnail to storage: ${uploadErr.message}`);
          upErr.code = "STORAGE_UPLOAD_FAILED";
          throw upErr;
        }

        // Step 7: Update database record with poster_path (try direct update under RLS, fallback to Edge Function)
        onProgress?.({
          videoId: v.id,
          title: v.title,
          step: "UPDATING_DB",
          index: i + 1,
          total: allVideos.length,
        });

        const { error: updateErr } = await supabase
          .from("pandit_profile_videos")
          .update({ poster_path: targetPosterPath })
          .eq("id", v.id)
          .eq("user_id", userId);

        if (updateErr) {
          // Fallback to authoritative Edge Function
          await this.finalizeProfileVideo({
            storagePath: v.storage_path,
            title: v.title,
            displayOrder: v.display_order,
            posterPath: targetPosterPath,
          });
        }

        // Step 8: Verify the saved path
        const { data: verified, error: verifyErr } = await supabase
          .from("pandit_profile_videos")
          .select("poster_path")
          .eq("id", v.id)
          .single();

        if (verifyErr || verified?.poster_path !== targetPosterPath) {
          const dbErr: any = new Error("Database update verification failed: poster_path does not match.");
          dbErr.code = "DATABASE_UPDATE_FAILED";
          throw dbErr;
        }

        summary.succeeded++;
        summary.items.push({
          videoId: v.id,
          title: v.title,
          posterPath: targetPosterPath,
          status: "BACKFILLED",
        });

        onProgress?.({
          videoId: v.id,
          title: v.title,
          step: "COMPLETED",
          index: i + 1,
          total: allVideos.length,
        });
      } catch (err: any) {
        summary.failed++;
        const errorCode = err?.code || (err?.message?.includes("download") ? "DOWNLOAD_FAILED" : "UNKNOWN");
        summary.items.push({
          videoId: v.id,
          title: v.title,
          posterPath: null,
          status: "FAILED",
          error: err?.message || String(err),
          errorCode,
        });

        onProgress?.({
          videoId: v.id,
          title: v.title,
          step: "FAILED",
          error: err?.message || String(err),
          errorCode,
          index: i + 1,
          total: allVideos.length,
        });
      }
    }

    return summary;
  },

  /**
   * Fetches the official Puja service catalog for service selection.

   */
  async fetchAvailablePujas(): Promise<AvailablePujaService[]> {
    try {
      const { data, error } = await supabase
        .from("puja_services")
        .select("id, name, description, default_duration_minutes, allowed_modes")
        .eq("is_active", true)
        .order("name", { ascending: true });

      if (error) {
        console.warn("Could not load puja services:", error.message);
        return [];
      }

      return (data || []).map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description || null,
        default_duration_minutes: row.default_duration_minutes || 60,
        allowed_modes: (row.allowed_modes as string[]) || ["in_person"],
      }));
    } catch {
      return [];
    }
  },
};
