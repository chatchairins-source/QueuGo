'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');

const read = path => fs.readFileSync(path, 'utf8');
const migration = read('supabase/migrations/20261130112200_shop_managed_delivery_memberships.sql');
const riderRosterMigration = read('supabase/migrations/20261130172314_shop_rider_membership_roster_rpc.sql');
const membershipEpochMigration = read('supabase/migrations/20261201005000_shop_rider_membership_epoch_rls.sql');
const assignmentIdentityMigration = read('supabase/migrations/20261201012000_shop_rider_assignment_identity_immutable.sql');
const canonicalGpSource = read('supabase/migrations/20261017113000_passenger_ride_production_enable.sql');
const grossSubtotalGpMigration = read('supabase/migrations/20261212042000_queuego_delivery_gross_subtotal_gp.sql');
const centralOfferCleanupMigration = read('supabase/migrations/20261201050000_shop_managed_assignment_clears_central_offers.sql');
const backendDeliveryTest = read('tests/shop-managed-delivery.cjs');
const foodDeliveryRuntimeTest = read('tests/food-delivery-flow-runtime.cjs');
const merchant = read('native-android/merchant/src/main/java/com/queuego/merchant/MerchantShopDeliveryScreen.kt');
const merchantApp = read('native-android/merchant/src/main/java/com/queuego/merchant/QueueGoMerchantApp.kt');
const riderApi = read('native-android/rider/src/main/java/com/queuego/rider/QueueGoApi.kt');
const riderUi = read('native-android/rider/src/main/java/com/queuego/rider/RiderShopDelivery.kt');
const riderLaundryUi = read('native-android/rider/src/main/java/com/queuego/rider/RiderLaundryUi.kt');
const riderApp = read('native-android/rider/src/main/java/com/queuego/rider/QueueGoRiderApp.kt');
const riderProfile = read('native-android/rider/src/main/java/com/queuego/rider/RiderProfileScreen.kt');
const nativeWorkflow = read('.github/workflows/native-shop-managed-delivery.yml');
const riderReviewWorkflow = read('.github/workflows/rider-android-authenticated-review.yml');
const secureStore = read('native-android/shared/src/main/java/com/queuego/shared/SecurePrivateStringStore.kt');


const eventBlock = event => {
  const marker = `  ${event}:`;
  const start = nativeWorkflow.indexOf(marker);
  assert(start >= 0, `Native CI must define the ${event} event`);
  const endMarker = event === 'push' ? '  pull_request:' : 'permissions:';
  const end = nativeWorkflow.indexOf(endMarker, start + marker.length);
  assert(end > start, `Native CI must close the ${event} event block`);
  return nativeWorkflow.slice(start, end);
};
const pathCount = (block, path) => block.split(`      - '${path}'`).length - 1;
const watchedPaths = [
  'native-android/merchant/**',
  'native-android/rider/**',
  'supabase/migrations/20261130112200_shop_managed_delivery_memberships.sql',
  'supabase/migrations/20261130172314_shop_rider_membership_roster_rpc.sql',
  'supabase/migrations/20261201005000_shop_rider_membership_epoch_rls.sql',
  'supabase/migrations/20261201012000_shop_rider_assignment_identity_immutable.sql',
  'supabase/migrations/20261212042000_queuego_delivery_gross_subtotal_gp.sql',
  'supabase/migrations/20261017113000_passenger_ride_production_enable.sql',
  'supabase/migrations/20261201050000_shop_managed_assignment_clears_central_offers.sql',
  'tests/shop-managed-delivery.cjs',
  'tests/fixtures/rider-dispatch-schema.cjs',
  'tests/food-delivery-flow-runtime.cjs',
  'tests/native-shop-managed-delivery-contract.cjs',
  '.github/workflows/native-shop-managed-delivery.yml',
  '.github/workflows/rider-android-authenticated-review.yml'
];
const pushBlock = eventBlock('push');
const pullRequestBlock = eventBlock('pull_request');
for (const path of watchedPaths) {
  assert.equal(pathCount(pushBlock, path), 1, `Native CI push filter must include ${path} exactly once`);
  assert.equal(pathCount(pullRequestBlock, path), 1, `Native CI pull_request filter must include ${path} exactly once`);
}

