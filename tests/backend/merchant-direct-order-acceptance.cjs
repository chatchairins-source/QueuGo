'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {checkBothMerchantReaders}=require('../../ops/testing/merchant-direct-order-acceptance.cjs');
const [pilot,expired,legacy,other]=[1,2,3,4].map(n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'));
const env={QG_TESTING_PILOT_ORDER_ID:pilot,QG_TESTING_EXPIRED_ORDER_ID:expired,
  QG_TESTING_LEGACY_ORDER_ID:legacy,QG_TESTING_OTHER_SHOP_ORDER_ID:other,
  QG_TESTING_PUBLISHABLE_KEY:'fixture-key',QG_TESTING_MERCHANT_TOKEN:'owner-token',
  QG_TESTING_OTHER_MERCHANT_TOKEN:'other-token'};
function fixture(rpcOwner, directOwner, directOther=[other]) {
  return async (url, opts)=>{
    const u=new URL(url);
    assert.equal(u.origin,'https://ddauuodnxnclabevwmgu.supabase.co');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.apikey,'fixture-key');
    const owner=opts.headers.authorization==='Bearer owner-token';
    if(!owner) assert.equal(opts.headers.authorization,'Bearer other-token');
    if(u.pathname==='/rest/v1/rpc/get_my_shop_orders') {
      assert.equal(opts.method,'POST');
      return Response.json((owner?rpcOwner:[other]).map(id=>({id})));
    }
    assert.equal(u.pathname,'/rest/v1/orders');
    assert.equal(opts.method,'GET');
    assert.equal(opts.body,undefined);
    assert.equal(u.searchParams.get('select'),'id');
    assert.equal(u.searchParams.get('id'),'in.('+[pilot,expired,legacy,other].join(',')+')');
    return Response.json((owner?directOwner:directOther).map(id=>({id})));
  };
}
test('both readers enforce pre-claim and post-claim visibility',async()=>{
  assert.deepEqual(await checkBothMerchantReaders('before-claim',env,fixture([legacy],[legacy])),
    {phase:'before-claim',rpcChecks:6,directChecks:6,failures:0});
  assert.equal((await checkBothMerchantReaders('after-claim',env,fixture([pilot,legacy],[pilot,legacy]))).failures,0);
});
test('RPC pass cannot hide direct-table pre-claim exposure',async()=>{
  await assert.rejects(checkBothMerchantReaders('before-claim',env,fixture([legacy],[pilot,legacy])),/Wrong Pilot visibility/);
});
test('direct read must preserve legacy and block expired and foreign orders',async()=>{
  await assert.rejects(checkBothMerchantReaders('before-claim',env,fixture([legacy],[])),/Legacy control/);
  await assert.rejects(checkBothMerchantReaders('before-claim',env,fixture([legacy],[expired,legacy])),/Expired pre-merchant/);
  await assert.rejects(checkBothMerchantReaders('after-claim',env,fixture([pilot,legacy],[pilot,legacy],[pilot,other])),/foreign order/);
});
test('direct read must show the claimed order',async()=>{
  await assert.rejects(checkBothMerchantReaders('after-claim',env,fixture([pilot,legacy],[legacy])),/Wrong Pilot visibility/);
});
