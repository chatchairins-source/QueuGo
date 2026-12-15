-- Testing only. Requires the existing Pilot checkout and stock trigger catalog.
-- Never apply to Production without the owner's deployment authorization.
-- No order, payment, or inventory rows are changed by this script.
BEGIN;
DO $preflight$
DECLARE e record; actual text;
BEGIN
 FOR e IN SELECT * FROM (VALUES
  ('qg_private.pilot_cash_stock_catalog_ready()','67ed64ef47733de3c10575afbceb9b2c'),
  ('qg_private.pilot_cash_stock_candidate(uuid)','7a2c56011b69acba82177a0debf91d8c'),
  ('qg_private.pilot_cash_stock_snapshot(uuid)','10428eab3a2d7938d9a7352c1bf03765'),
  ('qg_private.pilot_cash_stock_assert_return(uuid,jsonb)','2abb9089c276874ccb96ac6b8043ace3')
 ) AS expected(signature,digest) LOOP
  SELECT md5(prosrc) INTO actual FROM pg_proc WHERE oid=to_regprocedure(e.signature);
  IF actual IS NOT NULL AND actual<>e.digest THEN RAISE EXCEPTION 'Stock helper source drift: %',e.signature; END IF;
 END LOOP;
END $preflight$;
CREATE OR REPLACE FUNCTION qg_private.pilot_cash_stock_catalog_ready()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO ''
AS $catalog$
 WITH expected(rel,trig,fn,kind,cols,digest) AS (VALUES
 ('order_items','grocery_item_stock','qg_grocery_item_stock',29,ARRAY['order_id','product_id','quantity']::text[],'64c2138a33ade496d9a1b94cfa5a2e86'),
 ('orders','grocery_cancel_stock','qg_grocery_cancel_stock',17,ARRAY['status']::text[],'86b4412f8da968644d9c0794e3065e92'),
 ('order_items','qg_pos_generic_item_stock','qg_pos_generic_item_stock',29,ARRAY['order_id','product_id','quantity']::text[],'186963dce22257333923e935f131abff'),
 ('orders','qg_pos_generic_cancel_stock','qg_pos_generic_cancel_stock',17,ARRAY['status']::text[],'3ed5b2b3685d3cb77b79db1534434234'),
 ('products','qg_inventory_tracking_guard','qg_inventory_tracking_guard',23,ARRAY['grocery_master_id','inventory_stock_tracking']::text[],'56f4168fc927adbddf6db2cc27b30ca5'),
 ('products','qg_pos_inventory_stock_guard','qg_pos_inventory_stock_guard',19,ARRAY['stock']::text[],'7cc4c8dd33643ef3f1184bd8964662c3'),
 ('products','qg_pos_inventory_stock_audit','qg_pos_inventory_stock_audit',21,ARRAY['stock']::text[],'7e47914e0db361993cdfbd11d61d3254'),
 ('products','qg_pos_inventory_tracking_audit','qg_pos_inventory_tracking_audit',17,ARRAY['inventory_stock_tracking']::text[],'7c1a513ea43cd24c34f7ec24ba674ef4'),
 ('market_products','qg_market_inventory_owner_guard','qg_market_inventory_owner_guard',31,ARRAY['product_id','shop_id']::text[],'7e136dd9c695ec554cc2da48a77ea6eb')
 )
 SELECT count(*)=9 AND coalesce(bool_and(coalesce(
  t.tgenabled IN ('O','A') AND t.tgtype=e.kind AND t.tgqual IS NULL
  AND p.oid=pg_catalog.to_regprocedure('public.'||e.fn||'()')
  AND p.prosecdef AND pg_catalog.md5(p.prosrc)=e.digest
  AND NOT pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE')
  AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text)
       FROM pg_catalog.pg_attribute a WHERE a.attrelid=t.tgrelid AND a.attnum=ANY(t.tgattr))=e.cols
  AND (SELECT count(*) FROM pg_catalog.pg_trigger x WHERE x.tgrelid=t.tgrelid AND x.tgfoid=t.tgfoid
       AND NOT x.tgisinternal AND x.tgenabled IN ('O','A'))=1,false)),false)
 FROM expected e
 LEFT JOIN pg_catalog.pg_trigger t ON t.tgrelid=pg_catalog.to_regclass('public.'||e.rel) AND t.tgname=e.trig AND NOT t.tgisinternal
 LEFT JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
