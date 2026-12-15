-- Generated public_open_time/public_close_time derive from metadata in this schema.
-- Permit the existing approved shop-owner profile path to save those values.
REVOKE UPDATE (public_open_time, public_close_time) ON public.shop_profiles FROM authenticated;
GRANT UPDATE (metadata) ON public.shop_profiles TO authenticated;
