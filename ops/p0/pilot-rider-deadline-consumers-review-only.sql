-- Review only: compose the exact reviewed candidates in an isolated database.
-- Use the stored clock only for explicitly enrolled orders. Preserve the
-- configurable clock and behavior for all existing unenrolled order types.
BEGIN;

DO $patch$
DECLARE
  target record;
  definition text;
  i integer;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('qg_private.guard_rider_offer_deadline()'::regprocedure, '575765e2647986ac47000375676077d8',
     ARRAY[
       $old$o.rider_search_started_at AS started_at$old$,
       $old$v_order.started_at + make_interval(mins => v_timeout_minutes)$old$
     ],
     ARRAY[
       $new$o.rider_search_started_at AS started_at, o.pilot_rider_search_deadline_at$new$,
       $new$coalesce(v_order.pilot_rider_search_deadline_at, v_order.started_at + make_interval(mins => v_timeout_minutes))$new$
     ]),
    ('public.rider_claim_order(uuid)'::regprocedure, '95181df13bcbc6225837086bd1ef28d4',
     ARRAY[
       $old$v_checked_at >= v_order.rider_search_started_at + make_interval(mins=>v_timeout_minutes)$old$
     ],
     ARRAY[
       $new$v_checked_at >= coalesce(v_order.pilot_rider_search_deadline_at, v_order.rider_search_started_at + make_interval(mins=>v_timeout_minutes))$new$
     ]),
    ('public.queuego_guard_cash_order()'::regprocedure, '5fed5ad02b0620f877d22dee8f223f60',
     ARRAY[
       $old$AND now()>=old.rider_search_started_at+make_interval(mins=>coalesce($old$,
       $old$FROM public.system_settings s WHERE s.key='app'),30))$old$
     ],
     ARRAY[
       $new$AND (CASE WHEN old.pilot_rider_search_deadline_at IS NOT NULL
   THEN clock_timestamp()>=old.pilot_rider_search_deadline_at
   ELSE now()>=old.rider_search_started_at+make_interval(mins=>coalesce($new$,
       $new$FROM public.system_settings s WHERE s.key='app'),30)) END)$new$
     ]),
    ('qg_private.cancel_rider_timeout_cash(integer)'::regprocedure, '5e3db1cc7d7570148eddf16afcf627dc',
     ARRAY[
       $old$SELECT o.id,o.customer_id,o.shop_id,o.total_amount$old$,
       $old$AND now()>=o.rider_search_started_at+make_interval(mins=>v_minutes)$old$,
       $old
       $old$ORDER BY o.rider_search_started_at,o.id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED$old$
     ],
     ARRAY[
       $new$SELECT o.id,o.customer_id,o.shop_id,o.total_amount,o.pilot_rider_search_deadline_at$new$,
       $new$AND CASE WHEN o.pilot_rider_search_deadline_at IS NOT NULL
     THEN clock_timestamp()>=o.pilot_rider_search_deadline_at
     ELSE now()>=o.rider_search_started_at+make_interval(mins=>v_minutes)
   END$new$,
       $new
    WHERE s.id=v.shop_id AND v.pilot_rider_search_deadline_at IS NULL;$new$,
       $new$-- Skip known ineligible Pilot cash orders before the bounded batch.
   -- The original financial checks after the dependent row locks remain authoritative.
   AND (o.pilot_rider_search_deadline_at IS NULL OR NOT (
     NOT EXISTS(SELECT 1 FROM public.queuego_cash_order_locks l WHERE l.order_id=o.id)
     OR (SELECT count(*) FROM public.payments p WHERE p.order_id=o.id)<>1
     OR (SELECT count(*) FROM public.deliveries d WHERE d.order_id=o.id)<>1
     OR NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=o.id
       AND p.payment_method='cash' AND p.status='pending'
       AND p.paid_at IS NULL AND nullif(btrim(p.transaction_reference),'') IS NULL
       AND p.amount=o.total_amount AND p.amount>0
       AND p.amount::text NOT IN ('NaN','Infinity','-Infinity'))
     OR NOT EXISTS(SELECT 1 FROM public.deliveries d WHERE d.order_id=o.id
       AND d.status='pending' AND d.rider_id IS NULL)
     OR EXISTS(SELECT 1 FROM public.merchant_cash_receipts x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.rider_cash_advances x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.qg_rider_cash_return_refunds x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.grocery_stock_reservations x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.pos_inventory_reservations x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.orders current_order WHERE current_order.id=o.id AND
        (current_order.paid_at IS NOT NULL OR current_order.cancelled_at IS NOT NULL OR
         (current_order.payment_status IS NOT NULL AND lower(current_order.payment_status) NOT IN ('unpaid','pending'))))
   ))
 ORDER BY (o.pilot_rider_search_deadline_at IS NULL),o.rider_search_started_at,o.id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED$new$
     ])
  ) AS patches(signature,expected_sha,anchors,replacements)
  LOOP
    SELECT pg_get_functiondef(p.oid) INTO definition
    FROM pg_proc p WHERE p.oid=target.signature AND md5(p.prosrc)=target.expected_sha;
    IF definition IS NULL THEN
      RAISE EXCEPTION 'Pilot deadline review candidate drift: %',target.signature;
    END IF;
    FOR i IN 1..cardinality(target.anchors) LOOP
      IF length(definition)-length(replace(definition,target.anchors[i],'')) <> length(target.anchors[i]) THEN
        RAISE EXCEPTION 'Pilot deadline patch anchor drift: %',target.signature;
      END IF;
      definition := replace(definition,target.anchors[i],target.replacements[i]);
    END LOOP;
    EXECUTE definition;
  END LOOP;
