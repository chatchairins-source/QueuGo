-- TESTING ONLY. Apply with psql/Supabase SQL editor against QueueGo-Testing project ddauuodnxnclabevwmgu.
-- Never execute against Production.
-- This smoke uses the existing synthetic shop/Rider profiles and a temporary fake phone.
-- The entire test is wrapped in BEGIN/ROLLBACK; no phone, membership, notification, or audit change persists.
-- It verifies RPC identity scoping and invitation lifecycle, not the PostgREST network boundary.

begin;
do $smoke$
declare
  v_shop_auth uuid;
  v_rider_auth uuid;
  v_rider_user uuid;
  v_rider_id uuid;
  v_invite jsonb;
  v_action jsonb;
  v_roster jsonb;
  v_invitations jsonb;
  v_membership_id uuid;
  v_status text;
  v_accepted_at timestamptz;
  v_last_revoked_at timestamptz;
begin
  select u.auth_user_id into v_shop_auth
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.role='shop' and u.status='active' and u.auth_user_id is not null
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id limit 1;

  select u.id,u.auth_user_id,rp.id
    into v_rider_user,v_rider_auth,v_rider_id
  from public.users u
  join public.rider_profiles rp on rp.user_id=u.id
  where u.role='rider' and u.status='active' and u.auth_user_id is not null
    and rp.status='active'
  order by rp.created_at,rp.id limit 1;

  if v_shop_auth is null or v_rider_auth is null or v_rider_user is null or v_rider_id is null then
    raise exception 'active synthetic shop/Rider identities are required';
  end if;
  if exists (
    select 1 from public.users
    where public.qg_normalize_phone(phone)=public.qg_normalize_phone('0000000000')
      and id<>v_rider_user
  ) then
    raise exception 'synthetic phone fixture already exists; stop for manual review';
  end if;

  update public.users set phone='0000000000' where id=v_rider_user;

  perform set_config('request.jwt.claim.sub',v_shop_auth::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_shop_auth,'role','authenticated','aud','authenticated')::text,true);
  v_invite:=public.qg_shop_invite_rider('0000000000');
  v_membership_id:=(v_invite->>'membership_id')::uuid;
  if v_membership_id is null or v_invite->>'status'<>'pending' then
    raise exception 'shop invitation did not create pending membership';
  end if;

  v_roster:=public.qg_shop_rider_memberships();
  if not exists (
    select 1 from jsonb_array_elements(v_roster) x
    where x->>'membership_id'=v_membership_id::text and x->>'status'='pending'
  ) then raise exception 'shop roster did not expose pending membership'; end if;

  perform set_config('request.jwt.claim.sub',v_rider_auth::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_rider_auth,'role','authenticated','aud','authenticated')::text,true);
  v_invitations:=public.qg_rider_shop_invitations();
  if not exists (
    select 1 from jsonb_array_elements(v_invitations) x
    where x->>'membership_id'=v_membership_id::text and x->>'status'='pending'
  ) then raise exception 'Rider invitation inbox did not expose pending membership'; end if;

  v_action:=public.qg_rider_shop_invitation_action(v_membership_id,true);
  if v_action->>'status'<>'accepted' then raise exception 'Rider acceptance did not persist'; end if;

  select status,accepted_at into v_status,v_accepted_at
  from public.shop_rider_memberships where id=v_membership_id;
  if v_status<>'accepted' or v_accepted_at is null then
    raise exception 'accepted state/timestamp missing';
  end if;

  perform set_config('request.jwt.claim.sub',v_shop_auth::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_shop_auth,'role','authenticated','aud','authenticated')::text,true);
  v_action:=public.qg_shop_revoke_rider(v_rider_id);
  if v_action->>'status'<>'revoked'
     or (v_action->>'existing_assignments_retained')::boolean is distinct from true then
    raise exception 'shop revocation did not retain existing assignments';
  end if;

  select status,accepted_at,last_revoked_at
    into v_status,v_accepted_at,v_last_revoked_at
  from public.shop_rider_memberships where id=v_membership_id;
  if v_status<>'revoked' or v_accepted_at is null or v_last_revoked_at is null then
    raise exception 'revocation did not preserve accepted history';
  end if;
end
$smoke$;
rollback;
select 'PASS: synthetic shop invite -> Rider inbox -> accept -> shop revoke; all writes rolled back' as result;
