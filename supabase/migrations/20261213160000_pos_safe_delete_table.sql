-- Safe deletion for POS tables. Preserve tables referenced by historical bills.
create or replace function public.pos_delete_table(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path=public,pg_temp
as $function$
declare
  v_shop uuid;
begin
  if (select auth.uid()) is null or not public.pos_allowed('manage_staff') then
    raise exception 'table management denied';
  end if;
  if p_id is null then raise exception 'table id required'; end if;

  v_shop := public.pos_my_shop();
  if v_shop is null then raise exception 'POS access denied'; end if;

  perform 1
    from public.pos_tables
   where id = p_id and shop_id = v_shop
   for update;
  if not found then raise exception 'table not found'; end if;

  if exists (select 1 from public.orders where table_id = p_id) then
    raise exception 'table has order history; deactivate it instead';
  end if;

  delete from public.pos_tables
   where id = p_id and shop_id = v_shop;
  return true;
end
$function$;

revoke all on function public.pos_delete_table(uuid) from public, anon;
grant execute on function public.pos_delete_table(uuid) to authenticated;