assert(riderReviewWorkflow.includes('QG_DEBUG_BACKEND_URL: https://ddauuodnxnclabevwmgu.supabase.co'), 'Native Debug AABs must use the isolated QueueGo-Testing Supabase origin');
assert(riderReviewWorkflow.includes('QG_DEBUG_BACKEND_PUBLISHABLE_KEY: ${{ secrets.QG_PLAY_TESTING_BACKEND_PUBLISHABLE_KEY }}'), 'Native Debug AABs must use the dedicated Testing publishable key');
assert(riderReviewWorkflow.includes('QG_MAP_SERVICE_BASE_URL: https://queuego-map-testing.onrender.com'), 'Native Debug AABs must use the dedicated Testing map service');
assert(riderReviewWorkflow.includes('capture:\n') && riderReviewWorkflow.includes('if: ${{ false }}') && riderReviewWorkflow.includes('FAIL CLOSED: authenticated capture remains disabled until a separate, reviewed guard'), 'authenticated Firebase capture must remain fail-closed until Testing project pinning is reviewed');
assert(riderReviewWorkflow.includes('play-pack-runtime:') && riderReviewWorkflow.includes('QG_DEBUG_BACKEND_URL: https://ddauuodnxnclabevwmgu.supabase.co') && riderReviewWorkflow.includes('QG_DEBUG_BACKEND_PUBLISHABLE_KEY: ${{ secrets.QG_PLAY_TESTING_BACKEND_PUBLISHABLE_KEY }}'), 'account-free Debug AAB build must use the isolated QueueGo-Testing backend');
assert(riderReviewWorkflow.includes('DEBUG AABs only; not signed release artifacts and not for public Play upload.'), 'retained AABs must be explicitly Debug-only and excluded from public Play upload');
assert(riderReviewWorkflow.includes('play-debug-pack-runtime-') && riderReviewWorkflow.includes('DEBUG AABs only; not signed release artifacts'), 'retained artifact must identify the exact source commit and Debug-only status');
assert(riderReviewWorkflow.includes('if-no-files-found: error'), 'required native Debug AAB and QA artifact upload must fail closed when files are missing');

assert(migration.includes('create table if not exists public.shop_rider_memberships'), 'one canonical shop/Rider membership table must exist');
assert(riderRosterMigration.includes('create or replace function public.qg_rider_shop_memberships'), 'Rider shop labels and membership states use a dedicated read-only scoped RPC');
assert(riderRosterMigration.includes('grant execute on function public.qg_rider_shop_memberships() to authenticated'), 'Rider roster RPC is authenticated-only');
assert(riderRosterMigration.includes('revoke all on function public.qg_rider_shop_memberships() from public,anon'), 'anonymous access to the Rider roster RPC is revoked');
assert(membershipEpochMigration.includes('qg_private.capture_shop_rider_membership_epoch'), 'merchant assignments must be stamped with the accepted membership epoch');
assert(membershipEpochMigration.includes("current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc'"), 'membership epoch writes must be restricted to the canonical assignment RPC');
assert(membershipEpochMigration.includes('orders.merchant_rider_membership_accepted_at=m.accepted_at'), 'only assignments from the current accepted epoch may be newly visible');
assert(membershipEpochMigration.includes('orders.rider_assigned_at<=m.last_revoked_at'), 'pre-revocation assignments remain visible only through the revocation boundary');
assert(membershipEpochMigration.includes('orders_shop_rider_membership_epoch_insert_guard'), 'new merchant assignments must pass the database epoch trigger');
assert(membershipEpochMigration.includes('new.rider_assigned_at is distinct from old.rider_assigned_at'), 'merchant assignment timestamps cannot be rewritten after assignment');
assert(membershipEpochMigration.includes('merchant assignment fields are immutable after assignment'), 'privileged stale-row repairs cannot reopen revoked-gap assignments');
assert(membershipEpochMigration.includes('before update of rider_id,delivery_assignment_source,rider_assigned_at,merchant_rider_membership_accepted_at'), 'the database update trigger protects all immutable merchant assignment fields');
assert(assignmentIdentityMigration.includes('new.shop_id is distinct from old.shop_id'), 'merchant assignment shop ownership cannot be rewritten');
assert(assignmentIdentityMigration.includes('new.rider_id is distinct from old.rider_id'), 'merchant assignment cannot be moved to another Rider');
assert(assignmentIdentityMigration.includes('new.customer_id is distinct from old.customer_id'), 'merchant assignment cannot be transferred to another customer');
assert(assignmentIdentityMigration.includes('before update of shop_id,customer_id,rider_id,delivery_assignment_source,rider_assigned_at,merchant_rider_membership_accepted_at'), 'database trigger watches shop, customer and Rider identity after assignment');
assert(backendDeliveryTest.includes("read('supabase/migrations/20261201012000_shop_rider_assignment_identity_immutable.sql')") && backendDeliveryTest.includes('await db.exec(assignmentIdentityMigration)'), 'PGlite applies the assignment identity migration before its stale-row rewrite regressions');
assert(backendDeliveryTest.includes('sourceReclassifyError'), 'backend RLS regression must explicitly verify the immutable source-reclassification guard');
assert(!migration.includes('shop_delivery_assignments'), 'do not add a duplicate assignment/GP ledger table');
for (const fn of [
  'qg_shop_invite_rider',
  'qg_shop_rider_memberships',
  'qg_rider_shop_invitations',
  'qg_rider_shop_invitation_action',
  'qg_shop_revoke_rider',
  'qg_shop_assign_orders'
]) {
  assert(migration.includes('function public.' + fn), 'missing canonical backend RPC ' + fn);
}
assert(migration.includes('delivery_assignment_source'), 'orders retain central versus merchant assignment source');
assert(migration.includes('sp.delivery_enabled is true') && migration.includes('v_delivery_enabled'), 'existing POS Delivery opt-in must be enforced by both RLS and assignment RPC');
assert(migration.includes('merchant_delivery_subsidy_amount'), 'store subsidy is snapshotted per order');
assert(migration.includes('orders_rider_select'), 'Rider row-level security must be scoped by assigned rider and membership');
assert(migration.includes('order_items') && migration.includes('payments') && migration.includes('deliveries'), 'detail-row RLS and guarded pending-payment repricing must remain in the backend migration');
assert(migration.includes('p_store_funded_free_delivery'), 'assignment supports store-funded free delivery');
assert(migration.includes('qg_shop_delivery_settings') && migration.includes('qg_shop_update_delivery_settings'), 'backend exposes persistent shop-owned free-delivery settings');
assert(migration.includes('guard_shop_free_delivery_policy'), 'server enforces the saved free-delivery minimum and subsidy cap on each order');
assert(merchant.includes('"qg_shop_delivery_settings"'), 'Native Merchant reads the saved free-delivery policy');
assert(merchant.includes('"qg_shop_update_delivery_settings"'), 'Native Merchant saves the persistent free-delivery policy');
assert(merchant.includes('settingsDraftDirty') && merchant.includes('policyReady'), 'unsaved settings cannot authorize a free-delivery assignment');
assert(merchant.includes('pendingRequestId == null'), 'free-delivery policy edits are locked while a batch receipt is pending');
assert(merchant.includes('minimumOrderAmount') && merchant.includes('maxSubsidyAmount'), 'Native Merchant exposes the minimum order and per-order subsidy cap');

