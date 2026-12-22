-- Resolve the current non-archived profile before requiring it to be active.
-- Keep all six shop-managed RPCs consistent with Native Merchant.
-- Forward-only, source-locked patch; no data rewrite or Production apply is authorized here.
begin;

do $patch_shop_profile_order$
declare
  v_signature text;
  v_proc regprocedure;
  v_source text;
  v_old text := $old$and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1$old$;
  v_new text := $new$and sp.status='active' and sp.archived_at is null
    and sp.id = (
      select current_profile.id
      from public.shop_profiles current_profile
      where current_profile.user_id=u.id and current_profile.archived_at is null
      order by current_profile.created_at desc nulls last,current_profile.id desc
      limit 1
    )
  limit 1$new$;
  v_old_count integer;
  v_new_count integer;
  v_patched integer := 0;
  v_signatures text[] := array[
    'public.qg_shop_invite_rider(text)',
    'public.qg_shop_rider_memberships()',
    'public.qg_shop_revoke_rider(uuid)',
    'public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)',
    'public.qg_shop_delivery_settings()',
    'public.qg_shop_update_delivery_settings(boolean,numeric,numeric)'
  ];
begin
  foreach v_signature in array v_signatures loop
    v_proc := to_regprocedure(v_signature);
    if v_proc is null then
      raise exception 'required shop-managed RPC is missing: %', v_signature;
    end if;

    if not exists (
      select 1 from pg_proc p
      where p.oid=v_proc
        and p.prosecdef
        and 'search_path=public, pg_temp'=any(p.proconfig)
    ) then
      raise exception 'shop-managed RPC security configuration drifted: %', v_signature;
    end if;

    if has_function_privilege('anon',v_proc,'EXECUTE')
       or not has_function_privilege('authenticated',v_proc,'EXECUTE') then
      raise exception 'shop-managed RPC ACL drifted: %', v_signature;
    end if;

    v_source := pg_get_functiondef(v_proc);
    v_old_count := (length(v_source)-length(replace(v_source,v_old,'')))/length(v_old);
    v_new_count := (length(v_source)-length(replace(v_source,v_new,'')))/length(v_new);

    if v_old_count=1 and v_new_count=0 then
      execute replace(v_source,v_old,v_new);
      v_patched := v_patched+1;
    elsif v_old_count=0 and v_new_count=1 then
      null; -- Safe idempotent replay after the exact reviewed correction.
    else
      raise exception 'shop-managed RPC current-profile selector is not in the reviewed state: %', v_signature;
    end if;

    if position(v_new in pg_get_functiondef(v_proc))=0
       or position(v_old in pg_get_functiondef(v_proc))>0 then
      raise exception 'shop-managed RPC current-profile selector did not converge: %', v_signature;
    end if;
  end loop;

  if v_patched=0 then
    raise notice 'shop-managed current-profile selector already corrected';
  end if;
end
$patch_shop_profile_order$;

commit;
