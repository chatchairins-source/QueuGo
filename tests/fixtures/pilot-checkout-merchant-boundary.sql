-- Synthetic kitchen reader for the isolated food flow only.
-- Model only the Merchant visibility contract. This is not a recovered
-- get_my_shop_orders() body and is not installed in QueueGo-Testing.
CREATE FUNCTION public.fixture_merchant_order_ids(p_shop_id uuid)
RETURNS TABLE(order_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fixture$
 SELECT o.id
 FROM public.orders o
 JOIN public.shop_profiles s ON s.id=o.shop_id
 JOIN public.users u ON u.id=s.user_id
 WHERE o.shop_id=p_shop_id AND u.auth_user_id=auth.uid()
   AND u.role='shop' AND u.status='active'
   AND (o.pilot_rider_search_deadline_at IS NULL OR o.rider_assigned_at IS NOT NULL)
 ORDER BY o.id
$fixture$;
REVOKE ALL ON FUNCTION public.fixture_merchant_order_ids(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fixture_merchant_order_ids(uuid) TO authenticated;
