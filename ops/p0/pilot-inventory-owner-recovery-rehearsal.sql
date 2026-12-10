-- REVIEW ONLY: recovered inventory routines from checked-in migrations, NOT live SQL.
-- Run only on a local isolated clone of Testing with the prerequisites present.
-- This rehearsal ALWAYS rolls back. Do not apply to hosted Testing or Production.
\set ON_ERROR_STOP on
BEGIN;
DO $gate$
DECLARE missing text;
BEGIN
 IF session_user <> 'postgres' OR inet_server_addr() IS NOT NULL
    OR current_database() !~ '^queuego_restore_[a-z0-9_]+$'
    OR current_setting('queuego.inventory_recovery_rehearsal',true) IS DISTINCT FROM 'on'
 THEN RAISE EXCEPTION 'Local isolated rehearsal only'; END IF;
 IF current_setting('shared_preload_libraries') ILIKE '%pg_cron%'
 THEN RAISE EXCEPTION 'Cron must be disabled on isolated clone'; END IF;
 IF to_regprocedure('public.pos_my_shop()') IS NULL
 OR to_regprocedure('public.pos_is_owner()') IS NULL
 OR to_regprocedure('public.is_active_admin()') IS NULL
 THEN RAISE EXCEPTION 'Existing authorization prerequisites must be reviewed first'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(ARRAY['pos_allowed(text)','pos_inventory_stock_adjust(uuid,integer,text,text,uuid)','market_item_stock_guard()','market_restore_cancelled_order()']) AS sig
 WHERE to_regprocedure('public.'||sig) IS NOT NULL)
 THEN RAISE EXCEPTION 'Existing prerequisite routine present; refuse overwrite'; END IF;
 SELECT string_agg(n,', ' ORDER BY n) INTO missing FROM unnest(ARRAY['qg_grocery_item_stock','qg_grocery_cancel_stock','qg_pos_generic_item_stock','qg_pos_generic_cancel_stock','qg_inventory_tracking_guard','qg_pos_inventory_stock_guard','qg_pos_inventory_stock_audit','qg_pos_inventory_tracking_audit','qg_market_inventory_owner_guard']) AS n
 WHERE to_regprocedure('public.'||n||'()') IS NOT NULL;
 IF missing IS NOT NULL THEN RAISE EXCEPTION 'Existing inventory function(s) present; refuse overwrite: %',missing; END IF;
 -- No competing active inventory owner can be silently replaced.
 IF EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
 JOIN pg_namespace ns ON ns.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
 WHERE ns.nspname='public' AND c.relname IN ('orders','order_items','products','market_products')
 AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
 AND (t.tgname ~* 'stock|inventory|grocery|market' OR p.proname ~* 'stock|inventory|grocery|market'))
 THEN RAISE EXCEPTION 'Existing inventory owner requires manual reconciliation'; END IF;
END
$gate$;