END
$patch$;

-- Last-write fence for enrolled orders: even a different existing claim path
-- must not assign a Rider after the persisted deadline. UPDATE holds the
-- order row lock, so recheck wall time here rather than transaction start.
-- Existing RPC auth/eligibility/finance checks remain mandatory.
CREATE FUNCTION qg_private.guard_pilot_rider_assignment_deadline()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $assignment$
BEGIN
  IF OLD.pilot_rider_search_deadline_at IS NOT NULL
     AND OLD.status = 'searching_rider'
     AND OLD.rider_id IS NULL
     AND (NEW.rider_id IS NOT NULL OR NEW.status = 'rider_assigned')
     AND pg_catalog.clock_timestamp() >= OLD.pilot_rider_search_deadline_at
  THEN
    RAISE EXCEPTION 'pilot rider assignment deadline elapsed' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END
$assignment$;
REVOKE ALL ON FUNCTION qg_private.guard_pilot_rider_assignment_deadline()
 FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER aa_pilot_rider_assignment_deadline
 BEFORE UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION qg_private.guard_pilot_rider_assignment_deadline();

-- Inspect the final row after every BEFORE trigger. The first fence rejects
-- ordinary late claims early; this one also rejects assignments introduced by
-- another trigger during an UPDATE of an unrelated column.
CREATE TRIGGER zz_pilot_rider_assignment_deadline_final
 AFTER UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION qg_private.guard_pilot_rider_assignment_deadline();

-- Derive a private Pilot-only terminalizer from the just-reviewed composition.
-- Keep the existing helper unchanged for legacy callers; no scheduler is
-- installed by this review candidate.
DO $pilot_scope$
DECLARE
  definition text;
  name_anchor constant text := 'CREATE OR REPLACE FUNCTION qg_private.cancel_rider_timeout_cash(';
  scope_anchor constant text := $old$WHERE o.order_type='shopping' AND o.sales_channel='QUEUEGO_DELIVERY'$old$;
BEGIN
  SELECT pg_get_functiondef('qg_private.cancel_rider_timeout_cash(integer)'::regprocedure)
    INTO definition;
  IF length(definition)-length(replace(definition,name_anchor,'')) <> length(name_anchor)
     OR length(definition)-length(replace(definition,scope_anchor,'')) <> length(scope_anchor)
  THEN RAISE EXCEPTION 'Pilot-only timeout composition anchor drift'; END IF;
  definition := replace(definition,name_anchor,
    'CREATE OR REPLACE FUNCTION qg_private.cancel_pilot_rider_timeout_cash(');
  definition := replace(definition,scope_anchor,
    scope_anchor || ' AND o.pilot_rider_search_deadline_at IS NOT NULL');
  EXECUTE definition;
END
$pilot_scope$;

