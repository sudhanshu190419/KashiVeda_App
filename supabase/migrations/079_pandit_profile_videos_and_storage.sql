-- =============================================================================
-- Migration: 079_pandit_profile_videos_and_storage.sql
-- Description: Additive migration for Pandit profile videos and dedicated storage:
--              1. Creates private 'pandit-videos' Supabase Storage bucket (45 MB limit, video/mp4 only).
--              2. Configures granular storage.objects RLS policies enforcing applicant/pandit
--                 ownership, admin review access, and customer read-access only for approved Pandits.
--              3. Creates normalized 'public.pandit_profile_videos' table (max 3 videos per Pandit).
--              4. Implements concurrency-safe limit trigger via advisory xact locks.
--              5. Implements automatic pandit_id synchronization trigger when applicant is approved.
--              6. Adds RPC 'get_public_pandit_videos' for customer and public discovery.
-- Source of Truth: Kashi Veda Pandit Profile Media Implementation
-- Migrations 001-078 are immutable and authoritative.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Dedicated Supabase Storage Bucket: pandit-videos (Private, 45 MB max, MP4)
-- -----------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'pandit-videos',
    'pandit-videos',
    false,
    47185920, -- 45 MB limit (45 * 1024 * 1024 bytes)
    ARRAY['video/mp4']::text[]
)
ON CONFLICT (id) DO UPDATE SET
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;


-- -----------------------------------------------------------------------------
-- 2. Storage Objects RLS Policies for pandit-videos
-- Path Convention: {user_id}/{video_id}.mp4
-- -----------------------------------------------------------------------------

-- 2.1 SELECT: Owner pandit, Admins, or Customers accessing approved Pandit videos
DROP POLICY IF EXISTS "pandit_videos_select" ON storage.objects;
CREATE POLICY "pandit_videos_select"
    ON storage.objects FOR SELECT
    USING (
        bucket_id = 'pandit-videos'
        AND (
            public.is_admin()
            OR (auth.uid() IS NOT NULL AND (storage.foldername(name))[1] = auth.uid()::text)
            OR EXISTS (
                SELECT 1
                FROM public.pandit_profiles pp
                WHERE pp.user_id::text = (storage.foldername(name))[1]
                  AND pp.verification_status = 'approved'
            )
        )
    );

-- 2.2 INSERT: Authenticated user uploading only into their own user_id folder; Admins
DROP POLICY IF EXISTS "pandit_videos_insert_own" ON storage.objects;
CREATE POLICY "pandit_videos_insert_own"
    ON storage.objects FOR INSERT
    WITH CHECK (
        bucket_id = 'pandit-videos'
        AND auth.uid() IS NOT NULL
        AND (
            public.is_admin()
            OR (storage.foldername(name))[1] = auth.uid()::text
        )
    );

-- 2.3 UPDATE: Authenticated user updating only in their own user_id folder; Admins
DROP POLICY IF EXISTS "pandit_videos_update_own" ON storage.objects;
CREATE POLICY "pandit_videos_update_own"
    ON storage.objects FOR UPDATE
    USING (
        bucket_id = 'pandit-videos'
        AND auth.uid() IS NOT NULL
        AND (
            public.is_admin()
            OR (storage.foldername(name))[1] = auth.uid()::text
        )
    )
    WITH CHECK (
        bucket_id = 'pandit-videos'
        AND auth.uid() IS NOT NULL
        AND (
            public.is_admin()
            OR (storage.foldername(name))[1] = auth.uid()::text
        )
    );

-- 2.4 DELETE: Authenticated user deleting only in their own user_id folder; Admins
DROP POLICY IF EXISTS "pandit_videos_delete_own" ON storage.objects;
CREATE POLICY "pandit_videos_delete_own"
    ON storage.objects FOR DELETE
    USING (
        bucket_id = 'pandit-videos'
        AND auth.uid() IS NOT NULL
        AND (
            public.is_admin()
            OR (storage.foldername(name))[1] = auth.uid()::text
        )
    );


