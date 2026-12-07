\set ON_ERROR_STOP on
-- Run on the disposable cash/concurrency fixture after its existing assertions.
\ir ../../ops/p0/pilot-rider-search-deadline-review-only.sql
\ir ../../ops/p0/rider-offer-deadline-guard.sql
\ir ../../ops/p0/pilot-rider-deadline-consumers-review-only.sql

BEGIN;
UPDATE public.system_settings SET value='{"orderTimeout":"10"}' WHERE key='app';
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001230',9);
UPDATE public.orders
SET rider_search_started_at=now()-interval '9 minutes 45 seconds'
WHERE id='00000000-0000-4000-8000-000000001230';
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001231',10);
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001232',11);
-- This shared fixture already defines fulfillment_vertical without a default.
UPDATE public.orders SET fulfillment_vertical='food' WHERE id IN (
 '00000000-0000-4000-8000-000000001230',
 '00000000-0000-4000-8000-000000001231',
 '00000000-0000-4000-8000-000000001232'
);
SELECT qg_private.enroll_pilot_rider_search(id,'queuego_before_merchant')
FROM public.orders WHERE id IN (
 '00000000-0000-4000-8000-000000001230','00000000-0000-4000-8000-000000001231'
);
UPDATE public.system_settings SET value='{"orderTimeout":"30"}' WHERE key='app';

DO $test$
DECLARE
 live uuid := '00000000-0000-4000-8000-000000001230';
 expired uuid := '00000000-0000-4000-8000-000000001231';
 legacy uuid := '00000000-0000-4000-8000-000000001232';
 rider uuid := '00000000-0000-4000-8000-000000001298';
 closed integer;
BEGIN
 INSERT INTO public.qg_rider_order_offers(order_id,rider_id,offered_at,expires_at,attempt)
 VALUES (live,rider,now(),now()+interval '30 seconds',1),
        (expired,rider,now(),now()+interval '30 seconds',1);
 IF EXISTS(SELECT 1 FROM public.qg_rider_order_offers WHERE order_id=expired)
 OR NOT EXISTS(
   SELECT 1 FROM public.qg_rider_order_offers f JOIN public.orders o ON o.id=f.order_id
   WHERE f.order_id=live AND f.expires_at=o.pilot_rider_search_deadline_at
 ) THEN RAISE EXCEPTION 'offer must respect the original deadline after settings change'; END IF;

 PERFORM set_config('qg.test_actor_role','rider',true);
 PERFORM set_config('qg.test_auth_uid','00000000-0000-4000-8000-000000001299',true);
 BEGIN
   PERFORM public.rider_claim_order(expired);
   RAISE EXCEPTION 'expired Rider claim should fail';
 EXCEPTION WHEN OTHERS THEN
   IF SQLERRM <> 'rider search deadline elapsed' THEN RAISE; END IF;
 END;
 IF public.rider_claim_order(live)<>'rider_assigned'
 THEN RAISE EXCEPTION 'claim before persisted deadline must succeed'; END IF;

 PERFORM set_config('qg.test_actor_role','',true);
 closed := qg_private.cancel_rider_timeout_cash(100);
 IF closed<>1 THEN RAISE EXCEPTION 'only the expired enrolled order should cancel: %',closed; END IF;
 IF qg_private.cancel_rider_timeout_cash(100)<>0
 THEN RAISE EXCEPTION 'expired enrolled order must not cancel twice'; END IF;
 IF NOT EXISTS(
   SELECT 1 FROM public.orders o JOIN public.payments p ON p.order_id=o.id
   JOIN public.deliveries d ON d.order_id=o.id
   WHERE o.id=expired AND o.status='cancelled' AND o.rider_id IS NULL
     AND p.status='cancelled' AND d.status='cancelled'
 ) OR NOT EXISTS(
   SELECT 1 FROM public.orders WHERE id=legacy AND status='searching_rider'
   AND pilot_rider_search_deadline_at IS NULL
 ) THEN RAISE EXCEPTION 'cash timeout must close only the enrolled order and its dependents'; END IF;
 IF (SELECT count(*) FROM public.notifications WHERE reference_id=expired)<>1
 OR (SELECT count(*) FROM public.audit_logs
   WHERE entity_id=expired AND action='no_rider_timeout' AND metadata->>'minutes'='10')<>1
 THEN RAISE EXCEPTION 'pre-merchant timeout must notify only the customer and audit 10 minutes'; END IF;
