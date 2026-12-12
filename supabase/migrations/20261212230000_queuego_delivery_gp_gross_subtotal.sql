-- Forward-only correction: QueueGo Delivery GP is 10% of merchandise subtotal.
-- Existing snapshots are not backfilled or rewritten; POS/non-delivery rows are untouched.
-- New and subtotal-adjusted QueueGo Delivery orders use subtotal * rate / 100.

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
    v_rate:=public.effective_gp_rate_at(new.shop_id,now());
    if v_rate is null or v_rate<0 or v_rate>100 then
      raise exception 'invalid effective GP rate';
    end if;
    new.gp_rate:=v_rate;
    new.gp_amount:=case
      when v_rate=0 then 0
      else round(coalesce(new.subtotal,0)*v_rate/100,2)
    end;
    return new;
  end if;

  if old.sales_channel='QUEUEGO_DELIVERY' then
    -- Existing delivery orders keep their original per-order rate. If a legacy
    -- row has no snapshot, fill it on the next guarded update without changing
    -- storefront prices or payment state.
    if old.gp_rate is null or old.gp_amount is null then
      v_rate:=public.effective_gp_rate_at(new.shop_id,now());
      if v_rate is null or v_rate<0 or v_rate>100 then
        raise exception 'invalid effective GP rate';
      end if;
      new.gp_rate:=v_rate;
      new.gp_amount:=case
        when v_rate=0 then 0
        else round(coalesce(new.subtotal,0)*v_rate/100,2)
      end;
    else
      new.gp_rate:=old.gp_rate;
      new.gp_amount:=case
        when new.subtotal is distinct from old.subtotal then
          case
            when old.gp_rate=0 then 0
            else round(coalesce(new.subtotal,0)*old.gp_rate/100,2)
          end
        else old.gp_amount
      end;
    end if;
    return new;
  end if;

  if new.sales_channel='QUEUEGO_DELIVERY' then
    -- A row entering the delivery channel receives a fresh immutable snapshot;
    -- caller-supplied GP values are never trusted.
    if new.shop_id is null then
      raise exception 'QueueGo Delivery GP snapshot requires a shop';
    end if;
    v_rate:=public.effective_gp_rate_at(new.shop_id,now());
    if v_rate is null or v_rate<0 or v_rate>100 then
      raise exception 'invalid effective GP rate';
    end if;
    new.gp_rate:=v_rate;
    new.gp_amount:=case
      when v_rate=0 then 0
      else round(coalesce(new.subtotal,0)*v_rate/100,2)
    end;
  end if;

  return new;
end
$$;


revoke all on function qg_private.queuego_delivery_gp_snapshot_guard() from public,anon,authenticated;
grant execute on function qg_private.queuego_delivery_gp_snapshot_guard() to service_role;