REVOKE ALL ON FUNCTION qg_private.cancel_pilot_rider_timeout_cash(integer)
 FROM PUBLIC, anon, authenticated, service_role;

-- Proposed command for the existing trusted dispatcher cron, after separate
-- rollout approval. Never schedule or replace the live job in this file.
CREATE FUNCTION qg_private.run_pilot_rider_dispatch_tick()
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $tick$
DECLARE
  cancelled integer;
  offered integer;
BEGIN
  IF session_user IS DISTINCT FROM 'postgres' OR current_user IS DISTINCT FROM 'postgres'
  THEN RAISE EXCEPTION 'private cron session required' USING ERRCODE='42501'; END IF;
  -- #1690 exact reviewed dispatcher body: original baseline + selection/ranking patch.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid=pg_catalog.to_regprocedure('public.qg_dispatch_rider_offers()')
      AND pg_catalog.md5(p.prosrc)='24364c1c1c74ec88293060fe71fc2114')
  THEN RAISE EXCEPTION 'Pilot dispatcher tick source drift'; END IF;
  cancelled := qg_private.cancel_pilot_rider_timeout_cash(30);
  -- Do not allow timeout-only trigger context to leak into dispatch.
  PERFORM pg_catalog.set_config('queuego.timeout_cancel','',true);
  PERFORM pg_catalog.set_config('queuego.v22_transition','',true);
  offered := public.qg_dispatch_rider_offers();
  RETURN pg_catalog.jsonb_build_object('cancelled',cancelled,'offered',offered);
END
$tick$;
REVOKE ALL ON FUNCTION qg_private.run_pilot_rider_dispatch_tick()
 FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
minutes',v_minutes$old$,
       $old$VALUES(v.customer_id,'ยกเลิกออเดอร์','ไม่มีไรเดอร์รับงานภายในเวลาที่กำหนด','order',v.id);$old$,
       $old$FROM public.shop_profiles s WHERE s.id=v.shop_id;$old$,
       $old$ORDER BY o.rider_search_started_at,o.id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED$old$
     ],
     ARRAY[
       $new$SELECT o.id,o.customer_id,o.shop_id,o.total_amount,o.pilot_rider_search_deadline_at$new$,
       $new$AND CASE WHEN o.pilot_rider_search_deadline_at IS NOT NULL
     THEN clock_timestamp()>=o.pilot_rider_search_deadline_at
     ELSE now()>=o.rider_search_started_at+make_interval(mins=>v_minutes)
   END$new$,
       $new$'minutes',CASE WHEN v.pilot_rider_search_deadline_at IS NOT NULL THEN 10 ELSE v_minutes END$new$,
       $new$FROM public.shop_profiles s
    WHERE s.id=v.shop_id AND v.pilot_rider_search_deadline_at IS NULL;$new$,
       $new$-- Skip known ineligible Pilot cash orders before the bounded batch.
   -- The original financial checks after the dependent row locks remain authoritative.
   AND (o.pilot_rider_search_deadline_at IS NULL OR NOT (
     NOT EXISTS(SELECT 1 FROM public.queuego_cash_order_locks l WHERE l.order_id=o.id)
     OR (SELECT count(*) FROM public.payments p WHERE p.order_id=o.id)<>1
     OR (SELECT count(*) FROM public.deliveries d WHERE d.order_id=o.id)<>1
     OR NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=o.id
       AND p.payment_method='cash' AND p.status='pending'
       AND p.paid_at IS NULL AND nullif(btrim(p.transaction_reference),'') IS NULL
       AND p.amount=o.total_amount AND p.amount>0
       AND p.amount::text NOT IN ('NaN','Infinity','-Infinity'))
     OR NOT EXISTS(SELECT 1 FROM public.deliveries d WHERE d.order_id=o.id
       AND d.status='pending' AND d.rider_id IS NULL)
     OR EXISTS(SELECT 1 FROM public.merchant_cash_receipts x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.rider_cash_advances x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.qg_rider_cash_return_refunds x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.grocery_stock_reservations x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.pos_inventory_reservations x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.orders current_order WHERE current_order.id=o.id AND
        (current_order.paid_at IS NOT NULL OR current_order.cancelled_at IS NOT NULL OR
         (current_order.payment_status IS NOT NULL AND lower(current_order.payment_status) NOT IN ('unpaid','pending'))))
   ))
 ORDER BY (o.pilot_rider_search_deadline_at IS NULL),o.rider_search_started_at,o.id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED$new$
     ])
  ) AS patches(signature,expected_sha,anchors,replacements)
  LOOP
    SELECT pg_get_functiondef(p.oid) INTO definition
    FROM pg_proc p WHERE p.oid=target.signature AND md5(p.prosrc)=target.expected_sha;
    IF definition IS NULL THEN
      RAISE EXCEPTION 'Pilot deadline review candidate drift: %',target.signature;
    END IF;
    FOR i IN 1..cardinality(target.anchors) LOOP
      IF length(definition)-length(replace(definition,target.anchors[i],'')) <> length(target.anchors[i]) THEN
        RAISE EXCEPTION 'Pilot deadline patch anchor drift: %',target.signature;
      END IF;
      definition := replace(definition,target.anchors[i],target.replacements[i]);
    END LOOP;
    EXECUTE definition;
  END LOOP;
