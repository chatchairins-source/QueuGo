-- #1268: review only. Compose after the reviewed Pilot deadline schema.
-- A shop is opted in only when an operator has confirmed central-only Pilot routing.
BEGIN;

CREATE TABLE qg_private.pilot_before_merchant_shops (
  shop_id uuid PRIMARY KEY REFERENCES public.shop_profiles(id)
);
REVOKE ALL ON TABLE qg_private.pilot_before_merchant_shops FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION qg_private.guard_pilot_merchant_assignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $guard$
BEGIN
  IF NEW.delivery_assignment_source='merchant'
     AND NEW.delivery_assignment_source IS DISTINCT FROM OLD.delivery_assignment_source
     AND (OLD.pilot_rider_search_deadline_at IS NOT NULL OR NEW.pilot_rider_search_deadline_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Pilot order is reserved for central Rider search';
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION qg_private.guard_pilot_merchant_assignment() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER orders_guard_pilot_merchant_assignment
  BEFORE UPDATE OF delivery_assignment_source ON public.orders
  FOR EACH ROW EXECUTE FUNCTION qg_private.guard_pilot_merchant_assignment();

DO $checkout$
DECLARE
  signature regprocedure := 'public.queuego_place_cash_order_core(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)'::regprocedure;
  definition text;
  body_digest text;
  anchor CONSTANT text := 'insert into public.queuego_cash_order_locks(order_id) values(p_order_id);';
  checkout_enroll CONSTANT text := $hook$
  if exists (
    select 1 from qg_private.pilot_before_merchant_shops
    where shop_id=p_shop_id for key share
  ) and exists (
    select 1 from public.orders
    where id=p_order_id and order_type='shopping' and sales_channel='QUEUEGO_DELIVERY'
      and fulfillment_vertical='food' and market_order_id is null
      and delivery_assignment_source='central'
  ) then
    perform qg_private.enroll_pilot_rider_search(p_order_id,'queuego_before_merchant');
  end if;
$hook$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid),
         pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex')
  INTO definition, body_digest
  FROM pg_catalog.pg_proc p WHERE p.oid=signature AND p.prosecdef;
  IF body_digest IS NULL OR body_digest NOT IN (
    '202d008ae0dbcef4b650ef4442d5d9b71c05973cef40dac82f5d8cc1020a79fe',
    'e476a1447106b7b3269c2699e63685586703c185ed5f7157b956fd3eeb7e95e3'
  ) THEN
    RAISE EXCEPTION 'Pilot checkout source is not a reviewed definition';
  END IF;
  IF pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,anchor,'')) <> pg_catalog.length(anchor) THEN
    RAISE EXCEPTION 'Pilot checkout enrollment anchor must occur exactly once';
  END IF;
  -- After existing writes and after the replay return, in the same transaction.
  EXECUTE pg_catalog.replace(definition,anchor,anchor||checkout_enroll);
END
$checkout$;

COMMIT;