END
$test$;

-- An older paid, reserved or incomplete Pilot order must not consume the
-- only slot in a bounded cash batch. Keep their financial state unchanged.
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001240',20);
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001241',19);
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001242',18);
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001243',12);
UPDATE public.orders SET fulfillment_vertical='food' WHERE id IN (
 '00000000-0000-4000-8000-000000001240',
 '00000000-0000-4000-8000-000000001241',
 '00000000-0000-4000-8000-000000001242',
 '00000000-0000-4000-8000-000000001243'
);
SELECT qg_private.enroll_pilot_rider_search(id,'queuego_before_merchant')
FROM public.orders WHERE id IN (
 '00000000-0000-4000-8000-000000001240',
 '00000000-0000-4000-8000-000000001241',
 '00000000-0000-4000-8000-000000001242',
 '00000000-0000-4000-8000-000000001243'
);
SELECT set_config('qg.test_actor_role','admin',true);
UPDATE public.payments SET status='paid',paid_at=now()
 WHERE order_id='00000000-0000-4000-8000-000000001240';
INSERT INTO public.grocery_stock_reservations(order_id)
 VALUES('00000000-0000-4000-8000-000000001241');
DELETE FROM public.deliveries WHERE order_id='00000000-0000-4000-8000-000000001242';
SELECT set_config('qg.test_actor_role','',true);
DO $batch$
DECLARE
 paid uuid := '00000000-0000-4000-8000-000000001240';
 reserved uuid := '00000000-0000-4000-8000-000000001241';
 incomplete uuid := '00000000-0000-4000-8000-000000001242';
 eligible uuid := '00000000-0000-4000-8000-000000001243';
BEGIN
 IF qg_private.cancel_rider_timeout_cash(1)<>1
 THEN RAISE EXCEPTION 'ineligible older Pilot rows must not starve the eligible batch'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.orders o JOIN public.payments p ON p.order_id=o.id
 JOIN public.deliveries d ON d.order_id=o.id WHERE o.id=eligible AND o.status='cancelled'
 AND p.status='cancelled' AND d.status='cancelled')
 THEN RAISE EXCEPTION 'eligible Pilot order and dependents must close atomically'; END IF;
 IF (SELECT count(*) FROM public.orders WHERE id IN (paid,reserved,incomplete)
 AND status='searching_rider')<>3
 OR NOT EXISTS(SELECT 1 FROM public.payments WHERE order_id=paid AND status='paid' AND paid_at IS NOT NULL)
 OR NOT EXISTS(SELECT 1 FROM public.grocery_stock_reservations WHERE order_id=reserved)
 OR EXISTS(SELECT 1 FROM public.deliveries WHERE order_id=incomplete)
 OR EXISTS(SELECT 1 FROM public.audit_logs WHERE entity_id IN (paid,reserved,incomplete) AND action='no_rider_timeout')
 THEN RAISE EXCEPTION 'ineligible Pilot orders must preserve money, stock and incomplete dependents'; END IF;
 IF (SELECT count(*) FROM public.audit_logs WHERE entity_id=eligible AND action='no_rider_timeout')<>1
 OR (SELECT count(*) FROM public.notifications WHERE reference_id=eligible)<>1
 THEN RAISE EXCEPTION 'eligible order must have exactly one timeout audit and customer alert'; END IF;
END
$batch$;

ROLLBACK;
SELECT 'PILOT_RIDER_DEADLINE_ALL_CONSUMERS_PASS' AS evidence;