assert(grossSubtotalGpMigration.includes('round(') && grossSubtotalGpMigration.includes('10::numeric/100::numeric'), 'shop assignment validates the owner-approved 10% gross-subtotal snapshot per order');
assert(grossSubtotalGpMigration.includes('execute replace(v_source,v_old_expression,v_new_expression)') &&
  !grossSubtotalGpMigration.includes('create or replace function public.qg_shop_assign_orders'),
  'GP correction patches only the current assignment formula and preserves the live RPC implementation');
assert(grossSubtotalGpMigration.includes("'2114a63a7764f5b248b574473a8f75b8'") &&
  grossSubtotalGpMigration.includes('drop trigger if exists qg_queuego_delivery_gp_snapshot'),
  'GP correction accepts the already-fixed Testing function and handles an absent duplicate trigger');
assert(canonicalGpSource.includes('CREATE OR REPLACE FUNCTION public.orders_set_gp()') &&
  canonicalGpSource.includes("new.fulfillment_vertical='ride'") &&
  canonicalGpSource.includes('public.effective_gp_rate_at') &&
  canonicalGpSource.includes('old.gp_amount/old.subtotal'),
  'the existing Production orders_set_gp trigger remains the sole GP snapshot authority');
assert(backendDeliveryTest.includes("const grossSubtotalGpMigration=read('supabase/migrations/20261212042000_queuego_delivery_gross_subtotal_gp.sql')") &&
  backendDeliveryTest.includes('await db.exec(grossSubtotalGpMigration)') &&
  !backendDeliveryTest.includes('grossSubtotalGpMigration.replace(/do \\$preflight') &&
  backendDeliveryTest.includes("grossSubtotalGpMigration.includes(\"v_new_expression text:='coalesce(v_order.subtotal,0)*10::numeric/100::numeric,2'\")") &&
  backendDeliveryTest.includes('second GP snapshot remains independent at 10% of its subtotal') &&
  backendDeliveryTest.includes('canonical GP keeps DINE_IN/POS GP at zero without changing storefront pricing'),
  'backend PGlite executes the GP fixture derived from the migration and verifies independent per-order snapshots plus POS isolation');