END
$patch$;

-- Last-write fence for enrolled orders: even a different existing claim path
-- must not assign a Rider after the persisted deadline. UPDATE holds the
-- order row lock, so recheck wall time here rather than transaction start.
-- Existing RPC auth/eligibility/finance checks remain mandatory.
CREATE FUNCTION qg_private.guard_pilot_rider_assignment_deadline()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $assignment$
BEGIN
  IF OLD.pilot_rider_search_deadline_at IS NOT NULL
     AND OLD.status = 'searching_rider'
     AND OLD.rider_id IS NULL
     AND (NEW.rider_id IS NOT NULL OR NEW.status = 'rider_assigned')
     AND pg_catalog.clock_timestamp() >= OLD.pilot_rider_search_deadline_at
  THEN
    RAISE EXCEPTION 'pilot rider assignment deadline elapsed' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END
$assignment$;
REVOKE ALL ON FUNCTION qg_private.guard_pilot_rider_assignment_deadline()
 FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER aa_pilot_rider_assignment_deadline
 BEFORE UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION qg_private.guard_pilot_rider_assignment_deadline();

-- Inspect the final row after every BEFORE trigger. The first fence rejects
-- ordinary late claims early; this one also rejects assignments introduced by
-- another trigger during an UPDATE of an unrelated column.
CREATE TRIGGER zz_pilot_rider_assignment_deadline_final
 AFTER UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION qg_private.guard_pilot_rider_assignment_deadline();

-- Derive a private Pilot-only terminalizer from the just-reviewed composition.
-- Keep the existing helper unchanged for legacy callers; no scheduler is
-- installed by this review candidate.
DO $pilot_scope$
DECLARE
  definition text;
  name_anchor constant text := 'CREATE OR REPLACE FUNCTION qg_private.cancel_rider_timeout_cash(';
  scope_anchor constant text := $old$WHERE o.order_type='shopping' AND o.sales_channel='QUEUEGO_DELIVERY'$old$;
BEGIN
  SELECT pg_get_functiondef('qg_private.cancel_rider_timeout_cash(integer)'::regprocedure)
    INTO definition;
  IF length(definition)-length(replace(definition,name_anchor,'')) <> length(name_anchor)
     OR length(definition)-length(replace(definition,scope_anchor,'')) <> length(scope_anchor)
  THEN RAISE EXCEPTION 'Pilot-only timeout composition anchor drift'; END IF;
  definition := replace(definition,name_anchor,
    'CREATE OR REPLACE FUNCTION qg_private.cancel_pilot_rider_timeout_cash(');
  definition := replace(definition,scope_anchor,
    scope_anchor || ' AND o.pilot_rider_search_deadline_at IS NOT NULL');
  EXECUTE definition;
END
$pilot_scope$;

REVOKE ALL ON FUNCTION qg_private.cancel_pilot_rider_timeout_cash(integer)
 FROM PUBLIC, anon, authenticated, service_role;

-- Proposed command for the existing trusted dispatcher cron, after separate
-- rollout approval. Never schedule or replace the live job in this file.
CREATE FUNCTION qg_private.run_pilot_rider_dispatch_tick()
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $tick$
DECLARE
  cancelled integer;
  offered integer;
