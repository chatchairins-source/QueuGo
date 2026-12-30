-- Forward-only repair for shop-managed assignment GP validation.
-- QueueGo Delivery canonical snapshots are 10% of gross merchandise subtotal.
-- Preserve the existing RPC body and all behavior except the stale /110 expression.
begin;

do $preflight$
declare
  v_source text;
  v_old text := 'coalesce(v_order.subtotal,0)*10::numeric/110::numeric,2';
  v_new text := 'coalesce(v_order.subtotal,0)*10::numeric/100::numeric,2';
  v_old_count integer;
  v_new_count integer;
begin
  if to_regprocedure('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)') is null then
    raise exception 'shop assignment RPC is required before GP validation repair';
  end if;

  if not exists (
    select 1 from pg_proc p
    where p.oid='public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure
      and p.prosecdef
      and 'search_path=public, pg_temp'=any(p.proconfig)
  ) then
    raise exception 'shop assignment RPC security configuration drifted';
  end if;

  if has_function_privilege('anon','public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)','EXECUTE')
     or not has_function_privilege('authenticated','public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)','EXECUTE') then
    raise exception 'shop assignment RPC ACL drifted';
  end if;

  v_source:=pg_get_functiondef('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure);
  v_old_count:=(length(v_source)-length(replace(v_source,v_old,'')))/length(v_old);
  v_new_count:=(length(v_source)-length(replace(v_source,v_new,'')))/length(v_new);

  if v_old_count=1 and v_new_count=0 then
    execute replace(v_source,v_old,v_new);
  elsif v_old_count=0 and v_new_count=1 then
    null;
  else
    raise exception 'shop assignment GP expression is not in a reviewed old or corrected state';
  end if;
end
$preflight$;

comment on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) is
  'Merchant batch assignment validates the canonical QueueGo Delivery GP snapshot at 10% of gross merchandise subtotal per order; never aggregate GP across a batch.';

commit;
