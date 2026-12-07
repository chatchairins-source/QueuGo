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
       $old$'minutes',v_minutes$old$,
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

COMMIT;
