'use strict';

const assert = require('node:assert/strict');
const { checkMerchantOrderReader } = require('./merchant-order-reader-acceptance.cjs');
const origin = 'https://ddauuodnxnclabevwmgu.supabase.co';
const rpc = origin+'/rest/v1/rpc/get_my_shop_orders';

// Reuse exactly the same visibility assertions for the authenticated direct
// table reader. Restrict the read to the four synthetic fixture IDs, return
// only IDs, and never use a service-role session or a production endpoint.
async function checkMerchantDirectOrders(phase, env, fetchTable = fetch) {
  const ids = [env.QG_TESTING_PILOT_ORDER_ID, env.QG_TESTING_EXPIRED_ORDER_ID,
    env.QG_TESTING_LEGACY_ORDER_ID, env.QG_TESTING_OTHER_SHOP_ORDER_ID];
  return checkMerchantOrderReader(phase, env, async (url, options) => {
    assert.equal(url, rpc, 'Unexpected Merchant reader endpoint');
    const target = new URL(origin+'/rest/v1/orders');
    target.searchParams.set('select','id');
    target.searchParams.set('id','in.('+ids.join(',')+')');
    // Keep the same authenticated merchant JWT and publishable key.
    const response = await fetchTable(target.toString(), {
      method:'GET', redirect:'error', signal:options.signal,
      headers:{apikey:options.headers.apikey, authorization:options.headers.authorization},
    });
    if (!response.ok) throw new Error('Testing direct orders read failed (HTTP '+response.status+')');
    return response;
  });
}

async function checkBothMerchantReaders(phase, env, fetchReader = fetch) {
  const rpcResult = await checkMerchantOrderReader(phase, env, fetchReader);
  const directResult = await checkMerchantDirectOrders(phase, env, fetchReader);
  return {phase, rpcChecks:rpcResult.checks, directChecks:directResult.checks,
    failures:rpcResult.failures+directResult.failures};
}
module.exports = { checkMerchantDirectOrders, checkBothMerchantReaders };
if (require.main===module) {
  checkBothMerchantReaders(process.argv[2],process.env)
    .then(result=>console.log(JSON.stringify(result)))
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
