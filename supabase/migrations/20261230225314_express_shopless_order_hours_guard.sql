-- Only shopless Express service jobs bypass merchant opening hours.
-- Existing Ride and all shop-order checks remain exactly as before.
do $patch$
declare def text; old_guard text := $old$if new.fulfillment_vertical='ride' then return new; end if;$old$;
begin
 def:=pg_get_functiondef('public.queuego_reject_closed_shop_order()'::regprocedure);
 if md5(def)<>'c31d77a36da889b7c600d18f5854fb34' or strpos(def,old_guard)=0 then
  raise exception 'shop order guard source changed';
 end if;
 execute replace(def,old_guard,$new$if new.fulfillment_vertical='ride' or (new.order_type='service' and new.fulfillment_vertical='express' and new.shop_id is null) then return new; end if;$new$);
end $patch$;
