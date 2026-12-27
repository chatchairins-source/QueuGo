-- Reuse the existing private Rider credit ledger for Express; no activation,
-- balance seed, new financial subsystem, or modification of historical entries.
begin;
set local lock_timeout='5s';
do $preflight$
begin
 if md5(pg_get_functiondef('qg_private.credit_order_event()'::regprocedure))
   <> '2097fe6975457a015cb58518862db1ba' then
  raise exception 'credit order event differs from reviewed Production source';
 end if;
end $preflight$;
alter table public.orders add column if not exists express_platform_fee numeric;
do $patch$
declare source text;
 anchor constant text := 'if new.fulfillment_vertical=''ride'' and coalesce(new.ride_platform_fee,0)>0 then';
 expression constant text := '(case when new.fulfillment_vertical=''express'' then new.express_platform_fee else new.ride_platform_fee end)';
begin
 source:=pg_get_functiondef('qg_private.credit_order_event()'::regprocedure);
 if length(source)-length(replace(source,anchor,''))<>length(anchor)
 or (length(source)-length(replace(source,'new.ride_platform_fee','')))/length('new.ride_platform_fee')<>3 then
  raise exception 'credit order event patch anchors drift';
 end if;
 source:=replace(source,anchor,$replacement$if new.fulfillment_vertical='express' then
  if new.express_platform_fee is null or new.delivery_fee is null
   or new.delivery_fee::text in ('NaN','Infinity','-Infinity') or new.delivery_fee<=0
   or new.express_platform_fee is distinct from round(new.delivery_fee*10/100,2)
   or new.rider_delivery_payout is distinct from new.delivery_fee-new.express_platform_fee then
   raise exception 'Express requires fare, 10 percent Rider fee and net payout';
  end if;
 end if;
 if new.fulfillment_vertical in ('ride','express') and coalesce(new.ride_platform_fee,0)>0 then$replacement$);
 source:=replace(source,'new.ride_platform_fee',expression);
 execute source;
end $patch$;
commit;
