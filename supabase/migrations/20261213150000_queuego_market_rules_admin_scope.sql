-- Replace the legacy unconditional rules reader while preserving active Admin
-- access and the public keys used by guest Market checkout.
BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.queuego_platform_rules') IS NULL THEN
    RAISE EXCEPTION 'queuego_platform_rules must exist before scope hardening';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    WHERE c.oid = 'public.queuego_platform_rules'::regclass
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'queuego_platform_rules RLS must remain enabled';
  END IF;
  IF to_regprocedure('public.is_active_admin()') IS NULL THEN
    RAISE EXCEPTION 'is_active_admin() is required to preserve Admin access';
  END IF;
  IF NOT has_function_privilege('authenticated','public.is_active_admin()','execute') THEN
    RAISE EXCEPTION 'authenticated Admin policy must be able to call is_active_admin()';
  END IF;
END
$preflight$;

GRANT SELECT ON TABLE public.queuego_platform_rules TO anon, authenticated;
DROP POLICY IF EXISTS queuego_platform_rules_read ON public.queuego_platform_rules;
DROP POLICY IF EXISTS queuego_market_pricing_public_read ON public.queuego_platform_rules;
DROP POLICY IF EXISTS queuego_platform_rules_admin_read ON public.queuego_platform_rules;

CREATE POLICY queuego_market_pricing_public_read
  ON public.queuego_platform_rules
  FOR SELECT
  TO anon, authenticated
  USING (rule_key IN (
    'pricing.market_base_fee',
    'pricing.market_distance_step_fee',
    'pricing.market_second_shop_fee',
    'pricing.market_additional_shop_fee',
    'feature.market_multi_shop'
  ));

CREATE POLICY queuego_platform_rules_admin_read
  ON public.queuego_platform_rules
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

COMMIT;
