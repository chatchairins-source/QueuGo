-- Testing only. Enable the existing pilot dispatch path for the dedicated E2E shop.
-- Do not change orders or payments.
DO $$
DECLARE v_shop uuid; v_count integer;
BEGIN
  SELECT count(DISTINCT s.id), (array_agg(DISTINCT s.id))[1]
    INTO v_count, v_shop
  FROM public.shop_profiles s
  JOIN public.users u ON u.id = s.user_id
  JOIN public.products p ON p.shop_id = s.id
  WHERE u.phone IN ('0222222222', '+66222222222')
    AND u.role = 'shop' AND u.status = 'active'
    AND s.status = 'active' AND s.onboarding_status = 'approved'
    AND s.archived_at IS NULL AND p.name = 'QueueGo E2E Omelette';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one dedicated Testing shop';
  END IF;
  INSERT INTO qg_private.pilot_before_merchant_shops (shop_id)
  VALUES (v_shop) ON CONFLICT (shop_id) DO NOTHING;
END $$;