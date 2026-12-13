-- ============================================================================
-- ChatPilot AI Multi-User Auth, Legacy Consolidation, and Strict RLS Migration
-- Target Project: bxtqwqarxddrnkshwezg (Supabase PostgreSQL 17)
-- Migration: 20261213_multiuser_auth_rls.sql
-- Mode: Idempotent, Transactional, Non-Destructive
-- ============================================================================
-- Summary of changes:
--   1. Consolidates legacy records owned by 87f9f3d6-c0ac-493d-be13-36403ef5558f
--      (thoufikur@chatpilot.local) into canonical owner 2b1d6345-be7c-44e6-ac31-3db4e9145b44
--      (thoufikurrahaman@gmail.com) without touching any other auth users.
--   2. Adds per-device companion auth columns/indexes (devices.token_hash,
--      unique (owner_id, device_identifier)) and per-user AI provider key
--      column (ai_providers.custom_api_key) + app_settings(owner_id) uniqueness.
--   3. Ensures owner_id indexes exist across all 24 user-owned tables.
--   4. Enables RLS on all 24 user-owned tables, drops legacy/weak policies,
--      creates strict SELECT/INSERT/UPDATE/DELETE policies TO authenticated
--      using (select auth.uid()) = owner_id, and revokes anon/public access.
--   5. Enforces parent-child same-owner referential integrity via composite
--      (owner_id, id) unique indexes and composite foreign keys across core
--      and extension tables.
--   6. Audits SECURITY DEFINER functions and public views, revoking public/anon/
--      authenticated execution on public SECURITY DEFINER functions and
--      enforcing security_invoker = true on public views.
-- ============================================================================

BEGIN;

