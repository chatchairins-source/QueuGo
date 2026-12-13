-- The guest Market screen reads only these public pricing rules. Keep the
-- table protected by RLS and do not expose other platform policy rows.
BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.queuego_platform_rules') IS NULL THEN
    RAISE EXCEPTION 'queuego_platform_rules must exist before public market pricing is enabled';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    WHERE c.oid = 'public.queuego_platform_rules'::regclass
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'queuego_platform_rules RLS must remain enabled';
  END IF;
END
$preflight$;

GRANT SELECT ON TABLE public.queuego_platform_rules TO anon, authenticated;

DROP POLICY IF EXISTS queuego_market_pricing_public_read ON public.queuego_platform_rules;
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

COMMIT;
