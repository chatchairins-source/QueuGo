'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

async function main() {
  const db = new PGlite();
  const patch = readFileSync('ops/testing/pilot-merchant-order-reader-review-only.sql','utf8');
  const readOrders = async () => (await db.query('select public.get_my_shop_orders() as orders')).rows[0].orders;
  const metadata = async () => (await db.query(
    "select proowner, proacl::text, proconfig, prosecdef from pg_proc where oid='public.get_my_shop_orders()'::regprocedure"
  )).rows[0];
  const rejected = async (candidate,error) => {
    await assert.rejects(db.exec(candidate),error);
    await db.exec('rollback');
  };

  try {
    await rejected(patch,/Original Merchant order reader is missing/);
    await db.exec(readFileSync('tests/backend/pilot-merchant-order-reader-fixture.sql','utf8'));
    await rejected(patch,/digest does not match/);
    const digest = (await db.query(
      "select encode(sha256(convert_to(pg_get_functiondef('public.get_my_shop_orders()'::regprocedure),'UTF8')),'hex') as value"
    )).rows[0].value;
    const fixturePatch = patch.replace(
      'a40b9b02a6309c6b58203064edd25ac1ca536ba60f4bc13eb0abc4b681fe25f7',digest
    );
    assert.notEqual(fixturePatch,patch);
    await rejected(fixturePatch,/Pilot deadline columns are missing/);
    await db.exec(
      'alter table public.orders add column pilot_rider_search_deadline_at timestamptz;' +
      'update public.orders set pilot_rider_search_deadline_at=now() where id in (1,2,4,6);'
    );
    const originalMetadata = await metadata();
    await db.query("select set_config('test.shop_id',$1,false)",['00000000-0000-4000-8000-000000000001']);
    await db.exec('set role authenticated');
    const before = await readOrders();
    assert.deepEqual(before.map(order=>order.id),[1,2,3,6]);
    await db.exec('reset role');

    await db.exec(fixturePatch);
    assert.deepEqual(await metadata(),originalMetadata);
    await db.exec('set role authenticated');
    assert.deepEqual(await readOrders(),before.filter(order=>[2,3].includes(order.id)));
    await db.exec('reset role');
    await db.exec("update public.orders set rider_assigned_at=now(),status='rider_assigned' where id=1");
    await db.exec('set role authenticated');
    assert.deepEqual(await readOrders(),[{id:1,status:'rider_assigned'},...before.filter(order=>[2,3].includes(order.id))]);
    await db.exec('reset role');
    await db.exec('set role anon');
    await assert.rejects(readOrders(),/permission denied/);
    await db.exec('reset role');
    console.log('Merchant reader patch passed on a disposable API fixture; real reader restore and hosted acceptance remain open.');
  } finally {
    await db.close();
  }
}

main().catch(error=>{ console.error(error); process.exitCode=1; });
