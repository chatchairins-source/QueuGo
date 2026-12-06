'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');

const read = path => fs.readFileSync(path, 'utf8');
const migration = read('supabase/migrations/20261130112200_shop_managed_delivery_memberships.sql');
const riderRosterMigration = read('supabase/migrations/20261130172314_shop_rider_membership_roster_rpc.sql');
const membershipEpochMigration = read('supabase/migrations/20261201005000_shop_rider_membership_epoch_rls.sql');
const assignmentIdentityMigration = read('supabase/migrations/20261201012000_shop_rider_assignment_identity_immutable.sql');
const canonicalGpSource = read('supabase/migrations/20261017113000_passenger_ride_production_enable.sql');
const fixedQueueGoGpMigration = read('supabase/migrations/20261201054500_queuego_delivery_fixed_ten_percent_gp.sql');
const grossSubtotalGpMigration = read('supabase/migrations/20261201063553_queuego_delivery_gross_subtotal_gp.sql');
const centralOfferCleanupMigration = read('supabase/migrations/20261201050000_shop_managed_assignment_clears_central_offers.sql');
const riderCapacityMigration = read('supabase/migrations/20261201060530_shop_rider_capacity_read_rpc.sql');
const currentShopSelectionMigration = read('supabase/migrations/20261201144154_shop_managed_delivery_current_shop_selection.sql');
const exclusiveModeMigration = read('supabase/migrations/20261202042700_shop_managed_rider_exclusive_mode.sql');
const offeredOrderRlsMigration = read('supabase/migrations/20261202065116_shop_managed_offer_rls_exclusive_guard.sql');
const multiShopMembershipMigration = read('supabase/migrations/20261202122100_shop_managed_multi_shop_rider_memberships.sql');
const backendDeliveryTest = read('tests/shop-managed-delivery.cjs');
const foodDeliveryRuntimeTest = read('tests/food-delivery-flow-runtime.cjs');
const merchant = read('native-android/merchant/src/main/java/com/queuego/merchant/MerchantShopDeliveryScreen.kt');
const merchantApi = read('native-android/merchant/src/main/java/com/queuego/merchant/MerchantApi.kt');
const merchantApp = read('native-android/merchant/src/main/java/com/queuego/merchant/QueueGoMerchantApp.kt');
const riderApi = read('native-android/rider/src/main/java/com/queuego/rider/QueueGoApi.kt');
const riderUi = read('native-android/rider/src/main/java/com/queuego/rider/RiderShopDelivery.kt');
const riderLaundryUi = read('native-android/rider/src/main/java/com/queuego/rider/RiderLaundryUi.kt');
const riderApp = read('native-android/rider/src/main/java/com/queuego/rider/QueueGoRiderApp.kt');
const riderProfile = read('native-android/rider/src/main/java/com/queuego/rider/RiderProfileScreen.kt');
const nativeWorkflow = read('.github/workflows/native-shop-managed-delivery.yml');
const customerWorkflow = read('.github/workflows/native-customer-p0.yml');
const riderReviewWorkflow = read('.github/workflows/rider-android-authenticated-review.yml');
const backendEnvironment = read('native-android/shared/src/main/java/com/queuego/shared/QueueGoBackendEnvironment.kt');
const shopManagedGpWorkflow = read('.github/workflows/shop-managed-gp-canonical-trigger.yml');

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
  'supabase/migrations/20261130172400_shop_managed_delivery_detail_rls.sql',
  'supabase/migrations/20261201005000_shop_rider_membership_epoch_rls.sql',
  'supabase/migrations/20261201012000_shop_rider_assignment_identity_immutable.sql',
  'supabase/migrations/20261017113000_passenger_ride_production_enable.sql',
  'supabase/migrations/20261201054500_queuego_delivery_fixed_ten_percent_gp.sql',
  'supabase/migrations/20261201063553_queuego_delivery_gross_subtotal_gp.sql',
  'supabase/migrations/20261201080000_queuego_delivery_checkout_quote_preview.sql',
  'supabase/migrations/20261201090000_queuego_delivery_checkout_integration.sql',
  'supabase/migrations/20261201103238_queuego_checkout_funded_assignment_guard.sql',
  'supabase/migrations/20261201050000_shop_managed_assignment_clears_central_offers.sql',
  'supabase/migrations/20261201053000_shop_rider_roster_capacity.sql',
  'supabase/migrations/20261201060530_shop_rider_capacity_read_rpc.sql',
  'supabase/migrations/20261201104640_shop_managed_assignment_clears_stale_central_offer_notifications.sql',
  'supabase/migrations/20261201125907_shop_managed_legacy_api_retirement.sql',
  'supabase/migrations/20261201144154_shop_managed_delivery_current_shop_selection.sql',
  'supabase/migrations/20261202042700_shop_managed_rider_exclusive_mode.sql',
  'supabase/migrations/20261202065116_shop_managed_offer_rls_exclusive_guard.sql',
  'supabase/migrations/20261202122100_shop_managed_multi_shop_rider_memberships.sql',
  'tests/shop-managed-delivery.cjs',
  'tests/fixtures/rider-dispatch-schema.cjs',
  'tests/food-delivery-flow-runtime.cjs',
  'tests/native-shop-managed-delivery-contract.cjs',
  '.github/workflows/native-shop-managed-delivery.yml'
];
const pushBlock = eventBlock('push');
const pullRequestBlock = eventBlock('pull_request');
const nativeDeliveryFollowupBranch = 'fix/native-thai-rider-invite-phone-validation-20261202';
const nativeDeliveryIntegrationBranch = 'work/native-merchant-customer-checkout-integration-20261201';
const merchantRiderExclusiveBranch = 'fix/merchant-rider-exclusive-rls-rebased-20261202';
assert(pushBlock.includes(`      - ${nativeDeliveryFollowupBranch}`),
  'Native shop-managed CI must run on the scoped Thai Rider phone-validation follow-up branch');
