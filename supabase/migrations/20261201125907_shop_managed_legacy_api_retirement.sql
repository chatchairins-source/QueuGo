-- Retire the legacy shop-delivery assignment snapshot API without deleting its rows.
-- Canonical ownership now lives on public.orders; idempotent batch receipts live in
-- public.qg_merchant_action_receipts. This migration is intentionally non-destructive.
begin;

do $retire_legacy$
declare
  v_signature text;
  v_function regprocedure;
begin
  if to_regclass('public.shop_delivery_assignments') is not null then
    execute 'alter table public.shop_delivery_assignments enable row level security';
    execute 'revoke all privileges on table public.shop_delivery_assignments from public, anon, authenticated, service_role';
    execute format(
      'comment on table public.shop_delivery_assignments is %L',
      'Retired legacy snapshot only. No application role may read or write this table. Canonical shop-managed assignments are stored on public.orders; rows are retained for audit and are not authoritative.'
    );
  end if;

  foreach v_signature in array array[
    'public.queuego_shop_delivery_assign(uuid,uuid[])',
    'public.queuego_shop_delivery_report()',
    'public.queuego_shop_delivery_state()'
  ] loop
    v_function:=to_regprocedure(v_signature);
    if v_function is not null then
      execute format(
        'revoke all privileges on function %s from public, anon, authenticated, service_role',
        v_function
      );
      execute format(
        'comment on function %s is %L',
        v_function,
        'Retired legacy shop-delivery API. Use the canonical qg_shop_* membership, assignment and settings RPCs; this function is not an application API.'
      );
    end if;
  end loop;
end
$retire_legacy$;

commit;
