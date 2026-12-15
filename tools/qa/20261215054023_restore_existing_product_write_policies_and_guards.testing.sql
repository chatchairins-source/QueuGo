-- Restore the existing Production product write policies and safeguards in Testing.
-- No product rows are changed by this migration.
DO $check$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.products'::regclass)
     OR to_regprocedure('public.qg_grocery_product_guard()') IS NOT NULL
     OR to_regprocedure('public.queuego_products_lock_delivery_price()') IS NOT NULL
     OR to_regprocedure('public.queuego_products_delivery_policy_guard()') IS NOT NULL
  THEN RAISE EXCEPTION 'Product security schema changed; reconcile before applying'; END IF;
END $check$;

CREATE OR REPLACE FUNCTION public.qg_grocery_product_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m public.grocery_master_products;
begin
  if tg_op='UPDATE'
     and old.grocery_master_id is not null
     and new.grocery_master_id is distinct from old.grocery_master_id
     and not public.is_active_admin()
  then
    raise exception 'master identity is locked';
  end if;

  if new.grocery_master_id is null then
    return new;
  end if;

  if not exists(
    select 1
    from public.shop_profiles
    where id=new.shop_id
      and public_category='grocery'
      and archived_at is null
  ) then
    raise exception 'grocery shop required';
  end if;

  select * into strict m
  from public.grocery_master_products
  where id=new.grocery_master_id;

  if m.merged_into is not null then
    raise exception 'master is merged';
  end if;
  if new.stock < 0 then
    raise exception 'negative stock';
  end if;

  -- Grocery catalog promotions are retired. The merchant has one storefront
  -- price; QueueGo derives the Delivery price through the existing GP trigger.
  new.grocery_promo_price:=null;

  new.name:=
    case
      when left(public.qg_grocery_fold(m.product_name_th),length(public.qg_grocery_fold(m.brand)))=public.qg_grocery_fold(m.brand)
      then ''
      else m.brand||' '
    end
    ||m.product_name_th
    ||case when m.variant='' then '' else ' '||m.variant end
    ||' '||m.size_value::text||' '||m.size_unit
    ||case when m.pack_size=1 then '' else ' x '||m.pack_size end;
  new.category:=m.category;
  new.image:=case when m.image_status='approved' then m.image else null end;
  new.price:=coalesce(new.grocery_selling_price,0);
  new.pos_price:=new.price;
  new.available:=
    m.active
    and new.grocery_enabled
    and new.grocery_selling_price>0
    and (not new.grocery_stock_tracking or new.stock>0);
  new.available:=coalesce(new.available,false);
  new.updated_at:=now();
  return new;
end
$function$;

CREATE OR REPLACE FUNCTION public.queuego_products_lock_delivery_price()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_store_price numeric; v_markup numeric;
begin
 if tg_op='UPDATE' and new.pos_price is distinct from old.pos_price then v_store_price:=coalesce(new.pos_price,new.price);
 elsif tg_op='UPDATE' and new.price is distinct from old.price then v_store_price:=coalesce(new.price,new.pos_price);
 else v_store_price:=coalesce(new.pos_price,new.price); end if;
 if v_store_price is null or v_store_price<0 or v_store_price>999999 then raise exception 'invalid storefront price'; end if;
 v_markup:=public.queuego_effective_delivery_markup(new.shop_id);
 if v_markup<0 or v_markup>1000 then raise exception 'invalid delivery markup percent'; end if;
 v_store_price:=round(v_store_price,2);
 new.price:=v_store_price;
 new.pos_price:=v_store_price;
 new.delivery_markup_percent:=round(v_markup,3);
 new.delivery_price:=round(v_store_price*(1+v_markup/100),2);
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.queuego_products_delivery_policy_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  new.delivery_restriction:=public.queuego_detect_delivery_restriction(
    new.name,new.category,new.description,new.metadata,new.delivery_restriction
  );

  if new.delivery_restriction<>'none' then
    new.delivery_available:=false;
  end if;

  return new;
end
$function$;

REVOKE ALL ON FUNCTION public.qg_grocery_product_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.queuego_products_lock_delivery_price() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER a_grocery_product_guard BEFORE INSERT OR UPDATE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.qg_grocery_product_guard();
CREATE TRIGGER qg_products_delivery_policy_guard BEFORE INSERT OR UPDATE OF name, category, description, metadata, delivery_available, delivery_restriction ON public.products
FOR EACH ROW EXECUTE FUNCTION public.queuego_products_delivery_policy_guard();
CREATE TRIGGER queuego_products_lock_delivery_price_trg BEFORE INSERT OR UPDATE OF price, pos_price, delivery_price, delivery_markup_percent, shop_id ON public.products
FOR EACH ROW EXECUTE FUNCTION public.queuego_products_lock_delivery_price();

CREATE POLICY products_shop_insert ON public.products FOR INSERT TO authenticated
WITH CHECK (shop_id IN (SELECT id FROM public.shop_profiles WHERE user_id=public.get_my_user_id()));
CREATE POLICY products_shop_update ON public.products FOR UPDATE TO authenticated
USING (shop_id IN (SELECT id FROM public.shop_profiles WHERE user_id=public.get_my_user_id()))
WITH CHECK (shop_id IN (SELECT id FROM public.shop_profiles WHERE user_id=public.get_my_user_id()));
CREATE POLICY products_admin_insert ON public.products FOR INSERT TO authenticated
WITH CHECK (public.get_my_role()='admin');
CREATE POLICY products_admin_update ON public.products FOR UPDATE TO authenticated
USING (public.get_my_role()='admin') WITH CHECK (public.get_my_role()='admin');
GRANT INSERT, UPDATE ON TABLE public.products TO authenticated;
