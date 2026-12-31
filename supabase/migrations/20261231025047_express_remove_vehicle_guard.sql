do $migration$
declare d text; old_gate text := E'if not exists(select 1 from public.rider_profiles r where r.id=new.rider_id and r.status=''active''\n    and r.vehicle_type=new.express_vehicle_type and r.vehicle_status=''active''\n    and r.vehicle_verified_at is not null and r.vehicle_capacity_kg>=new.express_weight_kg)\n   then raise exception ''verified Express vehicle capacity required''; end if;';
new_gate text := 'if not exists(select 1 from public.rider_profiles r where r.id=new.rider_id and r.status=''active'') then raise exception ''active Express rider required''; end if;';
begin
select pg_get_functiondef('qg_private.guard_express_order_write()'::regprocedure) into d;
if length(d)-length(replace(d,old_gate,''))<>length(old_gate) then raise exception 'Express guard differs; migration aborted'; end if;
execute replace(d,old_gate,new_gate);
end $migration$;
