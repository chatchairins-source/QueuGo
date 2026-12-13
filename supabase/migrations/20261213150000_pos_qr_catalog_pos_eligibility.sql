-- Keep the public table QR catalog aligned with POS checkout eligibility.
-- Table dine-in checkout accepts POS-only products, so the catalog must do the same.
-- Fail closed if the reviewed production definition has drifted from the audited baseline.
begin;

do $guard$
declare
  v_proc pg_catalog.pg_proc;
begin
  select p.* into v_proc
  from pg_catalog.pg_proc p
  where p.oid=to_regprocedure('public.qg_table_catalog(uuid,uuid)');

  if not found then
    raise exception 'qg_table_catalog baseline missing; review before applying';
  end if;
  if v_proc.prosecdef is distinct from true
     or v_proc.prorettype is distinct from 'jsonb'::regtype
     or v_proc.proconfig is distinct from array['search_path=public, pg_temp']::text[]
     or pg_get_userbyid(v_proc.proowner) is distinct from 'postgres'
     or position('delivery_available' in v_proc.prosrc)=0
     or position('pos_available' in v_proc.prosrc)>0
     or position('device_hash' in v_proc.prosrc)=0
     or position('expires_at' in v_proc.prosrc)=0
     or position('pos_tables' in v_proc.prosrc)=0 then
    raise exception 'qg_table_catalog baseline changed; review exact function before applying';
  end if;
end
$guard$;

create or replace function public.qg_table_catalog(p_session uuid,p_device_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.qg_table_sessions%rowtype;
begin
 select * into v from public.qg_table_sessions where id=p_session and device_hash=encode(extensions.digest(p_device_key::text,'sha256'),'hex') and revoked_at is null and expires_at>now();
 if not found or not exists(select 1 from public.pos_tables where id=v.table_id and active) then raise exception 'สิทธิ์การสั่งอาหารจากโต๊ะนี้หมดอายุแล้ว กรุณาสแกน QR Code ที่โต๊ะอีกครั้ง'; end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'description',p.description,'image',p.image,'category',p.category,'price',coalesce(p.pos_price,p.price)) order by p.name),'[]'::jsonb)
 from public.products p where p.shop_id=v.shop_id and p.available and p.pos_available);
end $$;

commit;
