do $migration$
declare d text; c text; old_d text := 'r.vehicle_type=j.express_vehicle_type and r.vehicle_status=''active'' and r.vehicle_verified_at is not null and r.vehicle_capacity_kg>=j.express_weight_kg and '; old_c text := E'      or not exists(select 1 from public.rider_profiles r where r.id=v_rider\n        and r.vehicle_type=v_order.express_vehicle_type and r.vehicle_status=''active''\n        and r.vehicle_verified_at is not null and r.vehicle_capacity_kg>=v_order.express_weight_kg)\n';
begin
select pg_get_functiondef('public.qg_dispatch_rider_offers()'::regprocedure) into d;
select pg_get_functiondef('public.rider_claim_order(uuid)'::regprocedure) into c;
if length(d)-length(replace(d,old_d,''))<>length(old_d) or length(c)-length(replace(c,old_c,''))<>length(old_c) then raise exception 'Express function definitions changed; no migration applied'; end if;
execute replace(d,old_d,'');
execute replace(c,old_c,'');
end $migration$;
