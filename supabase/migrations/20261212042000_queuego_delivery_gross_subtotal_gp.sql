-- Forward-only QueueGo Delivery GP basis correction.
-- Existing applied migrations remain immutable. This migration aligns the canonical
-- GP trigger and the shop assignment guard to the owner-approved 10% of gross
-- merchandise subtotal (THB 150 -> THB 15), per order and never per batch.
-- It preserves all non-QueueGo channels, historical GP snapshots, the single
-- canonical trigger, existing assignment semantics, and function ACLs.
begin;

do $preflight$
declare
  v_trigger_count integer;
  v_legacy_trigger_count integer;
  v_gp_source_md5 text;
begin
  if to_regprocedure('public.orders_set_gp()') is null
     or to_regprocedure('public.effective_gp_rate_at(uuid,timestamptz)') is null then
    raise exception 'canonical GP function and effective-rate helper are required';
  end if;

  v_gp_source_md5:=md5(pg_get_functiondef('public.orders_set_gp()'::regprocedure));
  if v_gp_source_md5 not in (
    '38a122f7703552847a46f47b8d525ac2', -- Production: existing inclusive-price GP
    '2114a63a7764f5b248b574473a8f75b8'  -- Testing: already corrected gross-subtotal GP
  ) then
    raise exception 'orders_set_gp source drifted; review the current canonical trigger before gross-subtotal correction';
  end if;
  if md5(pg_get_functiondef('public.effective_gp_rate_at(uuid,timestamptz)'::regprocedure))
     <> 'a394bccf0b423d1840dd2b7f97616ba7' then
    raise exception 'effective_gp_rate_at source drifted; review the canonical GP dependency before correction';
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
  select count(*)::integer into v_legacy_trigger_count
  from pg_trigger t
  where t.tgrelid='public.orders'::regclass
    and not t.tgisinternal
    and t.tgname='qg_queuego_delivery_gp_snapshot'
    and t.tgenabled in ('O','A');
  if v_legacy_trigger_count>1 then
    raise exception 'multiple legacy QueueGo Delivery GP triggers found; reconcile before correction';
  end if;

  if has_function_privilege('anon','public.orders_set_gp()','EXECUTE')
     or has_function_privilege('authenticated','public.orders_set_gp()','EXECUTE')
     or not has_function_privilege('service_role','public.orders_set_gp()','EXECUTE') then
    raise exception 'canonical GP trigger ACL drifted; review before correction';
  end if;
  if to_regprocedure('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)') is not null then
    if has_function_privilege('anon','public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)','EXECUTE')
       or not has_function_privilege('authenticated','public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)','EXECUTE') then
      raise exception 'shop assignment RPC ACL drifted; review before gross-subtotal correction';
    end if;
    if not exists (
      select 1 from pg_proc p
      where p.oid='public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure
        and p.prosecdef
        and 'search_path=public, pg_temp'=any(p.proconfig)
    ) then
      raise exception 'shop assignment RPC security configuration drifted';
    end if;
  end if;

  if not exists (
    select 1 from pg_proc p
    where p.oid='public.orders_set_gp()'::regprocedure
      and p.prosecdef
      and 'search_path=public, pg_temp'=any(p.proconfig)
  ) then
    raise exception 'canonical GP trigger must retain SECURITY DEFINER and fixed search_path';
  end if;
end
$preflight$;

-- Retire only the optional legacy duplicate; Production and current Testing may
-- already have the canonical trigger as their sole GP authority.
drop trigger if exists qg_queuego_delivery_gp_snapshot on public.orders;

-- Production has the reviewed inclusive-price function. Testing has already
-- received the gross-subtotal correction. Replace only the exact known Production
-- body; keep the already-correct Testing implementation unchanged.
do $apply_canonical_gp$
declare
  v_gp_source_md5 text;
begin
  v_gp_source_md5:=md5(pg_get_functiondef('public.orders_set_gp()'::regprocedure));
  if v_gp_source_md5='38a122f7703552847a46f47b8d525ac2' then
    execute $ddl$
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
  elsif old.sales_channel is distinct from 'QUEUEGO_DELIVERY'
        and new.sales_channel='QUEUEGO_DELIVERY' then
    -- A row entering QueueGo Delivery receives the owner-approved gross-subtotal
    -- snapshot on this transition as well as on INSERT. Checkout/import flows may
    -- create the row before assigning its sales channel.
    v_rate:=10::numeric;
    new.gp_rate:=v_rate;
    new.gp_amount:=round(coalesce(new.subtotal,0)*v_rate/100,2);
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
$ddl$;
  elsif v_gp_source_md5='2114a63a7764f5b248b574473a8f75b8' then
    null;
  else
    raise exception 'orders_set_gp source changed after preflight';
  end if;
end
$apply_canonical_gp$;
revoke all on function public.orders_set_gp() from public,anon,authenticated;
grant execute on function public.orders_set_gp() to service_role;
comment on function public.orders_set_gp() is
  'Canonical per-order GP trigger: passenger rides and DINE_IN/TAKEAWAY are zero; new QUEUEGO_DELIVERY orders use fixed 10% of gross merchandise subtotal; other channels use effective_gp_rate_at; updates preserve each existing order historical GP snapshot.';

-- Update only the exact stale GP expression in the current shop assignment RPC.
-- This preserves later changes to store-funded delivery, shop selection, idempotency,
-- membership epochs and every other existing business rule. If absent, as on current
-- Production, the historical migration reconciliation owns installing that RPC.
do $patch_assignment_gp$
declare
  v_source text;
  v_old_expression text:='coalesce(v_order.subtotal,0)*10::numeric/110::numeric,2';
  v_new_expression text:='coalesce(v_order.subtotal,0)*10::numeric/100::numeric,2';
  v_old_count integer;
  v_new_count integer;
begin
  if to_regprocedure('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)') is null then
    return;
  end if;

  v_source:=pg_get_functiondef('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure);
  v_old_count:=(length(v_source)-length(replace(v_source,v_old_expression,'')))/length(v_old_expression);
  v_new_count:=(length(v_source)-length(replace(v_source,v_new_expression,'')))/length(v_new_expression);
  if v_old_count=1 and v_new_count=0 then
    execute replace(v_source,v_old_expression,v_new_expression);
  elsif v_old_count=0 and v_new_count=1 then
    null;
  else
    raise exception 'shop assignment GP expression is not in a reviewed old or corrected state';
  end if;
end
$patch_assignment_gp$;

commit;
