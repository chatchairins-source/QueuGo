'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
let checks = 0;
function ok(condition, message) {
  if (!condition) throw new Error(message);
  checks++;
}
const merchant = read('merchant/index.html');
const page = read('merchant/shop-delivery.js');
const css = read('merchant/shop-delivery.css');
const pos = read('merchant/pos-table-v2.js');

ok(merchant.includes("'shop-delivery'"), 'Merchant route allowlist must include shop delivery');
ok(page.includes("if(!user||user.status!=='approved')return baseRoute.apply(this,arguments);"), 'Shop delivery route must preserve the existing login and approval gate');
ok(merchant.includes("['shop-delivery','orders','จัดส่งโดยร้าน']"), 'Existing Merchant home must expose shop-managed delivery');
ok(merchant.includes('shop-delivery.css?v=20261130') && merchant.includes('shop-delivery.js?v=20261130'), 'Merchant page must load the scoped shop-delivery assets');

ok(page.includes('qg_shop_rider_memberships') && page.includes('qg_shop_invite_rider') && page.includes('qg_shop_revoke_rider'), 'Merchant UI must reuse canonical membership, invite and revoke RPCs');
ok(page.includes('qg_shop_assign_orders'), 'Merchant UI must use the canonical batch assignment RPC');
ok(page.includes('p_request_id') && page.includes('p_order_ids') && page.includes('p_store_funded_free_delivery'), 'Assignment must send stable request ID, order IDs and store-funded flag');
ok(page.includes('RPC_CHUNK_SIZE=500'), 'Merchant UI must chunk large batches at the RPC transport limit');
ok(page.includes('async function requestAll') && page.includes('&offset='+"'"+'+offset'), 'Merchant UI must paginate order reads without a business row cap');
ok(!page.includes('MAX_BATCH=20'), 'Merchant UI must not impose a 20-order business selection cap');
ok(page.includes('delivery_assignment_source=eq.central') && page.includes('status=eq.searching_rider') && page.includes('rider_id=is.null'), 'Merchant order list must show only unassigned central-flow orders eligible for shop handoff');
ok(page.includes('delivery_assignment_source=eq.merchant') && page.includes('requestAll('), 'Assigned queue must remain shop-scoped, paginated and read through existing RLS');
ok(page.includes('gp_amount') && page.includes('gp_rate'), 'Merchant view must display per-order GP snapshots');
ok(page.includes('merchant_delivery_funded') && page.includes('merchant_delivery_subsidy_amount'), 'Merchant view must show store-funded delivery snapshots');
ok(!page.includes('shop_delivery_assignments') && !page.includes('create table public.shop_rider_memberships'), 'Web UI must not introduce duplicate assignment or membership tables');
ok(!page.includes('queuego_shop_delivery_'), 'Web UI must not call the competing duplicate RPC family');
ok(page.includes('qg_shop_delivery_settings') && page.includes('qg_shop_update_delivery_settings'), 'Merchant Web must load and persist shop-owned free-delivery settings');
ok(page.includes('minimum_order_amount') && page.includes('max_subsidy_amount'), 'Merchant Web must expose the server-enforced minimum and per-order subsidy cap');
ok(page.includes('freeConfigured') && page.includes('freeEligible'), 'Free delivery assignment must require enabled settings and satisfy each selected order policy');
ok(page.includes('qgShopDeliverySaveSettings'), 'Merchant Web must provide an explicit save action for persistent free-delivery settings');
ok(css.includes('.qg-shop-delivery-page'), 'Shop delivery styling must be scoped to the existing Merchant page');
ok(css.includes('.qg-sd-settings-grid') && css.includes('.qg-sd-setting-toggle'), 'Persistent free-delivery settings must use scoped responsive styling');

ok(pos.includes('qgPosShopDeliverySummary'), 'POS reports must expose the separate merchant-delivery accounting panel');
ok(pos.includes('if(!el||!state.owner||!state.shop)return;'), 'POS delivery accounting must be owner-only and shop-scoped');
ok(pos.includes('sales_channel=eq.QUEUEGO_DELIVERY&delivery_assignment_source=eq.merchant'), 'POS accounting must read only merchant-assigned QueueGo Delivery rows');
ok(pos.includes('gp_rate,gp_amount,merchant_delivery_funded,merchant_delivery_subsidy_amount'), 'POS accounting must display per-order GP and subsidy snapshots');
ok(pos.includes('sales_channel=eq.POS&created_at=gte.'), 'POS history must remain restricted to POS storefront orders');