$catalog$;

-- Deliberately restrict to food delivery, not Market, POS sales or captured
-- payment. Every tracked item must own exactly one matching open reservation;
-- all other legacy cash/ledger/clock checks remain in the terminalizer.
CREATE OR REPLACE FUNCTION qg_private.pilot_cash_stock_candidate(oid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO ''
AS $candidate$
 WITH res AS (
  SELECT 'grocery' AS owner,item_id,product_id,quantity,released FROM public.grocery_stock_reservations WHERE order_id=oid
  UNION ALL
  SELECT 'generic',item_id,product_id,quantity,released FROM public.pos_inventory_reservations WHERE order_id=oid
 ), items AS (
  SELECT i.id,i.product_id,i.quantity,p.shop_id,p.stock,
    CASE WHEN p.grocery_master_id IS NOT NULL THEN CASE WHEN p.grocery_stock_tracking THEN 'grocery' END
         WHEN p.inventory_stock_tracking THEN 'generic' END AS owner,
    p.id IS NOT NULL AS product_found
  FROM public.order_items i LEFT JOIN public.products p ON p.id=i.product_id WHERE i.order_id=oid
 )
 SELECT EXISTS(SELECT 1 FROM public.orders o WHERE o.id=oid AND o.fulfillment_vertical='food')
  AND NOT EXISTS(SELECT 1 FROM items i JOIN public.market_products m ON m.product_id=i.product_id)
  AND NOT EXISTS(SELECT 1 FROM items i JOIN public.orders o ON o.id=oid
       WHERE NOT i.product_found OR i.shop_id IS DISTINCT FROM o.shop_id)
  AND NOT EXISTS(SELECT 1 FROM res r LEFT JOIN items i ON i.id=r.item_id
       WHERE i.id IS NULL OR r.product_id IS DISTINCT FROM i.product_id
        OR r.owner IS DISTINCT FROM i.owner OR r.quantity IS DISTINCT FROM i.quantity
        OR r.released IS DISTINCT FROM false OR r.quantity IS NULL OR r.quantity<=0
        OR i.stock IS NULL OR i.stock<0)
  AND NOT EXISTS(SELECT 1 FROM items i WHERE i.owner IS NOT NULL AND
       (SELECT count(*) FROM res r WHERE r.item_id=i.id AND r.owner=i.owner)<>1)
  AND (NOT EXISTS(SELECT 1 FROM res) OR qg_private.pilot_cash_stock_catalog_ready())
$candidate$;

-- Caller already holds the order lock. Lock reservation and product rows
-- before changing state so the before/after comparison is transactional.
CREATE OR REPLACE FUNCTION qg_private.pilot_cash_stock_snapshot(oid uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $snapshot$
DECLARE result jsonb;
BEGIN
 PERFORM 1 FROM public.grocery_stock_reservations r WHERE r.order_id=oid ORDER BY r.product_id,r.item_id FOR UPDATE;
 PERFORM 1 FROM public.pos_inventory_reservations r WHERE r.order_id=oid ORDER BY r.product_id,r.item_id FOR UPDATE;
 PERFORM 1 FROM public.products p WHERE p.id IN (
  SELECT product_id FROM public.grocery_stock_reservations WHERE order_id=oid
  UNION SELECT product_id FROM public.pos_inventory_reservations WHERE order_id=oid
 ) ORDER BY p.id FOR UPDATE;
 SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.owner,r.item_id),'[]'::jsonb)
 INTO result FROM (
 SELECT 'grocery' AS owner,g.item_id,g.product_id,g.quantity,g.released,p.stock
 FROM public.grocery_stock_reservations g LEFT JOIN public.products p ON p.id=g.product_id WHERE g.order_id=oid
 UNION ALL SELECT 'generic',g.item_id,g.product_id,g.quantity,g.released,p.stock
 FROM public.pos_inventory_reservations g LEFT JOIN public.products p ON p.id=g.product_id WHERE g.order_id=oid
 ) r;
 RETURN result;
END
$snapshot$;