assert(pushBlock.includes(`      - ${merchantRiderExclusiveBranch}`),
  'Native shop-managed CI must run on the rebased exclusive Rider RLS branch');
assert(pullRequestBlock.includes(`      - ${nativeDeliveryIntegrationBranch}`),
  'Native shop-managed CI must run for pull requests targeting the current Native integration branch');
assert(nativeWorkflow.includes('group: native-shop-managed-delivery-${{ github.event.pull_request.number || github.ref }}'),
  'Native Merchant/Rider CI concurrency must be isolated per PR or branch so unrelated integrations do not cancel each other');
for (const path of watchedPaths) {
  assert.equal(pathCount(pushBlock, path), 1, `Native CI push filter must include ${path} exactly once`);
  assert.equal(pathCount(pullRequestBlock, path), 1, `Native CI pull_request filter must include ${path} exactly once`);
}
const customerPushStart = customerWorkflow.indexOf('  push:');
const customerPullRequestStart = customerWorkflow.indexOf('  pull_request:');
const customerDispatchStart = customerWorkflow.indexOf('  workflow_dispatch:');
assert(customerPushStart >= 0 && customerPullRequestStart > customerPushStart && customerDispatchStart > customerPullRequestStart,
  'Customer P0 workflow must retain separate Push, Pull Request and manual event blocks');
const customerPushBlock = customerWorkflow.slice(customerPushStart, customerPullRequestStart);
const customerPullRequestBlock = customerWorkflow.slice(customerPullRequestStart, customerDispatchStart);
const customerCheckoutPaths = [
  'supabase/migrations/20261201054500_queuego_delivery_fixed_ten_percent_gp.sql',
  'supabase/migrations/20261201063553_queuego_delivery_gross_subtotal_gp.sql',
  'supabase/migrations/20261201080000_queuego_delivery_checkout_quote_preview.sql',
  'supabase/migrations/20261201090000_queuego_delivery_checkout_integration.sql',
  'supabase/migrations/20261201103238_queuego_checkout_funded_assignment_guard.sql'
];
for (const path of customerCheckoutPaths) {
  assert.equal(pathCount(customerPushBlock, path), 1, `Customer P0 push filter must include ${path} exactly once`);
  assert.equal(pathCount(customerPullRequestBlock, path), 1, `Customer P0 pull_request filter must include ${path} exactly once`);
}