BEGIN
  IF session_user IS DISTINCT FROM 'postgres' OR current_user IS DISTINCT FROM 'postgres'
  THEN RAISE EXCEPTION 'private cron session required' USING ERRCODE='42501'; END IF;
  -- #1690 exact reviewed dispatcher body: original baseline + selection/ranking patch.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid=pg_catalog.to_regprocedure('public.qg_dispatch_rider_offers()')
      AND pg_catalog.md5(p.prosrc)='24364c1c1c74ec88293060fe71fc2114')
  THEN RAISE EXCEPTION 'Pilot dispatcher tick source drift'; END IF;
  cancelled := qg_private.cancel_pilot_rider_timeout_cash(30);
  -- Do not allow timeout-only trigger context to leak into dispatch.
  PERFORM pg_catalog.set_config('queuego.timeout_cancel','',true);
  PERFORM pg_catalog.set_config('queuego.v22_transition','',true);
  offered := public.qg_dispatch_rider_offers();
  RETURN pg_catalog.jsonb_build_object('cancelled',cancelled,'offered',offered);
END
$tick$;
REVOKE ALL ON FUNCTION qg_private.run_pilot_rider_dispatch_tick()
 FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
minutes',CASE WHEN v.pilot_rider_search_deadline_at IS NOT NULL THEN 10 ELSE v_minutes END$new$,
       $new$VALUES(v.customer_id,'ยกเลิกออเดอร์',
       CASE WHEN v.pilot_rider_search_deadline_at IS NOT NULL
       THEN 'ขออภัย ไม่พบไรเดอร์ภายใน 10 นาที ระบบจึงยกเลิกคำสั่งซื้อของคุณโดยอัตโนมัติ'
       ELSE 'ไม่มีไรเดอร์รับงานภายในเวลาที่กำหนด' END,'order',v.id);$new$,
       $new$FROM public.shop_profiles s
    WHERE s.id=v.shop_id AND v.pilot_rider_search_deadline_at IS NULL;$new$,
       $new$-- Skip known ineligible Pilot cash orders before the bounded batch.
   -- The original financial checks after the dependent row locks remain authoritative.
   AND (o.pilot_rider_search_deadline_at IS NULL OR NOT (
     NOT EXISTS(SELECT 1 FROM public.queuego_cash_order_locks l WHERE l.order_id=o.id)
     OR (SELECT count(*) FROM public.payments p WHERE p.order_id=o.id)<>1
     OR (SELECT count(*) FROM public.deliveries d WHERE d.order_id=o.id)<>1
     OR NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=o.id
       AND p.payment_method='cash' AND p.status='pending'
       AND p.paid_at IS NULL AND nullif(btrim(p.transaction_reference),'') IS NULL
       AND p.amount=o.total_amount AND p.amount>0
       AND p.amount::text NOT IN ('NaN','Infinity','-Infinity'))
     OR NOT EXISTS(SELECT 1 FROM public.deliveries d WHERE d.order_id=o.id
       AND d.status='pending' AND d.rider_id IS NULL)
     OR EXISTS(SELECT 1 FROM public.merchant_cash_receipts x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.rider_cash_advances x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.qg_rider_cash_return_refunds x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.grocery_stock_reservations x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.pos_inventory_reservations x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.orders current_order WHERE current_order.id=o.id AND
        (current_order.paid_at IS NOT NULL OR current_order.cancelled_at IS NOT NULL OR
         (current_order.payment_status IS NOT NULL AND lower(current_order.payment_status) NOT IN ('unpaid','pending'))))
   ))
 ORDER BY (o.pilot_rider_search_deadline_at IS NULL),o.rider_search_started_at,o.id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED$new$
     ])
  ) AS patches(signature,expected_sha,anchors,replacements)
  LOOP
    SELECT pg_get_functiondef(p.oid) INTO definition
    FROM pg_proc p WHERE p.oid=target.signature AND md5(p.prosrc)=target.expected_sha;
    IF definition IS NULL THEN
      RAISE EXCEPTION 'Pilot deadline review candidate drift: %',target.signature;
    END IF;
    FOR i IN 1..cardinality(target.anchors) LOOP
      IF length(definition)-length(replace(definition,target.anchors[i],'')) <> length(target.anchors[i]) THEN
        RAISE EXCEPTION 'Pilot deadline patch anchor drift: %',target.signature;
      END IF;
      definition := replace(definition,target.anchors[i],target.replacements[i]);
    END LOOP;
    EXECUTE definition;
  END LOOP;
