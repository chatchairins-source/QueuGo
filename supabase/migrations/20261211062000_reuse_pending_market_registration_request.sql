-- Reuse identical pending requests after an interrupted Merchant signup.
create or replace function public.queuego_request_market(
  p_name text,
  p_province text,
  p_district text default null,
  p_subdistrict text default null,
  p_address text default null,
  p_lat double precision default null,
  p_lng double precision default null,
  p_note text default null
) returns uuid
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $$
declare v_user uuid;v_id uuid;
begin
 if auth.uid() is null then raise exception 'login required'; end if;
 select id into v_user from public.users
 where auth_user_id=auth.uid() and role='shop' and status in ('pending','active')
 for no key update;
 if v_user is null then raise exception 'shop account required'; end if;
 if length(trim(coalesce(p_name,'')))<2 then raise exception 'market name required'; end if;
 if length(trim(coalesce(p_province,'')))<2 then raise exception 'province required'; end if;
 if p_lat is not null and abs(p_lat)>90 then raise exception 'invalid latitude'; end if;
 if p_lng is not null and abs(p_lng)>180 then raise exception 'invalid longitude'; end if;

 p_name := left(trim(p_name),160);
 p_province := left(trim(p_province),100);
 p_district := nullif(left(trim(coalesce(p_district,'')),100),'');
 p_subdistrict := nullif(left(trim(coalesce(p_subdistrict,'')),100),'');
 p_address := nullif(left(trim(coalesce(p_address,'')),500),'');
 p_note := nullif(left(trim(coalesce(p_note,'')),1000),'');

 select id into v_id
 from public.market_requests
 where requester_shop_user_id=v_user and status='pending'
   and requested_name=p_name and province=p_province
   and district is not distinct from p_district
   and subdistrict is not distinct from p_subdistrict
   and address is not distinct from p_address
   and latitude is not distinct from p_lat
   and longitude is not distinct from p_lng
   and note is not distinct from p_note
 order by created_at,id
 limit 1;
 if found then return v_id; end if;

 insert into public.market_requests(
   requester_shop_user_id,requested_name,province,district,subdistrict,address,latitude,longitude,note
 ) values(
   v_user,p_name,p_province,p_district,p_subdistrict,p_address,p_lat,p_lng,p_note
 ) returning id into v_id;
 return v_id;
end $$;

-- Preserve the original API grants when the function is absent before migration.
revoke all on function public.queuego_request_market(text,text,text,text,text,double precision,double precision,text) from public,anon;
grant execute on function public.queuego_request_market(text,text,text,text,text,double precision,double precision,text) to authenticated,service_role;
