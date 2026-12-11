'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {Client} = require('pg');
const url = new URL(process.env.QG_CASH_HELPER_TEST_DATABASE_URL || '');
assert.ok(['postgres:','postgresql:'].includes(url.protocol));
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'55440');
assert.equal(url.pathname,'/qg_cash_helper_test_ci');
const sql = fs.readFileSync('ops/pilot-private/pilot-timeout-staging-acceptance.py','utf8')
 .match(/INVENTORY_PREFLIGHT = """([\s\S]*?)"""/)[1];
(async()=>{
 const c = new Client({connectionString:url.href});
 await c.connect();
 try {
  await c.query('BEGIN');
  // Existing isolated CI fixture deliberately does not contain inventory owners.
  const missing = (await c.query(sql)).rows;
  assert.equal(missing.length,9);
  assert.ok(missing.every(r=>r.ready===false));
  // Install only minimal synthetic catalog fixtures in the rolled-back CI transaction.
  await c.query(`CREATE TABLE public.products(id uuid,stock integer,inventory_stock_tracking boolean,grocery_master_id uuid);
    CREATE TABLE public.order_items(id uuid,quantity integer,product_id uuid,order_id uuid);
    CREATE TABLE public.market_products(product_id uuid,shop_id uuid);`);
  const defs=[
    ['orders','grocery_cancel_stock','qg_grocery_cancel_stock','AFTER UPDATE OF status'],
    ['order_items','grocery_item_stock','qg_grocery_item_stock','AFTER INSERT OR DELETE OR UPDATE OF quantity,product_id,order_id'],
    ['orders','qg_pos_generic_cancel_stock','qg_pos_generic_cancel_stock','AFTER UPDATE OF status'],
    ['order_items','qg_pos_generic_item_stock','qg_pos_generic_item_stock','AFTER INSERT OR DELETE OR UPDATE OF quantity,product_id,order_id'],
    ['products','qg_inventory_tracking_guard','qg_inventory_tracking_guard','BEFORE INSERT OR UPDATE OF inventory_stock_tracking,grocery_master_id'],
    ['products','qg_pos_inventory_stock_guard','qg_pos_inventory_stock_guard','BEFORE UPDATE OF stock'],
    ['products','qg_pos_inventory_stock_audit','qg_pos_inventory_stock_audit','AFTER INSERT OR UPDATE OF stock'],
    ['products','qg_pos_inventory_tracking_audit','qg_pos_inventory_tracking_audit','AFTER UPDATE OF inventory_stock_tracking'],
    ['market_products','qg_market_inventory_owner_guard','qg_market_inventory_owner_guard','BEFORE INSERT OR UPDATE OF product_id,shop_id OR DELETE']
  ];
  for (const [table,name,fn,event] of defs) {
   await c.query(`CREATE FUNCTION public.${fn}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN RETURN NEW; END; $$;
      REVOKE ALL ON FUNCTION public.${fn}() FROM PUBLIC,anon,authenticated;
      CREATE TRIGGER ${name} ${event} ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.${fn}();`);
  }
  const ready=async()=>Object.fromEntries((await c.query(sql)).rows.map(r=>[r.name,r.ready]));
  assert.ok(Object.values(await ready()).every(Boolean),'complete catalog passes');
  await c.query('ALTER TABLE public.orders DISABLE TRIGGER grocery_cancel_stock');
  assert.equal((await ready()).grocery_cancel_stock,false);
  await c.query('ALTER TABLE public.orders ENABLE TRIGGER grocery_cancel_stock');
  await c.query('GRANT EXECUTE ON FUNCTION public.qg_grocery_cancel_stock() TO authenticated');
  assert.equal((await ready()).grocery_cancel_stock,false);
  await c.query('REVOKE EXECUTE ON FUNCTION public.qg_grocery_cancel_stock() FROM authenticated');
  await c.query('CREATE TRIGGER duplicate_stock AFTER UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION public.qg_grocery_cancel_stock()');
  assert.equal((await ready()).grocery_cancel_stock,false);
  await c.query('DROP TRIGGER duplicate_stock ON public.orders');
  await c.query('DROP TRIGGER grocery_cancel_stock ON public.orders; CREATE TRIGGER grocery_cancel_stock AFTER UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.qg_grocery_cancel_stock()');
  assert.equal((await ready()).grocery_cancel_stock,false);
  console.log('PILOT_INVENTORY_CATALOG_PREFLIGHT_PASS (synthetic catalog only)');
 }finally{await c.query('ROLLBACK');await c.end();}
})().catch(e=>{console.error(e);process.exitCode=1});