async function verifyStaleShopLoadCannotOverwriteCurrentSession() {
  let session = { shopId: 'shop-a', token: 'token-a' };
  let resolveShopA;
  const delayedShopA = new Promise(resolve => { resolveShopA = resolve; });
  const rendered = [];
  const context = {
    window: { qtShopRoute: function () {} },
    location: { hash: '#shop-delivery' },
    shopUser: () => ({ id: session.token, status: 'approved' }),
    profileId: () => session.shopId,
    qtGetAccessToken: () => session.token,
    qtSupabaseTable: async (endpoint, options) => {
      if (endpoint === 'rpc/qg_shop_rider_memberships') {
        if (options.accessToken === 'token-a') return delayedShopA;
        return [{ rider_id: 'rider-b', status: 'accepted', rider_name: 'Rider B', phone: '0000000002' }];
      }
      if (endpoint === 'rpc/qg_shop_delivery_settings') {
        return { enabled: false, minimum_order_amount: 0, max_subsidy_amount: null };
      }
      if (endpoint.startsWith('orders?')) return [];
      throw new Error('Unexpected endpoint in isolated session-race test: ' + endpoint);
    },
    qtShopLayout: (_title, html) => rendered.push(html)
  };
  vm.runInNewContext(page, context, { filename: 'merchant/shop-delivery.js' });
  const oldShopLoad = context.window.qgShopDeliveryRender();
  session = { shopId: 'shop-b', token: 'token-b' };
  const newShopLoad = context.window.qgShopDeliveryRender();
  await newShopLoad;
  ok(rendered.length === 1 && rendered[0].includes('Rider B'), 'Current shop B roster must render after a shop switch');
  resolveShopA([{ rider_id: 'rider-a', status: 'accepted', rider_name: 'Rider A', phone: '0000000001' }]);
  await oldShopLoad;
  ok(rendered.length === 1 && rendered[0].includes('Rider B') && !rendered[0].includes('Rider A'), 'Late shop A response must not overwrite shop B UI');
}
ok(page.includes('loadRequest:0') && page.includes('loadRequest===state.loadRequest'), 'Shop delivery reads must discard superseded requests');
ok(page.includes('isCurrentShopDelivery()') && page.includes("page!=='shop-delivery'"), 'Shop delivery reads must stop rendering after route or session changes');
ok(page.includes('actorId:null') && page.includes('contextSnapshot()') && page.includes('actionToken(context)'), 'Shop delivery reads and mutations must be bound to the authenticated actor, not only the shop profile');

async function verifySameShopDifferentActorCannotReusePreviousRoster() {
  let session = { shopId: 'same-shop', token: 'token-a' };
  let resolveShopA;
  const delayedShopA = new Promise(resolve => { resolveShopA = resolve; });
  const rendered = [];
  const context = {
    window: { qtShopRoute: function () {} },
    location: { hash: '#shop-delivery' },
    shopUser: () => ({ id: session.token, status: 'approved' }),
    profileId: () => session.shopId,
    qtGetAccessToken: () => session.token,
    qtSupabaseTable: async (endpoint, options) => {
      if (endpoint === 'rpc/qg_shop_rider_memberships') {
        if (options.accessToken === 'token-a') return delayedShopA;
        return [{ rider_id: 'rider-b', status: 'accepted', rider_name: 'Rider B', phone: '0000000002' }];
      }
      if (endpoint === 'rpc/qg_shop_delivery_settings') return { enabled: false, minimum_order_amount: 0, max_subsidy_amount: null };
      if (endpoint.startsWith('orders?')) return [];
      throw new Error('Unexpected endpoint in same-shop actor-isolation test: ' + endpoint);
    },
    qtShopLayout: (_title, html) => rendered.push(html)
  };
  vm.runInNewContext(page, context, { filename: 'merchant/shop-delivery.js' });
  const oldActorLoad = context.window.qgShopDeliveryRender();
  session = { shopId: 'same-shop', token: 'token-b' };
  resolveShopA([{ rider_id: 'rider-a', status: 'accepted', rider_name: 'Rider A', phone: '0000000001' }]);
  await oldActorLoad;
  ok(rendered.every(html => !html.includes('Rider A')), 'Late response from a different actor must not render when the shop profile ID is unchanged');
  await context.window.qgShopDeliveryRender();
  ok(rendered.some(html => html.includes('Rider B')) && rendered.every(html => !html.includes('Rider A')), 'New actor must load only its own shop roster');
}

