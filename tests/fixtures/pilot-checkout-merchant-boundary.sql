-- Synthetic routing and kitchen reader for the isolated food flow only.
-- Run after installing the tracked checkout SQL and private Pilot enrollment.
CREATE TABLE qg_private.fixture_pilot_checkout_shops(shop_id uuid PRIMARY KEY);

CREATE FUNCTION qg_private.fixture_place_food_order(
 p_order_id uuid, p_shop_id uuid, p_items jsonb, p_lat float8, p_lng float8,
 p_address text, p_subtotal numeric, p_fee numeric, p_note text
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $fixture$
DECLARE
 result jsonb;
BEGIN
 result := public.queuego_place_cash_order(
   p_order_id,p_shop_id,p_items,p_lat,p_lng,p_address,p_subtotal,p_fee,p_note
 );
 IF (result->>'replayed')::boolean IS FALSE
 AND EXISTS(SELECT 1 FROM qg_private.fixture_pilot_checkout_shops WHERE shop_id=p_shop_id) THEN
   PERFORM qg_private.enroll_pilot_rider_search(p_order_id,'queuego_before_merchant');
 END IF;
 RETURN result;
END
$fixture$;
REVOKE ALL ON FUNCTION qg_private.fixture_place_food_order(uuid,uuid,jsonb,float8,float8,text,numeric,numeric,text)
 FROM PUBLIC, anon, authenticated;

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
