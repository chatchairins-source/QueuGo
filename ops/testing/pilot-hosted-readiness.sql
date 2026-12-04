-- Run on QueueGo-Testing. Catalog and aggregate counts only.
-- A ready snapshot still requires actual authenticated checkout, claim and timeout tests.
WITH rpc_checks(name, signature) AS (
  VALUES
    ('merchant_reader','public.get_my_shop_orders()'),
    ('customer_checkout','public.queuego_place_cash_order(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)'),
    ('rider_claim','public.rider_claim_order(uuid)'),
    ('offer_deadline_guard','qg_private.guard_rider_offer_deadline()'),
    ('cash_timeout','qg_private.cancel_rider_timeout_cash(integer)'),
    ('pilot_enrollment','qg_private.enroll_pilot_rider_search(uuid,text)')
), dependencies AS (
  SELECT name, pg_catalog.to_regprocedure(signature) IS NOT NULL AS present FROM rpc_checks
  UNION ALL SELECT 'pilot_checkout_routes', pg_catalog.to_regclass('qg_private.pilot_before_merchant_shops') IS NOT NULL
  UNION ALL SELECT 'pilot_order_deadline', EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='orders'
      AND column_name='pilot_rider_search_deadline_at' AND data_type='timestamp with time zone'
  )
), roles(role,minimum) AS (
  VALUES ('customer',1),('shop',2),('rider',1)
), accounts AS (
  SELECT r.role, r.minimum, (
    SELECT count(DISTINCT a.id)::int
    FROM public.users u JOIN auth.users a ON a.id=u.auth_user_id
    WHERE u.role=r.role AND u.status='active'
      AND (a.banned_until IS NULL OR a.banned_until<=now())
  ) AS active_linked
  FROM roles r
)
SELECT
  CASE
    WHEN EXISTS(SELECT 1 FROM dependencies WHERE NOT present) THEN 'schema_dependencies_missing'
    WHEN EXISTS(SELECT 1 FROM accounts WHERE active_linked<minimum) THEN 'fixture_accounts_missing'
    ELSE 'catalog_ready_for_hosted_acceptance'
  END AS status,
  (SELECT coalesce(jsonb_agg(name ORDER BY name),'[]'::jsonb) FROM dependencies WHERE NOT present) AS missing_dependencies,
  (SELECT jsonb_object_agg(role,active_linked) FROM accounts) AS linked_account_counts,
  (SELECT coalesce(jsonb_object_agg(role,minimum-active_linked),'{}'::jsonb) FROM accounts WHERE active_linked<minimum) AS missing_account_counts;
