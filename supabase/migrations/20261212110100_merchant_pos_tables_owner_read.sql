-- Restore the POS table read path with the source policy: owners can only see their own shop tables.
begin;
create policy pos_tables_read on public.pos_tables
  for select to authenticated
  using (shop_id = public.pos_my_shop());
grant select on table public.pos_tables to authenticated;
commit;
