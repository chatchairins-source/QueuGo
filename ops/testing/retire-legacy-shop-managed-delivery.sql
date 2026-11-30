-- TESTING ONLY. Apply only to QueueGo-Testing project ddauuodnxnclabevwmgu.
-- Retire the superseded legacy queuego_shop_delivery_* API after canonical qg_* RPCs exist.
-- Preserve the legacy table and all rows; do not delete or rewrite historical Testing fixtures.
-- This file is not a Production migration.

begin;

do $preflight$
begin
  if to_regprocedure('public.qg_shop_invite_rider(text)') is null
     or to_regprocedure('public.qg_rider_shop_invitation_action(uuid,boolean)') is null
     or to_regprocedure('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)') is null then
    raise exception 'canonical shop-managed delivery RPCs must exist before retiring legacy Testing API';
  end if;
  if to_regclass('public.shop_delivery_assignments') is null then
    raise exception 'legacy Testing assignment table unexpectedly missing; manual review required';
  end if;
end
$preflight$;

revoke all on function public.queuego_shop_delivery_assign(uuid,uuid[]) from public,anon,authenticated,service_role;
revoke all on function public.queuego_shop_delivery_funding_guard() from public,anon,authenticated,service_role;
revoke all on function public.queuego_shop_delivery_invite(text) from public,anon,authenticated,service_role;
revoke all on function public.queuego_shop_delivery_invite_action(uuid,boolean) from public,anon,authenticated,service_role;
revoke all on function public.queuego_shop_delivery_report() from public,anon,authenticated,service_role;
revoke all on function public.queuego_shop_delivery_revoke(uuid) from public,anon,authenticated,service_role;
revoke all on function public.queuego_shop_delivery_save_settings(boolean,numeric,numeric) from public,anon,authenticated,service_role;
revoke all on function public.queuego_shop_delivery_settings() from public,anon,authenticated,service_role;
revoke all on function public.queuego_shop_delivery_state() from public,anon,authenticated,service_role;
revoke all on function public.queuego_shop_delivery_transition(uuid,text,text,uuid) from public,anon,authenticated,service_role;

-- The old table remains intact for audit/rollback, but no API role can read or write it.
revoke all on table public.shop_delivery_assignments from public,anon,authenticated,service_role;

commit;
