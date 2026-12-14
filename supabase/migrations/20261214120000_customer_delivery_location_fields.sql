-- Customer-owned delivery coordinates use dedicated fields so profile metadata stays protected.
alter table public.users
  add column if not exists delivery_latitude double precision,
  add column if not exists delivery_longitude double precision,
  add column if not exists delivery_address text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.users'::regclass
      and conname = 'users_delivery_latitude_range_check'
  ) then
    alter table public.users
      add constraint users_delivery_latitude_range_check
      check (delivery_latitude is null or delivery_latitude between -90 and 90);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.users'::regclass
      and conname = 'users_delivery_longitude_range_check'
  ) then
    alter table public.users
      add constraint users_delivery_longitude_range_check
      check (delivery_longitude is null or delivery_longitude between -180 and 180);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.users'::regclass
      and conname = 'users_delivery_coordinate_pair_check'
  ) then
    alter table public.users
      add constraint users_delivery_coordinate_pair_check
      check ((delivery_latitude is null) = (delivery_longitude is null));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.users'::regclass
      and conname = 'users_delivery_address_length_check'
  ) then
    alter table public.users
      add constraint users_delivery_address_length_check
      check (delivery_address is null or char_length(delivery_address) <= 500);
  end if;
end
$$;

drop policy if exists users_customer_delivery_location_update on public.users;
create policy users_customer_delivery_location_update
  on public.users
  for update to authenticated
  using (auth_user_id = (select auth.uid()) and role = 'customer')
  with check (auth_user_id = (select auth.uid()) and role = 'customer');

grant update (delivery_latitude, delivery_longitude, delivery_address)
  on public.users to authenticated;
