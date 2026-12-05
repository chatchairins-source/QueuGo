CREATE ROLE anon;
CREATE ROLE authenticated;

CREATE TABLE public.orders (
  id integer, shop_id uuid, order_type text, status text, rider_assigned_at timestamptz
);
INSERT INTO public.orders VALUES
  (1,'00000000-0000-4000-8000-000000000001','shopping','searching_rider',null),
  (2,'00000000-0000-4000-8000-000000000001','shopping','cancelled',now()),
  (3,'00000000-0000-4000-8000-000000000001','DELIVERY','searching_rider',null),
  (4,'00000000-0000-4000-8000-000000000002','shopping','searching_rider',null),
  (5,'00000000-0000-4000-8000-000000000001','POS','completed',null),
  (6,'00000000-0000-4000-8000-000000000001','shopping','cancelled',null);

CREATE FUNCTION public.get_my_shop_orders() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fixture$
DECLARE
  v_shop_id uuid := nullif(pg_catalog.current_setting('test.shop_id',true),'')::uuid;
  result jsonb;
BEGIN
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id',o.id,'status',o.status) order by o.id),'[]'::jsonb) into result
  from public.orders o
  where o.shop_id = v_shop_id and o.order_type in ('shopping','DELIVERY');
  return result;
END;
$fixture$;

REVOKE ALL ON FUNCTION public.get_my_shop_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_shop_orders() TO authenticated;