assert(foodDeliveryRuntimeTest.includes("const placed=await checkout(80)") &&
  foodDeliveryRuntimeTest.includes("eq(placed.id,id(80));eq(await state(),'searching_rider')") &&
  foodDeliveryRuntimeTest.includes("eq(replay.replayed,true)") &&
  foodDeliveryRuntimeTest.includes("delivery_assignment_source from public.orders") &&
  foodDeliveryRuntimeTest.includes("'central'"),
  'ordinary checkout preserves central Rider dispatch, central assignment source and idempotent replay');
assert(centralOfferCleanupMigration.includes('delete from public.qg_rider_order_offers') &&
  centralOfferCleanupMigration.includes("new.delivery_assignment_source='merchant'") &&
  centralOfferCleanupMigration.includes("old.status='searching_rider'"),
  'merchant assignment atomically retires only the assigned order central offers');
assert(backendDeliveryTest.includes("20261201050000_shop_managed_assignment_clears_central_offers.sql") &&
  backendDeliveryTest.includes('await db.exec(centralOfferCleanupMigration)') &&
  backendDeliveryTest.includes('The unrelated second-shop central offer must remain untouched.'),
  'backend PGlite verifies stale-offer cleanup while preserving unrelated central offers');assert(migration.includes('qg_merchant_action_receipts'), 'batch assignment must be idempotent');
assert(!/drop\s+table|truncate\s+table|delete\s+from\s+public\.orders/i.test(migration), 'migration must be additive');
assert(!/settlements/i.test(migration), 'no settlement ledger is introduced');

for (const rpc of ['qg_shop_rider_memberships', 'qg_shop_invite_rider', 'qg_shop_revoke_rider', 'qg_shop_assign_orders']) {
  assert(merchant.includes('"' + rpc + '"'), 'Merchant must call canonical RPC ' + rpc);
}
assert(merchant.includes('"p_request_id"'), 'batch retry must carry a stable request id');
assert(merchant.includes('"p_rider_id"'), 'assignment and revocation must be scoped to the existing Rider profile');
assert(merchant.includes('"p_store_funded_free_delivery"'), 'Merchant must explicitly select store-funded free delivery');
assert(merchant.includes('merchantShopDeliveryRequestFingerprint'), 'batch retries must key idempotency to the exact rider/order/funding payload');
assert(merchant.includes('orderIds.distinct().sorted()'), 'batch retry fingerprint must be stable regardless of selection order');
assert(secureStore.includes('Returns null only when no value exists') && secureStore.includes('Never delete unreadable ciphertext automatically'), 'encrypted receipt reads must distinguish absence from corruption and preserve ciphertext');
assert(secureStore.includes('throw IllegalStateException(') && !/prefs\\.edit\\(\\)\\.remove\\("enc:\\$name"\\)/.test(secureStore), 'GCM, key-loss and oversized ciphertext failures must fail closed without deleting the pending receipt');
assert(secureStore.includes('additionalAuthenticatedData(name: String)') &&
  secureStore.includes('cipher.updateAAD(additionalAuthenticatedData(name))') &&
  secureStore.includes('private fun decryptLegacy(value: String)') &&
  secureStore.includes('raw.startsWith("v2:")') &&
  secureStore.includes('val upgraded = encrypt(legacyValue, name)'),
  'AES-GCM ciphertext must be authenticated to its exact entry name, and prior alias-only ciphertext must be durably upgraded before read');
