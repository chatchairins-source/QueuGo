'use strict';
const fs = require('node:fs');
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

console.log(JSON.stringify({ checks, failures: 0, scope: 'Merchant Web/POS only; canonical qg_shop_* RPCs; POS totals remain POS-only; no Production writes or settlement' }));