CREATE OR REPLACE FUNCTION qg_private.pilot_cash_stock_assert_return(oid uuid,before_rows jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $assert$
DECLARE after_rows jsonb;
BEGIN
 after_rows:=qg_private.pilot_cash_stock_snapshot(oid);
 IF jsonb_array_length(before_rows)<>jsonb_array_length(after_rows)
 OR EXISTS(
   SELECT 1 FROM jsonb_to_recordset(before_rows) AS b(owner text,item_id uuid,product_id uuid,quantity int,released bool,stock int)
   FULL JOIN jsonb_to_recordset(after_rows) AS a(owner text,item_id uuid,product_id uuid,quantity int,released bool,stock int)
    USING(owner,item_id)
   WHERE a.item_id IS NULL OR b.item_id IS NULL OR a.product_id IS DISTINCT FROM b.product_id
    OR a.quantity IS DISTINCT FROM b.quantity OR b.released IS DISTINCT FROM false OR a.released IS DISTINCT FROM true
 )
 OR EXISTS(
   SELECT 1 FROM (
    SELECT product_id,min(stock) AS before_stock,sum(quantity)::bigint AS qty
    FROM jsonb_to_recordset(before_rows) AS b(product_id uuid,quantity int,stock int) GROUP BY product_id
   ) b LEFT JOIN public.products p ON p.id=b.product_id
   WHERE p.stock::bigint IS DISTINCT FROM b.before_stock::bigint+b.qty
 )
 THEN RAISE EXCEPTION 'Pilot cash stock return incomplete'; END IF;
END
$assert$;
REVOKE ALL ON FUNCTION qg_private.pilot_cash_stock_catalog_ready(),qg_private.pilot_cash_stock_candidate(uuid),qg_private.pilot_cash_stock_snapshot(uuid),qg_private.pilot_cash_stock_assert_return(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;


DO $patch$
DECLARE d text; i integer;
 a text[]:=ARRAY[
 $a$  cancelled integer:=0;$a$,
 $a$        OR EXISTS(SELECT 1 FROM public.grocery_stock_reservations WHERE order_id=v.id)
        OR EXISTS(SELECT 1 FROM public.pos_inventory_reservations WHERE order_id=v.id)$a$,
 $a$      PERFORM pg_catalog.set_config('queuego.timeout_cancel','pilot-v1',true);$a$,
 $a$      IF changed<>1 THEN RAISE EXCEPTION 'cash order cancellation incomplete'; END IF;$a$
 ];
 b text[]:=ARRAY[
 $b$  cancelled integer:=0;
  stock_before jsonb;$b$,
 $b$        OR NOT qg_private.pilot_cash_stock_candidate(v.id)$b$,
 $b$      stock_before:=qg_private.pilot_cash_stock_snapshot(v.id);
      IF NOT qg_private.pilot_cash_stock_candidate(v.id) THEN CONTINUE; END IF;
      PERFORM pg_catalog.set_config('queuego.timeout_cancel','pilot-v1',true);$b$,
 $b$      IF changed<>1 THEN RAISE EXCEPTION 'cash order cancellation incomplete'; END IF;
      PERFORM qg_private.pilot_cash_stock_assert_return(v.id,stock_before);$b$
 ];
BEGIN
 IF NOT qg_private.pilot_cash_stock_catalog_ready() THEN RAISE EXCEPTION 'Stock catalog drift'; END IF;
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='qg_private.cancel_rider_timeout_cash(integer)'::regprocedure)='ad07d450bf6ed0d944fbe12031593a8e' THEN RETURN; END IF;
 SELECT pg_get_functiondef(p.oid) INTO d FROM pg_proc p
 WHERE p.oid='qg_private.cancel_rider_timeout_cash(integer)'::regprocedure
 AND md5(p.prosrc)='e182d6fda1f24516bbd72fb7b8b789ab' AND p.prosecdef;
 IF d IS NULL THEN RAISE EXCEPTION 'Timeout source drift'; END IF;
 FOR i IN 1..cardinality(a) LOOP
  IF length(d)-length(replace(d,a[i],''))<>length(a[i]) THEN RAISE EXCEPTION 'Timeout anchor drift %',i; END IF;
  d:=replace(d,a[i],b[i]);
 END LOOP;
 EXECUTE d;
END $patch$;
COMMIT;
