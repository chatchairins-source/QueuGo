-- Customer Web and Android explicitly select these storefront fields.
grant select (
  id, shop_name, status, public_category, public_subcategories, public_logo,
  public_cover, public_open_time, public_close_time, public_description,
  address, latitude, longitude, delivery_enabled, market_id, market_membership_status
) on public.shop_profiles to anon;
grant select (
  id, shop_id, name, description, price, delivery_price, image, available,
  delivery_available
) on public.products to anon;
grant select (shop_id, is_open, resume_at) on public.shop_open_states to anon;

create policy qg_guest_storefront_shop_read
  on public.shop_profiles for select to anon
  using (status = 'active' and onboarding_status = 'approved' and archived_at is null);

create policy qg_guest_storefront_menu_read
  on public.products for select to anon
  using (
    delivery_available and exists (
      select 1 from public.shop_profiles as shop where shop.id = products.shop_id
    )
  );

create policy qg_guest_storefront_hours_read
  on public.shop_open_states for select to anon
  using (
    exists (
      select 1 from public.shop_profiles as shop where shop.id = shop_open_states.shop_id
    )
  );