const currentShopResolverCount=(currentShopSelectionMigration.match(/join lateral \(\s+select \*\s+from public\.shop_profiles sp\s+where sp\.user_id=u\.id/g)||[]).length;
assert.equal(currentShopResolverCount,7,'all seven shop RPCs resolve the newest non-archived profile before requiring active status');
assert.equal((currentShopSelectionMigration.match(/order by sp\.created_at desc,sp\.id desc/g)||[]).length,14,
  'all seven shop RPCs use the same deterministic creation-time and UUID descending order');
assert(merchantApi.includes('&archived_at=is.null&order=created_at.desc,id.desc&limit=1'),
  'Native Merchant loader uses the same deterministic newest-shop ordering as backend RPCs');
assert(backendDeliveryTest.includes('currentShopSelectionMigration') &&
  backendDeliveryTest.includes('multi-profile') &&
  backendDeliveryTest.includes('newest non-archived pending profile'),
  'isolated PGlite regression covers an owner with multiple active shop profiles and all canonical shop RPCs');
assert(exclusiveModeMigration.includes('shop_rider_memberships') &&
  exclusiveModeMigration.includes('qg_private.rider_work_allows') &&
  exclusiveModeMigration.includes('orders_rider_select'),
  'exclusive merchant Rider mode migration must gate dispatch and order visibility through the canonical membership predicate');
assert(offeredOrderRlsMigration.includes('create or replace function public.qg_has_live_rider_offer') &&
  offeredOrderRlsMigration.includes('public.shop_rider_memberships') &&
  offeredOrderRlsMigration.includes("m.status='accepted'"),
  'the existing offered-order helper fails closed for accepted merchant Rider memberships');
assert(backendDeliveryTest.includes('accepted merchant Rider cannot read a late central/public order through offered-order RLS') &&
  backendDeliveryTest.includes('Rider can read a central offer again after merchant membership revocation'),
  'PGlite verifies late-offer isolation and restores central offer visibility after revocation');
assert(multiShopMembershipMigration.includes('drop index if exists public.shop_rider_memberships_one_accepted_per_rider') &&
  multiShopMembershipMigration.includes('UNIQUE (shop_id, rider_id)') &&
  multiShopMembershipMigration.includes('complete central Rider work before accepting merchant invitation') &&
  multiShopMembershipMigration.includes('qg_private.rider_assigned_order_access') &&
  !multiShopMembershipMigration.includes('Rider already has an accepted merchant shop membership'),
  'existing Queue Riders may accept multiple shop memberships without losing central-work protection');
const multiShopAssignedAccessStart = multiShopMembershipMigration.indexOf('create or replace function qg_private.rider_assigned_order_access');
const multiShopAssignedAccessEnd = multiShopMembershipMigration.indexOf('$function$;', multiShopAssignedAccessStart);
const multiShopAssignedAccessBody = multiShopAssignedAccessStart >= 0 && multiShopAssignedAccessEnd > multiShopAssignedAccessStart
  ? multiShopMembershipMigration.slice(multiShopAssignedAccessStart, multiShopAssignedAccessEnd)
  : '';
assert(multiShopAssignedAccessBody.includes('m.shop_id=o.shop_id') &&
  multiShopAssignedAccessBody.includes("m.status='accepted'") &&
  !multiShopAssignedAccessBody.includes('other.shop_id is distinct from'),
  'Rider assigned-order access is authorized by the matching shop epoch, not blocked by another accepted shop');
assert(backendDeliveryTest.includes('20261202122100_shop_managed_multi_shop_rider_memberships.sql') &&
  backendDeliveryTest.includes('an existing Rider can accept a second shop invitation') &&
  backendDeliveryTest.includes('matching shop assignment remains visible while a second shop membership is accepted') &&
  backendDeliveryTest.includes('a Rider with two accepted shops can read the matching second-shop assignment'),
  'PGlite proves multiple accepted memberships and matching-shop order visibility across both shops');

const gpCurrentShopPath = "supabase/migrations/20261201144154_shop_managed_delivery_current_shop_selection.sql";
assert.equal(shopManagedGpWorkflow.split(`      - '${gpCurrentShopPath}'`).length - 1, 1,
  'canonical GP workflow must watch the current-shop migration exactly once');
assert(shopManagedGpWorkflow.includes("      - 'fix/queuego-clear-stale-central-offer-notifications-20261201'"),
  'canonical GP workflow must run for the current stale-central-offer successor PR base');
assert(shopManagedGpWorkflow.includes("      - 'fix/merchant-rider-action-epoch-guard-20261202'"),
  'canonical GP workflow must run for the exclusive Rider feature integration base');
const shopDeliveryDocs = read('docs/SHOP-MANAGED-DELIVERY.md');
assert(shopDeliveryDocs.includes('## Canonical current-shop resolution — 2026-12-02') &&
  shopDeliveryDocs.includes('QueueGo-Testing as ledger version `20261201144154`') &&
  shopDeliveryDocs.includes('not** been applied to Production'),
  'shop-delivery documentation must distinguish isolated Testing application from Production');


assert(riderReviewWorkflow.includes('QG_DEBUG_BACKEND_URL: https://ddauuodnxnclabevwmgu.supabase.co'), 'Native Debug AABs must use the isolated QueueGo-Testing Supabase origin');
assert(riderReviewWorkflow.includes('QG_DEBUG_BACKEND_PUBLISHABLE_KEY: ${{ secrets.QG_PLAY_TESTING_BACKEND_PUBLISHABLE_KEY }}'), 'Native Debug AABs must use the dedicated Testing publishable key');
assert(riderReviewWorkflow.includes('QG_MAP_SERVICE_BASE_URL: https://queuego-map-testing.onrender.com'), 'Native Debug AABs must use the dedicated Testing map service');
assert(riderReviewWorkflow.includes('config.get("project_info", {}).get("project_id") != "queuego-testing"'), 'Native Debug AABs must reject a non-Testing Firebase project');
assert(riderReviewWorkflow.includes('Retain actual Debug Test AAB binaries separately'), 'validated feature-branch Debug AAB binaries must be retained for QA');
assert(riderReviewWorkflow.includes('queuego-debug-test-aabs-not-for-play-upload-'), 'retained AAB artifact must be explicitly Debug-only');
const skipGuard = riderReviewWorkflow.split('  skip-production-review:')[1].split('  cancel-unsafe-capture:')[0];
const jsonGuardHas = (block, branch) => [...block.matchAll(/fromJSON\('\[([^\n]*?)\]'\)/g)].some(m => JSON.parse('[' + m[1] + ']').includes(branch));
assert(jsonGuardHas(skipGuard, 'work-native-shop-managed-delivery-fixed-gp-stack-20261201') &&
  riderReviewWorkflow.includes("github.event.pull_request.head.ref != 'work-native-shop-managed-delivery-fixed-gp-stack-20261201'"),
  'fixed-GP feature PRs skip Production authenticated capture');
assert(riderReviewWorkflow.includes("github.event.pull_request.head.ref != 'fix/qa-suppress-login-failure-screenshots-20261202'"),
  'preserve the existing isolated screenshot-review branch exclusion when extending the capture guard');

const isolatedReviewBranches = [
  'work/native-customer-store-delivery-quote-20261201',
  'work/native-merchant-customer-checkout-integration-20261201',
  'work/play-testing-merchant-managed-20261202',
  'fix/play-testing-firebase-project-pin-20261202',
  'fix/merchant-rider-exclusive-rls-rebased-20261202',
  'fix/native-shop-rider-invite-country-code-landline-20261202',
  'fix/qa-auth-review-shop-delivery-capture-20261202',
  'fix/qa-suppress-login-failure-screenshots-20261202',
  'fix/native-debug-backend-fail-closed-20261202',
  'fix/native-debug-backend-fail-closed-integration-20261202',
  'fix/play-testing-merchant-multishop-source-sync-20261203'
];
for (const branch of isolatedReviewBranches) {
  assert(jsonGuardHas(skipGuard, branch),
    `PR ${branch} must activate the Production-skip guard`);
  assert(riderReviewWorkflow.includes(`github.event.pull_request.head.ref != '${branch}'`),
    `PR ${branch} must be excluded from Production authenticated capture`);
  assert(riderReviewWorkflow.includes(`github.ref_name != '${branch}'`),
    `manual dispatch on ${branch} must not run Production authenticated capture`);
}
const securityCaptureCancelStart = riderReviewWorkflow.indexOf('  cancel-unsafe-capture:');
const securityCaptureCancelEnd = riderReviewWorkflow.indexOf('  capture:', securityCaptureCancelStart);
const securityCaptureCancelBlock = riderReviewWorkflow.slice(securityCaptureCancelStart, securityCaptureCancelEnd);
const sourceRefGuardStart = riderReviewWorkflow.indexOf('          case "$QG_REVIEW_SOURCE_REF" in');
const sourceRefGuardEnd = riderReviewWorkflow.indexOf('          esac', sourceRefGuardStart);
const sourceRefGuard = riderReviewWorkflow.slice(sourceRefGuardStart, sourceRefGuardEnd);
for (const branch of [
  'fix/native-debug-backend-fail-closed-20261202',
  'fix/native-debug-backend-fail-closed-integration-20261202'
]) {
  assert(jsonGuardHas(securityCaptureCancelBlock, branch),
    `unsafe Production capture must be cancelled for ${branch}`);
  assert(sourceRefGuard.includes(branch),
    `runtime Production-capture guard must reject ${branch}`);
}
assert(riderReviewWorkflow.includes("vars.QG_ALLOW_PRODUCTION_AUTH_REVIEW == 'true'") &&
  riderReviewWorkflow.includes('Require explicit opt-in for Production authenticated capture'),
  'Production authenticated capture is disabled unless an explicit repository variable opt-in is enabled');
assert(riderReviewWorkflow.includes('Reject Production authenticated capture on isolated Native/Play Testing/security refs'),
  'Production capture must fail closed before Firebase or emulator setup on isolated refs');
const captureJobStart = riderReviewWorkflow.indexOf('  capture:');
const captureJob = riderReviewWorkflow.slice(captureJobStart);
const productionCaptureGuardStep = captureJob.indexOf('name: Reject Production authenticated capture on isolated Native/Play Testing/security refs');
const firebaseSetupStep = captureJob.indexOf('name: Prepare native Firebase configs');
const emulatorSetupStep = captureJob.indexOf('name: Boot Android Emulator');
assert(productionCaptureGuardStep >= 0 && firebaseSetupStep > productionCaptureGuardStep &&
  emulatorSetupStep > productionCaptureGuardStep,
  'Runtime Production-capture rejection must execute before Firebase configuration and emulator setup');
assert(riderReviewWorkflow.includes("github.event_name != 'push' ||") &&
  riderReviewWorkflow.includes("contains(join(github.event.head_commit.modified, ','), 'native-android/')"),
  'CI-only push changes must not launch a new Play pack without a fresh app-source Rider candidate');
assert(backendEnvironment.includes('if (url.isEmpty() && key.isEmpty()) {') &&
  backendEnvironment.includes('QUEUEGO_DEBUG_FALLBACK_BACKEND = "http://127.0.0.1:54321"') &&
  backendEnvironment.includes('QUEUEGO_DEBUG_FALLBACK_PUBLISHABLE_KEY') &&
  !backendEnvironment.includes('if (url.isEmpty() && key.isEmpty()) return production'),
  'Debug builds without explicit isolated backend inputs must stay on device loopback and never inherit Production');

assert(read('native-android/shared/src/test/java/com/queuego/shared/QueueGoBackendEnvironmentTest.kt').includes('debugWithoutOverridesUsesFailClosedDeviceLoopback'),
  'Kotlin unit tests verify unconfigured Debug builds use loopback rather than Production');

assert(riderReviewWorkflow.includes('queuego-debug-test-aabs-not-for-play-upload-') && riderReviewWorkflow.includes('Do NOT upload these files to Google Play') && riderReviewWorkflow.includes('if-no-files-found: error'), 'AAB artifact must be labeled and fail closed when a bundle is missing');
assert(riderReviewWorkflow.includes('Remove decoded Testing Firebase configuration') && riderReviewWorkflow.includes('if: always()'), 'temporary Testing Firebase configuration must be removed even after a failed job');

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
assert(riderCapacityMigration.includes('create or replace function public.qg_shop_rider_capacity') &&
  riderCapacityMigration.includes("queuego_rule_numeric('merchant_rider.max_active_orders'") &&
  riderCapacityMigration.includes("queuego_rule_numeric('merchant_rider.max_batch_orders'") &&
  riderCapacityMigration.includes("o.delivery_assignment_source is distinct from 'merchant'"),
  'capacity preview reuses the authoritative configurable active and per-RPC batch limits');
assert(riderCapacityMigration.includes('revoke all on function public.qg_shop_rider_capacity(uuid) from public,anon,authenticated') &&
  riderCapacityMigration.includes('grant execute on function public.qg_shop_rider_capacity(uuid) to authenticated'),
  'capacity preview is authenticated-only and does not expose anonymous order workload');
assert(backendDeliveryTest.includes("20261201060530_shop_rider_capacity_read_rpc.sql") &&
  backendDeliveryTest.includes('owner-scoped capacity preview matches the authoritative active and transport limits') &&
  backendDeliveryTest.includes('another shop cannot inspect a Rider capacity preview') &&
  backendDeliveryTest.includes('central or other-shop active work blocks additional shop-managed assignments'),
  'PGlite verifies capacity values, cross-shop isolation and the central-work block');
assert(merchant.includes('"qg_shop_delivery_settings"'), 'Native Merchant reads the saved free-delivery policy');
assert(migration.includes("'shop_id',v_shop_id"), 'the authoritative shop settings RPC returns the server-resolved shop identity');
const shopScopeGuardCalls = merchant.match(/assertShopScope\(auth, (?:shop\.id|shopId)\)/g) || [];
assert(shopScopeGuardCalls.length >= 6 &&
  merchant.includes('merchantShopDeliveryScopeMatches') &&
  merchant.includes('settings.textOrNull("shop_id")') &&
  merchant.includes('scopeReady = false') &&
  merchant.includes('MerchantShopDeliveryScopeMismatchException') &&
  merchant.includes('if (busy || !scopeReady) return'),
  'Native Merchant fails closed when selected shop and backend RPC current-shop scope differ, including every mutation path');
assert(merchant.includes('"qg_shop_update_delivery_settings"'), 'Native Merchant saves the persistent free-delivery policy');
assert(merchant.includes('settingsDraftDirty') && merchant.includes('policyReady'), 'unsaved settings cannot authorize a free-delivery assignment');
assert(merchant.includes('pendingRequestId == null'), 'free-delivery policy edits are locked while a batch receipt is pending');
assert(merchant.includes('minimumOrderAmount') && merchant.includes('maxSubsidyAmount'), 'Native Merchant exposes the minimum order and per-order subsidy cap');
assert(merchant.includes('"qg_shop_rider_capacity"') &&
  merchant.includes('MerchantShopRiderCapacity') &&
  merchant.includes('capacityAllowsBatch') &&
  merchant.includes('hasActiveOtherWork') &&
  merchant.includes('remainingCapacity'),
  'Native Merchant reads the selected Rider capacity and fails closed when the Rider has no available queue');
assert(merchant.includes('chunked(maxBatchOrders)') &&
  merchant.includes('payload.maxBatchOrders') &&
  merchant.includes('maxBatchOrders = selectedCapacity?.maxBatchOrders'),
  'Native batch chunking follows the server-configured transport limit and persists it for exact retries');
const legacyPayloadStart = merchant.indexOf('internal fun merchantShopDeliveryRequestPayload(');
const legacyPayloadEnd = merchant.indexOf('\ninternal class MerchantShopDeliveryApi', legacyPayloadStart);
const legacyPayloadParser = legacyPayloadStart >= 0 && legacyPayloadEnd > legacyPayloadStart
  ? merchant.slice(legacyPayloadStart, legacyPayloadEnd)
  : '';
assert(legacyPayloadParser.includes('parts.size !in 3..4') &&
  legacyPayloadParser.includes('} else {\n        500\n    }') &&
  legacyPayloadParser.includes('maxBatchOrders = maxBatchOrders'),
  'existing pending three-part idempotency fingerprints remain replayable at their original 500-order chunk size');

assert(grossSubtotalGpMigration.includes('round(') && grossSubtotalGpMigration.includes('10::numeric/100::numeric') &&
  grossSubtotalGpMigration.includes('2e23f5c053df31907d00c29d477aead3'),
  grossSubtotalGpMigration.includes('a394bccf0b423d1840dd2b7f97616ba7'), 'forward-only assignment correction validates 10% of each gross merchandise subtotal');
assert(migration.includes('10::numeric/110::numeric') && fixedQueueGoGpMigration.includes('100+v_rate'), 'already-applied migrations remain immutable; the gross-subtotal basis is a new forward migration');
assert(canonicalGpSource.includes('CREATE OR REPLACE FUNCTION public.orders_set_gp()') &&
  canonicalGpSource.includes("new.fulfillment_vertical='ride'") &&
  canonicalGpSource.includes('public.effective_gp_rate_at') &&
  canonicalGpSource.includes('old.gp_amount/old.subtotal'),
  'the existing Production orders_set_gp trigger remains the sole GP snapshot authority');
assert(fixedQueueGoGpMigration.includes("new.sales_channel='QUEUEGO_DELIVERY'") &&
  fixedQueueGoGpMigration.includes('v_rate:=10::numeric') &&
  fixedQueueGoGpMigration.includes('exactly one enabled canonical orders_set_gp trigger is required') &&
  fixedQueueGoGpMigration.includes('grant execute on function public.orders_set_gp() to service_role'),
  'new QueueGo Delivery orders receive fixed 10% per-order GP through the single canonical trigger');
assert(backendDeliveryTest.includes("const productionGpSource=read('supabase/migrations/20261017113000_passenger_ride_production_enable.sql')") &&
  backendDeliveryTest.includes("const fixedQueueGoGpMigration=read('supabase/migrations/20261201054500_queuego_delivery_fixed_ten_percent_gp.sql')") &&
  backendDeliveryTest.includes("const grossSubtotalGpMigration=read('supabase/migrations/20261201063553_queuego_delivery_gross_subtotal_gp.sql')") &&
  backendDeliveryTest.includes('grossSubtotalGpForPglite') &&
  backendDeliveryTest.includes('fixed QueueGo Delivery GP keeps exactly one canonical trigger') &&
  backendDeliveryTest.includes('fixed QueueGo Delivery GP does not add a parallel trigger') &&
  backendDeliveryTest.includes('fixture disables the dynamic GP rate to prove QueueGo Delivery remains fixed at ten percent') &&
  backendDeliveryTest.includes('exactly one canonical orders_set_gp trigger owns per-order GP snapshots') &&
  backendDeliveryTest.includes('shop-managed delivery does not install a duplicate GP trigger'),
  'backend PGlite verifies the canonical GP trigger and rejects a duplicate delivery trigger');
assert(foodDeliveryRuntimeTest.includes("20261201063553_queuego_delivery_gross_subtotal_gp.sql") &&
  foodDeliveryRuntimeTest.includes("20261017113000_passenger_ride_production_enable.sql") &&
  foodDeliveryRuntimeTest.includes('orders_set_gp_trg') &&
  foodDeliveryRuntimeTest.includes('eq(placed.gp_amount,10)'),
  'ordinary checkout uses the canonical GP trigger and replays an individual 10% snapshot');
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
assert(merchant.includes('rememberSaveable(auth.user.id, shop.id)'), 'pending assignment idempotency must survive Android activity/process recreation');
assert(merchant.includes('if (existingRequestId != null) {') && merchant.includes('pendingPayload ?: run'), 'an unresolved batch must replay the exact saved payload with its original idempotency key');
assert(merchant.includes('val requestId = existingRequestId ?: UUID.randomUUID().toString().also { id ->'), 'a new batch after the prior receipt resolves must receive a fresh idempotency key');
assert(merchant.includes('pendingRequestId = null') && merchant.includes('pendingRequestFingerprint = null'), 'a successful batch must clear the prior request identity before a new payload is submitted');
assert(merchant.includes('merchantShopDeliveryRequestPayload(pendingRequestFingerprint)'), 'a process-restored pending request must recover its exact rider/order/funding payload');
assert(merchant.includes('if (pendingRequestId == null) {'), 'periodic refresh must preserve the original selection while a receipt is unresolved');
assert(merchant.includes('pendingRequestId == null && eligible'), 'order selection must remain locked until the pending receipt is replayed or resolved');
assert(merchant.includes('ลองยืนยันคำขอเดิม'), 'the Merchant UI must expose an exact-payload retry after an ambiguous network result');
assert(merchant.includes('merchantShopDeliveryBatches(requestId, orderIds, maxBatchOrders)') && merchant.includes('normalizedOrderIds.chunked(maxBatchOrders)'), 'Native Merchant must split selections into retry-safe batches using the server-configured per-RPC limit');
assert(merchant.includes('UUID.nameUUIDFromBytes'), 'each transport chunk must replay with a deterministic idempotency receipt');
assert(merchant.includes('offset=$offset'), 'Native Merchant must paginate unassigned and assigned order reads');
assert(!merchant.includes('selectedOrderIds.intersect(selectableIds).take(20)') && !merchant.includes('selectedOrderIds.size >= (state?.batchLimit'), 'Native Merchant must not impose a 20-order selection cap');
assert(merchant.includes('gpAmount') && merchant.includes('subtotal * 10.0 / 100.0'), 'Merchant UI validates 10% of the gross merchandise subtotal per order');
assert(!merchant.includes('subtotal * 10.0 / 110.0'), 'do not apply the inclusive-price divisor to QueueGo Delivery GP');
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