assert(merchant.includes('ข้อมูลคำขอมอบหมายที่เข้ารหัสเสียหาย') && merchant.includes('ข้อมูลคำขอมอบหมายเดิมไม่สมบูรณ์'), 'malformed or invalid secure receipts must block assignment instead of being treated as absent');
assert(merchant.includes('SecurePrivateStringStore') && merchant.includes('MERCHANT_DELIVERY_SECURE_KEY_ALIAS') && merchant.includes('store.put(\"$key.payload\", payload)') && merchant.includes('readMerchantShopDeliveryPending(context, auth.user.id, shop.id)'), 'pending assignment idempotency must be AES-GCM encrypted with an Android Keystore key and survive process recreation');
assert(merchant.includes('if (existingRequestId != null) {') && merchant.includes('pendingPayload ?: run'), 'an unresolved batch must replay the exact saved payload with its original idempotency key');
assert(merchant.includes('One-time migration of an unresolved legacy retry receipt') && merchant.includes('legacy.edit().remove(\"$key.request_id\")'), 'legacy plaintext retry receipts must be migrated to encrypted storage before removal');
const secureReadStart = merchant.indexOf('if (secureRaw != null)');
const secureReadEnd = merchant.indexOf('// One-time migration', secureReadStart);
const secureReadBranch = merchant.slice(secureReadStart, secureReadEnd);
assert(secureReadBranch.includes('clearLegacyMerchantShopDeliveryPending(context, userId, shopId)') &&
  secureReadBranch.indexOf('merchantShopDeliveryRequestPayload(fingerprint)') < secureReadBranch.indexOf('clearLegacyMerchantShopDeliveryPending'),
  'a valid encrypted retry receipt must finish any interrupted legacy plaintext cleanup before replay');
assert(merchant.includes('private fun clearLegacyMerchantShopDeliveryPending') &&
  merchant.includes('remove("$key.request_id").remove("$key.fingerprint").commit()'),
  'legacy plaintext cleanup must be synchronous and shared by migration, secure-read recovery and final receipt clearing');
const legacyInvalidStart = merchant.indexOf('if (requestId == null || fingerprint == null ||');
const legacyInvalidEnd = merchant.indexOf('val payload = JSONObject()', legacyInvalidStart);
const legacyInvalidBranch = merchant.slice(legacyInvalidStart, legacyInvalidEnd);
assert(legacyInvalidStart >= 0 && legacyInvalidEnd > legacyInvalidStart &&
  legacyInvalidBranch.includes('throw IllegalStateException(') &&
  legacyInvalidBranch.includes('retain the evidence and block assignment until QA recovery') &&
  !legacyInvalidBranch.includes('legacy.edit().remove('),
  'partial or malformed legacy receipts must be retained and fail closed, never be erased and treated as absent');
assert(merchant.includes('val requestId = existingRequestId ?: UUID.randomUUID().toString()') && merchant.includes('persistMerchantShopDeliveryPending(context, auth.user.id, shop.id, requestId, fingerprint!!)'), 'a new batch must persist a fresh idempotency key and exact retry payload before RPC');
assert(merchant.includes('pendingRequestId = null') && merchant.includes('pendingRequestFingerprint = null'), 'a successful batch must clear the prior request identity before a new payload is submitted');
assert(merchant.includes('merchantShopDeliveryRequestPayload(pendingRequestFingerprint)'), 'a process-restored pending request must recover its exact rider/order/funding payload');
assert(merchant.includes('if (pendingRequestId == null) {'), 'periodic refresh must preserve the original selection while a receipt is unresolved');
assert(merchant.includes('pendingRequestId == null && eligible'), 'order selection must remain locked until the pending receipt is replayed or resolved');
assert(merchant.includes('ลองยืนยันคำขอเดิม'), 'the Merchant UI must expose an exact-payload retry after an ambiguous network result');
assert(merchant.includes('internal const val MERCHANT_SHOP_DELIVERY_BATCH_LIMIT = 20') && merchant.includes('merchantShopDeliveryBatches(requestId, orderIds)') && merchant.includes('chunked(MERCHANT_SHOP_DELIVERY_BATCH_LIMIT)'), 'Native Merchant must split large selections into retry-safe server batches');
assert(merchant.includes('UUID.nameUUIDFromBytes'), 'each transport chunk must replay with a deterministic idempotency receipt');
assert(merchant.includes('offset=$offset'), 'Native Merchant must paginate unassigned and assigned order reads');
assert(!merchant.includes('selectedOrderIds.intersect(selectableIds).take(20)') && !merchant.includes('selectedOrderIds.size >= (state?.batchLimit'), 'Native Merchant must not impose a 20-order selection cap');
assert(merchant.includes('gpAmount') && merchant.includes('subtotal * 10.0 / 100.0'), 'Merchant UI must display the owner-approved gross-subtotal GP snapshot');
assert(!merchant.includes('subtotal * 10.0 / 110.0') && !merchant.includes('subtotal * 0.10'), 'do not validate gross-subtotal GP using a VAT-inclusive divisor or recompute historical snapshots');
assert(merchant.includes('lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED)'), 'Merchant shop-delivery polling must pause when the app is backgrounded');
assert(merchant.includes('shop.deliveryEnabled'), 'existing POS Delivery opt-in remains authoritative');
assert(merchant.includes('paymentCanBeRepriced'), 'free delivery is limited to unsettled orders');
assert(/storeFundedFreeDelivery by remember\(auth\.user\.id, shop\.id\) \{ mutableStateOf\(false\) \}/.test(merchant), 'store-funded free delivery must require explicit merchant opt-in by default');
assert(merchant.includes('merchant_delivery_subsidy_amount'), 'Merchant report reads per-order subsidy snapshots');
assert(merchantApp.includes('"shop-delivery" -> shop?.let { MerchantShopDeliveryScreen(auth, it) }'), 'Merchant screen must reuse authenticated native navigation');
assert(merchantApp.includes('MerchantMenuTile("ไรเดอร์ของร้าน"'), 'Merchant dashboard must expose the delivery console');

