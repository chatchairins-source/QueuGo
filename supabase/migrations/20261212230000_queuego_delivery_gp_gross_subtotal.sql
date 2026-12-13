-- Forward-only correction: QueueGo Delivery GP is 10% of merchandise subtotal.
-- New delivery orders receive a per-order snapshot on INSERT or when entering
-- the delivery channel. Existing delivery snapshots (including NULL legacy
-- snapshots) are immutable: unrelated UPDATEs and subtotal edits never infer,
-- backfill, or rewrite historical GP. POS/non-delivery rows are untouched.

create or replace function qg_private.queuego_delivery_gp_snapshot_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $$
declare
  v_rate numeric;
begin
  if tg_op='INSERT' then
    if new.sales_channel is distinct from 'QUEUEGO_DELIVERY' then
      return new;
    end if;
    if new.shop_id is null then
      raise exception 'QueueGo Delivery GP snapshot requires a shop';
    end if;
    v_rate:=10;
    new.gp_rate:=v_rate;
    new.gp_amount:=round(coalesce(new.subtotal,0)*v_rate/100,2);
    return new;
  end if;

  if old.sales_channel='QUEUEGO_DELIVERY' then
    -- Freeze the exact historical snapshot, including NULL legacy values.
    -- A subtotal correction must go through an explicitly reviewed business
    -- workflow; this trigger never silently recalculates an existing order.
    new.gp_rate:=old.gp_rate;
    new.gp_amount:=old.gp_amount;
    return new;
  end if;

  if new.sales_channel='QUEUEGO_DELIVERY' then
    -- A row entering the delivery channel receives a fresh 10% snapshot.
    if new.shop_id is null then
      raise exception 'QueueGo Delivery GP snapshot requires a shop';
    end if;
    v_rate:=10;
    new.gp_rate:=v_rate;
    new.gp_amount:=round(coalesce(new.subtotal,0)*v_rate/100,2);
  end if;

  return new;
end
$$;

revoke all on function qg_private.queuego_delivery_gp_snapshot_guard() from public,anon,authenticated;
grant execute on function qg_private.queuego_delivery_gp_snapshot_guard() to service_role;
