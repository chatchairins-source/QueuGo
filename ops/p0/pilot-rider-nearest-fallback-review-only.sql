-- Review only. Apply after the reviewed Pilot enrollment schema in an isolated database.
-- Keep the existing priority inside 2 km and for non-Pilot orders.
BEGIN;

DO $patch$
DECLARE
  definition text;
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
  EXECUTE replace(definition,anchor,replacement);
END
$patch$;

COMMIT;
