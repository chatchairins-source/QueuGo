'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkMerchantOrderReader } = require('../../ops/testing/merchant-order-reader-acceptance.cjs');

const [pilot,expired,legacy,otherShop] = [1,2,3,4].map(
  value=>'00000000-0000-4000-8000-'+String(value).padStart(12,'0')
);
const env = {
  QG_TESTING_PILOT_ORDER_ID:pilot,
  QG_TESTING_EXPIRED_ORDER_ID:expired,
  QG_TESTING_LEGACY_ORDER_ID:legacy,
  QG_TESTING_OTHER_SHOP_ORDER_ID:otherShop,
  QG_TESTING_PUBLISHABLE_KEY:'fixture-key',
  QG_TESTING_MERCHANT_TOKEN:'fixture-owning-shop-token',
  QG_TESTING_OTHER_MERCHANT_TOKEN:'fixture-other-shop-token',
};
const responses = (owner,other) => async (url,options)=>{
  assert.equal(url,'https://ddauuodnxnclabevwmgu.supabase.co/rest/v1/rpc/get_my_shop_orders');
  assert.equal(options.method,'POST');
  assert.equal(options.redirect,'error');
  assert.equal(options.headers.apikey,env.QG_TESTING_PUBLISHABLE_KEY);
  assert.equal(options.body,'{}');
  if (options.headers.authorization==='Bearer '+env.QG_TESTING_MERCHANT_TOKEN) {
    return Response.json(owner.map(id=>({id})));
  }
  assert.equal(options.headers.authorization,'Bearer '+env.QG_TESTING_OTHER_MERCHANT_TOKEN);
  return Response.json(other.map(order_id=>({order_id})));
};

test('owning shop sees the Pilot order only after claim',async ()=>{
  assert.equal((await checkMerchantOrderReader('before-claim',env,responses([legacy],[otherShop]))).failures,0);
  assert.equal((await checkMerchantOrderReader('after-claim',env,responses([pilot,legacy],[otherShop]))).failures,0);
  await assert.rejects(checkMerchantOrderReader('before-claim',env,responses([pilot,legacy],[otherShop])),
    /Wrong Pilot visibility/);
  await assert.rejects(checkMerchantOrderReader('after-claim',env,responses([legacy],[otherShop])),
    /Wrong Pilot visibility/);
});

test('expired and cross-shop order exposure fail the check',async ()=>{
  await assert.rejects(checkMerchantOrderReader('before-claim',env,responses([expired,legacy],[otherShop])),
    /Expired pre-merchant order/);
  await assert.rejects(checkMerchantOrderReader('after-claim',env,responses([pilot,legacy],[pilot,otherShop])),
    /Other shop can see a foreign order/);
});

test('empty control response cannot pass and absent RPC is identified',async ()=>{
  await assert.rejects(checkMerchantOrderReader('before-claim',env,responses([],[])),/Legacy control/);
  await assert.rejects(checkMerchantOrderReader('before-claim',env,async ()=>{
    return Response.json({code:'PGRST202',message:'fixture'}, {status:404});
  }),/missing from the Testing API schema/);
});
