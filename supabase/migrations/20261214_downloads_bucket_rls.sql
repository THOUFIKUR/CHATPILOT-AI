-- ============================================================================
-- ChatPilot AI Public Downloads Bucket & Storage RLS Migration
-- Target Project: bxtqwqarxddrnkshwezg (Supabase Storage)
-- Migration: 20261214_downloads_bucket_rls.sql
-- Mode: Idempotent, Transactional, Non-Destructive
-- ============================================================================
-- Summary of changes:
--   1. Ensures public bucket `chatpilot-downloads` exists in `storage.buckets`
--      with allowed installer/APK MIME types.
--   2. Grants public SELECT (read-only) access on `storage.objects` scoped
--      strictly to `bucket_id = 'chatpilot-downloads'`.
--   3. Restricts INSERT, UPDATE, and DELETE on `storage.objects` for
--      `bucket_id = 'chatpilot-downloads'` exclusively to `service_role`.
-- ============================================================================

BEGIN;

-- ============================================================================
-- SECTION 1: Idempotent Bucket Provisioning
-- ============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'chatpilot-downloads',
  'chatpilot-downloads',
  true,
  NULL,
  ARRAY[
    'application/vnd.android.package-archive',
    'application/x-msdownload',
    'application/octet-stream',
    'application/x-msi'
  ]::text[]
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ============================================================================
-- SECTION 2: Storage Object RLS Policies (chatpilot-downloads only)
-- ============================================================================
-- Public read-only access for installer downloads
DROP POLICY IF EXISTS "Public read access for chatpilot-downloads" ON storage.objects;
CREATE POLICY "Public read access for chatpilot-downloads"
  ON storage.objects
  FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'chatpilot-downloads');

-- Write operations restricted strictly to service_role (CI / release scripts)
DROP POLICY IF EXISTS "Service role insert for chatpilot-downloads" ON storage.objects;
CREATE POLICY "Service role insert for chatpilot-downloads"
  ON storage.objects
  FOR INSERT
  TO service_role
  WITH CHECK (bucket_id = 'chatpilot-downloads');

DROP POLICY IF EXISTS "Service role update for chatpilot-downloads" ON storage.objects;
CREATE POLICY "Service role update for chatpilot-downloads"
  ON storage.objects
  FOR UPDATE
  TO service_role
  USING (bucket_id = 'chatpilot-downloads')
  WITH CHECK (bucket_id = 'chatpilot-downloads');

DROP POLICY IF EXISTS "Service role delete for chatpilot-downloads" ON storage.objects;
CREATE POLICY "Service role delete for chatpilot-downloads"
  ON storage.objects
  FOR DELETE
  TO service_role
  USING (bucket_id = 'chatpilot-downloads');

COMMIT;
