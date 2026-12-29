begin;
create or replace function public.qg_notification_unread_count() returns bigint
language plpgsql stable security definer set search_path='public','pg_temp' as $fn$
declare v_user uuid;
begin
 select id into v_user from public.users where auth_user_id=auth.uid() and status='active';
 if v_user is null then raise exception 'active account required' using errcode='42501'; end if;
 return (select count(*) from public.notifications where user_id=v_user and not is_read);
end $fn$;
revoke all on function public.qg_notification_unread_count() from public,anon;
grant execute on function public.qg_notification_unread_count() to authenticated;
create or replace function public.qg_admin_shop_rider_memberships() returns jsonb
language plpgsql stable security definer set search_path='public','pg_temp' as $fn$
begin
 perform qg_private.admin_require_permission('dispatch.view');
 perform qg_private.assert_live_session();
 if not public.is_active_admin() then raise exception 'active admin required' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(to_jsonb(x) order by x.updated_at desc,x.id) from (
 select m.id,m.shop_id,m.rider_id,m.status,m.accepted_at,m.last_revoked_at,m.updated_at,sp.shop_name,u.name as rider_name
 from public.shop_rider_memberships m join public.shop_profiles sp on sp.id=m.shop_id
 join public.rider_profiles rp on rp.id=m.rider_id join public.users u on u.id=rp.user_id
 order by m.updated_at desc,m.id limit 200) x),'[]'::jsonb);
end $fn$;
create or replace function public.qg_admin_revoke_shop_rider(p_membership_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='public','pg_temp' as $fn$
declare v_row public.shop_rider_memberships%rowtype; v_admin uuid;
begin
 perform qg_private.admin_require_permission('dispatch.edit');
 perform qg_private.assert_live_session();
 if not public.is_active_admin() then raise exception 'active admin required' using errcode='42501'; end if;
 if p_reason is null or length(btrim(p_reason))<3 or length(p_reason)>500 then raise exception 'reason required'; end if;
 v_admin:=public.get_my_user_id();
 select * into v_row from public.shop_rider_memberships where id=p_membership_id for update;
 if not found then raise exception 'membership not found'; end if;
 if v_row.status='revoked' then return jsonb_build_object('id',v_row.id,'status','revoked','changed',false); end if;
 if v_row.status not in ('pending','accepted','rejected') then raise exception 'invalid membership state'; end if;
 update public.shop_rider_memberships set status='revoked',revoked_at=now(),last_revoked_at=now(),updated_at=now() where id=v_row.id;
 insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
 values(v_admin,'shop_rider_membership_revoked','shop_rider_memberships',v_row.id,btrim(p_reason),
 jsonb_build_object('shop_id',v_row.shop_id,'rider_id',v_row.rider_id,'previous_status',v_row.status));
 return jsonb_build_object('id',v_row.id,'status','revoked','changed',true);
end $fn$;
revoke all on function public.qg_admin_shop_rider_memberships(),public.qg_admin_revoke_shop_rider(uuid,text) from public,anon;
grant execute on function public.qg_admin_shop_rider_memberships(),public.qg_admin_revoke_shop_rider(uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