async function verifyInviteCannotCrossAuthenticatedActor() {
  let session = { shopId: 'same-shop', token: 'token-a' };
  let deferredToken = null;
  let resolveToken;
  const inviteCalls = [];
  const rendered = [];
  const context = {
    window: { qtShopRoute: function () {} },
    location: { hash: '#shop-delivery' },
    document: { getElementById: id => id === 'qg-shop-delivery-phone' ? { value: '0812345678' } : null },
    shopUser: () => ({ id: session.token, status: 'approved' }),
    profileId: () => session.shopId,
    qtGetAccessToken: () => deferredToken || session.token,
    qtSupabaseTable: async (endpoint, options) => {
      if (endpoint === 'rpc/qg_shop_rider_memberships') return [];
      if (endpoint === 'rpc/qg_shop_delivery_settings') return { enabled: false, minimum_order_amount: 0, max_subsidy_amount: null };
      if (endpoint.startsWith('orders?')) return [];
      if (endpoint === 'rpc/qg_shop_invite_rider') { inviteCalls.push(options); return {}; }
      throw new Error('Unexpected endpoint in invite actor-isolation test: ' + endpoint);
    },
    qtShopLayout: (_title, html) => rendered.push(html)
  };
  vm.runInNewContext(page, context, { filename: 'merchant/shop-delivery.js' });
  await context.window.qgShopDeliveryRender();
  deferredToken = new Promise(resolve => { resolveToken = resolve; });
  const invite = context.window.qgShopDeliveryInvite();
  session = { shopId: 'same-shop', token: 'token-b' };
  resolveToken('token-b');
  await invite;
  ok(inviteCalls.length === 0, 'Invite must abort before RPC when authentication changes while the token is being refreshed');
  ok(rendered.every(html => !html.includes('0812345678')), 'Aborted invite must not leave the previous actor form rendered');
}

async function verifyStaleMutationDoesNotLockAfterOffRouteAccountSwitch() {
  let session = { shopId: 'same-shop', token: 'token-a' };
  let deferredToken = null;
  let resolveToken;
  const inviteCalls = [];
  const context = {
    window: { qtShopRoute: function () {} },
    location: { hash: '#shop-delivery' },
    document: { getElementById: id => id === 'qg-shop-delivery-phone' ? { value: '0812345678' } : null },
    shopUser: () => ({ id: session.token, status: 'approved' }),
    profileId: () => session.shopId,
    qtGetAccessToken: () => deferredToken || session.token,
    qtSupabaseTable: async (endpoint, options) => {
      if (endpoint === 'rpc/qg_shop_rider_memberships') return [];
      if (endpoint === 'rpc/qg_shop_delivery_settings') return { enabled: false, minimum_order_amount: 0, max_subsidy_amount: null };
      if (endpoint.startsWith('orders?')) return [];
      if (endpoint === 'rpc/qg_shop_invite_rider') { inviteCalls.push(options); return {}; }
      throw new Error('Unexpected endpoint in off-route mutation test: ' + endpoint);
    },
    qtShopLayout: () => {}
  };
  vm.runInNewContext(page, context, { filename: 'merchant/shop-delivery.js' });
  await context.window.qgShopDeliveryRender();
  deferredToken = new Promise(resolve => { resolveToken = resolve; });
  const staleInvite = context.window.qgShopDeliveryInvite();
  context.location.hash = '#dashboard';
  session = { shopId: 'same-shop', token: 'token-b' };
  resolveToken('token-b');
  await staleInvite;
  context.location.hash = '#shop-delivery';
  session = { shopId: 'same-shop', token: 'token-a' };
  deferredToken = null;
  await context.window.qgShopDeliveryRender();
  await context.window.qgShopDeliveryInvite();
  ok(inviteCalls.length === 1, 'A stale off-route mutation must not leave the previous actor busy lock set');
  ok(inviteCalls[0].accessToken === 'token-a', 'The later invite must use the restored actor token, never the switched actor token');
}
verifyStaleShopLoadCannotOverwriteCurrentSession()
  .then(verifySameShopDifferentActorCannotReusePreviousRoster)
  .then(verifyInviteCannotCrossAuthenticatedActor)
  .then(verifyStaleMutationDoesNotLockAfterOffRouteAccountSwitch)
  .then(() => {
  console.log(JSON.stringify({ checks, failures: 0, scope: 'Merchant Web/POS only; canonical qg_shop_* RPCs; POS totals remain POS-only; stale shop/session responses discarded; no Production writes or settlement' }));
}).catch(error => {
  console.error(error);
  process.exit(1);
});
