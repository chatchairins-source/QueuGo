-- Complete the existing Testing product workflow permissions and delivery opt-in RPC.
-- Scope profile edits to address and opening hours for approved owners under existing RLS.
DO $check$ BEGIN
 IF to_regprocedure('public.pos_enable_delivery()') IS NOT NULL THEN
   RAISE EXCEPTION 'Delivery opt-in already exists; reconcile first';
 END IF;
END $check$;

CREATE OR REPLACE FUNCTION public.pos_enable_delivery()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_shop public.shop_profiles%rowtype;v_hours boolean;v_menu boolean;
begin
 if not public.pos_is_owner() then raise exception 'shop owner required'; end if;
 select * into v_shop from public.shop_profiles where id=public.pos_my_shop() for update;
 if not found or v_shop.status<>'active' or length(trim(coalesce(v_shop.shop_name,'')))=0 then raise exception 'shop profile not approved'; end if;
 if length(trim(coalesce(v_shop.address,'')))=0 or v_shop.latitude is null or v_shop.longitude is null then raise exception 'shop address and coordinates required'; end if;
 select exists(select 1 from public.products p where p.shop_id=v_shop.id and p.available and p.delivery_available
  and coalesce(p.delivery_price,p.price)>0) into v_menu;
 if not v_menu then raise exception 'available Delivery product and price required'; end if;
 select exists(select 1 from public.shop_business_hours h where h.shop_id=v_shop.id and not h.is_closed and h.opens_at is not null and h.closes_at is not null)
  or (v_shop.public_open_time is not null and v_shop.public_close_time is not null) into v_hours;
 if not v_hours then raise exception 'opening hours required'; end if;
 perform set_config('queuego.delivery_optin_rpc','on',true);
 update public.shop_profiles set delivery_enabled=true where id=v_shop.id;
 insert into public.shop_open_states(shop_id,is_open,resume_at,updated_at) values(v_shop.id,true,null,now())
 on conflict(shop_id) do update set is_open=true,resume_at=null,updated_at=now();
 return jsonb_build_object('shop_id',v_shop.id,'delivery_enabled',true,'is_open',true);
end $function$;

REVOKE ALL ON FUNCTION public.pos_enable_delivery() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_enable_delivery() TO authenticated;
GRANT EXECUTE ON FUNCTION public.queuego_detect_delivery_restriction(text,text,text,jsonb,text) TO authenticated;
GRANT UPDATE (address, public_open_time, public_close_time) ON public.shop_profiles TO authenticated;
