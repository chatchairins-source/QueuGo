-- Synthetic schema only. Never execute on hosted databases.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('qg_test.actor',true),'')::uuid $$;
CREATE TABLE public.shop_profiles(id uuid PRIMARY KEY,public_category text,metadata jsonb);
CREATE TABLE public.pos_staff(user_id uuid,shop_id uuid,active boolean,permissions jsonb,staff_role text);
CREATE FUNCTION public.pos_my_shop() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('qg_test.shop',true),'')::uuid $$;
CREATE FUNCTION public.pos_is_owner() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('qg_test.owner',true),'false')='true' $$;
CREATE FUNCTION public.is_active_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE TABLE public.products(id uuid PRIMARY KEY,shop_id uuid NOT NULL,stock integer NOT NULL DEFAULT 0,available boolean NOT NULL DEFAULT true,grocery_master_id uuid,grocery_stock_tracking boolean NOT NULL DEFAULT false,inventory_stock_tracking boolean NOT NULL DEFAULT false);
CREATE TABLE public.orders(id uuid PRIMARY KEY,shop_id uuid NOT NULL,status text NOT NULL DEFAULT 'pending',order_type text NOT NULL DEFAULT 'DELIVERY',fulfillment_vertical text NOT NULL DEFAULT 'food');
CREATE TABLE public.order_items(id uuid PRIMARY KEY,order_id uuid NOT NULL REFERENCES public.orders(id),product_id uuid NOT NULL REFERENCES public.products(id),quantity numeric NOT NULL);
CREATE TABLE public.grocery_stock_reservations(item_id uuid PRIMARY KEY,order_id uuid NOT NULL,product_id uuid NOT NULL,quantity integer NOT NULL,released boolean NOT NULL DEFAULT false,updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.pos_inventory_reservations(LIKE public.grocery_stock_reservations INCLUDING ALL);
CREATE TABLE public.pos_inventory_adjustments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),shop_id uuid,product_id uuid,order_id uuid,actor_user_id uuid,event_type text,delta integer,stock_before integer,stock_after integer,reason text,note text,request_key uuid);
CREATE TABLE public.market_products(product_id uuid PRIMARY KEY,shop_id uuid,stock_quantity numeric NOT NULL,pack_size numeric NOT NULL DEFAULT 1,cost_price numeric,updated_at timestamptz DEFAULT now());
CREATE TABLE public.market_stock_movements(product_id uuid,shop_id uuid,type text,quantity numeric,before_quantity numeric,after_quantity numeric,cost_price numeric,reference_type text,reference_id uuid,actor_id uuid);
