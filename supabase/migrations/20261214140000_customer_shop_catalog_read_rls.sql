-- Authenticated Customers need the same public catalog visibility as Guests.
-- Keep the read boundary limited to active, approved, non-archived shops.
DROP POLICY IF EXISTS shop_profiles_authenticated_customer_catalog_read ON public.shop_profiles;

CREATE POLICY shop_profiles_authenticated_customer_catalog_read
ON public.shop_profiles
FOR SELECT
TO authenticated
USING (
    status = 'active'
    AND onboarding_status = 'approved'
    AND archived_at IS NULL
    AND EXISTS (
        SELECT 1
        FROM public.users AS customer
        WHERE customer.auth_user_id = (SELECT auth.uid())
          AND customer.role = 'customer'
          AND customer.status = 'active'
    )
);
