'use strict';

const assert = require('node:assert/strict');

const reader = 'https://ddauuodnxnclabevwmgu.supabase.co/rest/v1/rpc/get_my_shop_orders';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function checkMerchantOrderReader(phase, env, fetchReader = fetch) {
  assert.ok(phase==='before-claim' || phase==='after-claim','Select before-claim or after-claim');
  const values = [
    env.QG_TESTING_PILOT_ORDER_ID,env.QG_TESTING_EXPIRED_ORDER_ID,
    env.QG_TESTING_LEGACY_ORDER_ID,env.QG_TESTING_OTHER_SHOP_ORDER_ID,
  ];
  assert.ok(values.every(value=>uuid.test(value)),'Four synthetic order UUIDs are required');
  const [pilot,expired,legacy,otherShop] = values.map(value=>value.toLowerCase());
  assert.equal(new Set([pilot,expired,legacy,otherShop]).size,4,'Synthetic order UUIDs must be distinct');

  const key = env.QG_TESTING_PUBLISHABLE_KEY;
  const ownerToken = env.QG_TESTING_MERCHANT_TOKEN;
  const otherToken = env.QG_TESTING_OTHER_MERCHANT_TOKEN;
  assert.ok(key && ownerToken && otherToken,'Testing credentials are required');
  assert.notEqual(ownerToken,otherToken,'Use distinct Testing merchant sessions');

  const readOrderIds = async (token, session) => {
    const response = await fetchReader(reader,{
      method:'POST',
      redirect:'error',
      signal:AbortSignal.timeout(15_000),
      headers:{apikey:key,authorization:'Bearer '+token,'content-type':'application/json'},
      body:'{}',
    });
    const rows = await response.json().catch(()=>null);
    if (!response.ok) {
      if (rows?.code==='PGRST202') throw new Error('get_my_shop_orders is missing from the Testing API schema');
      throw new Error('Testing Merchant RPC failed for '+session+' (HTTP '+response.status+')');
    }
    assert.ok(Array.isArray(rows),'Expected a Merchant order array for '+session);
    const ids = rows.map(row=>row?.id || row?.order_id);
    assert.ok(ids.every(value=>typeof value==='string' && uuid.test(value)),'Invalid order ID in '+session+' response');
    return new Set(ids.map(value=>value.toLowerCase()));
  };

  const [owner,other] = await Promise.all([
    readOrderIds(ownerToken,'owner'),
    readOrderIds(otherToken,'other shop'),
  ]);
  assert.equal(owner.has(pilot),phase==='after-claim','Wrong Pilot visibility for the owning shop');
  assert.ok(!owner.has(expired),'Expired pre-merchant order is visible to the owning shop');
  assert.ok(owner.has(legacy),'Legacy control order is missing from the owning shop');
  assert.ok(!owner.has(otherShop),'Owning shop can see the other shop control');
  assert.ok(other.has(otherShop),'Other shop control is missing from the other shop');
  assert.ok(!other.has(pilot) && !other.has(expired) && !other.has(legacy),'Other shop can see a foreign order');
  return {phase,checks:6,failures:0};
}

module.exports = {checkMerchantOrderReader};

if (require.main===module) {
  checkMerchantOrderReader(process.argv[2],process.env)
    .then(result=>console.log(JSON.stringify(result)))
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
