-- #1268: compose with the reviewed QueueGo-Testing checkout prerequisites.
-- Review only. All Pilot shops remain inactive and no schedule is created.
BEGIN;

DO $preflight$
BEGIN
  IF to_regprocedure('public.qg_v22_order_transition_guard()') IS NOT NULL
     OR to_regprocedure('public.queuego_cancel_cash_dependents()') IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected order transition or cash dependents function on Testing';
  END IF;
  IF EXISTS(SELECT 1 FROM qg_private.pilot_before_merchant_shops)
     OR EXISTS(SELECT 1 FROM public.orders WHERE pilot_rider_search_deadline_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Pilot enrollment must be inactive before installing this review candidate';
  END IF;
END
$preflight$;

DO $guards$
DECLARE
  target record;
  definition text;
  anchor CONSTANT text := 'v_role:=public.get_my_role();';
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('public.queuego_guard_cash_order()'::regprocedure, '58ec8a10de8a434f6bb4c3b7f5787c7f', $guard$
  IF session_user='postgres' AND current_setting('queuego.timeout_cancel',true)='pilot-v1'
     AND OLD.status='searching_rider' AND NEW.status='cancelled' AND NEW.cancelled_at IS NOT NULL
     AND OLD.pilot_rider_search_deadline_at<=clock_timestamp()
     AND OLD.rider_id IS NULL AND OLD.rider_assigned_at IS NULL AND OLD.merchant_accepted_at IS NULL
     AND OLD.paid_at IS NULL AND OLD.cancelled_at IS NULL
     AND OLD.order_type='shopping' AND OLD.fulfillment_vertical='food'
     AND OLD.sales_channel='QUEUEGO_DELIVERY' AND OLD.delivery_assignment_source='central'
     AND OLD.market_order_id IS NULL AND OLD.route_bundle_id IS NULL
     AND (to_jsonb(NEW)-ARRAY['status','cancelled_at','updated_at'])
       =(to_jsonb(OLD)-ARRAY['status','cancelled_at','updated_at'])
  THEN RETURN NEW; END IF;
$guard$),
    ('public.queuego_guard_cash_payment()'::regprocedure, 'adaf0f0f94dfec8afbd42cc53e81d7f8', $guard$
  IF TG_OP='UPDATE' AND session_user='postgres' AND current_setting('queuego.timeout_cancel',true)='pilot-v1'
     AND OLD.status='pending' AND NEW.status='cancelled' AND OLD.payment_method='cash'
     AND OLD.paid_at IS NULL AND nullif(btrim(OLD.transaction_reference),'') IS NULL
     AND (to_jsonb(NEW)-ARRAY['status','updated_at'])=(to_jsonb(OLD)-ARRAY['status','updated_at'])
     AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=OLD.order_id
       AND o.status='cancelled' AND o.cancelled_at IS NOT NULL AND o.rider_id IS NULL
       AND o.pilot_rider_search_deadline_at<=clock_timestamp() AND o.total_amount=OLD.amount)
  THEN RETURN NEW; END IF;
$guard$),
    ('public.queuego_guard_cash_delivery()'::regprocedure, '158d526abe367e11200d93744450f19f', $guard$
  IF TG_OP='UPDATE' AND session_user='postgres' AND current_setting('queuego.timeout_cancel',true)='pilot-v1'
     AND OLD.status='pending' AND NEW.status='cancelled' AND OLD.rider_id IS NULL
     AND (to_jsonb(NEW)-ARRAY['status','updated_at'])=(to_jsonb(OLD)-ARRAY['status','updated_at'])
     AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=OLD.order_id
       AND o.status='cancelled' AND o.cancelled_at IS NOT NULL AND o.rider_id IS NULL
       AND o.pilot_rider_search_deadline_at<=clock_timestamp())
  THEN RETURN NEW; END IF;
$guard$)
  ) AS patches(signature, expected_md5, timeout_branch)
  LOOP
    SELECT pg_get_functiondef(p.oid) INTO definition
    FROM pg_proc p WHERE p.oid=target.signature AND md5(p.prosrc)=target.expected_md5;
    IF definition IS NULL OR length(definition)-length(replace(definition,anchor,'')) <> length(anchor) THEN
      RAISE EXCEPTION 'Testing cash guard drifted: %',target.signature;
    END IF;
    EXECUTE replace(definition,anchor,target.timeout_branch||anchor);
  END LOOP;
END
$guards$;

-- Testing has no generic cash dependents trigger. Transition the two locked
-- dependents explicitly inside the same per-order transaction as cancellation.
CREATE FUNCTION qg_private.cancel_rider_timeout_cash(p_limit integer DEFAULT 30)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $timeout$
DECLARE
  v record;
  changed integer;
  cancelled integer:=0;
