-- Treat incomplete coordinates as a failed readiness check.
create or replace function public.queuego_shop_readiness(p_shop_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public','pg_temp'
as $$
declare
  v_shop public.shop_profiles%rowtype;
  v_user public.users%rowtype;
  v_category text;
  v_front text;
  v_cover text;
  v_info boolean:=false;
  v_hours boolean:=false;
  v_front_ok boolean:=false;
  v_cover_ok boolean:=false;
  v_location boolean:=false;
  v_catalog boolean:=false;
  v_catalog_count integer:=0;
  v_sample jsonb:=null;
  v_missing text[]:='{}'::text[];
begin
  if p_shop_id is null then
    select sp.* into v_shop
    from public.shop_profiles sp
    where sp.user_id=public.get_my_user_id() and sp.archived_at is null
    order by sp.created_at desc limit 1;
  else
    select sp.* into v_shop
    from public.shop_profiles sp
    where sp.id=p_shop_id
      and (sp.user_id=public.get_my_user_id() or public.is_active_admin())
    limit 1;
  end if;
  if not found then raise exception 'SHOP_NOT_FOUND' using errcode='P0002'; end if;

  select * into v_user from public.users where id=v_shop.user_id;
  v_category:=lower(trim(coalesce(v_shop.public_category,v_shop.metadata->>'category','')));
  v_front:=coalesce(
    nullif(trim(v_shop.public_logo),''),
    nullif(trim(v_shop.metadata->>'logo'),''),
    nullif(trim(v_shop.metadata->>'profileImage'),''),
    nullif(trim(v_shop.metadata->>'profile_image'),''),
    nullif(trim(v_shop.metadata->>'avatar'),'')
  );
  v_cover:=coalesce(
    nullif(trim(v_shop.public_cover),''),
    nullif(trim(v_shop.metadata->>'cover'),''),
    nullif(trim(v_shop.metadata->>'coverImage'),'')
  );

  v_hours:=(
    nullif(trim(coalesce(v_shop.public_open_time,v_shop.metadata->>'openTime','')),'') is not null
    and nullif(trim(coalesce(v_shop.public_close_time,v_shop.metadata->>'closeTime','')),'') is not null
  ) or exists(
    select 1 from public.shop_business_hours h
    where h.shop_id=v_shop.id and h.is_closed=false
      and h.opens_at is not null and h.closes_at is not null
  );

  v_info:=
    nullif(trim(coalesce(v_shop.shop_name,'')),'') is not null
    and nullif(trim(coalesce(v_user.name,'')),'') is not null
    and nullif(trim(coalesce(v_shop.phone,v_user.phone,'')),'') is not null
    and nullif(v_category,'') is not null
    and nullif(trim(coalesce(v_shop.address,'')),'') is not null
    and v_hours;

  v_front_ok:=coalesce(v_front,'') ~ '^https://.+/storage/v1/object/'
    and lower(v_front) not like '%placeholder%'
    and lower(v_front) not like '%default-shop%';
  v_cover_ok:=coalesce(v_cover,'') ~ '^https://.+/storage/v1/object/'
    and lower(v_cover) not like '%placeholder%'
    and lower(v_cover) not like '%default-shop%';

  v_location:=coalesce(v_shop.latitude between 5 and 21 and v_shop.longitude between 97 and 106,false);

  if v_category='laundry' then
    select count(*)::int into v_catalog_count
    from public.laundry_services ls
    join public.laundry_hubs lh on lh.id=ls.hub_id
    where lh.shop_id=v_shop.id and lh.active=true
      and ls.active=true
      and nullif(trim(coalesce(ls.name,'')),'') is not null
      and coalesce(ls.price,0)>0;
    select jsonb_build_object('id',ls.id,'name',ls.name,'price',ls.price,'kind','service')
      into v_sample
    from public.laundry_services ls
    join public.laundry_hubs lh on lh.id=ls.hub_id
    where lh.shop_id=v_shop.id and lh.active=true
      and ls.active=true
      and nullif(trim(coalesce(ls.name,'')),'') is not null
      and coalesce(ls.price,0)>0
    order by ls.sort_order,ls.created_at
    limit 1;
  else
    select count(*)::int into v_catalog_count
    from public.products p
    where p.shop_id=v_shop.id and p.available is true
      and nullif(trim(coalesce(p.name,'')),'') is not null
      and coalesce(p.price,0)>0;
    select jsonb_build_object('id',p.id,'name',p.name,'price',p.price,'image',p.image,'kind','product')
      into v_sample
    from public.products p
    where p.shop_id=v_shop.id and p.available is true
      and nullif(trim(coalesce(p.name,'')),'') is not null
      and coalesce(p.price,0)>0
    order by p.created_at,p.id
    limit 1;
  end if;
  v_catalog:=v_catalog_count>0;

  if not v_info then v_missing:=array_append(v_missing,'shop_info'); end if;
  if not v_front_ok then v_missing:=array_append(v_missing,'storefront_image'); end if;
  if not v_cover_ok then v_missing:=array_append(v_missing,'cover_image'); end if;
  if not v_location then v_missing:=array_append(v_missing,'location'); end if;
  if not v_catalog then v_missing:=array_append(v_missing,'catalog'); end if;

  return jsonb_build_object(
    'shop_id',v_shop.id,
    'category',v_category,
    'catalog_kind',case when v_category='laundry' then 'service' else 'product' end,
    'onboarding_status',v_shop.onboarding_status,
    'submitted_for_review_at',v_shop.submitted_for_review_at,
    'approved_at',v_shop.approved_at,
    'complete',cardinality(v_missing)=0,
    'completed_count',
      v_info::int+v_front_ok::int+v_cover_ok::int+v_location::int+v_catalog::int,
    'total_count',5,
    'catalog_count',v_catalog_count,
    'product_count',case when v_category='laundry' then 0 else v_catalog_count end,
    'sample_item',v_sample,
    'missing_codes',to_jsonb(v_missing),
    'checks',jsonb_build_object(
      'shop_info',v_info,
      'hours',v_hours,
      'storefront_image',v_front_ok,
      'cover_image',v_cover_ok,
      'location',v_location,
      'product',v_catalog,
      'catalog',v_catalog
    )
  );
end
$$;
