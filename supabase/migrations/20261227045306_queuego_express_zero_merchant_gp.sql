-- Extend existing GP zero branch only for Express; Delivery/POS unchanged.
begin;
set local lock_timeout='5s';
do $preflight$ begin
 if md5(pg_get_functiondef('public.orders_set_gp()'::regprocedure))<>'0c362ad98e73150f826dd70b03aa5c83' then raise exception 'GP trigger source differs from reviewed Production'; end if;
end $preflight$;
CREATE OR REPLACE FUNCTION public.orders_set_gp()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_rate numeric;
begin
  if new.fulfillment_vertical in ('ride','express') then
    new.gp_rate:=0;
    new.gp_amount:=0;
    return new;
  end if;

  if new.order_type in ('DINE_IN','TAKEAWAY') then
    new.gp_rate:=0;
    new.gp_amount:=0;
  elsif tg_op='INSERT' then
    if new.sales_channel='QUEUEGO_DELIVERY' then
      -- Owner-authorized QueueGo Delivery GP is 10% on each order,
      -- independent of shop-specific overrides or the global effective-rate switch.
      v_rate:=10::numeric;
    else
      v_rate:=coalesce(public.effective_gp_rate_at(new.shop_id,now()),0);
    end if;
    if v_rate<0 or v_rate>100 then
      raise exception 'invalid effective GP rate';
    end if;
    new.gp_rate:=v_rate;
    new.gp_amount:=case
      when v_rate=0 then 0
      when new.sales_channel='QUEUEGO_DELIVERY' then round(coalesce(new.subtotal,0)*v_rate/100,2)
      else round(coalesce(new.subtotal,0)*v_rate/(100+v_rate),2)
    end;
  elsif old.sales_channel is distinct from 'QUEUEGO_DELIVERY'
        and new.sales_channel='QUEUEGO_DELIVERY' then
    -- A row entering QueueGo Delivery receives the owner-approved gross-subtotal
    -- snapshot on this transition as well as on INSERT. Checkout/import flows may
    -- create the row before assigning its sales channel.
    v_rate:=10::numeric;
    new.gp_rate:=v_rate;
    new.gp_amount:=round(coalesce(new.subtotal,0)*v_rate/100,2);
  else
    -- Never rewrite an existing order's GP rate. Preserve its historical snapshot.
    new.gp_rate:=old.gp_rate;
    if new.subtotal is distinct from old.subtotal then
      if coalesce(old.subtotal,0)>0 and old.gp_amount is not null then
        new.gp_amount:=round(coalesce(new.subtotal,0)*old.gp_amount/old.subtotal,2);
      else
        v_rate:=coalesce(old.gp_rate,0);
        new.gp_amount:=case
          when v_rate=0 then 0
          else round(coalesce(new.subtotal,0)*v_rate/(100+v_rate),2)
        end;
      end if;
    else
      new.gp_amount:=old.gp_amount;
    end if;
  end if;
  return new;
end
$function$
;
commit;
