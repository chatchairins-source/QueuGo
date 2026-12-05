-- Run on QueueGo-Testing. Catalog and aggregate counts only.
-- A ready snapshot still requires actual authenticated checkout, claim and timeout tests.
WITH rpc_checks(name, signature) AS (
  VALUES
    ('merchant_reader','public.get_my_shop_orders()'),
    ('customer_checkout','public.queuego_place_cash_order(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)'),
    ('rider_claim','public.rider_claim_order(uuid)'),
    ('rider_action_api','public.qg_rider_action_once(uuid,text,jsonb)'),
    ('offer_deadline_guard','qg_private.guard_rider_offer_deadline()'),
    ('cash_timeout','qg_private.cancel_rider_timeout_cash(integer)'),
    ('pilot_enrollment','qg_private.enroll_pilot_rider_search(uuid,text)')
), rpc_access AS (
  SELECT name, pg_catalog.to_regprocedure(signature) AS oid,
    name IN ('merchant_reader','customer_checkout','rider_action_api') AS client_rpc
  FROM rpc_checks
), access_checks AS (
  SELECT name, CASE WHEN oid IS NULL THEN false
    ELSE pg_catalog.has_function_privilege('authenticated',oid,'EXECUTE')=client_rpc
      AND NOT pg_catalog.has_function_privilege('anon',oid,'EXECUTE')
    END AS allowed
  FROM rpc_access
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
  ) AS active_linked, (
    SELECT count(DISTINCT a.id)::int
    FROM public.users u JOIN auth.users a ON a.id=u.auth_user_id
    WHERE u.role=r.role AND u.status='active'
      AND (a.banned_until IS NULL OR a.banned_until<=now())
      AND nullif(btrim(a.phone),'') IS NOT NULL
      AND a.phone_confirmed_at IS NOT NULL
  ) AS phone_confirmed
  FROM roles r
)
SELECT
  CASE
    WHEN EXISTS(SELECT 1 FROM dependencies WHERE NOT present) THEN 'schema_dependencies_missing'
    WHEN EXISTS(SELECT 1 FROM access_checks WHERE NOT allowed) THEN 'rpc_permissions_incorrect'
    WHEN EXISTS(SELECT 1 FROM accounts WHERE active_linked<minimum) THEN 'fixture_accounts_missing'
    WHEN EXISTS(SELECT 1 FROM accounts WHERE phone_confirmed<minimum) THEN 'phone_fixture_accounts_missing'
    ELSE 'catalog_ready_for_hosted_acceptance'
  END AS status,
  (SELECT coalesce(jsonb_agg(name ORDER BY name),'[]'::jsonb) FROM dependencies WHERE NOT present) AS missing_dependencies,
  (SELECT coalesce(jsonb_agg(name ORDER BY name),'[]'::jsonb) FROM access_checks WHERE NOT allowed AND name IN (SELECT name FROM dependencies WHERE present)) AS incorrect_rpc_permissions,
  (SELECT jsonb_object_agg(role,phone_confirmed) FROM accounts) AS phone_confirmed_account_counts,
  (SELECT coalesce(jsonb_object_agg(role,minimum-phone_confirmed),'{}'::jsonb) FROM accounts WHERE phone_confirmed<minimum) AS missing_phone_account_counts,
  (SELECT jsonb_object_agg(role,active_linked) FROM accounts) AS linked_account_counts,
  (SELECT coalesce(jsonb_object_agg(role,minimum-active_linked),'{}'::jsonb) FROM accounts WHERE active_linked<minimum) AS missing_account_counts;
