\set ON_ERROR_STOP on
CREATE SCHEMA qg_private;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE TABLE public.orders(
 id uuid PRIMARY KEY, order_type text NOT NULL, fulfillment_vertical text NOT NULL,
 sales_channel text NOT NULL, status text NOT NULL, delivery_assignment_source text NOT NULL DEFAULT 'central',
 market_order_id uuid, merchant_accepted_at timestamptz, rider_id uuid, rider_assigned_at timestamptz,
 created_at timestamptz NOT NULL, rider_search_started_at timestamptz
);
CREATE TABLE public.system_settings(key text PRIMARY KEY,value jsonb);
INSERT INTO public.system_settings VALUES('app','{"orderTimeout":10}');
INSERT INTO public.orders(id,order_type,fulfillment_vertical,sales_channel,status,created_at,rider_search_started_at)
VALUES('00000000-0000-4000-8000-000000000001','shopping','food','QUEUEGO_DELIVERY','searching_rider',now()-interval '2 minutes',now()-interval '1 minute');
\ir ../../ops/p0/pilot-rider-search-deadline-review-only.sql

BEGIN;
INSERT INTO public.orders(id,order_type,fulfillment_vertical,sales_channel,status,created_at,rider_search_started_at)
VALUES
 ('00000000-0000-4000-8000-000000000002','shopping','food','QUEUEGO_DELIVERY','searching_rider',now(),now()),
 ('00000000-0000-4000-8000-000000000003','shopping','food','QUEUEGO_DELIVERY','searching_rider',now(),now()),
 ('00000000-0000-4000-8000-000000000004','shopping','food','QUEUEGO_DELIVERY','searching_rider',now(),now()),
 ('00000000-0000-4000-8000-000000000005','shopping','food','QUEUEGO_DELIVERY','searching_rider',now(),now()+interval '1 hour'),
 ('00000000-0000-4000-8000-000000000006','shopping','grocery','QUEUEGO_DELIVERY','searching_rider',now(),now());
UPDATE public.orders SET merchant_accepted_at=now() WHERE id='00000000-0000-4000-8000-000000000004';

DO $test$
DECLARE
 pilot uuid := '00000000-0000-4000-8000-000000000002';
 merchant uuid := '00000000-0000-4000-8000-000000000003';
 rejected uuid;
 route text;
 deadline timestamptz;
BEGIN
 IF EXISTS(SELECT 1 FROM public.orders WHERE pilot_rider_search_deadline_at IS NOT NULL)
 THEN RAISE EXCEPTION 'adding deadline storage must not enroll existing orders'; END IF;
 IF (SELECT count(*) FROM public.orders WHERE id IN (pilot,merchant) AND delivery_assignment_source='central')<>2
 THEN RAISE EXCEPTION 'fixture must reproduce the ambiguous central default'; END IF;

 FOREACH route IN ARRAY ARRAY[NULL::text,'central','shop_managed'] LOOP
   BEGIN
     PERFORM qg_private.enroll_pilot_rider_search(merchant,route);
     RAISE EXCEPTION 'route should have failed';
   EXCEPTION WHEN OTHERS THEN
     IF SQLERRM <> 'pilot rider search requires a QueueGo route before merchant release' THEN RAISE; END IF;
   END;
 END LOOP;
 FOREACH rejected IN ARRAY ARRAY['00000000-0000-4000-8000-000000000004'::uuid,'00000000-0000-4000-8000-000000000005'::uuid,'00000000-0000-4000-8000-000000000006'::uuid] LOOP
   BEGIN
     PERFORM qg_private.enroll_pilot_rider_search(rejected,'queuego_before_merchant');
     RAISE EXCEPTION 'ineligible order should have failed';
   EXCEPTION WHEN OTHERS THEN
     IF SQLERRM <> 'order is not eligible for pilot rider search' THEN RAISE; END IF;
   END;
 END LOOP;

 deadline := qg_private.enroll_pilot_rider_search(pilot,'queuego_before_merchant');
 IF deadline IS DISTINCT FROM now()+interval '10 minutes'
 THEN RAISE EXCEPTION 'expected a deadline 10 minutes after the saved search start'; END IF;
 UPDATE public.system_settings SET value='{"orderTimeout":30}' WHERE key='app';
 IF qg_private.enroll_pilot_rider_search(pilot,'queuego_before_merchant') IS DISTINCT FROM deadline
 THEN RAISE EXCEPTION 'replay or an admin change must not extend the deadline'; END IF;
 BEGIN
   UPDATE public.orders SET rider_search_started_at=now()+interval '1 second',
     pilot_rider_search_deadline_at=deadline+interval '1 second' WHERE id=pilot;
   RAISE EXCEPTION 'the recorded search clock should have been immutable';
 EXCEPTION WHEN OTHERS THEN
   IF SQLERRM <> 'pilot rider search clock is immutable' THEN RAISE; END IF;
 END;
 UPDATE public.orders SET status='rider_assigned' WHERE id=pilot;
 IF (SELECT pilot_rider_search_deadline_at FROM public.orders WHERE id=pilot) IS DISTINCT FROM deadline
 THEN RAISE EXCEPTION 'assignment must retain the recorded deadline'; END IF;
 IF (SELECT count(*) FROM public.orders WHERE pilot_rider_search_deadline_at IS NOT NULL)<>1
 THEN RAISE EXCEPTION 'only the explicitly enrolled order can have a deadline'; END IF;
 IF has_function_privilege('anon','qg_private.enroll_pilot_rider_search(uuid,text)','EXECUTE')
 OR has_function_privilege('authenticated','qg_private.enroll_pilot_rider_search(uuid,text)','EXECUTE')
 THEN RAISE EXCEPTION 'enrollment must be private'; END IF;
END $test$;
GRANT USAGE ON SCHEMA qg_private TO authenticated;
GRANT SELECT, UPDATE ON public.orders TO authenticated;
SET LOCAL ROLE authenticated;
DO $client$
BEGIN
 BEGIN
   UPDATE public.orders
   SET pilot_rider_search_deadline_at=rider_search_started_at+interval '10 minutes'
   WHERE id='00000000-0000-4000-8000-000000000003';
   RAISE EXCEPTION 'client should not be able to set its own deadline';
 EXCEPTION WHEN insufficient_privilege THEN
   IF SQLERRM <> 'pilot rider search enrollment is private' THEN RAISE; END IF;
 END;
END $client$;
RESET ROLE;
ROLLBACK;
SELECT 'PILOT_RIDER_SEARCH_DEADLINE_IMMUTABLE_PASS' AS evidence;
