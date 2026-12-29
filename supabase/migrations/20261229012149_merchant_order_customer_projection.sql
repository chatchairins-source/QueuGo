begin;
do $patch$
declare v_source text; v_new text; v_anchor text := '''customer_id'', o.customer_id,';
begin
 v_source:=pg_get_functiondef('public.get_my_shop_orders()'::regprocedure);
 if (length(v_source)-length(replace(v_source,v_anchor,'')))/length(v_anchor)<>1
 or position('where o.shop_id = v_shop_id' in v_source)=0
 or position('and sp.archived_at is null' in v_source)=0 then
 raise exception 'merchant order projection source drift'; end if;
 insert into qg_private.shop_managed_rollout_backup(signature,definition)
 values('get_my_shop_orders()',v_source) on conflict(signature) do nothing;
 v_new:=replace(v_source,v_anchor,v_anchor||E'\n ''customer_name'',(select cu.name from public.users cu where cu.id=o.customer_id),\n ''preparing_at'',o.preparing_at,\n ''ready_at'',o.ready_at,\n ''gp_rate'',o.gp_rate,\n ''gp_amount'',o.gp_amount,\n ''discount_amount'',o.discount_amount,\n ''sales_channel'',o.sales_channel,');
 v_new:=replace(v_new,'and u.role = ''shop'' and sp.archived_at is null',
 'and u.role = ''shop'' and u.status = ''active'' and sp.status = ''active'' and sp.archived_at is null');
 execute v_new;
end $patch$;
notify pgrst,'reload schema';
commit;
