\set ON_ERROR_STOP on
-- Run on the disposable cash/concurrency fixture after its existing assertions.
\ir ../../ops/p0/pilot-rider-search-deadline-review-only.sql
\ir ../../ops/p0/rider-offer-deadline-guard.sql
\ir ../../ops/p0/pilot-rider-deadline-consumers-review-only.sql

-- Extend the disposable cash fixture only with the dispatcher's referenced
-- relations/columns. Eligibility helpers below are explicitly synthetic.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS pickup_latitude float8,
 ADD COLUMN IF NOT EXISTS pickup_longitude float8,
 ADD COLUMN IF NOT EXISTS delivery_latitude float8,
 ADD COLUMN IF NOT EXISTS delivery_longitude float8;
ALTER TABLE public.rider_profiles ADD COLUMN IF NOT EXISTS latitude float8,
 ADD COLUMN IF NOT EXISTS longitude float8,
 ADD COLUMN IF NOT EXISTS updated_at timestamptz;
CREATE TABLE public.laundry_rider_jobs(rider_id uuid,status text);
CREATE TABLE qg_private.rider_destination_preferences(rider_id uuid,enabled boolean,latitude float8,longitude float8);
CREATE FUNCTION public.queuego_feature_enabled(text,timestamptz) RETURNS boolean LANGUAGE sql AS $fixture$ SELECT false $fixture$;
CREATE FUNCTION qg_private.rider_work_allows(uuid,uuid) RETURNS boolean LANGUAGE sql AS $fixture$
 SELECT $2='00000000-0000-4000-8000-000000001253'::uuid
$fixture$;
CREATE FUNCTION qg_private.approx_distance_km(float8,float8,float8,float8) RETURNS float8 LANGUAGE sql AS $fixture$
 SELECT sqrt(power($1-$3,2)+power($2-$4,2))*111
$fixture$;
\ir ../fixtures/rider-dispatch-prod-snapshot-20261119.sql
\ir ../../ops/p0/pilot-rider-nearest-fallback-review-only.sql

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

-- Synthetic late BEFORE trigger simulates an indirect assignment in another
-- existing writer. The final fence must inspect the actual row.
CREATE FUNCTION public.qg_test_indirect_late_assignment()
RETURNS trigger LANGUAGE plpgsql AS $fixture$
BEGIN
 IF current_setting('qg.test_indirect_assignment',true)='on' THEN
  NEW.rider_id := '00000000-0000-4000-8000-000000001298';
  NEW.status := 'rider_assigned';
 END IF;
 RETURN NEW;
END
$fixture$;
CREATE TRIGGER zzzz_test_indirect_late_assignment
 BEFORE UPDATE OF updated_at ON public.orders
 FOR EACH ROW EXECUTE FUNCTION public.qg_test_indirect_late_assignment();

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

 -- Exercise the database write fence separately from the reviewed RPC.
 -- A direct assignment attempt in the disposable fixture must not evade
 -- the persisted clock, even if it comes through another trusted path.
 PERFORM set_config('qg.test_actor_role','admin',true);
 BEGIN
   UPDATE public.orders SET rider_id=rider,status='rider_assigned'
   WHERE id=expired;
   RAISE EXCEPTION 'late assignment write unexpectedly succeeded';
 EXCEPTION WHEN OTHERS THEN
   IF SQLERRM <> 'pilot rider assignment deadline elapsed' THEN RAISE; END IF;
 END;
 IF NOT EXISTS(SELECT 1 FROM public.orders WHERE id=expired
               AND status='searching_rider' AND rider_id IS NULL)
 THEN RAISE EXCEPTION 'late assignment changed the expired order'; END IF;

 -- Indirect assignment via a later trigger on an unrelated UPDATE must
 -- also roll back. The early fence sees the original unassigned NEW row.
 PERFORM set_config('qg.test_indirect_assignment','on',true);
 BEGIN
   UPDATE public.orders SET updated_at=clock_timestamp() WHERE id=expired;
   RAISE EXCEPTION 'indirect late assignment unexpectedly succeeded';
 EXCEPTION WHEN OTHERS THEN
   IF SQLERRM <> 'pilot rider assignment deadline elapsed' THEN RAISE; END IF;
 END;
 PERFORM set_config('qg.test_indirect_assignment','off',true);
 IF NOT EXISTS(SELECT 1 FROM public.orders WHERE id=expired
               AND status='searching_rider' AND rider_id IS NULL)
 THEN RAISE EXCEPTION 'indirect assignment changed expired order'; END IF;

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
 OR NOT EXISTS (SELECT 1 FROM public.notifications n JOIN public.orders o ON o.id=n.reference_id
   WHERE o.id=expired AND n.user_id=o.customer_id
   AND n.message='ขออภัย ไม่พบไรเดอร์ภายใน 10 นาที ระบบจึงยกเลิกคำสั่งซื้อของคุณโดยอัตโนมัติ')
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

