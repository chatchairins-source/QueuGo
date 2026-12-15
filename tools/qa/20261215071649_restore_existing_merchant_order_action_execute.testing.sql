-- Testing only. Restore the existing Production permission for the authenticated Merchant RPC.
-- The RPC itself verifies the active shop and order ownership.
REVOKE EXECUTE ON FUNCTION public.merchant_order_action(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merchant_order_action(uuid,text,text) TO authenticated;