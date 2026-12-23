-- Additive correction for the shop assignment RPC's per-order GP basis.
-- The canonical QueueGo Delivery trigger records 10% of gross subtotal (/100).
-- The original membership RPC retained the older inclusive-price check (/110),
-- which rejects valid canonical snapshots. Preserve every other RPC rule.
begin;

do $patch_shop_assignment_gp$
declare
  v_source text;
  v_old_expression text := 'coalesce(v_order.subtotal,0)*10::numeric/110::numeric,2';
  v_new_expression text := 'coalesce(v_order.subtotal,0)*10::numeric/100::numeric,2';
  v_old_count integer;
  v_new_count integer;
begin
  if to_regprocedure('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)') is null then
    raise exception 'shop assignment RPC is required before GP basis correction';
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

  v_source := pg_get_functiondef(
    'public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure
  );
  v_old_count := (length(v_source)-length(replace(v_source,v_old_expression,'')))
                 / length(v_old_expression);
  v_new_count := (length(v_source)-length(replace(v_source,v_new_expression,'')))
                 / length(v_new_expression);

  if v_old_count=1 and v_new_count=0 then
    execute replace(v_source,v_old_expression,v_new_expression);
  elsif v_old_count=0 and v_new_count=1 then
    -- Already corrected: safe to re-run without changing the function.
    null;
  else
    raise exception 'shop assignment GP expression is not in the reviewed old or corrected state';
  end if;
end
$patch_shop_assignment_gp$;

commit;
