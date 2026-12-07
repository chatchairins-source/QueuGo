-- Review only. Apply after the reviewed Pilot enrollment schema in an isolated database.
-- Keep the existing priority inside 2 km and for non-Pilot orders.
-- Do not select already-expired enrolled orders even when the Admin timeout is longer.
-- The insertion guard remains authoritative for expiry during dispatch; terminalization is separate.
BEGIN;

DO $patch$
DECLARE
  definition text;
  deadline_anchor constant text := $old$      and o.status='searching_rider'
      and o.rider_id is null$old$;
  deadline_replacement constant text := $new$      and o.status='searching_rider'
      and o.rider_id is null
      and (o.pilot_rider_search_deadline_at is null
        or o.pilot_rider_search_deadline_at > pg_catalog.clock_timestamp())$new$;
  anchor constant text := $old$    order by
      floor($old$;
  replacement constant text := $new$    order by
      case when j.pilot_rider_search_deadline_at is not null then
        greatest(2.0, qg_private.approx_distance_km(
          r.latitude::double precision,r.longitude::double precision,
          j.pickup_latitude::double precision,j.pickup_longitude::double precision
        ))
      end,
      floor($new$;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO definition
  FROM pg_proc p
  WHERE p.oid='public.qg_dispatch_rider_offers()'::regprocedure
    AND md5(p.prosrc)='5a22d87f040da04a791686e834869f1a';

  IF definition IS NULL THEN
    RAISE EXCEPTION 'Pilot nearest Rider patch dispatcher drift';
  END IF;
  IF length(definition)-length(replace(definition,anchor,'')) <> length(anchor) THEN
    RAISE EXCEPTION 'Pilot nearest Rider patch ranking anchor drift';
  END IF;
  IF length(definition)-length(replace(definition,deadline_anchor,'')) <> length(deadline_anchor) THEN
    RAISE EXCEPTION 'Pilot dispatcher deadline selection anchor drift';
  END IF;
  definition := replace(definition,deadline_anchor,deadline_replacement);
  EXECUTE replace(definition,anchor,replacement);
END
$patch$;

COMMIT;
