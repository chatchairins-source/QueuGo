-- Enrollment readiness must never block emergency withdrawal.
do $patch$
declare fn record;patched text;
begin
 for fn in select p.oid,p.prosrc,p.oid::regprocedure::text signature,pg_get_functiondef(p.oid) definition
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where (n.nspname='public' and p.proname in ('qg_admin_access_save','qg_admin_access_candidates'))
   or (n.nspname='qg_private' and p.proname='guard_admin_owner_account') loop
  insert into qg_private.admin_access_function_backups(signature,definition,source) values(fn.signature,fn.definition,fn.prosrc);
  if fn.signature like '%qg_admin_access_candidates%' then
   patched:=replace(fn.prosrc,$text$where status='active' and role<>'admin'$text$,$text$where status='active' and auth_user_id is not null and role<>'admin'$text$);
   if patched=fn.prosrc then raise exception 'candidate identity guard point missing';end if;
   execute replace(fn.definition,fn.prosrc,patched);
  elsif fn.signature like '%qg_admin_access_save%' then
   patched:=replace(fn.prosrc,$text$if not found or target.status<>'active' then raise exception 'active existing account required';end if;$text$,
    $text$if not found then raise exception 'existing account required';end if;
 if p_status='active' and (target.status<>'active' or target.auth_user_id is null) then raise exception 'active linked account required';end if;$text$);
   patched:=replace(patched,$text$if p_role='limited' and not (select scoped_enforcement_ready$text$, $text$if p_role='limited' and p_status='active' and not (select scoped_enforcement_ready$text$);
   patched:=replace(patched,$text$old_json:=case when old_m.user_id is null then null else to_jsonb(old_m) end;$text$,
    $text$if p_status<>'active' then
  if old_m.user_id is null then raise exception 'existing Admin membership required for withdrawal';end if;
  if p_role<>old_m.admin_role then raise exception 'withdrawal must preserve existing Admin role';end if;
  p_permissions:=old_m.permissions;
 end if;
 old_json:=case when old_m.user_id is null then null else to_jsonb(old_m) end;$text$);
   -- Only active rights require the current catalog: retired rights must not trap revocation.
   patched:=replace(patched,'foreach key in array p_permissions loop','if p_status=''active'' then foreach key in array p_permissions loop');
   patched:=replace(patched,'end loop;','end loop;end if;');
   if patched=fn.prosrc then raise exception 'access lifecycle patch point missing';end if;
   execute replace(fn.definition,fn.prosrc,patched);
  end if;
 end loop;
end $patch$;
-- Existing owner checks remain; raw role changes must also match the registry transaction.
create or replace function qg_private.guard_admin_owner_account() returns trigger
language plpgsql security definer set search_path='' as $$
declare membership qg_private.admin_memberships;
begin
 if auth.uid() is not null then
  if tg_op='UPDATE' and (new.id is distinct from old.id or new.auth_user_id is distinct from old.auth_user_id) then raise exception 'account identity links are immutable through application APIs' using errcode='42501';end if;
  if tg_op='DELETE' then
   if old.role='admin' then raise exception 'withdraw Admin rights before deleting an account' using errcode='42501';end if;
  elsif ((new.role is distinct from old.role and (new.role='admin' or old.role='admin')) or (old.role='admin' and (new.status is distinct from old.status or new.auth_user_id is distinct from old.auth_user_id))) and not qg_private.admin_is_owner() then
   raise exception 'owner required for admin privilege change' using errcode='42501';
  end if;
  if tg_op='UPDATE' and new.role is distinct from old.role and (new.role='admin' or old.role='admin') then
   select * into membership from qg_private.admin_memberships where user_id=old.id;
   if new.role='admin' then
    if membership.user_id is null or membership.status<>'active' or new.auth_user_id is null then
     raise exception 'use the verified Admin enrollment command' using errcode='42501';end if;
    -- Role conversion cannot strand a real Customer/Merchant/Rider order.
    perform 1 from public.rider_profiles where user_id=old.id for update nowait;
    perform 1 from public.shop_profiles where user_id=old.id for update nowait;
    if old.role='rider' and exists(select 1 from public.rider_profiles where user_id=old.id and coalesce((metadata->>'online')::boolean,false)) then raise exception 'Rider must go offline before Admin enrollment';end if;
    if old.role='shop' then
     perform 1 from public.shop_open_states s join public.shop_profiles p on p.id=s.shop_id where p.user_id=old.id for update of s nowait;
     if exists(select 1 from public.shop_profiles p left join public.shop_open_states s on s.shop_id=p.id where p.user_id=old.id and p.archived_at is null and coalesce(s.is_open,true)) then raise exception 'Merchant must close new orders before Admin enrollment';end if;
    end if;

    if exists(select 1 from public.orders o where coalesce(o.status,'') not in ('completed','cancelled','no_rider_available') and
     (o.customer_id=old.id or o.rider_id in(select id from public.rider_profiles where user_id=old.id)
      or o.shop_id in(select id from public.shop_profiles where user_id=old.id))) then
     raise exception 'finish active orders before granting Admin role';end if;
   elsif membership.user_id is null or membership.status='active' or new.role<>membership.original_role then
    raise exception 'use the verified Admin withdrawal command' using errcode='42501';
   end if;
  end if;
  if tg_op='UPDATE' and old.role='admin' and (new.status is distinct from old.status or new.auth_user_id is distinct from old.auth_user_id) then
   raise exception 'withdraw Admin rights before changing account status or identity' using errcode='42501';end if;
 end if;
 if exists(select 1 from qg_private.admin_memberships where user_id=old.id and admin_role='owner' and status='active') then
  if tg_op='DELETE' then raise exception 'owner account deletion forbidden' using errcode='42501';end if;
  if new.role is distinct from old.role or new.status is distinct from old.status or new.auth_user_id is distinct from old.auth_user_id then
   raise exception 'owner identity/status change requires verified owner process' using errcode='42501';end if;
 end if;
 return case when tg_op='DELETE' then old else new end;
end$$;
