-- Review candidate for #1268. Apply only to an isolated database.
-- Checkout must establish the delivery route before it can opt in.
BEGIN;

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS pilot_rider_search_deadline_at timestamptz;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.orders'::regclass
      AND conname='orders_pilot_rider_deadline_clock_check'
  ) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_pilot_rider_deadline_clock_check
      CHECK (
        pilot_rider_search_deadline_at IS NULL
        OR (
          rider_search_started_at IS NOT NULL
          AND pilot_rider_search_deadline_at = rider_search_started_at + interval '10 minutes'
        )
      );
  END IF;
END
$constraint$;

CREATE FUNCTION qg_private.keep_pilot_rider_search_deadline()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.pilot_rider_search_deadline_at IS NOT NULL THEN
      RAISE EXCEPTION 'pilot rider search must be enrolled after order creation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.pilot_rider_search_deadline_at IS NULL
     AND NEW.pilot_rider_search_deadline_at IS NOT NULL
     AND NOT pg_catalog.has_function_privilege(
       CURRENT_USER,
       'qg_private.enroll_pilot_rider_search(uuid,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'pilot rider search enrollment is private' USING ERRCODE='42501';
  END IF;
  IF OLD.pilot_rider_search_deadline_at IS NOT NULL
     AND (
       NEW.pilot_rider_search_deadline_at IS DISTINCT FROM OLD.pilot_rider_search_deadline_at
       OR NEW.rider_search_started_at IS DISTINCT FROM OLD.rider_search_started_at
     ) THEN
    RAISE EXCEPTION 'pilot rider search clock is immutable';
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER orders_keep_pilot_rider_search_deadline
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION qg_private.keep_pilot_rider_search_deadline();

CREATE FUNCTION qg_private.enroll_pilot_rider_search(p_order_id uuid, p_delivery_route text)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_deadline timestamptz;
BEGIN
  -- A central assignment source on an unassigned order is also the default
  -- for shop-managed orders. Only a trusted, explicitly routed checkout opts in.
  IF p_delivery_route IS DISTINCT FROM 'queuego_before_merchant' THEN
    RAISE EXCEPTION 'pilot rider search requires a QueueGo route before merchant release';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pilot rider search order unavailable';
  END IF;
  IF v_order.pilot_rider_search_deadline_at IS NOT NULL THEN
    RETURN v_order.pilot_rider_search_deadline_at;
  END IF;
  IF v_order.order_type IS DISTINCT FROM 'shopping'
     OR v_order.fulfillment_vertical IS DISTINCT FROM 'food'
     OR v_order.sales_channel IS DISTINCT FROM 'QUEUEGO_DELIVERY'
     OR v_order.status IS DISTINCT FROM 'searching_rider'
     OR v_order.market_order_id IS NOT NULL
     OR v_order.merchant_accepted_at IS NOT NULL
     OR v_order.rider_id IS NOT NULL
     OR v_order.rider_assigned_at IS NOT NULL
     OR v_order.created_at IS NULL
     OR v_order.rider_search_started_at IS NULL
     OR v_order.rider_search_started_at < v_order.created_at
     OR v_order.rider_search_started_at > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'order is not eligible for pilot rider search';
  END IF;

  UPDATE public.orders
  SET pilot_rider_search_deadline_at=v_order.rider_search_started_at+interval '10 minutes'
  WHERE id=p_order_id
  RETURNING pilot_rider_search_deadline_at INTO v_deadline;
  RETURN v_deadline;
END
$function$;

REVOKE ALL ON FUNCTION qg_private.enroll_pilot_rider_search(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION qg_private.keep_pilot_rider_search_deadline() FROM PUBLIC, anon, authenticated;
COMMIT;