-- ============================================================================
-- SECTION 1: Transactional Legacy Ownership Consolidation (87f9f3d6 -> 2b1d6345)
-- ============================================================================
DO $$
DECLARE
  v_legacy_owner    constant uuid := '87f9f3d6-c0ac-493d-be13-36403ef5558f';
  v_canonical_owner constant uuid := '2b1d6345-be7c-44e6-ac31-3db4e9145b44';
  v_remaining       bigint := 0;
  v_cnt             bigint := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_canonical_owner) THEN
    RAISE NOTICE 'Canonical owner % not found in auth.users; skipping legacy data consolidation.', v_canonical_owner;
    RETURN;
  END IF;

  -- Temporarily drop composite FK on assistant_session_messages so both
  -- assistant_sessions and assistant_session_messages can transition atomically.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'assistant_session_messages_owner_session_fkey'
      AND conrelid = 'public.assistant_session_messages'::regclass
  ) THEN
    ALTER TABLE public.assistant_session_messages
      DROP CONSTRAINT assistant_session_messages_owner_session_fkey;
  END IF;

  -- Primary legacy tables identified in pre-migration ownership audit
  UPDATE public.assistant_sessions
     SET owner_id = v_canonical_owner
   WHERE owner_id = v_legacy_owner;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RAISE NOTICE 'Consolidated assistant_sessions rows: %', v_cnt;

  UPDATE public.assistant_session_messages
     SET owner_id = v_canonical_owner
   WHERE owner_id = v_legacy_owner;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RAISE NOTICE 'Consolidated assistant_session_messages rows: %', v_cnt;

  UPDATE public.messages
     SET owner_id = v_canonical_owner
   WHERE owner_id = v_legacy_owner;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RAISE NOTICE 'Consolidated messages rows: %', v_cnt;

  UPDATE public.integration_events
     SET owner_id = v_canonical_owner
   WHERE owner_id = v_legacy_owner;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RAISE NOTICE 'Consolidated integration_events rows: %', v_cnt;

  UPDATE public.ai_usage_logs
     SET owner_id = v_canonical_owner
   WHERE owner_id = v_legacy_owner;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RAISE NOTICE 'Consolidated ai_usage_logs rows: %', v_cnt;

  -- Defensive consolidation for any remaining user-owned tables without
  -- violating per-owner uniqueness constraints.
  UPDATE public.contacts               SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.chatpilot_groups       SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.conversations          SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.contact_prompts        SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.writing_samples        SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.contact_memory         SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.conversation_summaries SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.ai_providers           SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.reply_drafts           SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.activity_logs          SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.chat_import_batches    SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.response_policies      SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.message_attachments    SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;
  UPDATE public.response_feedback      SET owner_id = v_canonical_owner WHERE owner_id = v_legacy_owner;

  UPDATE public.devices d
     SET owner_id = v_canonical_owner
   WHERE d.owner_id = v_legacy_owner
     AND NOT EXISTS (
       SELECT 1 FROM public.devices d2
       WHERE d2.owner_id = v_canonical_owner
         AND d2.device_identifier IS NOT DISTINCT FROM d.device_identifier
     );

  UPDATE public.app_settings s
     SET owner_id = v_canonical_owner
   WHERE s.owner_id = v_legacy_owner
     AND NOT EXISTS (
       SELECT 1 FROM public.app_settings s2 WHERE s2.owner_id = v_canonical_owner
     );

  UPDATE public.chat_import_sources cis
     SET owner_id = v_canonical_owner
   WHERE cis.owner_id = v_legacy_owner
     AND NOT EXISTS (
       SELECT 1 FROM public.chat_import_sources cis2
       WHERE cis2.owner_id = v_canonical_owner
         AND cis2.source_sha256 = cis.source_sha256
     );

  UPDATE public.contact_style_profiles csp
     SET owner_id = v_canonical_owner
   WHERE csp.owner_id = v_legacy_owner
     AND NOT EXISTS (
       SELECT 1 FROM public.contact_style_profiles csp2
       WHERE csp2.owner_id = v_canonical_owner
         AND csp2.contact_id = csp.contact_id
         AND csp2.profile_version = csp.profile_version
     );

  UPDATE public.contact_relationships cr
     SET owner_id = v_canonical_owner
   WHERE cr.owner_id = v_legacy_owner
     AND NOT EXISTS (
       SELECT 1 FROM public.contact_relationships cr2
       WHERE cr2.owner_id = v_canonical_owner
         AND cr2.contact_id = cr.contact_id
     );

  -- Restore composite FK between assistant_session_messages and assistant_sessions
  CREATE UNIQUE INDEX IF NOT EXISTS uq_assistant_sessions_owner_id
    ON public.assistant_sessions (owner_id, id);

  ALTER TABLE public.assistant_session_messages
    ADD CONSTRAINT assistant_session_messages_owner_session_fkey
    FOREIGN KEY (owner_id, session_id)
    REFERENCES public.assistant_sessions (owner_id, id)
    ON UPDATE CASCADE
    ON DELETE CASCADE;

  -- Post-consolidation assertion: zero records remain under legacy owner
  SELECT
    (SELECT count(*) FROM public.messages                   WHERE owner_id = v_legacy_owner) +
    (SELECT count(*) FROM public.ai_usage_logs              WHERE owner_id = v_legacy_owner) +
    (SELECT count(*) FROM public.integration_events         WHERE owner_id = v_legacy_owner) +
    (SELECT count(*) FROM public.assistant_sessions         WHERE owner_id = v_legacy_owner) +
    (SELECT count(*) FROM public.assistant_session_messages WHERE owner_id = v_legacy_owner)
  INTO v_remaining;

  IF v_remaining > 0 THEN
    RAISE EXCEPTION 'Legacy consolidation incomplete: % rows still remain under %', v_remaining, v_legacy_owner;
  END IF;
END $$;


-- ============================================================================
-- SECTION 2: Companion Device Auth, Per-User AI Providers, and App Settings
-- ============================================================================
ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS device_identifier text;

ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS token_hash text;

