-- Bounded order directory: orders.view never grants raw account/profile reads.
create function public.qg_admin_orders_page(p_service text default 'all',p_status text default 'all',p_before_at timestamptz default null,p_before_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 perform qg_private.admin_require_permission('orders.view');
 if p_service is null or p_service not in ('all','delivery','pos','express','ride') then raise exception 'invalid order service';end if;
 if p_status is null or p_status not in ('all','_active','pending','searching_rider','rider_assigned','accepted','preparing','ready','assigned','picked_up','in_progress','completed','no_rider_available','cancelled') then raise exception 'invalid order status';end if;
 if (p_before_at is null)<>(p_before_id is null) then raise exception 'complete order cursor required';end if;
 with page as (
  select o.id,o.order_number,o.status,o.subtotal,o.delivery_fee,o.gp_amount,o.total_amount,o.customer_id,o.shop_id,o.rider_id,o.created_at,o.order_type,o.fulfillment_vertical,o.sales_channel,o.ride_platform_fee,o.express_platform_fee,s.shop_name,c.name customer_name
  from public.orders o left join public.shop_profiles s on s.id=o.shop_id left join public.users c on c.id=o.customer_id
  where (p_before_at is null or (o.created_at,o.id)<(p_before_at,p_before_id))
   and (p_status='all' or (p_status='_active' and o.status not in ('completed','cancelled','no_rider_available')) or o.status=p_status)
   and (p_service='all' or
    (p_service='pos' and (o.sales_channel='POS' or o.order_type in ('DINE_IN','TAKEAWAY'))) or
    (p_service='delivery' and o.fulfillment_vertical in ('food','market','grocery') and o.order_type not in ('DINE_IN','TAKEAWAY') and coalesce(o.sales_channel,'')<>'POS') or
    (p_service in ('ride','express') and o.fulfillment_vertical=p_service and coalesce(o.sales_channel,'')<>'POS' and o.order_type not in ('DINE_IN','TAKEAWAY')))
  order by o.created_at desc,o.id desc limit 101
 ), shown as (select * from page order by created_at desc,id desc limit 100)
 select jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(x) order by created_at desc,id desc) from shown x),'[]'::jsonb),'more',(select count(*)>100 from page),'can_delete',qg_private.admin_has_permission('orders.delete')) into result;
 return result;
end$$;
revoke all on function public.qg_admin_orders_page(text,text,timestamptz,uuid) from public,anon;
grant execute on function public.qg_admin_orders_page(text,text,timestamptz,uuid) to authenticated;
insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256)
select p.oid,p.proname,p.oid::regprocedure::text,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') from pg_proc p where p.oid='public.qg_admin_orders_page(text,text,timestamptz,uuid)'::regprocedure;
