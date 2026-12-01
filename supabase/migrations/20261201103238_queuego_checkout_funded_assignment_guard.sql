-- Allow an already store-funded checkout snapshot to enter the accepted shop Rider queue.
-- Only the existing cash-order guard is replaced; the canonical assignment RPC and its
-- idempotent receipts remain the single assignment path. No trigger is added or duplicated.
begin;

do $preflight$
declare
  v_count integer;
begin
  if to_regprocedure('public.queuego_guard_cash_order()') is null
     or md5(pg_get_functiondef('public.queuego_guard_cash_order()'::regprocedure))
       <> '2c1b53e6390515ae6d30f56b5f3eedf1' then
    raise exception 'cash-order guard source drifted; inspect the exact live definition before checkout-funded assignment correction';
  end if;

  if to_regprocedure('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)') is null
     or md5(pg_get_functiondef('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure))
       <> '7bd30ce3edcb570f0e2592f3fac8c73c'
     or md5(pg_get_functiondef('qg_private.guard_shop_free_delivery_policy()'::regprocedure))
       <> 'e189670ee757c4934d4611b4ba6c2fd0'
     or md5(pg_get_functiondef('qg_private.guard_shop_managed_delivery_snapshot()'::regprocedure))
       <> '40dc3b72621377116856df3a4c8c5201' then
    raise exception 'checkout assignment or shop snapshot guard source drifted';
  end if;

  select count(*)::integer into v_count
  from pg_trigger
  where tgrelid='public.orders'::regclass
    and tgname='zz_queuego_cash_order_guard'
    and tgfoid='public.queuego_guard_cash_order()'::regprocedure
    and not tgisinternal and tgenabled in ('O','A');
  if v_count<>1 then raise exception 'exactly one enabled canonical cash-order guard trigger is required'; end if;

  select count(*)::integer into v_count
  from pg_trigger
  where tgrelid='public.orders'::regclass
    and tgname='orders_shop_free_delivery_policy_insert_guard'
    and not tgisinternal and tgenabled in ('O','A');
  if v_count<>1 then raise exception 'existing checkout insert guard must remain enabled'; end if;

  if has_function_privilege('anon','public.queuego_guard_cash_order()','EXECUTE')
     or has_function_privilege('authenticated','public.queuego_guard_cash_order()','EXECUTE')
     or has_function_privilege('service_role','public.queuego_guard_cash_order()','EXECUTE') then
    raise exception 'cash-order trigger function must not be directly executable by application roles';
  end if;
end
$preflight$;

CREATE OR REPLACE FUNCTION public.queuego_guard_cash_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_role text;v_own_rider uuid;
begin
  if old.fulfillment_vertical='ride' and current_setting('queuego.ride_action',true)='rpc' then return new; end if;
  if not exists(select 1 from public.queuego_cash_order_locks where order_id=old.id) then
    return new;
  end if;

  if current_setting('queuego.market_recalc',true)='on'
     and old.market_order_id is not null
     and new.market_order_id=old.market_order_id then
    return new;
  end if;

  v_role:=public.get_my_role();

  if current_setting('queuego.merchant_order_edit',true)='on'
     and v_role='shop'
     and new.id=old.id
     and new.status=old.status
     and new.rider_id is not distinct from old.rider_id
     and new.customer_id is not distinct from old.customer_id
     and new.shop_id is not distinct from old.shop_id
     and new.delivery_fee is not distinct from old.delivery_fee
     and new.market_order_id is null
     and old.market_order_id is null then
    return new;
  end if;


  if current_setting('queuego.shop_managed_delivery',true)='rpc'
     and v_role='shop' then
    if old.market_order_id is null
       and new.market_order_id is null
       and old.route_bundle_id is null
       and new.route_bundle_id is null
       and old.delivery_assignment_source='central'
       and new.delivery_assignment_source='merchant'
       and old.rider_id is null
       and new.rider_id is not null
       and old.status='searching_rider'
       and new.status='rider_assigned'
       and lower(coalesce(old.order_type,''))='shopping'
       and lower(coalesce(old.fulfillment_vertical,'')) in ('food','grocery')
       and old.sales_channel='QUEUEGO_DELIVERY'
       and new.order_number is not distinct from old.order_number
       and new.customer_id is not distinct from old.customer_id
       and new.shop_id is not distinct from old.shop_id
       and new.order_type is not distinct from old.order_type
       and new.fulfillment_vertical is not distinct from old.fulfillment_vertical
       and new.sales_channel is not distinct from old.sales_channel
       and new.subtotal is not distinct from old.subtotal
       and new.gp_rate is not distinct from old.gp_rate
       and new.gp_amount is not distinct from old.gp_amount
       and new.pickup_address is not distinct from old.pickup_address
       and new.pickup_latitude is not distinct from old.pickup_latitude
       and new.pickup_longitude is not distinct from old.pickup_longitude
       and new.delivery_address is not distinct from old.delivery_address
       and new.delivery_latitude is not distinct from old.delivery_latitude
       and new.delivery_longitude is not distinct from old.delivery_longitude
       and new.created_by is not distinct from old.created_by
       and new.payment_status is not distinct from old.payment_status
       and new.route_bundle_sequence is not distinct from old.route_bundle_sequence
       and new.bundle_original_delivery_fee is not distinct from old.bundle_original_delivery_fee
       and new.bundle_customer_savings is not distinct from old.bundle_customer_savings
       and new.bundle_rider_extra_fee is not distinct from old.bundle_rider_extra_fee
       and new.bundle_detour_km is not distinct from old.bundle_detour_km
       and new.bundle_added_minutes is not distinct from old.bundle_added_minutes
       and new.bundle_route_sequence is not distinct from old.bundle_route_sequence
       and new.rider_assigned_at is not null
       and new.merchant_accepted_at is not null
       and new.note is not distinct from (
         '__QT_ORDER_STATUS__=rider_assigned'||E'\n'||
         regexp_replace(coalesce(old.note,''),E'^__QT_ORDER_STATUS__=[^\n]*\n?','','g')
       )
       and exists (
         select 1
         from public.shop_profiles sp
         join public.users su on su.id=sp.user_id
         where sp.id=old.shop_id
           and sp.user_id=public.get_my_user_id()
           and sp.status='active' and sp.archived_at is null
           and su.role='shop' and su.status='active'
       )
       and exists (
         select 1
         from public.rider_profiles rp
         join public.users ru on ru.id=rp.user_id
         where rp.id=new.rider_id
           and rp.status='active'
           and ru.role='rider' and ru.status='active'
       )
       and exists (
         select 1 from public.shop_rider_memberships m
         where m.shop_id=old.shop_id
           and m.rider_id=new.rider_id
           and m.status='accepted'
       )
       and (
         (
           new.merchant_delivery_funded=false
           and new.merchant_delivery_subsidy_amount=0
           and new.delivery_fee is not distinct from old.delivery_fee
           and new.total_amount is not distinct from old.total_amount
           and new.rider_delivery_payout is not distinct from old.rider_delivery_payout
         )
         or
         (
           new.merchant_delivery_funded=true
           and lower(coalesce(old.payment_status,'')) in ('','unpaid','pending','created','awaiting_payment')
           and new.delivery_fee=0
           and new.total_amount=greatest(coalesce(old.total_amount,0)-coalesce(old.delivery_fee,0),0)
           and new.rider_delivery_payout=greatest(coalesce(old.rider_delivery_payout,old.delivery_fee,0),0)
           and new.merchant_delivery_subsidy_amount=greatest(coalesce(old.rider_delivery_payout,old.delivery_fee,0),0)
           and not exists (
             select 1 from public.payments p
             where p.order_id=old.id
               and lower(coalesce(p.status,''))<>'pending'
           )
         )
         or
         (
           old.merchant_delivery_funded=true
           and old.delivery_fee=0
           and old.total_amount=old.subtotal
           and old.rider_delivery_payout>0
           and old.merchant_delivery_subsidy_amount=old.rider_delivery_payout
           and new.merchant_delivery_funded=true
           and new.delivery_fee is not distinct from old.delivery_fee
           and new.total_amount is not distinct from old.total_amount
           and new.rider_delivery_payout is not distinct from old.rider_delivery_payout
           and new.merchant_delivery_subsidy_amount is not distinct from old.merchant_delivery_subsidy_amount
           and lower(coalesce(old.payment_status,'')) in ('','unpaid','pending','created','awaiting_payment')
           and exists (
             select 1 from public.payments p
             where p.order_id=old.id
               and lower(coalesce(p.status,''))='pending'
               and p.amount=old.total_amount
           )
           and not exists (
             select 1 from public.payments p
             where p.order_id=old.id
               and lower(coalesce(p.status,''))<>'pending'
           )
         )
       ) then
      return new;
    end if;
    raise exception 'shop-managed delivery order assignment rejected';
  end if;

  if v_role='admin' then return new; end if;

  if current_setting('queuego.route_bundle_reprice',true)='on'
     and v_role='rider'
     and old.market_order_id is null
     and new.market_order_id is null then
    select id into v_own_rider
    from public.rider_profiles
    where user_id=public.get_my_user_id();

    if v_own_rider is not null
       and new.order_number is not distinct from old.order_number
       and new.customer_id is not distinct from old.customer_id
       and new.shop_id is not distinct from old.shop_id
       and new.order_type is not distinct from old.order_type
       and new.subtotal is not distinct from old.subtotal
       and new.gp_rate is not distinct from old.gp_rate
       and new.gp_amount is not distinct from old.gp_amount
       and new.pickup_address is not distinct from old.pickup_address
       and new.pickup_latitude is not distinct from old.pickup_latitude
       and new.pickup_longitude is not distinct from old.pickup_longitude
       and new.delivery_address is not distinct from old.delivery_address
       and new.delivery_latitude is not distinct from old.delivery_latitude
       and new.delivery_longitude is not distinct from old.delivery_longitude
       and new.created_by is not distinct from old.created_by
       and (
         (
           old.status='searching_rider' and old.rider_id is null
           and new.status='rider_assigned' and new.rider_id=v_own_rider
           and new.delivery_fee<=old.delivery_fee
           and new.total_amount=old.total_amount-old.delivery_fee+new.delivery_fee
           and new.route_bundle_id is not null
           and new.route_bundle_sequence>1
           and new.bundle_original_delivery_fee=old.delivery_fee
           and new.bundle_customer_savings=old.delivery_fee-new.delivery_fee
           and new.bundle_rider_extra_fee=new.delivery_fee
         )
         or
         (
           old.rider_id=v_own_rider and new.rider_id=old.rider_id
           and new.status=old.status
           and new.delivery_fee=old.delivery_fee
           and new.total_amount=old.total_amount
           and old.route_bundle_id is null
           and new.route_bundle_id is not null
           and new.route_bundle_sequence=1
           and new.bundle_customer_savings=0
           and new.bundle_rider_extra_fee=0
         )
       ) then
      return new;
    end if;
  end if;

  if new.order_number is distinct from old.order_number
     or new.customer_id is distinct from old.customer_id
     or new.shop_id is distinct from old.shop_id
     or new.order_type is distinct from old.order_type
     or new.subtotal is distinct from old.subtotal
     or new.delivery_fee is distinct from old.delivery_fee
     or new.total_amount is distinct from old.total_amount
     or new.gp_rate is distinct from old.gp_rate
     or new.gp_amount is distinct from old.gp_amount
     or new.pickup_address is distinct from old.pickup_address
     or new.pickup_latitude is distinct from old.pickup_latitude
     or new.pickup_longitude is distinct from old.pickup_longitude
     or new.delivery_address is distinct from old.delivery_address
     or new.delivery_latitude is distinct from old.delivery_latitude
     or new.delivery_longitude is distinct from old.delivery_longitude
     or new.created_by is distinct from old.created_by
     or new.route_bundle_id is distinct from old.route_bundle_id
     or new.route_bundle_sequence is distinct from old.route_bundle_sequence
     or new.bundle_original_delivery_fee is distinct from old.bundle_original_delivery_fee
     or new.bundle_customer_savings is distinct from old.bundle_customer_savings
     or new.bundle_rider_extra_fee is distinct from old.bundle_rider_extra_fee
     or new.bundle_detour_km is distinct from old.bundle_detour_km
     or new.bundle_added_minutes is distinct from old.bundle_added_minutes
     or new.bundle_route_sequence is distinct from old.bundle_route_sequence then
    raise exception 'order financial details are locked';
  end if;

  if new.rider_id is distinct from old.rider_id
     and not (
       v_role='rider'
       and old.rider_id is null
       and (
         (old.status='searching_rider' and new.status='rider_assigned')
         or (old.status='ready' and new.status='assigned')
       )
       and new.rider_id in(
         select id from public.rider_profiles
         where user_id=public.get_my_user_id()
       )
     ) then
    raise exception 'rider assignment is locked';
  end if;

  if new.status is distinct from old.status then
    if v_role='customer' then
      if not (
        old.status in('pending','searching_rider')
        and new.status='cancelled'
        and old.rider_id is null
      ) then
        raise exception 'customer cannot change order status';
      end if;
    elsif v_role='shop' then
      if not (
        (old.status,new.status) in(
          ('pending','searching_rider'),
          ('rider_assigned','preparing'),
          ('preparing','ready'),
          ('pending','accepted'),
          ('accepted','preparing')
        )
        or (
          new.status='cancelled'
          and old.status in(
            'pending','accepted','searching_rider',
            'rider_assigned','preparing','ready','assigned'
          )
        )
      ) then
        raise exception 'invalid shop order transition';
      end if;
    elsif v_role='rider' then
      if not (
        (old.status,new.status) in(
          ('searching_rider','rider_assigned'),
          ('ready','picked_up'),
          ('picked_up','in_progress'),
          ('in_progress','completed'),
          ('ready','assigned'),
          ('assigned','picked_up')
        )
        and (
          old.rider_id=new.rider_id
          or (old.rider_id is null and new.rider_id is not null)
        )
      ) then
        raise exception 'invalid rider order transition';
      end if;
    else
      raise exception 'order status change forbidden';
    end if;
  end if;

  return new;
end
$function$;

revoke all privileges on function public.queuego_guard_cash_order() from public, anon, authenticated, service_role;
comment on function public.queuego_guard_cash_order() is
  'Canonical cash-order guard. Allows only an accepted shop Rider to receive a valid already-funded checkout snapshot without changing customer fee, total, pending payment, store subsidy or Rider payout; normal central Rider flow and financial locks remain enforced.';

commit;
