-- Close the pending cash payment atomically when a merchant cancels a food
-- delivery. The existing transition owns authorization, row locking and notices.
-- Refuse an unfamiliar function body so the migration cannot silently drift.
DO $patch$
DECLARE
  definition text;
  anchor text := $anchor$  elsif v_next='cancelled' then
    update public.deliveries$anchor$;
  replacement text := $replacement$  elsif v_next='cancelled' then
    -- Cash checkout locks the order. Lock its payment before checking it so
    -- a concurrent capture cannot race cancellation.
    if v_order.order_type='shopping'
       and v_order.sales_channel='QUEUEGO_DELIVERY'
       and v_order.fulfillment_vertical='food'
       and exists(select 1 from public.queuego_cash_order_locks where order_id=p_order_id) then
      perform 1 from public.payments where order_id=p_order_id for update;
      if (select count(*) from public.payments where order_id=p_order_id)<>1
         or not exists(
           select 1 from public.payments
           where order_id=p_order_id and payment_method='cash' and status='pending'
             and paid_at is null and nullif(btrim(transaction_reference),'') is null
         ) then
        raise exception 'cash payment cannot be cancelled safely';
      end if;
      update public.payments set status='cancelled',updated_at=now()
      where order_id=p_order_id and payment_method='cash' and status='pending';
    end if;
    update public.deliveries$replacement$;
BEGIN
  SELECT pg_get_functiondef('public.queuego_shop_delivery_transition(uuid,text,text,uuid)'::regprocedure)
    INTO definition;
  IF position(replacement IN definition)>0 THEN RETURN; END IF;
  IF position(anchor IN definition)=0
     OR length(definition)-length(replace(definition,anchor,''))<>length(anchor)
     OR definition ~* 'update[[:space:]]+public[.]payments' THEN
    RAISE EXCEPTION 'Unrecognized merchant delivery transition; review before migration';
  END IF;
  EXECUTE replace(definition,anchor,replacement);
END
$patch$;
