-- =============================================================================
-- Migration: 081_pandit_video_thumbnails.sql
-- Description: Additive migration extending private 'pandit-videos' bucket to allow
--              JPEG video thumbnails alongside MP4 files.
--              Existing RLS policies from 079 enforce:
--              1. Pandits can only upload/manage files in their own folder ({user_id}/*)
--              2. Admins can view/manage all files
--              3. Customers can view files only for approved Pandits (verification_status = 'approved')
-- Source of Truth: Kashi Veda Pandit Video Presentation Improvements
-- Migrations 001-080 are immutable and authoritative.
-- =============================================================================

UPDATE storage.buckets
SET allowed_mime_types = ARRAY['video/mp4', 'image/jpeg', 'image/jpg']::text[]
WHERE id = 'pandit-videos';

