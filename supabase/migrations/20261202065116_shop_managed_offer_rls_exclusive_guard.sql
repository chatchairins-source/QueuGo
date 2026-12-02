-- Hide any stale or late central offer from a Rider in accepted merchant mode.
-- The existing orders RLS policy already calls qg_has_live_rider_offer(); harden
-- that canonical helper rather than adding a second offer/dispatch system.
begin;

do $preflight$
declare
  v_helper_md5 text;
  v_policy_md5 text;
  v_security_definer boolean;
  v_config text[];
begin
  if to_regclass('public.shop_rider_memberships') is null
     or to_regclass('public.rider_profiles') is null
     or to_regclass('public.qg_rider_order_offers') is null then
    raise exception 'canonical merchant membership and Rider offer tables are required';
  end if;

  select md5(pg_get_functiondef(p.oid)),p.prosecdef,p.proconfig
    into v_helper_md5,v_security_definer,v_config
  from pg_proc p
  where p.oid=to_regprocedure('public.qg_has_live_rider_offer(uuid)');

  if v_helper_md5 is distinct from 'b2a9561023118c3aadcee088a26afc40'
     or v_security_definer is distinct from true
     or v_config is distinct from array['search_path=public, pg_temp']::text[] then
    raise exception 'canonical live-offer helper drifted; review before exclusive-mode hardening';
  end if;

  if has_function_privilege('anon','public.qg_has_live_rider_offer(uuid)','EXECUTE')
     or not has_function_privilege('authenticated','public.qg_has_live_rider_offer(uuid)','EXECUTE') then
    raise exception 'live-offer helper execution grants drifted';
  end if;

  select md5(pg_get_expr(pol.polqual,pol.polrelid))
    into v_policy_md5
  from pg_policy pol
  where pol.polrelid='public.orders'::regclass
    and pol.polname='rider_orders_offered_select'
    and pol.polcmd='r';

  if v_policy_md5 is distinct from 'd593db8beb27d1befcdc1010504c8d85' then
    raise exception 'Rider offered-order RLS policy drifted; review before exclusive-mode hardening';
  end if;
end
$preflight$;

create or replace function public.qg_has_live_rider_offer(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public','pg_temp'
as $function$
  select exists(
    select 1
    from public.qg_rider_order_offers f
    join public.rider_profiles r on r.id=f.rider_id
    join public.users u on u.id=r.user_id
    where f.order_id=p_order_id
      and f.expires_at>now()
      and u.auth_user_id=auth.uid()
      and u.role='rider'
      and u.status='active'
      and r.status='active'
      and not exists(
        select 1
        from public.rider_profiles active_rider
        join public.shop_rider_memberships m on m.rider_id=active_rider.id
        where active_rider.user_id=u.id
          and m.status='accepted'
      )
  )
$function$;

-- CREATE OR REPLACE preserves the existing owner and EXECUTE ACL:
-- anon remains denied and authenticated retains the existing policy helper.
commit;
