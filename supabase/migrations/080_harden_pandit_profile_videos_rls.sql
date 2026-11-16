-- =============================================================================
-- Migration: 080_harden_pandit_profile_videos_rls.sql
-- Description: Hardens public.pandit_profile_videos RLS to prevent client-side bypass:
--              1. Revokes direct INSERT permissions for regular authenticated users.
--              2. Restricts INSERT policy to admins only (public.is_admin()).
--              3. Mandates that all Pandit profile video records be inserted authoritatively
--                 via the 'finalize-pandit-video' Edge Function using service_role key.
--              4. Preserves SELECT, UPDATE (title/display_order), and DELETE for owner Pandits.
-- Source of Truth: Kashi Veda Pandit Profile Media Implementation
-- Migrations 001-079 are immutable and authoritative.
-- DO NOT deploy or push to remote Supabase without explicit instruction.
-- =============================================================================

-- Restrict INSERT on public.pandit_profile_videos so clients cannot forge video duration or metadata
DROP POLICY IF EXISTS "pandit_profile_videos_insert_own" ON public.pandit_profile_videos;
CREATE POLICY "pandit_profile_videos_insert_own"
    ON public.pandit_profile_videos FOR INSERT
    WITH CHECK (
        public.is_admin()
    );

COMMENT ON POLICY "pandit_profile_videos_insert_own" ON public.pandit_profile_videos IS
'Restricts direct table insertion to administrators. Regular Pandits must finalize videos through the finalize-pandit-video Edge Function to verify binary size, duration, and ISOBMFF metadata.';

