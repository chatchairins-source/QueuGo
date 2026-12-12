-- QueueGo-Testing restore for the existing POS cash shift reader.
-- The table and helper routines are already present in Testing; this installs
-- the tracked function body from 20261021125213_pos_cash_register_shifts.sql.
-- Apply only to the isolated QueueGo-Testing project; never Production.
begin;

create or replace function public.pos_current_shift()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_shift public.pos_register_shifts%rowtype; v_name text;
begin
  if not public.pos_allowed('close_bill') then raise exception 'cash register permission denied'; end if;
  select coalesce(s.display_name,'เจ้าของร้าน') into v_name from (select auth.uid() as id) a
    left join public.pos_staff s on s.user_id=a.id and s.shop_id=public.pos_my_shop() and s.active;
  select * into v_shift from public.pos_register_shifts
    where shop_id=public.pos_my_shop() and cashier_user_id=(select auth.uid()) and closed_at is null;
  if not found then return jsonb_build_object('open',false,'cashier_name',coalesce(v_name,'เจ้าของร้าน')); end if;
  return to_jsonb(v_shift)||jsonb_build_object('open',true);
end $$;

revoke all on function public.pos_current_shift() from public,anon;
grant execute on function public.pos_current_shift() to authenticated;

commit;