-- Replace any legacy single-column unique constraint on devices(device_identifier)
-- with a tenant-scoped unique index on (owner_id, device_identifier) so multiple
-- accounts on the same workstation/browser do not collide.
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = r.relnamespace
    WHERE n.nspname = 'public'
      AND r.relname = 'devices'
      AND c.contype = 'u'
      AND array_length(c.conkey, 1) = 1
      AND (
        SELECT a.attname
        FROM pg_attribute a
        WHERE a.attrelid = r.oid AND a.attnum = c.conkey[1]
      ) = 'device_identifier'
  LOOP
    EXECUTE format('ALTER TABLE public.devices DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_devices_owner_device_identifier
  ON public.devices (owner_id, device_identifier);

CREATE INDEX IF NOT EXISTS idx_devices_token_hash_active
  ON public.devices (token_hash)
  WHERE token_hash IS NOT NULL AND is_active = true;

CREATE INDEX IF NOT EXISTS idx_devices_owner_active
  ON public.devices (owner_id, is_active);

-- Per-user AI provider secret column (write-only from UI; never exposed raw)
ALTER TABLE public.ai_providers
  ADD COLUMN IF NOT EXISTS custom_api_key text;

CREATE INDEX IF NOT EXISTS idx_ai_providers_owner_priority
  ON public.ai_providers (owner_id, priority);

-- Ensure app_settings is uniquely indexed per owner_id
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
    WHERE n.nspname = 'public'
      AND c.relname = 'app_settings'
      AND i.indisunique
      AND i.indnkeyatts = 1
      AND a.attname = 'owner_id'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_app_settings_owner_id
      ON public.app_settings (owner_id);
  END IF;
END $$;


-- ============================================================================
-- SECTION 3: owner_id Indexes Across All 24 User-Owned Tables
-- ============================================================================
DO $$
DECLARE
  v_table text;
  v_has_owner_idx boolean;
  v_tables text[] := ARRAY[
    'contacts',
    'chatpilot_groups',
    'conversations',
    'messages',
    'contact_prompts',
    'writing_samples',
    'contact_memory',
    'conversation_summaries',
    'ai_providers',
    'ai_usage_logs',
    'reply_drafts',
    'devices',
    'integration_events',
    'activity_logs',
    'app_settings',
    'chat_import_batches',
    'chat_import_sources',
    'contact_style_profiles',
    'contact_relationships',
    'response_policies',
    'message_attachments',
    'response_feedback',
    'assistant_sessions',
    'assistant_session_messages'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    SELECT EXISTS (
      SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
      WHERE n.nspname = 'public'
        AND c.relname = v_table
        AND i.indisvalid
        AND i.indpred IS NULL
        AND a.attname = 'owner_id'
    ) INTO v_has_owner_idx;

    IF NOT v_has_owner_idx THEN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (owner_id)',
        'idx_' || v_table || '_owner_id',
        v_table
      );
    END IF;
  END LOOP;
END $$;

-- Composite hot-path tenant indexes
CREATE INDEX IF NOT EXISTS idx_messages_owner_conv_ts
  ON public.messages (owner_id, conversation_id, message_timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_conversations_owner_last_msg
  ON public.conversations (owner_id, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_reply_drafts_owner_conv_status
  ON public.reply_drafts (owner_id, conversation_id, status);


-- ============================================================================
-- SECTION 4: Strict RLS Policies & Anonymous Privilege Revocation (All 24 Tables)
-- ============================================================================
DO $$
DECLARE
  v_table text;
  v_pol   record;
  v_tables text[] := ARRAY[
    'contacts',
    'chatpilot_groups',
    'conversations',
    'messages',
    'contact_prompts',
    'writing_samples',
    'contact_memory',
    'conversation_summaries',
    'ai_providers',
    'ai_usage_logs',
    'reply_drafts',
    'devices',
    'integration_events',
    'activity_logs',
    'app_settings',
    'chat_import_batches',
    'chat_import_sources',
    'contact_style_profiles',
    'contact_relationships',
    'response_policies',
    'message_attachments',
    'response_feedback',
    'assistant_sessions',
    'assistant_session_messages'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    -- Enable Row Level Security
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);

    -- Drop all pre-existing policies (eliminates any weak/legacy permissive policies)
    FOR v_pol IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = v_table
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_pol.policyname, v_table);
    END LOOP;

    -- Strict owner-only policies for authenticated users using cached auth.uid()
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((select auth.uid()) = owner_id)',
      v_table || '_owner_select',
      v_table
    );

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = owner_id)',
      v_table || '_owner_insert',
      v_table
    );

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((select auth.uid()) = owner_id) WITH CHECK ((select auth.uid()) = owner_id)',
      v_table || '_owner_update',
      v_table
    );

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING ((select auth.uid()) = owner_id)',
      v_table || '_owner_delete',
      v_table
    );

    -- Revoke anonymous & PUBLIC privileges; grant strict role privileges
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', v_table);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', v_table);
  END LOOP;
