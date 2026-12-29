begin;
create or replace function public.qg_merchant_daily_summary(p_day date default (now() at time zone 'Asia/Bangkok')::date)
returns jsonb language plpgsql stable security definer set search_path='public','pg_temp' as $fn$
declare v_shop uuid; v_result jsonb;
begin
 select sp.id into v_shop from public.shop_profiles sp join public.users u on u.id=sp.user_id
 where u.auth_user_id=auth.uid() and u.role='shop' and u.status='active'
 and sp.status='active' and sp.archived_at is null order by sp.created_at desc,sp.id desc limit 1;
 if v_shop is null then raise exception 'active shop required' using errcode='42501'; end if;
 if p_day is null or not isfinite(p_day) or p_day>(now() at time zone 'Asia/Bangkok')::date then raise exception 'invalid report date' using errcode='22023'; end if;
 with channels(channel) as (values('delivery'::text),('pos'::text)),
 scoped as (
 select o.*,case when upper(coalesce(o.sales_channel,'')) in ('DINE_IN','TAKEAWAY') then 'pos' else 'delivery' end channel
 from public.orders o where o.shop_id=v_shop
 and o.created_at >= (p_day::timestamp at time zone 'Asia/Bangkok')
 and o.created_at < ((p_day+1)::timestamp at time zone 'Asia/Bangkok')
 and (upper(coalesce(o.sales_channel,'')) in ('DINE_IN','TAKEAWAY','QUEUEGO_DELIVERY')
 or (o.sales_channel is null and lower(o.order_type) in ('shopping','delivery') and coalesce(o.fulfillment_vertical,'food') in ('food','grocery')))
 ), earned as (
 select * from scoped where lower(status) in ('completed','delivered')
 and (channel='delivery' or (upper(coalesce(payment_status,''))='PAID' and upper(coalesce(bill_status,''))='CLOSED'))
 ), totals as (
 select c.channel,(select count(*) from scoped s where s.channel=c.channel) order_count,
 count(e.id) completed_count,coalesce(sum(e.subtotal),0) gross_sales,
 coalesce(sum(e.discount_amount),0) discounts,coalesce(sum(e.delivery_fee),0) delivery_fees,
 case when c.channel='delivery' and count(*) filter(where e.id is not null and e.gp_amount is null)>0 then null
 else coalesce(sum(case when c.channel='delivery' then e.gp_amount else 0 end),0) end gp_amount,
 case when c.channel='delivery' and count(*) filter(where e.id is not null and e.gp_amount is null)>0 then null
 else coalesce(sum(e.total_amount-e.delivery_fee-case when c.channel='delivery' then e.gp_amount else 0 end),0) end net_receivable
 from channels c left join earned e on e.channel=c.channel group by c.channel
 )
 select jsonb_build_object('day',p_day,'timezone','Asia/Bangkok','channels',jsonb_object_agg(channel,to_jsonb(totals)-'channel')) into v_result from totals;
 return v_result;
end $fn$;
revoke all on function public.qg_merchant_daily_summary(date) from public,anon;
grant execute on function public.qg_merchant_daily_summary(date) to authenticated;
notify pgrst,'reload schema';
commit;
