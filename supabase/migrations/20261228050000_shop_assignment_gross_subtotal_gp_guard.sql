-- Forward-only repair for the shop assignment GP guard.
-- The canonical orders_set_gp() trigger already records 10% of gross
-- merchandise subtotal for QUEUEGO_DELIVERY. The original shop assignment RPC
-- still checked 10/110, rejecting valid canonical snapshots. Never rewrite the
-- historical membership migration; replace only this exact reviewed expression.
begin;

do $repair_shop_assignment_gp$
declare
  v_signature constant text := 'public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)';
  v_definition text;
  v_old constant text := 'coalesce(v_order.subtotal,0)*10::numeric/110::numeric';
  v_new constant text := 'coalesce(v_order.subtotal,0)*10::numeric/100::numeric';
  v_old_count integer;
  v_new_count integer;
begin
  if to_regprocedure(v_signature) is null then
    raise exception 'shop assignment RPC is missing; apply the reviewed membership migration first';
  end if;

  if not exists (
    select 1 from pg_proc p
    where p.oid=v_signature::regprocedure
      and p.prosecdef
      and 'search_path=public, pg_temp'=any(p.proconfig)
  ) then
    raise exception 'shop assignment RPC security configuration drifted';
  end if;

  if has_function_privilege('anon',v_signature,'EXECUTE')
     or not has_function_privilege('authenticated',v_signature,'EXECUTE') then
    raise exception 'shop assignment RPC ACL drifted';
  end if;

  v_definition:=pg_get_functiondef(v_signature::regprocedure);
  v_old_count:=(length(v_definition)-length(replace(v_definition,v_old,'')))/length(v_old);
  v_new_count:=(length(v_definition)-length(replace(v_definition,v_new,'')))/length(v_new);

  if v_old_count=0 and v_new_count=1 then
    -- Safe idempotent re-application after the exact correction.
    return;
  end if;

  if v_old_count<>1 or v_new_count<>0 then
    raise exception 'shop assignment GP expression drifted; refusing an ambiguous function rewrite';
  end if;

  execute replace(v_definition,v_old,v_new);

  v_definition:=pg_get_functiondef(v_signature::regprocedure);
  if position(v_new in v_definition)=0
     or position(v_old in v_definition)>0
     or has_function_privilege('anon',v_signature,'EXECUTE')
     or not has_function_privilege('authenticated',v_signature,'EXECUTE') then
    raise exception 'shop assignment GP correction verification failed';
  end if;
end
$repair_shop_assignment_gp$;

commit;
