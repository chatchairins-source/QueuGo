-- Cash-order/payment/delivery guards are trigger-only SECURITY DEFINER functions.
-- They must not be exposed as callable PostgREST RPCs; PostgreSQL still executes
-- them through their existing triggers after EXECUTE is revoked from API roles.
begin;

do $preflight$
begin
  if to_regprocedure('public.queuego_guard_cash_order()') is null
     or to_regprocedure('public.queuego_guard_cash_payment()') is null
     or to_regprocedure('public.queuego_guard_cash_delivery()') is null then
    raise exception 'reviewed QueueGo cash guard trigger functions are required';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgfoid='public.queuego_guard_cash_order()'::regprocedure
      and not tgisinternal
  ) or not exists (
    select 1 from pg_trigger
    where tgfoid='public.queuego_guard_cash_payment()'::regprocedure
      and not tgisinternal
  ) or not exists (
    select 1 from pg_trigger
    where tgfoid='public.queuego_guard_cash_delivery()'::regprocedure
      and not tgisinternal
  ) then
    raise exception 'cash guard trigger attachment is required before ACL hardening';
  end if;
end
$preflight$;

revoke all on function public.queuego_guard_cash_order()
  from public, anon, authenticated, service_role;
revoke all on function public.queuego_guard_cash_payment()
  from public, anon, authenticated, service_role;
revoke all on function public.queuego_guard_cash_delivery()
  from public, anon, authenticated, service_role;

commit;