-- -----------------------------------------------------------------------------
-- 3. Normalized Table: public.pandit_profile_videos
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.pandit_profile_videos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    pandit_id UUID REFERENCES public.pandit_profiles(id) ON DELETE SET NULL,
    title TEXT NOT NULL CHECK (char_length(trim(title)) >= 2 AND char_length(title) <= 120),
    storage_path TEXT NOT NULL UNIQUE,
    poster_path TEXT,
    duration_seconds NUMERIC(6,2) NOT NULL CHECK (duration_seconds > 0 AND duration_seconds <= 90.00),
    file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 47185920),
    video_codec TEXT NOT NULL DEFAULT 'h264',
    audio_codec TEXT NOT NULL DEFAULT 'aac',
    display_order INTEGER NOT NULL DEFAULT 1 CHECK (display_order BETWEEN 1 AND 3),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Trigger to maintain updated_at on pandit_profile_videos
DROP TRIGGER IF EXISTS trg_pandit_profile_videos_updated_at ON public.pandit_profile_videos;
CREATE TRIGGER trg_pandit_profile_videos_updated_at
    BEFORE UPDATE ON public.pandit_profile_videos
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- Indexes for efficient queries and joins
CREATE INDEX IF NOT EXISTS idx_pandit_profile_videos_user_id ON public.pandit_profile_videos(user_id);
CREATE INDEX IF NOT EXISTS idx_pandit_profile_videos_pandit_id ON public.pandit_profile_videos(pandit_id) WHERE pandit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pandit_profile_videos_storage_path ON public.pandit_profile_videos(storage_path);
CREATE INDEX IF NOT EXISTS idx_pandit_profile_videos_order ON public.pandit_profile_videos(user_id, display_order);


-- -----------------------------------------------------------------------------
-- 4. Concurrency-Safe 3-Video Limit Trigger
-- Enforces maximum 3 videos per user/Pandit safely with advisory xact locks
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.check_pandit_profile_videos_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_count INTEGER;
BEGIN
    -- Advisory transaction-scoped lock serializes concurrent inserts for the same user
    PERFORM pg_advisory_xact_lock(hashtext('pandit_video_limit_' || NEW.user_id::text));

    SELECT count(*) INTO v_count
    FROM public.pandit_profile_videos
    WHERE user_id = NEW.user_id
      AND id != COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

    IF v_count >= 3 THEN
        RAISE EXCEPTION 'A Pandit may have at most 3 profile videos (current: %)', v_count;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_pandit_profile_videos_limit ON public.pandit_profile_videos;
CREATE TRIGGER trg_check_pandit_profile_videos_limit
    BEFORE INSERT OR UPDATE OF user_id ON public.pandit_profile_videos
    FOR EACH ROW
    EXECUTE FUNCTION public.check_pandit_profile_videos_limit();


-- -----------------------------------------------------------------------------
-- 5. Automatic Pandit Profile Linking Trigger
-- Synchronizes pandit_id when pandit_profiles row is created or approved
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.sync_pandit_profile_videos_pandit_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    UPDATE public.pandit_profile_videos
    SET pandit_id = NEW.id,
        updated_at = now()
    WHERE user_id = NEW.user_id
      AND (pandit_id IS NULL OR pandit_id != NEW.id);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_pandit_profile_videos_pandit_id ON public.pandit_profiles;
CREATE TRIGGER trg_sync_pandit_profile_videos_pandit_id
    AFTER INSERT OR UPDATE OF id ON public.pandit_profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.sync_pandit_profile_videos_pandit_id();


-- -----------------------------------------------------------------------------
-- 6. Row Level Security on public.pandit_profile_videos
-- -----------------------------------------------------------------------------

ALTER TABLE public.pandit_profile_videos ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pandit_profile_videos TO authenticated;
GRANT SELECT ON TABLE public.pandit_profile_videos TO anon;

