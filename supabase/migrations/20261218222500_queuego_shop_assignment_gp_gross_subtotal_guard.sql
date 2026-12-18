-- Additive correction for the shop-managed assignment GP guard.
-- Historical membership and GP migrations remain immutable. The canonical
-- orders_set_gp() trigger snapshots QueueGo Delivery at 10% of gross subtotal;
-- assignment must validate the same per-order basis (never 10/110).
-- No Production apply is authorized by this migration or its tests.

begin;

do $patch_shop_assignment_gp$
declare
  v_proc regprocedure := to_regprocedure(
    'public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'
  );
  v_source text;
  v_old text := '10::numeric/110::numeric';
  v_new text := '10::numeric/100::numeric';
  v_old_count integer;
  v_new_count integer;
begin
  if v_proc is null then
    raise exception 'shop assignment RPC is missing; migration history must be reconciled first';
  end if;

  if not exists (
    select 1 from pg_proc p
    where p.oid=v_proc
      and p.prosecdef
      and 'search_path=public, pg_temp'=any(p.proconfig)
  ) then
    raise exception 'shop assignment RPC security configuration drifted';
  end if;

  if has_function_privilege('anon',v_proc,'EXECUTE')
     or not has_function_privilege('authenticated',v_proc,'EXECUTE') then
    raise exception 'shop assignment RPC ACL drifted';
  end if;

  v_source:=pg_get_functiondef(v_proc);
  v_old_count:=(length(v_source)-length(replace(v_source,v_old,'')))/length(v_old);
  v_new_count:=(length(v_source)-length(replace(v_source,v_new,'')))/length(v_new);

  if v_old_count=1 and v_new_count=0 then
    execute replace(v_source,v_old,v_new);
  elsif v_old_count=0 and v_new_count=1 then
    null;
  else
    raise exception 'shop assignment GP guard is not in the reviewed old or corrected state';
  end if;

  if has_function_privilege('anon',v_proc,'EXECUTE')
     or not has_function_privilege('authenticated',v_proc,'EXECUTE') then
    raise exception 'shop assignment RPC ACL changed during GP correction';
  end if;

  if position(v_new in pg_get_functiondef(v_proc))=0
     or position(v_old in pg_get_functiondef(v_proc))>0 then
    raise exception 'shop assignment GP guard did not converge to 10/100';
  end if;
end
$patch_shop_assignment_gp$;

commit;