BEGIN
  IF session_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'private cron session required' USING ERRCODE='42501';
  END IF;
  IF p_limit IS NULL OR p_limit<1 OR p_limit>100 THEN RAISE EXCEPTION 'invalid batch'; END IF;
  FOR v IN SELECT o.id,o.customer_id,o.total_amount
    FROM public.orders o
    WHERE o.status='searching_rider' AND o.order_type='shopping' AND o.fulfillment_vertical='food'
      AND o.sales_channel='QUEUEGO_DELIVERY' AND o.delivery_assignment_source='central'
      AND o.pilot_rider_search_deadline_at<=clock_timestamp()
      AND o.rider_id IS NULL AND o.rider_assigned_at IS NULL AND o.merchant_accepted_at IS NULL
      AND o.paid_at IS NULL AND o.cancelled_at IS NULL AND o.market_order_id IS NULL AND o.route_bundle_id IS NULL
      AND (o.payment_status IS NULL OR lower(o.payment_status) IN ('unpaid','pending'))
    ORDER BY o.pilot_rider_search_deadline_at,o.id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED
  LOOP
    BEGIN
      PERFORM 1 FROM public.payments WHERE order_id=v.id FOR UPDATE;
      PERFORM 1 FROM public.deliveries WHERE order_id=v.id FOR UPDATE;
      IF NOT EXISTS(SELECT 1 FROM public.queuego_cash_order_locks WHERE order_id=v.id)
        OR (SELECT count(*) FROM public.payments WHERE order_id=v.id)<>1
        OR (SELECT count(*) FROM public.deliveries WHERE order_id=v.id)<>1
        OR NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=v.id
          AND p.payment_method='cash' AND p.status='pending' AND p.paid_at IS NULL
          AND nullif(btrim(p.transaction_reference),'') IS NULL AND p.amount=v.total_amount AND p.amount>0
          AND p.amount::text NOT IN ('NaN','Infinity','-Infinity'))
        OR NOT EXISTS(SELECT 1 FROM public.deliveries WHERE order_id=v.id AND status='pending' AND rider_id IS NULL)
        OR EXISTS(SELECT 1 FROM public.merchant_cash_receipts WHERE order_id=v.id)
        OR EXISTS(SELECT 1 FROM public.rider_cash_advances WHERE order_id=v.id)
        OR EXISTS(SELECT 1 FROM public.qg_rider_cash_return_refunds WHERE order_id=v.id)
        OR EXISTS(SELECT 1 FROM public.grocery_stock_reservations WHERE order_id=v.id)
        OR EXISTS(SELECT 1 FROM public.pos_inventory_reservations WHERE order_id=v.id)
      THEN CONTINUE; END IF;

      PERFORM pg_catalog.set_config('queuego.timeout_cancel','pilot-v1',true);
      UPDATE public.orders SET status='cancelled',cancelled_at=now(),updated_at=now() WHERE id=v.id;
      GET DIAGNOSTICS changed=ROW_COUNT;
      IF changed<>1 THEN RAISE EXCEPTION 'cash order cancellation incomplete'; END IF;
      UPDATE public.payments SET status='cancelled',updated_at=now() WHERE order_id=v.id AND status='pending';
      GET DIAGNOSTICS changed=ROW_COUNT;
      IF changed<>1 THEN RAISE EXCEPTION 'cash payment cancellation incomplete'; END IF;
      UPDATE public.deliveries SET status='cancelled',updated_at=now() WHERE order_id=v.id AND status='pending';
      GET DIAGNOSTICS changed=ROW_COUNT;
      IF changed<>1 THEN RAISE EXCEPTION 'cash delivery cancellation incomplete'; END IF;
      PERFORM pg_catalog.set_config('queuego.timeout_cancel','',true);

      INSERT INTO public.qg_rider_offer_history(order_id,rider_id,offered_at,resolved_at,outcome,attempt)
        SELECT f.order_id,f.rider_id,f.offered_at,now(),'expired',f.attempt
        FROM public.qg_rider_order_offers f WHERE f.order_id=v.id ON CONFLICT DO NOTHING;
      DELETE FROM public.qg_rider_order_offers WHERE order_id=v.id;
      INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
      VALUES(NULL,'no_rider_timeout','order',v.id,'cancelled after unclaimed Rider deadline',
             pg_catalog.jsonb_build_object('reason','NO_RIDER_TIMEOUT','minutes',10));
      IF v.customer_id IS NOT NULL THEN
        INSERT INTO public.notifications(user_id,title,message,type,reference_id)
        VALUES(v.customer_id,'ยกเลิกออเดอร์','ไม่มีไรเดอร์รับงานภายในเวลาที่กำหนด','order',v.id);
      END IF;
      cancelled:=cancelled+1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Pilot timeout cancellation skipped, SQLSTATE %',SQLSTATE;
    END;
  END LOOP;
  RETURN cancelled;
END
$timeout$;
REVOKE ALL ON FUNCTION qg_private.cancel_rider_timeout_cash(integer) FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
