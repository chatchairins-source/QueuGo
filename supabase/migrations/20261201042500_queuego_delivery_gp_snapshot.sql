-- QueueGo Delivery per-order GP snapshot.
-- Scope is QUEUEGO_DELIVERY only; POS storefront price/pos_price and non-delivery orders are untouched.
-- GP is snapshotted per order at checkout and never aggregated across a Rider batch.

create or replace function public.effective_gp_rate_at(
  p_shop_profile_id uuid,
  p_at timestamptz default now()
) returns numeric
language sql stable
security definer
set search_path to 'public','pg_temp'
as $$
  select case
    when not public.queuego_feature_enabled('gp',p_at) then 0::numeric
    else coalesce(
      (
        select r.rate_percent
        from public.shop_gp_rates r
        join public.shop_profiles sp on sp.user_id=r.shop_user_id
        where sp.id=p_shop_profile_id
          and (r.promo_until is null or r.promo_until >= (p_at at time zone 'Asia/Bangkok')::date)
        limit 1
      ),
      public.queuego_rule_numeric(
        'pricing.gp_default_rate',
        coalesce((select (value->>'default_rate')::numeric from public.system_settings where key='gp'),10::numeric),
        p_at
      ),
      10::numeric
    )
  end;
$$;

revoke all on function public.effective_gp_rate_at(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.effective_gp_rate_at(uuid,timestamptz) to service_role;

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
      else round(coalesce(new.subtotal,0)*v_rate/(100+v_rate),2)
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
        else round(coalesce(new.subtotal,0)*v_rate/(100+v_rate),2)
      end;
    else
      new.gp_rate:=old.gp_rate;
      new.gp_amount:=case
        when new.subtotal is distinct from old.subtotal then
          case
            when old.gp_rate=0 then 0
            else round(coalesce(new.subtotal,0)*old.gp_rate/(100+old.gp_rate),2)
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
      else round(coalesce(new.subtotal,0)*v_rate/(100+v_rate),2)
    end;
  end if;

  return new;
end
$$;

revoke all on function qg_private.queuego_delivery_gp_snapshot_guard() from public,anon,authenticated;
grant execute on function qg_private.queuego_delivery_gp_snapshot_guard() to service_role;

drop trigger if exists qg_queuego_delivery_gp_snapshot on public.orders;
create trigger qg_queuego_delivery_gp_snapshot
before insert or update of sales_channel,subtotal,gp_rate,gp_amount
on public.orders
for each row
execute function qg_private.queuego_delivery_gp_snapshot_guard();
