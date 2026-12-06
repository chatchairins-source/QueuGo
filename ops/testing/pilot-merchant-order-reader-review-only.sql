-- #1522 / #1268. Review only, for an isolated restore with the original
-- reader and Pilot order columns installed. Keep the source definition private.
BEGIN;

DO $patch$
DECLARE
  reader regprocedure := pg_catalog.to_regprocedure('public.get_my_shop_orders()');
  expected_digest CONSTANT text := 'a40b9b02a6309c6b58203064edd25ac1ca536ba60f4bc13eb0abc4b681fe25f7';
  scope_anchor CONSTANT text := $scope$where o.shop_id = v_shop_id and o.order_type in ('shopping','DELIVERY');$scope$;
  pilot_scope CONSTANT text := $scope$where o.shop_id = v_shop_id and o.order_type in ('shopping','DELIVERY')
    and (o.pilot_rider_search_deadline_at is null or o.rider_assigned_at is not null);$scope$;
  definition text;
BEGIN
  IF reader IS NULL THEN
    RAISE EXCEPTION 'Original Merchant order reader is missing';
  END IF;
  definition := pg_catalog.pg_get_functiondef(reader);
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(definition,'UTF8')),'hex') IS DISTINCT FROM expected_digest THEN
    RAISE EXCEPTION 'Original Merchant order reader digest does not match review evidence';
  END IF;
  IF pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,scope_anchor,'')) <> pg_catalog.length(scope_anchor) THEN
    RAISE EXCEPTION 'Merchant order reader scope anchor must occur exactly once';
  END IF;
  IF (
    SELECT count(*) FROM pg_catalog.pg_attribute
    WHERE attrelid=pg_catalog.to_regclass('public.orders')
      AND attname IN ('pilot_rider_search_deadline_at','rider_assigned_at')
      AND atttypid='pg_catalog.timestamptz'::regtype AND attnum>0 AND NOT attisdropped
  )<>2 THEN
    RAISE EXCEPTION 'Pilot deadline columns are missing from the isolated order schema';
  END IF;

  -- Preserve the JSON response, authorization and function ACL.
  EXECUTE pg_catalog.replace(definition,scope_anchor,pilot_scope);
END
$patch$;

COMMIT;
