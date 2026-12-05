-- #1268 / #1522. REVIEW ONLY: isolated QueueGo-Testing or a disposable restore.
-- Never auto-apply to Production or enable the Pilot from this script.
BEGIN;
DO $patch$
DECLARE
  target regprocedure := pg_catalog.to_regprocedure('qg_private.shop_can_view_unassigned_delivery(uuid)');
  expected_digest constant text := '5c81246fbdcb674cc91dd608891ea721';
  anchor constant text := 'and o.rider_id is null';
  replacement constant text := 'and o.rider_id is null
      and o.pilot_rider_search_deadline_at is null';
  definition text;
  actual_digest text;
BEGIN
  SELECT pg_catalog.md5(p.prosrc), pg_catalog.pg_get_functiondef(p.oid)
  INTO actual_digest, definition
  FROM pg_catalog.pg_proc p
  WHERE p.oid=target AND p.prosecdef
    AND p.proconfig=ARRAY['search_path=""']::text[];
  IF actual_digest IS DISTINCT FROM expected_digest THEN
    RAISE EXCEPTION 'Testing unassigned delivery helper does not match reviewed baseline';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid=pg_catalog.to_regclass('public.orders')
      AND attname='pilot_rider_search_deadline_at'
      AND atttypid='pg_catalog.timestamptz'::regtype
      AND attnum>0 AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'Pilot deadline column missing';
  END IF;
  IF pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,anchor,''))<>pg_catalog.length(anchor) THEN
    RAISE EXCEPTION 'Testing unassigned delivery helper anchor must occur exactly once';
  END IF;
  -- One predicate feeds orders/items/deliveries/payments policies.
  -- Preserve the original owner, ACL, membership checks and other policies.
  EXECUTE pg_catalog.replace(definition,anchor,replacement);
END
$patch$;
COMMIT;
