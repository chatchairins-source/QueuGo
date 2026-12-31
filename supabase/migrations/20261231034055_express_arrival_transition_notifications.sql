do $migration$
declare d text; old_anchor text := E' if v_action=''arrive_pickup'' and o.status=''rider_assigned'' then';
new_anchor text := E' perform set_config(''queuego.v22_transition'',''rpc'',true);\n if v_action=''arrive_pickup'' and o.status=''rider_assigned'' then';
old_pick text := E'  update public.deliveries set status=''at_shop'',updated_at=now() where order_id=o.id;';
new_pick text := E'  update public.deliveries set status=''at_shop'',updated_at=now() where order_id=o.id;\n  if o.rider_arrived_shop_at is null and o.customer_id is not null then\n   insert into public.notifications(user_id,title,message,type,reference_id) values(o.customer_id,''ไรเดอร์ถึงจุดรับแล้ว'',''ไรเดอร์ถึงจุดรับพัสดุ ''||coalesce(o.order_number,o.id::text),''order'',o.id);\n  end if;';
old_drop text := E'  update public.deliveries set status=''arrived'',updated_at=now() where order_id=o.id;';
new_drop text := E'  update public.deliveries set status=''arrived'',updated_at=now() where order_id=o.id;\n  if o.rider_arrived_customer_at is null and o.customer_id is not null then\n   insert into public.notifications(user_id,title,message,type,reference_id) values(o.customer_id,''Rider ถึงจุดส่งแล้ว'',''Rider มาถึงจุดส่งพัสดุ ''||coalesce(o.order_number,o.id::text),''order'',o.id);\n  end if;';
begin
select pg_get_functiondef('qg_private.express_order_action(uuid,text)'::regprocedure) into d;
if length(d)-length(replace(d,old_anchor,''))<>length(old_anchor) or length(d)-length(replace(d,old_pick,''))<>length(old_pick) or length(d)-length(replace(d,old_drop,''))<>length(old_drop) then raise exception 'Express action differs; migration aborted'; end if;
execute replace(replace(replace(d,old_anchor,new_anchor),old_pick,new_pick),old_drop,new_drop);
end $migration$;
