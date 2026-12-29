-- Initial application images are a separate capability, never generic profile metadata.
create function public.qg_admin_rider_application_documents(p_user_id uuid default null,p_rider_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare rider public.rider_profiles;result jsonb;
begin
 perform qg_private.admin_require_permission('documents.view');
 if (p_user_id is null)=(p_rider_id is null) then raise exception 'exactly one Rider account or profile required';end if;
 select r.* into rider from public.rider_profiles r join public.users u on u.id=r.user_id
 where u.role='rider' and u.status<>'deleted' and ((p_rider_id is not null and r.id=p_rider_id) or (p_user_id is not null and r.user_id=p_user_id))
 order by r.created_at desc,r.id desc limit 1;
 if not found then raise exception 'Rider application unavailable';end if;
 select jsonb_object_agg(key,case when jsonb_typeof(rider.metadata->key)='string' then rider.metadata->key else 'null'::jsonb end) into result
 from unnest(array['profileImage','idCardFrontImage','idCardBackImage','driverLicenseImage','compulsoryInsuranceImage','vehiclePhoto']) key;
 return jsonb_build_object('rider_id',rider.id,'user_id',rider.user_id,'metadata',result);
end$$;
revoke all on function public.qg_admin_rider_application_documents(uuid,uuid) from public,anon;
grant execute on function public.qg_admin_rider_application_documents(uuid,uuid) to authenticated;
insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256)
select p.oid,p.proname,p.oid::regprocedure::text,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') from pg_proc p where p.oid='public.qg_admin_rider_application_documents(uuid,uuid)'::regprocedure;