END
$patch$;

-- Last-write fence for enrolled orders: even a different existing claim path
-- must not assign a Rider after the persisted deadline. UPDATE holds the
-- order row lock, so recheck wall time here rather than transaction start.
-- Existing RPC auth/eligibility/finance checks remain mandatory.
CREATE FUNCTION qg_private.guard_pilot_rider_assignment_deadline()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $assignment$
BEGIN
  IF OLD.pilot_rider_search_deadline_at IS NOT NULL
     AND OLD.status = 'searching_rider'
     AND OLD.rider_id IS NULL
     AND (NEW.rider_id IS NOT NULL OR NEW.status = 'rider_assigned')
     AND pg_catalog.clock_timestamp() >= OLD.pilot_rider_search_deadline_at
  THEN
    RAISE EXCEPTION 'pilot rider assignment deadline elapsed' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END
$assignment$;
REVOKE ALL ON FUNCTION qg_private.guard_pilot_rider_assignment_deadline()
 FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER aa_pilot_rider_assignment_deadline
 BEFORE UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION qg_private.guard_pilot_rider_assignment_deadline();

-- Inspect the final row after every BEFORE trigger. The first fence rejects
-- ordinary late claims early; this one also rejects assignments introduced by
-- another trigger during an UPDATE of an unrelated column.
CREATE TRIGGER zz_pilot_rider_assignment_deadline_final
 AFTER UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION qg_private.guard_pilot_rider_assignment_deadline();

-- Derive a private Pilot-only terminalizer from the just-reviewed composition.
-- Keep the existing helper unchanged for legacy callers; no scheduler is
-- installed by this review candidate.
DO $pilot_scope$
DECLARE
  definition text;
  name_anchor constant text := 'CREATE OR REPLACE FUNCTION qg_private.cancel_rider_timeout_cash(';
  scope_anchor constant text := $old$WHERE o.order_type='shopping' AND o.sales_channel='QUEUEGO_DELIVERY'$old$;
BEGIN
  SELECT pg_get_functiondef('qg_private.cancel_rider_timeout_cash(integer)'::regprocedure)
    INTO definition;
  IF length(definition)-length(replace(definition,name_anchor,'')) <> length(name_anchor)
     OR length(definition)-length(replace(definition,scope_anchor,'')) <> length(scope_anchor)
  THEN RAISE EXCEPTION 'Pilot-only timeout composition anchor drift'; END IF;
  definition := replace(definition,name_anchor,
    'CREATE OR REPLACE FUNCTION qg_private.cancel_pilot_rider_timeout_cash(');
  definition := replace(definition,scope_anchor,
    scope_anchor || ' AND o.pilot_rider_search_deadline_at IS NOT NULL');
  EXECUTE definition;
END
$pilot_scope$;

REVOKE ALL ON FUNCTION qg_private.cancel_pilot_rider_timeout_cash(integer)
 FROM PUBLIC, anon, authenticated, service_role;

-- Proposed command for the existing trusted dispatcher cron, after separate
-- rollout approval. Never schedule or replace the live job in this file.
CREATE FUNCTION qg_private.run_pilot_rider_dispatch_tick()
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $tick$
DECLARE
  cancelled integer;
  offered integer;
BEGIN
  IF session_user IS DISTINCT FROM 'postgres' OR current_user IS DISTINCT FROM 'postgres'
  THEN RAISE EXCEPTION 'private cron session required' USING ERRCODE='42501'; END IF;
  -- #1690 exact reviewed dispatcher body: original baseline + selection/ranking patch.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid=pg_catalog.to_regprocedure('public.qg_dispatch_rider_offers()')
      AND pg_catalog.md5(p.prosrc)='24364c1c1c74ec88293060fe71fc2114')
  THEN RAISE EXCEPTION 'Pilot dispatcher tick source drift'; END IF;
  cancelled := qg_private.cancel_pilot_rider_timeout_cash(30);
  -- Do not allow timeout-only trigger context to leak into dispatch.
  PERFORM pg_catalog.set_config('queuego.timeout_cancel','',true);
  PERFORM pg_catalog.set_config('queuego.v22_transition','',true);
  offered := public.qg_dispatch_rider_offers();
  RETURN pg_catalog.jsonb_build_object('cancelled',cancelled,'offered',offered);
