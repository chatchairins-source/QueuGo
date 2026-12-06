-- Catalog-only preflight for #1522 and #1268. Run separately on each project.
-- An eligible reader still needs an authenticated checkout and Merchant runtime test.
WITH readers AS (
  SELECT p.oid, p.pronargs, p.prorettype, p.proretset, p.prosecdef, p.proconfig
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace ns ON ns.oid=p.pronamespace
  WHERE ns.nspname='public' AND p.proname='get_my_shop_orders' AND p.prokind='f'
), summary AS (
  SELECT
    count(*)::int AS named_readers,
    count(*) FILTER (WHERE pronargs=0)::int AS exact_readers,
    count(*) FILTER (WHERE pronargs=0 AND prorettype='pg_catalog.jsonb'::regtype AND NOT proretset)::int AS scalar_jsonb_readers,
    count(*) FILTER (WHERE pronargs=0 AND prosecdef)::int AS security_definer_readers,
    count(*) FILTER (WHERE pronargs=0 AND EXISTS(
      SELECT 1 FROM pg_catalog.unnest(proconfig) AS config(setting)
      WHERE setting LIKE 'search_path=%'
    ))::int AS readers_with_configured_search_path,
    count(*) FILTER (WHERE pronargs=0 AND pg_catalog.has_function_privilege('authenticated',oid,'EXECUTE'))::int AS authenticated_executable_readers,
    count(*) FILTER (WHERE pronargs=0 AND pg_catalog.has_function_privilege('anon',oid,'EXECUTE'))::int AS anon_executable_readers,
    min(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      pg_catalog.pg_get_functiondef(oid),'UTF8'
    )),'hex')) FILTER (WHERE pronargs=0) AS definition_sha256
  FROM readers
)
SELECT CASE
    WHEN exact_readers=0 THEN 'reader_missing'
    WHEN named_readers<>1 OR scalar_jsonb_readers<>1
      OR (security_definer_readers>0 AND readers_with_configured_search_path<>1)
      OR authenticated_executable_readers<>1 OR anon_executable_readers<>0
    THEN 'reader_contract_requires_review'
    ELSE 'catalog_contract_present'
  END AS catalog_status,
  summary.*
FROM summary;