assert(riderApi.includes('"qg_rider_shop_invitations"'), 'Queue Rider must read invitations through the canonical RPC');
assert(riderApi.includes('"qg_rider_shop_memberships"'), 'Queue Rider must read own shop names and membership states through the scoped roster RPC');
assert(riderApi.includes('riderShopMembershipsFromRows('), 'Queue Rider must normalize the scoped roster with the tested fail-closed parser');
assert(!riderApi.includes('/rest/v1/shop_rider_memberships?select=shop_id,status'), 'Rider must not depend on direct membership REST reads for its roster');
assert(!riderApi.includes('/rest/v1/shop_profiles?select=id,shop_name'), 'Rider must not depend on shop_profiles SELECT access to render shop labels');
assert(riderApi.includes('"qg_rider_shop_invitation_action"'), 'Queue Rider must accept or reject the exact membership invitation');
assert(riderApi.includes('delivery_assignment_source=eq.merchant'), 'Rider profile list must query only merchant-assigned work');
assert(riderApi.includes('membershipEntries.associate { it.shopId to it.shopName }'), 'Rider must retain all own membership labels, including revoked, for already-assigned deliveries');
assert(riderApi.includes('membershipEntries.filter { it.status == "accepted" }'), 'only accepted memberships are shown as active shops');
assert(riderApi.includes('&offset=$offset'), 'Rider profile must paginate its RLS-scoped assigned queue');
assert(riderApi.includes('rider_id=eq.'), 'Rider order read must be filtered to the authenticated Rider profile');
assert(riderUi.includes('RiderShopDeliverySection('), 'existing Queue Rider profile must host invitations');
assert(riderUi.includes('onInviteAction') && riderUi.includes('order.shopName'), 'Rider UI must show scoped invitations and assigned store orders');
assert(riderUi.includes('เปิดหน้าจัดส่ง Queue Rider'), 'assigned work must reuse existing Queue Rider navigation');
const activeQueueStart = riderApi.indexOf('val activeRows = requestArray(');
const activeQueueEnd = riderApi.indexOf('// NEXT is displayed separately', activeQueueStart);
const activeQueue = activeQueueStart >= 0 && activeQueueEnd > activeQueueStart
  ? riderApi.slice(activeQueueStart, activeQueueEnd)
  : '';
assert(activeQueue.includes('&rider_id=eq." + enc(profileId)') && !activeQueue.includes('delivery_assignment_source=eq.central'), 'existing Queue Rider home must continue using the same Rider-scoped active-order queue for central and merchant assignments');
assert(riderProfile.includes('RiderShopDeliverySection('), 'Rider profile must render the existing-app delivery section');
assert(riderProfile.includes('lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED)'), 'Rider shop delivery polling must pause when the app is backgrounded');
assert(riderUi.includes('RiderInviteCards(') && riderLaundryUi.includes('RiderInviteCards('), 'Laundry and shop-managed delivery must share one Queue Rider invitation UI component');
assert(riderLaundryUi.includes('RiderLaundryInvites(') && riderLaundryUi.includes('RiderInviteCardModel'), 'existing Laundry invitations must delegate to the shared invitation component');

for (const source of [merchant, merchantApp, riderApi, riderUi, riderProfile]) {
  assert(!/WebView/i.test(source), 'Native feature must not introduce WebView');
}
for (const legacyRpc of [
  'queuego_shop_delivery_state',
  'queuego_shop_delivery_invite',
  'queuego_shop_delivery_assign',
  'queuego_shop_delivery_revoke'
]) {
  assert(!merchant.includes(legacyRpc) && !riderApi.includes(legacyRpc), 'do not call the competing duplicate backend RPC ' + legacyRpc);
}

console.log('Native merchant-managed delivery canonical integration: PASS');