-- Real composed dispatcher and real cash terminalizer, one server tick.
-- The old unenrolled order must not be cancelled by the new Pilot tick even
-- if its legacy timeout is exceeded. An available synthetic Rider is
-- eligible only for the live Pilot order.
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001251',11);
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001252',31);
SELECT public.qg_test_seed_timeout('00000000-0000-4000-8000-000000001253',1);
-- Fixture coordinates are established by the existing test-only admin actor.
SELECT set_config('qg.test_actor_role','admin',true);
UPDATE public.orders SET fulfillment_vertical='food',pickup_latitude=15,pickup_longitude=103,
 delivery_latitude=15.01,delivery_longitude=103.01 WHERE id IN (
 '00000000-0000-4000-8000-000000001251',
 '00000000-0000-4000-8000-000000001252',
 '00000000-0000-4000-8000-000000001253');
SELECT set_config('qg.test_actor_role','',true);
SELECT qg_private.enroll_pilot_rider_search(id,'queuego_before_merchant')
 FROM public.orders WHERE id IN ('00000000-0000-4000-8000-000000001251',
 '00000000-0000-4000-8000-000000001253');
INSERT INTO public.users VALUES ('00000000-0000-4000-8000-000000001254',
 '00000000-0000-4000-8000-000000001255','rider','active');
INSERT INTO public.rider_profiles(id,user_id,status,metadata,latitude,longitude,updated_at)
 VALUES ('00000000-0000-4000-8000-000000001256','00000000-0000-4000-8000-000000001254',
 'active','{"online":true,"available":true}',15,103,now());

DO $tick_test$
DECLARE
 expired uuid := '00000000-0000-4000-8000-000000001251';
 legacy uuid := '00000000-0000-4000-8000-000000001252';
 live uuid := '00000000-0000-4000-8000-000000001253';
 result jsonb;
BEGIN
 IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS r(role)
 WHERE has_function_privilege(r.role,'qg_private.run_pilot_rider_dispatch_tick()','EXECUTE')
 OR has_function_privilege(r.role,'qg_private.cancel_pilot_rider_timeout_cash(integer)','EXECUTE'))
 THEN RAISE EXCEPTION 'Pilot tick must remain private'; END IF;
 result:=qg_private.run_pilot_rider_dispatch_tick();
 IF result <> '{"cancelled":1,"offered":1}'::jsonb
 THEN RAISE EXCEPTION 'first Pilot tick must cancel and dispatch once: %',result; END IF;
 IF (SELECT status FROM public.orders WHERE id=expired)<>'cancelled'
 OR (SELECT status FROM public.payments WHERE order_id=expired)<>'cancelled'
 OR (SELECT status FROM public.deliveries WHERE order_id=expired)<>'cancelled'
 OR (SELECT status FROM public.orders WHERE id=legacy)<>'searching_rider'
 OR (SELECT status FROM public.payments WHERE order_id=legacy)<>'pending'
 OR EXISTS(SELECT 1 FROM public.qg_rider_order_offers WHERE order_id=expired)
 OR NOT EXISTS(SELECT 1 FROM public.qg_rider_order_offers WHERE order_id=live)
 THEN RAISE EXCEPTION 'Pilot tick changed protected state or failed to offer'; END IF;
 IF current_setting('queuego.timeout_cancel',true) IS DISTINCT FROM ''
 OR current_setting('queuego.v22_transition',true) IS DISTINCT FROM ''
 THEN RAISE EXCEPTION 'timeout context leaked into dispatcher'; END IF;
 result:=qg_private.run_pilot_rider_dispatch_tick();
 IF result <> '{"cancelled":0,"offered":0}'::jsonb
 OR (SELECT count(*) FROM public.notifications WHERE reference_id=expired)<>1
 OR (SELECT count(*) FROM public.notifications WHERE reference_id=live)<>1
 THEN RAISE EXCEPTION 'repeated tick must not resurrect or notify twice: %',result; END IF;
END
$tick_test$;

ROLLBACK;
SELECT 'PILOT_RIDER_DEADLINE_ALL_CONSUMERS_PASS' AS evidence;
