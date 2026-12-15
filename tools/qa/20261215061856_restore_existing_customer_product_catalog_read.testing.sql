-- Restore the existing Production authenticated customer catalog read policy in Testing.
CREATE POLICY products_customer_select ON public.products FOR SELECT TO authenticated
USING (available IS TRUE AND EXISTS (
  SELECT 1 FROM public.shop_profiles sp
  WHERE sp.id=products.shop_id AND sp.status='active'
    AND sp.archived_at IS NULL AND sp.onboarding_status='approved'
));
