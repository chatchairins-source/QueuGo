begin;
set local lock_timeout='5s';
do $preflight$ begin if md5(pg_get_functiondef('qg_private.rider_work_allows(uuid,uuid)'::regprocedure))<>'7d59af358d4daf1de9f72f5beee40b10' then raise exception 'work preference source drift'; end if; end $preflight$;
CREATE OR REPLACE FUNCTION qg_private.rider_work_allows(p_rider uuid, p_order uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from public.orders o left join qg_private.rider_dispatch_preferences p on p.rider_id=p_rider
 where o.id=p_order and coalesce(nullif(o.fulfillment_vertical,''),'food')=any(coalesce(p.services,array['food','grocery','market','ride','express']))
 and (o.fulfillment_vertical is distinct from 'ride' or (public.queuego_feature_enabled('ride',now()) and qg_private.ride_owner_authorized(p_rider)))
 and (o.fulfillment_vertical is distinct from 'express' or public.queuego_feature_enabled('express',now())));
$function$
;
commit;