-- Existing Git source: supabase/migrations/20261022105255_pos_kitchen_staff_capability_guard.sql
create function public.pos_allowed(p_permission text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    (
      p_permission not in ('send_kitchen', 'cook_order', 'ready_order', 'serve_order')
      or exists (
        select 1
        from public.shop_profiles sp
        where sp.id = public.pos_my_shop()
          and coalesce(
            lower(coalesce(nullif(trim(sp.public_category), ''), nullif(trim(sp.metadata->>'category'), ''), ''))
              in ('food', 'cafe'),
            false
          )
      )
    )
    and (
      public.pos_is_owner()
      or exists (
        select 1
        from public.pos_staff s
        where s.user_id = (select auth.uid())
          and s.shop_id = public.pos_my_shop()
          and s.active
          and case
            when s.permissions ? p_permission then s.permissions->>p_permission = 'true'
            when p_permission in ('receive_order', 'send_kitchen', 'serve_order') then s.staff_role = 'WAITER'
            when p_permission in ('cook_order', 'ready_order') then s.staff_role = 'KITCHEN'
            when p_permission = 'close_bill' then s.staff_role = 'CASHIER'
            else false
          end
      )
    );
$$;
REVOKE ALL ON FUNCTION public.pos_allowed(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pos_allowed(text) TO authenticated;

-- Existing Git source: supabase/migrations/20261022141117_pos_inventory_adjustments.sql
create function public.pos_inventory_stock_adjust(
  p_product_id uuid,p_delta integer,p_reason text,p_note text,p_request_key uuid
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_shop uuid; v_actor uuid; v_product public.products%rowtype; v_existing public.pos_inventory_adjustments%rowtype; v_row public.pos_inventory_adjustments%rowtype;
begin
  v_actor:=(select auth.uid());
  if v_actor is null or not public.pos_allowed('manage_staff') then raise exception 'inventory adjustment permission denied'; end if;
  v_shop:=public.pos_my_shop();
  if v_shop is null then raise exception 'POS shop required'; end if;
  if p_product_id is null or p_delta is null or p_delta=0 or abs(p_delta)>100000 then raise exception 'invalid stock delta'; end if;
  if p_request_key is null then raise exception 'stock adjustment request key required'; end if;
  if p_reason not in ('receiving','count_correction','damage','loss','return_restock','other') then raise exception 'invalid stock adjustment reason'; end if;
  if length(btrim(coalesce(p_note,'')))<3 or length(p_note)>300 then raise exception 'stock adjustment note required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_shop::text||':'||v_actor::text||':'||p_request_key::text,0));
  select * into v_existing from public.pos_inventory_adjustments
    where shop_id=v_shop and actor_user_id=v_actor and request_key=p_request_key for update;
  if found then
    if v_existing.product_id=p_product_id and v_existing.delta=p_delta and v_existing.reason=p_reason and v_existing.note=btrim(p_note)
      then return to_jsonb(v_existing)||jsonb_build_object('replayed',true); end if;
    raise exception 'stock adjustment request key was already used';
  end if;
  select * into v_product from public.products where id=p_product_id and shop_id=v_shop for update;
  if not found or not v_product.inventory_stock_tracking or v_product.grocery_master_id is not null then raise exception 'tracked generic product not found'; end if;
  if v_product.stock+p_delta<0 then raise exception 'stock adjustment would make inventory negative'; end if;
  insert into public.pos_inventory_adjustments(shop_id,product_id,actor_user_id,event_type,delta,stock_before,stock_after,reason,note,request_key)
  values(v_shop,p_product_id,v_actor,'manual_adjustment',p_delta,v_product.stock,v_product.stock+p_delta,p_reason,btrim(p_note),p_request_key)
  returning * into v_row;
  perform set_config('queuego.pos_inventory_adjustment_id',v_row.id::text,true);
  update public.products set stock=v_row.stock_after where id=v_product.id;
  perform set_config('queuego.pos_inventory_adjustment_id','',true);
  return to_jsonb(v_row)||jsonb_build_object('replayed',false);
end $$;
REVOKE ALL ON FUNCTION public.pos_inventory_stock_adjust(uuid,integer,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pos_inventory_stock_adjust(uuid,integer,text,text,uuid) TO authenticated;

-- Existing Git source: QueueGo-Market-Base-Migration.sql
create function public.market_item_stock_guard()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare v_product uuid;v_order public.orders%rowtype;v_row public.market_products%rowtype;
  v_delta numeric;v_after numeric;v_type text;v_reference uuid;
begin
  v_product:=case when tg_op='DELETE' then old.product_id else new.product_id end;
  if tg_op='UPDATE' and new.product_id is distinct from old.product_id and
     (exists(select 1 from public.market_products where product_id=old.product_id)
      or exists(select 1 from public.market_products where product_id=new.product_id)) then
    raise exception 'market item product cannot change';
  end if;
  select * into v_row from public.market_products where product_id=v_product for update;
  if not found then return case when tg_op='DELETE' then old else new end; end if;
  if current_setting('queuego.market_checkout',true) is distinct from 'on'
     and current_setting('queuego.pos_rpc',true) is distinct from 'on'
     and not public.is_active_admin() then raise exception 'market items require server order RPC'; end if;
  select * into v_order from public.orders where id=case when tg_op='DELETE' then old.order_id else new.order_id end;
  if not found or v_order.shop_id<>v_row.shop_id then raise exception 'market product/shop mismatch'; end if;
  if tg_op='INSERT' and v_order.status='cancelled' then raise exception 'cancelled order cannot reserve stock'; end if;
  if tg_op='DELETE' and v_order.status='cancelled' then return old; end if;
  v_delta:=(case when tg_op='DELETE' then -old.quantity when tg_op='INSERT' then new.quantity
    else new.quantity-old.quantity end)*v_row.pack_size;
  if v_delta<>0 then
    v_after:=v_row.stock_quantity-v_delta;
    if v_after<0 then raise exception 'insufficient market stock for %',v_product; end if;
    update public.market_products set stock_quantity=v_after,updated_at=now() where product_id=v_product;
    v_type:=case when v_delta>0 then 'sale' else 'return' end;
    v_reference:=case when tg_op='DELETE' then old.id else new.id end;
    insert into public.market_stock_movements(product_id,shop_id,type,quantity,before_quantity,after_quantity,cost_price,reference_type,reference_id,actor_id)
      values(v_product,v_row.shop_id,v_type,abs(v_delta),v_row.stock_quantity,v_after,v_row.cost_price,'order_item',v_reference,auth.uid());
  end if;
  if tg_op='INSERT' and v_order.fulfillment_vertical='food' then
    update public.orders set fulfillment_vertical=case when (select public_category from public.shop_profiles where id=v_row.shop_id)='grocery'
      then 'grocery' else 'market' end where id=v_order.id;
  end if;
  return case when tg_op='DELETE' then old else new end;
end $$;
REVOKE ALL ON FUNCTION public.market_item_stock_guard() FROM PUBLIC, anon, authenticated, service_role;

-- Existing Git source: supabase/migrations/20261022145405_pos_market_inventory_owner_guard.sql
create function public.market_restore_cancelled_order() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_item record;v_row public.market_products%rowtype;v_amount numeric;
begin
  if new.status<>'cancelled' or old.status='cancelled' then return new; end if;
  if old.status='completed' and new.order_type in ('DINE_IN','TAKEAWAY') then return new; end if;
  for v_item in select i.product_id,i.id,i.quantity from public.order_items i
    join public.market_products m on m.product_id=i.product_id where i.order_id=new.id loop
    select * into v_row from public.market_products where product_id=v_item.product_id for update;
    v_amount:=v_item.quantity*v_row.pack_size;
    update public.market_products set stock_quantity=stock_quantity+v_amount,updated_at=now() where product_id=v_item.product_id;
    insert into public.market_stock_movements(product_id,shop_id,type,quantity,before_quantity,after_quantity,cost_price,reference_type,reference_id,actor_id)
      values(v_item.product_id,v_row.shop_id,'cancel',v_amount,v_row.stock_quantity,v_row.stock_quantity+v_amount,v_row.cost_price,'order_item',v_item.id,auth.uid());
  end loop;
  return new;
end $$;
REVOKE ALL ON FUNCTION public.market_restore_cancelled_order() FROM PUBLIC, anon, authenticated, service_role;

create trigger market_item_stock after insert or update of quantity,product_id or delete on public.order_items
  for each row execute function public.market_item_stock_guard();
create trigger market_restore_on_cancel after update of status on public.orders
  for each row execute function public.market_restore_cancelled_order();

-- Existing Git source: 20261012170449_grocery_master_catalog.sql
create function public.qg_grocery_item_stock() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare p public.products;o public.orders;r public.grocery_stock_reservations;item uuid;order_key uuid;product uuid;qty integer;delta integer;
begin
 item:=case when tg_op='DELETE' then old.id else new.id end;
 order_key:=case when tg_op='DELETE' then old.order_id else new.order_id end;
 product:=case when tg_op='DELETE' then old.product_id else new.product_id end;
 if tg_op='UPDATE' and (new.product_id is distinct from old.product_id or new.order_id is distinct from old.order_id) and (exists(select 1 from public.grocery_stock_reservations where item_id=item) or exists(select 1 from public.products where id in (new.product_id,old.product_id) and grocery_master_id is not null)) then raise exception 'grocery order item identity is locked';end if;
 if not exists(select 1 from public.products where id=product and grocery_master_id is not null) then return case when tg_op='DELETE' then old else new end;end if;
 select * into o from public.orders where id=order_key for update;
 select * into p from public.products where id=product for update;
 if not found or p.grocery_master_id is null then return case when tg_op='DELETE' then old else new end;end if;
 -- Lock order before reservation changes; cancellation holds this same order lock.
 if o.id is null then raise exception 'order not found';end if;
 if o.status='completed' then raise exception 'completed grocery item is immutable';end if;
 if tg_op='INSERT' and not p.available then raise exception 'grocery product unavailable';end if;
 if o.shop_id<>p.shop_id then raise exception 'grocery product/shop mismatch';end if;
 select * into r from public.grocery_stock_reservations where item_id=item for update;
 if o.status in ('cancelled','no_rider_available') then
  if tg_op='INSERT' then raise exception 'closed order cannot reserve grocery stock';end if;
  return case when tg_op='DELETE' then old else new end;
 end if;
 if tg_op<>'DELETE' and (new.quantity<1 or new.quantity<>trunc(new.quantity)) then raise exception 'grocery quantity must be a positive integer';end if;
 qty:=case when tg_op='DELETE' then 0 else new.quantity::integer end;
 -- Existing reservation remains authoritative if tracking is toggled during an order.
 if not p.grocery_stock_tracking and r.item_id is null then return case when tg_op='DELETE' then old else new end;end if;
 delta:=qty-case when coalesce(r.released,false) then 0 else coalesce(r.quantity,0) end;
 if delta<>0 then
  update public.products set stock=stock-delta where id=product and stock>=delta;
  if not found then raise exception 'insufficient grocery stock';end if;
 end if;
 insert into public.grocery_stock_reservations(item_id,order_id,product_id,quantity,released)
 values(item,order_key,product,qty,qty=0)
 on conflict(item_id) do update set quantity=excluded.quantity,released=excluded.released,updated_at=now();
 return case when tg_op='DELETE' then old else new end;
end $$;
REVOKE ALL ON FUNCTION public.qg_grocery_item_stock() FROM PUBLIC, anon, authenticated, service_role;
create trigger grocery_item_stock after insert or delete or update of quantity,product_id,order_id on public.order_items for each row execute function public.qg_grocery_item_stock();

-- Existing Git source: 20261022141101_pos_generic_inventory_reservations.sql
create function public.qg_grocery_cancel_stock() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare r record;
begin
  if new.status not in ('cancelled','no_rider_available') or old.status in ('cancelled','no_rider_available') then return new; end if;
  for r in select * from public.grocery_stock_reservations where order_id=new.id and not released order by product_id,item_id for update loop
    if old.status<>'completed' or new.order_type not in ('DINE_IN','TAKEAWAY') then
      update public.products set stock=stock+r.quantity where id=r.product_id;
    end if;
    update public.grocery_stock_reservations set released=true,updated_at=now() where item_id=r.item_id;
  end loop;
  return new;
end $$;
REVOKE ALL ON FUNCTION public.qg_grocery_cancel_stock() FROM PUBLIC, anon, authenticated, service_role;
create trigger grocery_cancel_stock after update of status on public.orders for each row execute function public.qg_grocery_cancel_stock();

-- Existing Git source: 20261022145405_pos_market_inventory_owner_guard.sql
create function public.qg_pos_generic_item_stock() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  item uuid; order_key uuid; product uuid; p public.products%rowtype;
  o public.orders%rowtype; r public.pos_inventory_reservations%rowtype;
  qty integer; delta integer; v_source text; v_order_context text;
begin
  item:=case when tg_op='DELETE' then old.id else new.id end;
  order_key:=case when tg_op='DELETE' then old.order_id else new.order_id end;
  product:=case when tg_op='DELETE' then old.product_id else new.product_id end;
  if tg_op='UPDATE' and (new.product_id is distinct from old.product_id or new.order_id is distinct from old.order_id)
     and (exists(select 1 from public.pos_inventory_reservations where item_id=item)
       or exists(select 1 from public.products where id in (new.product_id,old.product_id) and inventory_stock_tracking)) then
    raise exception 'tracked inventory order item identity is locked';
  end if;
  if exists(select 1 from public.products where id=product and grocery_master_id is not null) then
    return case when tg_op='DELETE' then old else new end;
  end if;
  select * into o from public.orders where id=order_key for update;
  if not found then raise exception 'inventory order not found'; end if;
  select * into p from public.products where id=product for update;
  if not found or p.grocery_master_id is not null then return case when tg_op='DELETE' then old else new end; end if;
  if exists(select 1 from public.market_products where product_id=product) then
    return case when tg_op='DELETE' then old else new end;
  end if;
  select * into r from public.pos_inventory_reservations where item_id=item for update;
  if not p.inventory_stock_tracking and r.item_id is null then return case when tg_op='DELETE' then old else new end; end if;
  if o.status='completed' then raise exception 'completed inventory item is immutable'; end if;
  if p.shop_id is distinct from o.shop_id then raise exception 'inventory product/shop mismatch'; end if;
  if tg_op='INSERT' and not p.available then raise exception 'inventory product unavailable'; end if;
  if o.status in ('cancelled','no_rider_available') then
    if tg_op='INSERT' then raise exception 'closed order cannot reserve inventory'; end if;
    return case when tg_op='DELETE' then old else new end;
  end if;
  if tg_op<>'DELETE' and (new.quantity<1 or new.quantity<>trunc(new.quantity)) then raise exception 'inventory quantity must be a positive integer'; end if;
  qty:=case when tg_op='DELETE' then 0 else new.quantity::integer end;
  delta:=qty-case when coalesce(r.released,false) then 0 else coalesce(r.quantity,0) end;
  if delta<>0 then
    v_source:=current_setting('queuego.pos_inventory_event_type',true);
    v_order_context:=current_setting('queuego.pos_inventory_order_id',true);
    perform set_config('queuego.pos_inventory_event_type',case when delta>0 then 'sale_reservation' else 'reservation_release' end,true);
    perform set_config('queuego.pos_inventory_order_id',order_key::text,true);
    update public.products set stock=stock-delta where id=product and stock>=delta;
    if not found then raise exception 'insufficient stock'; end if;
    perform set_config('queuego.pos_inventory_event_type',coalesce(v_source,''),true);
    perform set_config('queuego.pos_inventory_order_id',coalesce(v_order_context,''),true);
  end if;
  if tg_op='DELETE' then delete from public.pos_inventory_reservations where item_id=item;
  else insert into public.pos_inventory_reservations(item_id,order_id,product_id,quantity,released)
    values(item,order_key,product,qty,false)
    on conflict(item_id) do update set quantity=excluded.quantity,released=false,updated_at=now(); end if;
  return case when tg_op='DELETE' then old else new end;
end $$;
REVOKE ALL ON FUNCTION public.qg_pos_generic_item_stock() FROM PUBLIC, anon, authenticated, service_role;
create trigger qg_pos_generic_item_stock
after insert or delete or update of quantity,product_id,order_id on public.order_items
for each row execute function public.qg_pos_generic_item_stock();

-- Existing Git source: 20261022141117_pos_inventory_adjustments.sql
create function public.qg_pos_generic_cancel_stock() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare r record; v_source text; v_order_context text;
begin
  if new.status not in ('cancelled','no_rider_available') or old.status in ('cancelled','no_rider_available') then return new; end if;
  for r in select * from public.pos_inventory_reservations where order_id=new.id and not released order by product_id,item_id for update loop
    if old.status<>'completed' then
      v_source:=current_setting('queuego.pos_inventory_event_type',true);
      v_order_context:=current_setting('queuego.pos_inventory_order_id',true);
      perform set_config('queuego.pos_inventory_event_type','cancellation_release',true);
      perform set_config('queuego.pos_inventory_order_id',new.id::text,true);
      update public.products set stock=stock+r.quantity where id=r.product_id;
      perform set_config('queuego.pos_inventory_event_type',coalesce(v_source,''),true);
      perform set_config('queuego.pos_inventory_order_id',coalesce(v_order_context,''),true);
    end if;
    update public.pos_inventory_reservations set released=true,updated_at=now() where item_id=r.item_id;
  end loop;
  return new;
end $$;
REVOKE ALL ON FUNCTION public.qg_pos_generic_cancel_stock() FROM PUBLIC, anon, authenticated, service_role;
create trigger qg_pos_generic_cancel_stock
after update of status on public.orders for each row execute function public.qg_pos_generic_cancel_stock();

-- Existing Git source: 20261022145405_pos_market_inventory_owner_guard.sql
create function public.qg_inventory_tracking_guard() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.grocery_master_id is not null and new.inventory_stock_tracking then
    raise exception 'Grocery Master owns stock tracking for this product';
  end if;
  if new.inventory_stock_tracking and exists (
    select 1 from public.market_products where product_id=new.id
  ) then
    raise exception 'Market Master owns stock tracking for this product';
  end if;
  if tg_op='INSERT' then
    if new.inventory_stock_tracking
       and ((select auth.uid()) is null or not public.pos_allowed('manage_staff')) then
      raise exception 'inventory tracking permission denied';
    end if;
    return new;
  end if;
  if new.inventory_stock_tracking is distinct from old.inventory_stock_tracking then
    if (select auth.uid()) is null or not public.pos_allowed('manage_staff') then
      raise exception 'inventory tracking permission denied';
    end if;
    if exists (
      select 1 from public.order_items i join public.orders o on o.id=i.order_id
      where i.product_id=new.id
        and o.status not in ('completed','cancelled','no_rider_available')
    ) then
      raise exception 'finish or cancel open orders before changing inventory tracking';
    end if;
  end if;
  return new;
end $$;
REVOKE ALL ON FUNCTION public.qg_inventory_tracking_guard() FROM PUBLIC, anon, authenticated, service_role;
create trigger qg_inventory_tracking_guard
before insert or update of inventory_stock_tracking,grocery_master_id on public.products
for each row execute function public.qg_inventory_tracking_guard();

-- Existing Git source: 20261022141117_pos_inventory_adjustments.sql
create function public.qg_pos_inventory_stock_guard() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_adjustment_id uuid; v_reason text;
begin
  if old.grocery_master_id is not null or not old.inventory_stock_tracking or new.stock is not distinct from old.stock then
    return new;
  end if;
  -- Order reservation/cancellation triggers update the sellable count from a nested, checked path.
  if pg_trigger_depth()>1 then return new; end if;
  v_reason:=coalesce(nullif(current_setting('queuego.pos_inventory_adjustment_id',true),''),'');
  if v_reason !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'tracked stock must be changed through the inventory adjustment RPC';
  end if;
  v_adjustment_id:=v_reason::uuid;
  if not exists (
    select 1 from public.pos_inventory_adjustments a
    where a.id=v_adjustment_id and a.shop_id=old.shop_id and a.product_id=old.id
      and a.actor_user_id=(select auth.uid()) and a.event_type='manual_adjustment'
      and a.stock_before=old.stock and a.stock_after=new.stock and a.delta=new.stock-old.stock
  ) then raise exception 'stock adjustment audit receipt is invalid'; end if;
  return new;
end $$;
REVOKE ALL ON FUNCTION public.qg_pos_inventory_stock_guard() FROM PUBLIC, anon, authenticated, service_role;
create trigger qg_pos_inventory_stock_guard
before update of stock on public.products
for each row execute function public.qg_pos_inventory_stock_guard();

-- Existing Git source: 20261022141117_pos_inventory_adjustments.sql
create function public.qg_pos_inventory_stock_audit() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_before integer; v_delta integer; v_type text; v_request text; v_order text;
  v_request_id uuid; v_order_id uuid;
begin
  if new.grocery_master_id is not null or not new.inventory_stock_tracking then return new; end if;
  if tg_op='UPDATE' then
    if not old.inventory_stock_tracking then return new; end if;
  end if;
  v_request:=coalesce(nullif(current_setting('queuego.pos_inventory_adjustment_id',true),''),'');
  if v_request ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists(select 1 from public.pos_inventory_adjustments where id=v_request::uuid and product_id=new.id) then
    return new; -- RPC inserted the immutable event before applying the validated stock delta.
  end if;
  if tg_op='INSERT' then
    v_before:=0; v_delta:=new.stock; v_type:='opening_balance';
  else
    if new.stock is not distinct from old.stock then return new; end if;
    v_before:=old.stock; v_delta:=new.stock-old.stock;
    v_type:=coalesce(nullif(current_setting('queuego.pos_inventory_event_type',true),''),'sale_reservation');
    if v_type not in ('sale_reservation','reservation_release','cancellation_release') then v_type:='sale_reservation'; end if;
  end if;
  if v_delta=0 then return new; end if;
  v_order:=coalesce(nullif(current_setting('queuego.pos_inventory_order_id',true),''),'');
  if v_order ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then v_order_id:=v_order::uuid; end if;
  insert into public.pos_inventory_adjustments(
    shop_id,product_id,order_id,actor_user_id,event_type,delta,stock_before,stock_after,reason
  ) values(
    new.shop_id,new.id,v_order_id,(select auth.uid()),v_type,v_delta,v_before,new.stock,
    case v_type when 'opening_balance' then 'opening_balance' when 'sale_reservation' then 'order_reservation'
      when 'reservation_release' then 'order_quantity_reduced' else 'order_cancelled' end
  );
  return new;
end $$;
REVOKE ALL ON FUNCTION public.qg_pos_inventory_stock_audit() FROM PUBLIC, anon, authenticated, service_role;
create trigger qg_pos_inventory_stock_audit
after insert or update of stock on public.products
for each row execute function public.qg_pos_inventory_stock_audit();

-- Existing Git source: 20261022141117_pos_inventory_adjustments.sql
create function public.qg_pos_inventory_tracking_audit() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not old.inventory_stock_tracking and new.inventory_stock_tracking
     and new.grocery_master_id is null and new.stock>0 then
    insert into public.pos_inventory_adjustments(
      shop_id,product_id,actor_user_id,event_type,delta,stock_before,stock_after,reason
    ) values(new.shop_id,new.id,(select auth.uid()),'opening_balance',new.stock,0,new.stock,'tracking_enabled_opening_balance');
  end if;
  return new;
end $$;
REVOKE ALL ON FUNCTION public.qg_pos_inventory_tracking_audit() FROM PUBLIC, anon, authenticated, service_role;
create trigger qg_pos_inventory_tracking_audit
after update of inventory_stock_tracking on public.products
for each row execute function public.qg_pos_inventory_tracking_audit();

-- Existing Git source: 20261022145405_pos_market_inventory_owner_guard.sql
create function public.qg_market_inventory_owner_guard() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_tracking boolean; v_product_id uuid;
begin
  if tg_op='INSERT' then
    select p.inventory_stock_tracking into v_tracking
    from public.products p where p.id=new.product_id and p.shop_id=new.shop_id for update;
    if not found then raise exception 'market product/shop mismatch'; end if;
    if v_tracking then raise exception 'disable generic tracking before assigning Market stock ownership'; end if;
    return new;
  elsif tg_op='UPDATE' then
    -- Lock both sides in a stable order so re-mapping cannot race a reservation,
    -- tracking toggle or another map move on either product.
    for v_product_id in
      select p.id from public.products p where p.id in (old.product_id,new.product_id)
      order by p.id for update
    loop null; end loop;
    select p.inventory_stock_tracking into v_tracking
    from public.products p where p.id=new.product_id and p.shop_id=new.shop_id;
    if not found then raise exception 'market product/shop mismatch'; end if;
    if v_tracking then raise exception 'disable generic tracking before assigning Market stock ownership'; end if;
    return new;
  else
    -- Serialize unmapping with the generic tracker being enabled on the old product.
    perform p.id from public.products p where p.id=old.product_id for update;
    return old;
  end if;
end $$;
REVOKE ALL ON FUNCTION public.qg_market_inventory_owner_guard() FROM PUBLIC, anon, authenticated, service_role;
create trigger qg_market_inventory_owner_guard
before insert or update of product_id,shop_id or delete on public.market_products
for each row execute function public.qg_market_inventory_owner_guard();

-- Confirm routine presence, privilege boundaries and active trigger count.
-- Body parity was checked read-only before preparing this Git source package.
DO $verify$
DECLARE n text; proc_oid oid;
BEGIN
 FOREACH n IN ARRAY ARRAY['qg_grocery_item_stock','qg_grocery_cancel_stock','qg_pos_generic_item_stock','qg_pos_generic_cancel_stock','qg_inventory_tracking_guard','qg_pos_inventory_stock_guard','qg_pos_inventory_stock_audit','qg_pos_inventory_tracking_audit','qg_market_inventory_owner_guard','market_item_stock_guard','market_restore_cancelled_order']
 LOOP
  proc_oid := to_regprocedure('public.'||n||'()');
  IF proc_oid IS NULL OR has_function_privilege('anon',proc_oid,'EXECUTE')
    OR has_function_privilege('authenticated',proc_oid,'EXECUTE')
    OR has_function_privilege('service_role',proc_oid,'EXECUTE')
    OR (SELECT count(*) FROM pg_trigger WHERE tgfoid=proc_oid AND NOT tgisinternal AND tgenabled IN ('O','A'))<>1
  THEN RAISE EXCEPTION 'Recovered inventory catalog invalid: %',n; END IF;
 END LOOP;
 FOREACH n IN ARRAY ARRAY['pos_allowed(text)','pos_inventory_stock_adjust(uuid,integer,text,text,uuid)']
 LOOP
  proc_oid := to_regprocedure('public.'||n);
  IF proc_oid IS NULL OR has_function_privilege('anon',proc_oid,'EXECUTE')
    OR NOT has_function_privilege('authenticated',proc_oid,'EXECUTE')
  THEN RAISE EXCEPTION 'Recovered POS RPC privilege mismatch: %',n; END IF;
 END LOOP;
END
$verify$;
-- A catalog rehearsal is not stock lifecycle acceptance; replay business tests
-- in the isolated clone before proposing a real Testing migration.
ROLLBACK;