-- 6.1 SELECT: Owner pandit, Admins, or Customers for approved Pandits
DROP POLICY IF EXISTS "pandit_profile_videos_select" ON public.pandit_profile_videos;
CREATE POLICY "pandit_profile_videos_select"
    ON public.pandit_profile_videos FOR SELECT
    USING (
        public.is_admin()
        OR (auth.uid() IS NOT NULL AND user_id = auth.uid())
        OR EXISTS (
            SELECT 1
            FROM public.pandit_profiles pp
            WHERE pp.user_id = pandit_profile_videos.user_id
              AND pp.verification_status = 'approved'
        )
    );

-- 6.2 INSERT: Restricted to Admins only (Pandits must finalize via server Edge Function)
DROP POLICY IF EXISTS "pandit_profile_videos_insert_own" ON public.pandit_profile_videos;
CREATE POLICY "pandit_profile_videos_insert_own"
    ON public.pandit_profile_videos FOR INSERT
    WITH CHECK (
        public.is_admin()
    );

-- 6.3 UPDATE: Authenticated user for their own user_id; Admins
DROP POLICY IF EXISTS "pandit_profile_videos_update_own" ON public.pandit_profile_videos;
CREATE POLICY "pandit_profile_videos_update_own"
    ON public.pandit_profile_videos FOR UPDATE
    USING (
        public.is_admin()
        OR (auth.uid() IS NOT NULL AND user_id = auth.uid())
    )
    WITH CHECK (
        public.is_admin()
        OR (auth.uid() IS NOT NULL AND user_id = auth.uid())
    );

-- 6.4 DELETE: Authenticated user for their own user_id; Admins
DROP POLICY IF EXISTS "pandit_profile_videos_delete_own" ON public.pandit_profile_videos;
CREATE POLICY "pandit_profile_videos_delete_own"
    ON public.pandit_profile_videos FOR DELETE
    USING (
        public.is_admin()
        OR (auth.uid() IS NOT NULL AND user_id = auth.uid())
    );


-- -----------------------------------------------------------------------------
-- 7. Public Pandit Videos Query RPC: get_public_pandit_videos
-- Authoritatively returns approved videos for a given Pandit ID
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_public_pandit_videos(
    p_pandit_id UUID
)
RETURNS TABLE (
    id UUID,
    user_id UUID,
    pandit_id UUID,
    title TEXT,
    storage_path TEXT,
    poster_path TEXT,
    duration_seconds NUMERIC(6,2),
    file_size_bytes BIGINT,
    video_codec TEXT,
    audio_codec TEXT,
    display_order INTEGER,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_status public.pandit_verification_status;
    v_user_id UUID;
BEGIN
    IF p_pandit_id IS NULL THEN
        RETURN;
    END IF;

    -- Verify Pandit exists and determine approval or caller ownership
    SELECT pp.verification_status, pp.user_id
    INTO v_status, v_user_id
    FROM public.pandit_profiles pp
    WHERE pp.id = p_pandit_id;

    -- Return videos only if Pandit is approved, OR caller is the Pandit themselves, OR caller is Admin
    IF v_status = 'approved' OR (auth.uid() IS NOT NULL AND auth.uid() = v_user_id) OR public.is_admin() THEN
        RETURN QUERY
        SELECT 
            pv.id,
            pv.user_id,
            pv.pandit_id,
            pv.title,
            pv.storage_path,
            pv.poster_path,
            pv.duration_seconds,
            pv.file_size_bytes,
            pv.video_codec,
            pv.audio_codec,
            pv.display_order,
            pv.created_at
        FROM public.pandit_profile_videos pv
        WHERE pv.user_id = v_user_id
        ORDER BY pv.display_order ASC, pv.created_at ASC;
    END IF;

    RETURN;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_public_pandit_videos(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_pandit_videos(UUID) TO anon, authenticated, service_role;