END
$tick$;
REVOKE ALL ON FUNCTION qg_private.run_pilot_rider_dispatch_tick()
 FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
minutes',v_minutes$old$,
       $old$VALUES(v.customer_id,'ยกเลิกออเดอร์','ไม่มีไรเดอร์รับงานภายในเวลาที่กำหนด','order',v.id);$old$,
       $old$FROM public.shop_profiles s WHERE s.id=v.shop_id;$old$,
       $old$ORDER BY o.rider_search_started_at,o.id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED$old$
     ],
     ARRAY[
       $new$SELECT o.id,o.customer_id,o.shop_id,o.total_amount,o.pilot_rider_search_deadline_at$new$,
       $new$AND CASE WHEN o.pilot_rider_search_deadline_at IS NOT NULL
     THEN clock_timestamp()>=o.pilot_rider_search_deadline_at
     ELSE now()>=o.rider_search_started_at+make_interval(mins=>v_minutes)
   END$new$,
       $new$'minutes',CASE WHEN v.pilot_rider_search_deadline_at IS NOT NULL THEN 10 ELSE v_minutes END$new$,
       $new$FROM public.shop_profiles s
    WHERE s.id=v.shop_id AND v.pilot_rider_search_deadline_at IS NULL;$new$,
       $new$-- Skip known ineligible Pilot cash orders before the bounded batch.
   -- The original financial checks after the dependent row locks remain authoritative.
   AND (o.pilot_rider_search_deadline_at IS NULL OR NOT (
     NOT EXISTS(SELECT 1 FROM public.queuego_cash_order_locks l WHERE l.order_id=o.id)
     OR (SELECT count(*) FROM public.payments p WHERE p.order_id=o.id)<>1
     OR (SELECT count(*) FROM public.deliveries d WHERE d.order_id=o.id)<>1
     OR NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=o.id
       AND p.payment_method='cash' AND p.status='pending'
       AND p.paid_at IS NULL AND nullif(btrim(p.transaction_reference),'') IS NULL
       AND p.amount=o.total_amount AND p.amount>0
       AND p.amount::text NOT IN ('NaN','Infinity','-Infinity'))
     OR NOT EXISTS(SELECT 1 FROM public.deliveries d WHERE d.order_id=o.id
       AND d.status='pending' AND d.rider_id IS NULL)
     OR EXISTS(SELECT 1 FROM public.merchant_cash_receipts x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.rider_cash_advances x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.qg_rider_cash_return_refunds x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.grocery_stock_reservations x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.pos_inventory_reservations x WHERE x.order_id=o.id)
     OR EXISTS(SELECT 1 FROM public.orders current_order WHERE current_order.id=o.id AND
        (current_order.paid_at IS NOT NULL OR current_order.cancelled_at IS NOT NULL OR
         (current_order.payment_status IS NOT NULL AND lower(current_order.payment_status) NOT IN ('unpaid','pending'))))
   ))
 ORDER BY (o.pilot_rider_search_deadline_at IS NULL),o.rider_search_started_at,o.id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED$new$
     ])
  ) AS patches(signature,expected_sha,anchors,replacements)
  LOOP
    SELECT pg_get_functiondef(p.oid) INTO definition
    FROM pg_proc p WHERE p.oid=target.signature AND md5(p.prosrc)=target.expected_sha;
    IF definition IS NULL THEN
      RAISE EXCEPTION 'Pilot deadline review candidate drift: %',target.signature;
    END IF;
    FOR i IN 1..cardinality(target.anchors) LOOP
      IF length(definition)-length(replace(definition,target.anchors[i],'')) <> length(target.anchors[i]) THEN
        RAISE EXCEPTION 'Pilot deadline patch anchor drift: %',target.signature;
      END IF;
      definition := replace(definition,target.anchors[i],target.replacements[i]);
    END LOOP;
    EXECUTE definition;
  END LOOP;
END
$patch$;

