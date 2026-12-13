-- ============================================================================
-- ChatPilot AI Subscriptions, Free-Tier Quotas & Razorpay Sandbox Migration
-- Migration: 20261213_subscriptions_quotas_onboarding.sql
-- Mode: Idempotent, Transactional, Non-Destructive
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. user_subscriptions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_subscriptions (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_tier text NOT NULL DEFAULT 'free'
    CHECK (plan_tier IN ('free', 'premium')),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'cancelled', 'past_due')),
  billing_cycle text NOT NULL DEFAULT 'monthly'
    CHECK (billing_cycle IN ('monthly', 'yearly')),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  razorpay_order_id text,
  razorpay_payment_id text,
  razorpay_subscription_id text,
  payment_method_summary text,
  last_payment_status text,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 2. daily_reply_usage
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.daily_reply_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  usage_date date NOT NULL,
  successful_replies_count integer NOT NULL DEFAULT 0
    CHECK (successful_replies_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_reply_usage_owner_date_key UNIQUE (owner_id, usage_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_reply_usage_owner_date
  ON public.daily_reply_usage (owner_id, usage_date);

-- ----------------------------------------------------------------------------
-- 3. reply_quota_charges (idempotent deduplication ledger)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reply_quota_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  usage_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reply_quota_charges_owner_key_unique UNIQUE (owner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_reply_quota_charges_owner_usage_date
  ON public.reply_quota_charges (owner_id, usage_date);

-- ----------------------------------------------------------------------------
-- 4. payment_events (Razorpay sandbox / test payment audit log)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'razorpay_sandbox',
  order_id text,
  payment_id text,
  amount_paise integer NOT NULL CHECK (amount_paise >= 0),
  currency text NOT NULL DEFAULT 'INR',
  status text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_events_owner_created
  ON public.payment_events (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payment_events_order_id
  ON public.payment_events (order_id)
  WHERE order_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 5. updated_at trigger helper
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_billing_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_subscriptions_updated_at ON public.user_subscriptions;
CREATE TRIGGER trg_user_subscriptions_updated_at
  BEFORE UPDATE ON public.user_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_billing_updated_at();

DROP TRIGGER IF EXISTS trg_daily_reply_usage_updated_at ON public.daily_reply_usage;
CREATE TRIGGER trg_daily_reply_usage_updated_at
  BEFORE UPDATE ON public.daily_reply_usage
  FOR EACH ROW
  EXECUTE FUNCTION public.set_billing_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Strict RLS Policies & Anonymous Privilege Revocation
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_table text;
  v_pol   record;
  v_tables text[] := ARRAY[
    'user_subscriptions',
    'daily_reply_usage',
    'reply_quota_charges',
    'payment_events'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);

    FOR v_pol IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = v_table
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_pol.policyname, v_table);
    END LOOP;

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

    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, public', v_table);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', v_table);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', v_table);
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 7. Atomic Idempotent Reply Quota Charging RPC (service_role only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.charge_reply_quota_atomic(
  p_owner_id uuid,
  p_idempotency_key text,
  p_usage_date date,
  p_daily_limit integer DEFAULT 10
)
RETURNS TABLE (
  allowed boolean,
  charged boolean,
  already_charged boolean,
  current_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inserted_key uuid;
  v_current_count integer := 0;
BEGIN
  -- Ensure daily row exists and lock it for this owner+date
  INSERT INTO public.daily_reply_usage (owner_id, usage_date, successful_replies_count)
  VALUES (p_owner_id, p_usage_date, 0)
  ON CONFLICT (owner_id, usage_date) DO NOTHING;

  SELECT d.successful_replies_count
    INTO v_current_count
    FROM public.daily_reply_usage d
   WHERE d.owner_id = p_owner_id
     AND d.usage_date = p_usage_date
   FOR UPDATE;

  -- Idempotency check: if already charged for this key, do not double-charge
  IF EXISTS (
    SELECT 1
      FROM public.reply_quota_charges c
     WHERE c.owner_id = p_owner_id
       AND c.idempotency_key = p_idempotency_key
  ) THEN
    RETURN QUERY SELECT true, false, true, v_current_count;
    RETURN;
  END IF;

  -- Enforce daily limit when p_daily_limit > 0 (0 or negative = unlimited)
  IF p_daily_limit > 0 AND v_current_count >= p_daily_limit THEN
    RETURN QUERY SELECT false, false, false, v_current_count;
    RETURN;
  END IF;

  INSERT INTO public.reply_quota_charges (owner_id, idempotency_key, usage_date)
  VALUES (p_owner_id, p_idempotency_key, p_usage_date)
  ON CONFLICT (owner_id, idempotency_key) DO NOTHING
  RETURNING id INTO v_inserted_key;

  IF v_inserted_key IS NULL THEN
    RETURN QUERY SELECT true, false, true, v_current_count;
    RETURN;
  END IF;

  UPDATE public.daily_reply_usage
     SET successful_replies_count = successful_replies_count + 1,
         updated_at = now()
   WHERE owner_id = p_owner_id
     AND usage_date = p_usage_date
  RETURNING successful_replies_count INTO v_current_count;

  RETURN QUERY SELECT true, true, false, v_current_count;
END;
$$;

REVOKE ALL ON FUNCTION public.charge_reply_quota_atomic(uuid, text, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.charge_reply_quota_atomic(uuid, text, date, integer) TO service_role;

COMMIT;
