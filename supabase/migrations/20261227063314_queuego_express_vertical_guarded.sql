-- Permit the completed Express schema while keeping the owner feature flag off.
begin;
set local lock_timeout='5s';
do $preflight$ begin
 if pg_get_constraintdef((select oid from pg_constraint where conrelid='public.orders'::regclass
      and conname='orders_fulfillment_vertical_check'))
      <> 'CHECK ((fulfillment_vertical = ANY (ARRAY[''food''::text, ''market''::text, ''grocery''::text, ''ride''::text])))'
    or exists(select 1 from public.orders where fulfillment_vertical='express')
    or public.queuego_feature_enabled('express',now())
    or to_regprocedure('public.queuego_request_express(uuid,uuid)') is null
    or to_regprocedure('qg_private.express_order_action(uuid,text)') is null
    or to_regprocedure('qg_private.cancel_express_timeout_cash(integer)') is null
    or not exists(select 1 from pg_constraint where conrelid='public.orders'::regclass
      and conname='orders_express_required_fields_check' and convalidated)
    or not exists(select 1 from pg_constraint where conrelid='public.orders'::regclass
      and conname='orders_express_shape_check' and convalidated)
 then raise exception 'Express vertical preflight failed'; end if;
end $preflight$;
alter table public.orders drop constraint orders_fulfillment_vertical_check;
alter table public.orders add constraint orders_fulfillment_vertical_check check
 (fulfillment_vertical in ('food','market','grocery','ride','express'));
commit;