-- Last-write fence for enrolled orders: even a different existing claim path
-- must not assign a Rider after the persisted deadline. UPDATE holds the
-- order row lock, so recheck wall time here rather than transaction start.
-- Existing RPC auth/eligibility/finance checks remain mandatory.
CREATE FUNCTION qg_private.guard_pilot_rider_assignment_deadline()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $assignment$
BEGIN
  IF OLD.pilot_rider_search_deadline_at IS NOT NULL
     AND OLD.status = 'searching_rider'
     AND OLD.rider_id IS NULL
     AND (NEW.rider_id IS NOT NULL OR NEW.status = 'rider_assigned')
     AND pg_catalog.clock_timestamp() >= OLD.pilot_rider_search_deadline_at
  THEN
    RAISE EXCEPTION 'pilot rider assignment deadline elapsed' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END
$assignment$;
REVOKE ALL ON FUNCTION qg_private.guard_pilot_rider_assignment_deadline()
 FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER aa_pilot_rider_assignment_deadline
 BEFORE UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION qg_private.guard_pilot_rider_assignment_deadline();

-- Inspect the final row after every BEFORE trigger. The first fence rejects
-- ordinary late claims early; this one also rejects assignments introduced by
-- another trigger during an UPDATE of an unrelated column.
CREATE TRIGGER zz_pilot_rider_assignment_deadline_final
 AFTER UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION qg_private.guard_pilot_rider_assignment_deadline();

-- Derive a private Pilot-only terminalizer from the just-reviewed composition.
-- Keep the existing helper unchanged for legacy callers; no scheduler is
-- installed by this review candidate.
DO $pilot_scope$
DECLARE
  definition text;
  name_anchor constant text := 'CREATE OR REPLACE FUNCTION qg_private.cancel_rider_timeout_cash(';
  scope_anchor constant text := $old$WHERE o.order_type='shopping' AND o.sales_channel='QUEUEGO_DELIVERY'$old$;
BEGIN
  SELECT pg_get_functiondef('qg_private.cancel_rider_timeout_cash(integer)'::regprocedure)
    INTO definition;
  IF length(definition)-length(replace(definition,name_anchor,'')) <> length(name_anchor)
     OR length(definition)-length(replace(definition,scope_anchor,'')) <> length(scope_anchor)
  THEN RAISE EXCEPTION 'Pilot-only timeout composition anchor drift'; END IF;
  definition := replace(definition,name_anchor,
    'CREATE OR REPLACE FUNCTION qg_private.cancel_pilot_rider_timeout_cash(');
  definition := replace(definition,scope_anchor,
    scope_anchor || ' AND o.pilot_rider_search_deadline_at IS NOT NULL');
  EXECUTE definition;
END
$pilot_scope$;

REVOKE ALL ON FUNCTION qg_private.cancel_pilot_rider_timeout_cash(integer)
 FROM PUBLIC, anon, authenticated, service_role;

-- Proposed command for the existing trusted dispatcher cron, after separate
-- rollout approval. Never schedule or replace the live job in this file.
CREATE FUNCTION qg_private.run_pilot_rider_dispatch_tick()
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $tick$
DECLARE
  cancelled integer;
  offered integer;
BEGIN
  IF session_user IS DISTINCT FROM 'postgres' OR current_user IS DISTINCT FROM 'postgres'
  THEN RAISE EXCEPTION 'private cron session required' USING ERRCODE='42501'; END IF;
  -- #1690 exact reviewed dispatcher body: original baseline + selection/ranking patch.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid=pg_catalog.to_regprocedure('public.qg_dispatch_rider_offers()')
      AND pg_catalog.md5(p.prosrc)='24364c1c1c74ec88293060fe71fc2114')
  THEN RAISE EXCEPTION 'Pilot dispatcher tick source drift'; END IF;
  cancelled := qg_private.cancel_pilot_rider_timeout_cash(30);
  -- Do not allow timeout-only trigger context to leak into dispatch.
  PERFORM pg_catalog.set_config('queuego.timeout_cancel','',true);
  PERFORM pg_catalog.set_config('queuego.v22_transition','',true);
  offered := public.qg_dispatch_rider_offers();
  RETURN pg_catalog.jsonb_build_object('cancelled',cancelled,'offered',offered);
END
$tick$;
REVOKE ALL ON FUNCTION qg_private.run_pilot_rider_dispatch_tick()
 FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
