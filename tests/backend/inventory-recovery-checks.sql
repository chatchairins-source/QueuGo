-- Executed inside the rehearsal transaction immediately before ROLLBACK.
DO $test$
DECLARE
 shop uuid := '10000000-0000-4000-8000-000000000001';
 actor uuid := '10000000-0000-4000-8000-000000000002';
 generic uuid := '20000000-0000-4000-8000-000000000001';
 grocery uuid := '20000000-0000-4000-8000-000000000002';
 market uuid := '20000000-0000-4000-8000-000000000003';
 ord uuid := '30000000-0000-4000-8000-000000000001';
 posord uuid := '30000000-0000-4000-8000-000000000002';
 req uuid := '40000000-0000-4000-8000-000000000001';
BEGIN
 PERFORM set_config('qg_test.shop',shop::text,true);
 PERFORM set_config('qg_test.actor',actor::text,true);
 PERFORM set_config('qg_test.owner','true',true);
 INSERT INTO shop_profiles VALUES(shop,'food','{}');
 INSERT INTO products(id,shop_id,stock,inventory_stock_tracking) VALUES(generic,shop,10,true);
 INSERT INTO products(id,shop_id,stock,grocery_master_id,grocery_stock_tracking) VALUES(grocery,shop,10,gen_random_uuid(),true);
 INSERT INTO products(id,shop_id,stock) VALUES(market,shop,10);
 INSERT INTO market_products(product_id,shop_id,stock_quantity,pack_size) VALUES(market,shop,10,2);
 INSERT INTO orders(id,shop_id,status) VALUES(ord,shop,'searching_rider');
 PERFORM set_config('queuego.market_checkout','on',true);
 INSERT INTO order_items VALUES(gen_random_uuid(),ord,generic,2),(gen_random_uuid(),ord,grocery,3),(gen_random_uuid(),ord,market,2);
 IF (SELECT stock FROM products WHERE id=generic)<>8 OR (SELECT stock FROM products WHERE id=grocery)<>7 OR (SELECT stock_quantity FROM market_products WHERE product_id=market)<>6 THEN RAISE EXCEPTION 'Reservation mismatch'; END IF;
 UPDATE orders SET status='cancelled' WHERE id=ord;
 UPDATE orders SET status='cancelled' WHERE id=ord;
 IF (SELECT stock FROM products WHERE id=generic)<>10 OR (SELECT stock FROM products WHERE id=grocery)<>10 OR (SELECT stock_quantity FROM market_products WHERE product_id=market)<>10 THEN RAISE EXCEPTION 'Cancellation not exactly once'; END IF;
 IF EXISTS(SELECT 1 FROM grocery_stock_reservations WHERE order_id=ord AND NOT released) OR EXISTS(SELECT 1 FROM pos_inventory_reservations WHERE order_id=ord AND NOT released) THEN RAISE EXCEPTION 'Unreleased reservation'; END IF;
 IF (SELECT count(*) FROM market_stock_movements WHERE product_id=market AND type='cancel')<>1 THEN RAISE EXCEPTION 'Market cancellation repeated'; END IF;
 INSERT INTO orders(id,shop_id,status,order_type) VALUES(posord,shop,'pending','DINE_IN');
 INSERT INTO order_items VALUES(gen_random_uuid(),posord,generic,1),(gen_random_uuid(),posord,grocery,1),(gen_random_uuid(),posord,market,1);
 UPDATE orders SET status='completed' WHERE id=posord;
 UPDATE orders SET status='cancelled' WHERE id=posord;
 IF (SELECT stock FROM products WHERE id=generic)<>9 OR (SELECT stock FROM products WHERE id=grocery)<>9 OR (SELECT stock_quantity FROM market_products WHERE product_id=market)<>8 THEN RAISE EXCEPTION 'Completed POS refund changed physical stock'; END IF;
 PERFORM public.pos_inventory_stock_adjust(generic,2,'receiving','Synthetic stock delivery',req);
 PERFORM public.pos_inventory_stock_adjust(generic,2,'receiving','Synthetic stock delivery',req);
 IF (SELECT stock FROM products WHERE id=generic)<>11 THEN RAISE EXCEPTION 'Idempotent adjustment mismatch'; END IF;
 PERFORM set_config('qg_test.owner','false',true);
 BEGIN
   PERFORM public.pos_inventory_stock_adjust(generic,1,'receiving','Denied fixture',gen_random_uuid());
   RAISE EXCEPTION 'Unauthorized adjustment accepted';
 EXCEPTION WHEN OTHERS THEN
   IF SQLERRM <> 'inventory adjustment permission denied' THEN RAISE; END IF;
 END;
END
$test$;