END $$;


-- ============================================================================
-- SECTION 5: Cross-User Parent-Child Referential Integrity (Composite FKs)
-- ============================================================================
-- Composite unique indexes on parent tables to support (owner_id, parent_id) FKs
CREATE UNIQUE INDEX IF NOT EXISTS uq_contacts_owner_id            ON public.contacts (owner_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chatpilot_groups_owner_id    ON public.chatpilot_groups (owner_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_conversations_owner_id       ON public.conversations (owner_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_owner_id            ON public.messages (owner_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_reply_drafts_owner_id        ON public.reply_drafts (owner_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_import_batches_owner_id ON public.chat_import_batches (owner_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_assistant_sessions_owner_id  ON public.assistant_sessions (owner_id, id);

DO $$
BEGIN
  -- Core tables: enforce same-owner parent references
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_owner_contact_fkey') THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_owner_contact_fkey
      FOREIGN KEY (owner_id, contact_id)
      REFERENCES public.contacts (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_owner_group_fkey') THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_owner_group_fkey
      FOREIGN KEY (owner_id, group_id)
      REFERENCES public.chatpilot_groups (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_owner_conversation_fkey') THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_owner_conversation_fkey
      FOREIGN KEY (owner_id, conversation_id)
      REFERENCES public.conversations (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reply_drafts_owner_conversation_fkey') THEN
    ALTER TABLE public.reply_drafts
      ADD CONSTRAINT reply_drafts_owner_conversation_fkey
      FOREIGN KEY (owner_id, conversation_id)
      REFERENCES public.conversations (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reply_drafts_owner_source_msg_fkey') THEN
    ALTER TABLE public.reply_drafts
      ADD CONSTRAINT reply_drafts_owner_source_msg_fkey
      FOREIGN KEY (owner_id, source_message_id)
      REFERENCES public.messages (owner_id, id)
      ON DELETE SET NULL (source_message_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_summaries_owner_conv_fkey') THEN
    ALTER TABLE public.conversation_summaries
      ADD CONSTRAINT conversation_summaries_owner_conv_fkey
      FOREIGN KEY (owner_id, conversation_id)
      REFERENCES public.conversations (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_logs_owner_conv_fkey') THEN
    ALTER TABLE public.activity_logs
      ADD CONSTRAINT activity_logs_owner_conv_fkey
      FOREIGN KEY (owner_id, related_conversation_id)
      REFERENCES public.conversations (owner_id, id)
      ON DELETE SET NULL (related_conversation_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_memory_owner_contact_fkey') THEN
    ALTER TABLE public.contact_memory
      ADD CONSTRAINT contact_memory_owner_contact_fkey
      FOREIGN KEY (owner_id, contact_id)
      REFERENCES public.contacts (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_memory_owner_group_fkey') THEN
    ALTER TABLE public.contact_memory
      ADD CONSTRAINT contact_memory_owner_group_fkey
      FOREIGN KEY (owner_id, group_id)
      REFERENCES public.chatpilot_groups (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_memory_owner_source_msg_fkey') THEN
    ALTER TABLE public.contact_memory
      ADD CONSTRAINT contact_memory_owner_source_msg_fkey
      FOREIGN KEY (owner_id, source_message_id)
      REFERENCES public.messages (owner_id, id)
      ON DELETE SET NULL (source_message_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_prompts_owner_contact_fkey') THEN
    ALTER TABLE public.contact_prompts
      ADD CONSTRAINT contact_prompts_owner_contact_fkey
      FOREIGN KEY (owner_id, contact_id)
      REFERENCES public.contacts (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_prompts_owner_group_fkey') THEN
    ALTER TABLE public.contact_prompts
      ADD CONSTRAINT contact_prompts_owner_group_fkey
      FOREIGN KEY (owner_id, group_id)
      REFERENCES public.chatpilot_groups (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'writing_samples_owner_contact_fkey') THEN
    ALTER TABLE public.writing_samples
      ADD CONSTRAINT writing_samples_owner_contact_fkey
      FOREIGN KEY (owner_id, contact_id)
      REFERENCES public.contacts (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'writing_samples_owner_group_fkey') THEN
    ALTER TABLE public.writing_samples
      ADD CONSTRAINT writing_samples_owner_group_fkey
      FOREIGN KEY (owner_id, group_id)
      REFERENCES public.chatpilot_groups (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  -- Extension tables: ensure composite FKs remain present
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chat_import_sources_owner_batch_fkey') THEN
    ALTER TABLE public.chat_import_sources
      ADD CONSTRAINT chat_import_sources_owner_batch_fkey
      FOREIGN KEY (owner_id, batch_id)
      REFERENCES public.chat_import_batches (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chat_import_sources_owner_contact_fkey') THEN
    ALTER TABLE public.chat_import_sources
      ADD CONSTRAINT chat_import_sources_owner_contact_fkey
      FOREIGN KEY (owner_id, contact_id)
      REFERENCES public.contacts (owner_id, id)
      ON DELETE SET NULL (contact_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_style_profiles_owner_contact_fkey') THEN
    ALTER TABLE public.contact_style_profiles
      ADD CONSTRAINT contact_style_profiles_owner_contact_fkey
      FOREIGN KEY (owner_id, contact_id)
      REFERENCES public.contacts (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contact_relationships_owner_contact_fkey') THEN
    ALTER TABLE public.contact_relationships
      ADD CONSTRAINT contact_relationships_owner_contact_fkey
      FOREIGN KEY (owner_id, contact_id)
      REFERENCES public.contacts (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'response_policies_owner_contact_fkey') THEN
    ALTER TABLE public.response_policies
      ADD CONSTRAINT response_policies_owner_contact_fkey
      FOREIGN KEY (owner_id, contact_id)
      REFERENCES public.contacts (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_attachments_owner_message_fkey') THEN
    ALTER TABLE public.message_attachments
      ADD CONSTRAINT message_attachments_owner_message_fkey
      FOREIGN KEY (owner_id, message_id)
      REFERENCES public.messages (owner_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'response_feedback_owner_draft_fkey') THEN
    ALTER TABLE public.response_feedback
      ADD CONSTRAINT response_feedback_owner_draft_fkey
      FOREIGN KEY (owner_id, reply_draft_id)
      REFERENCES public.reply_drafts (owner_id, id)
      ON DELETE SET NULL (reply_draft_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'response_feedback_owner_contact_fkey') THEN
    ALTER TABLE public.response_feedback
      ADD CONSTRAINT response_feedback_owner_contact_fkey
      FOREIGN KEY (owner_id, contact_id)
      REFERENCES public.contacts (owner_id, id)
      ON DELETE SET NULL (contact_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'response_feedback_owner_message_fkey') THEN
    ALTER TABLE public.response_feedback
      ADD CONSTRAINT response_feedback_owner_message_fkey
      FOREIGN KEY (owner_id, source_message_id)
      REFERENCES public.messages (owner_id, id)
      ON DELETE SET NULL (source_message_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assistant_session_messages_owner_session_fkey') THEN
    ALTER TABLE public.assistant_session_messages
      ADD CONSTRAINT assistant_session_messages_owner_session_fkey
      FOREIGN KEY (owner_id, session_id)
      REFERENCES public.assistant_sessions (owner_id, id)
      ON UPDATE CASCADE
      ON DELETE CASCADE;
  END IF;
END $$;


-- ============================================================================
-- SECTION 6: SECURITY DEFINER Functions & Public Views Audit
-- ============================================================================
DO $$
DECLARE
  v_fn   record;
  v_view record;
BEGIN
  -- Restrict any SECURITY DEFINER functions in public schema from PUBLIC/anon/authenticated
  FOR v_fn IN
    SELECT p.oid::regprocedure AS fn_sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef = true
  LOOP
    RAISE NOTICE 'Restricting execution on public SECURITY DEFINER function: %', v_fn.fn_sig;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn.fn_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn.fn_sig);
  END LOOP;

  -- Ensure any views in public schema run with security_invoker = true (Postgres 15+)
  FOR v_view IN
    SELECT viewname
    FROM pg_views
    WHERE schemaname = 'public'
  LOOP
    RAISE NOTICE 'Setting security_invoker = true on public view: %', v_view.viewname;
    EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true)', v_view.viewname);
  END LOOP;
END $$;

COMMIT;
