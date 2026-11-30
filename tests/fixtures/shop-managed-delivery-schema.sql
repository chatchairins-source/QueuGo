do $$ begin
  create role anon nologin;
exception when duplicate_object then null;
end $$;
do $$ begin
  create role authenticated nologin;
exception when duplicate_object then null;
end $$;

create schema if not exists auth;
create or replace function auth.uid()
returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;

create table public.users (
  id uuid primary key,
  auth_user_id uuid not null unique,
  role text not null,
  status text not null,
  name text,
  phone text
);

create table public.shop_profiles (
  id uuid primary key,
  user_id uuid not null references public.users(id),
  shop_name text not null,
  status text not null,
  onboarding_status text not null,
  delivery_enabled boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.rider_profiles (
  id uuid primary key,
  user_id uuid not null references public.users(id),
  rider_name text,
  phone text,
  status text not null,
  updated_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb,
  vehicle_type text,
  vehicle_status text,
  vehicle_verified_at timestamptz,
  vehicle_capacity_kg numeric
);

create table public.orders (
  id uuid primary key,
  order_number text not null,
  order_type text not null,
  fulfillment_vertical text,
  market_order_id uuid,
  shop_id uuid not null references public.shop_profiles(id),
  status text not null,
  rider_id uuid references public.rider_profiles(id),
  rider_assigned_at timestamptz,
  subtotal numeric not null default 0,
  delivery_fee numeric not null default 0,
  rider_delivery_payout numeric not null default 0,
  created_at timestamptz not null default now(),
  delivery_address text,
  customer_id uuid,
  updated_at timestamptz not null default now()
);

create table public.deliveries (
  order_id uuid primary key references public.orders(id),
  rider_id uuid references public.rider_profiles(id),
  status text not null,
  updated_at timestamptz not null default now()
);

create or replace function public.get_my_user_id()
returns uuid language sql stable security definer
set search_path=public,pg_temp
as $$ select u.id from public.users u where u.auth_user_id=auth.uid() and u.status='active' limit 1 $$;

create or replace function public.get_my_role()
returns text language sql stable security definer
set search_path=public,pg_temp
as $$ select u.role from public.users u where u.auth_user_id=auth.uid() and u.status='active' limit 1 $$;

create or replace function public.market_order_weight(p_order_id uuid)
returns numeric language sql stable
as $$ select 0::numeric $$;
