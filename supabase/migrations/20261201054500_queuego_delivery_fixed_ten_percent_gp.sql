-- QueueGo Delivery is a fixed 10% per-order GP channel.
-- Preserve the single canonical Production trigger, all non-delivery rate behavior,
-- passenger-ride exclusion, DINE_IN/TAKEAWAY zero GP, and historical order snapshots.
begin;

do $preflight$
declare
  v_trigger_count integer;
begin
  if to_regclass('public.orders') is null
     or to_regprocedure('public.orders_set_gp()') is null
     or to_regprocedure('public.effective_gp_rate_at(uuid,timestamptz)') is null then
    raise exception 'canonical orders table and GP functions are required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='sales_channel'
  ) then
    raise exception 'orders.sales_channel is required for the QueueGo Delivery GP policy';
  end if;
  if md5(pg_get_functiondef('public.orders_set_gp()'::regprocedure))
     <> '38a122f7703552847a46f47b8d525ac2' then
    raise exception 'orders_set_gp source drifted; review the live canonical function before applying the fixed QueueGo Delivery GP policy';
  end if;
  if md5(pg_get_functiondef('public.effective_gp_rate_at(uuid,timestamptz)'::regprocedure))
     <> 'a394bccf0b423d1840dd2b7f97616ba7' then
    raise exception 'effective_gp_rate_at source drifted; review the live GP policy before applying';
  end if;

  select count(*)::integer into v_trigger_count
  from pg_trigger t
  where t.tgrelid='public.orders'::regclass
    and not t.tgisinternal
    and t.tgfoid='public.orders_set_gp()'::regprocedure
    and t.tgenabled in ('O','A');
  if v_trigger_count<>1 then
    raise exception 'exactly one enabled canonical orders_set_gp trigger is required';
  end if;
  if exists (
    select 1 from pg_trigger t
    where t.tgrelid='public.orders'::regclass
      and not t.tgisinternal
      and t.tgname='qg_queuego_delivery_gp_snapshot'
  ) then
    raise exception 'duplicate delivery-only GP trigger must not exist';
  end if;
  if has_function_privilege('anon','public.orders_set_gp()','EXECUTE')
     or has_function_privilege('authenticated','public.orders_set_gp()','EXECUTE')
     or not has_function_privilege('service_role','public.orders_set_gp()','EXECUTE') then
    raise exception 'canonical GP trigger function ACL drifted; review before replacement';
  end if;
end
$preflight$;

create or replace function public.orders_set_gp()
returns trigger
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_rate numeric;
begin
  if new.fulfillment_vertical='ride' then
    new.gp_rate:=0;
    new.gp_amount:=0;
    return new;
  end if;

  if new.order_type in ('DINE_IN','TAKEAWAY') then
    new.gp_rate:=0;
    new.gp_amount:=0;
  elsif tg_op='INSERT' then
    if new.sales_channel='QUEUEGO_DELIVERY' then
      -- Owner-authorized QueueGo Delivery GP is 10% on each order,
      -- independent of shop-specific overrides or the global effective-rate switch.
      v_rate:=10::numeric;
    else
      v_rate:=coalesce(public.effective_gp_rate_at(new.shop_id,now()),0);
    end if;
    if v_rate<0 or v_rate>100 then
      raise exception 'invalid effective GP rate';
    end if;
    new.gp_rate:=v_rate;
    new.gp_amount:=case
      when v_rate=0 then 0
      when new.sales_channel='QUEUEGO_DELIVERY' then round(coalesce(new.subtotal,0)*v_rate/100,2)
      else round(coalesce(new.subtotal,0)*v_rate/(100+v_rate),2)
    end;
  else
    -- Never rewrite an existing order's GP rate. Preserve its historical snapshot.
    new.gp_rate:=old.gp_rate;
    if new.subtotal is distinct from old.subtotal then
      if coalesce(old.subtotal,0)>0 and old.gp_amount is not null then
        new.gp_amount:=round(coalesce(new.subtotal,0)*old.gp_amount/old.subtotal,2);
      else
        v_rate:=coalesce(old.gp_rate,0);
        new.gp_amount:=case
          when v_rate=0 then 0
          else round(coalesce(new.subtotal,0)*v_rate/(100+v_rate),2)
        end;
      end if;
    else
      new.gp_amount:=old.gp_amount;
    end if;
  end if;
  return new;
end
$function$;

revoke all on function public.orders_set_gp() from public,anon,authenticated;
grant execute on function public.orders_set_gp() to service_role;

comment on function public.orders_set_gp() is
  'Canonical per-order GP trigger: passenger rides and DINE_IN/TAKEAWAY are zero; new QUEUEGO_DELIVERY orders use fixed 10% of gross merchandise subtotal; other channels use effective_gp_rate_at; updates preserve each existing order historical GP snapshot.';

commit;
