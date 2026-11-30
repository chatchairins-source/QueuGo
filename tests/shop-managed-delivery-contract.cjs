const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = p => fs.readFileSync(p, "utf8");

const migration = read("supabase/migrations/20261130121700_shop_managed_delivery_v1.sql");
const merchantApi = read("native-android/merchant/src/main/java/com/queuego/merchant/MerchantShopDeliveryScreen.kt");
const merchantApp = read("native-android/merchant/src/main/java/com/queuego/merchant/QueueGoMerchantApp.kt");
const riderApi = read("native-android/rider/src/main/java/com/queuego/rider/QueueGoApi.kt");
const riderUi = read("native-android/rider/src/main/java/com/queuego/rider/RiderShopDelivery.kt");
const riderProfile = read("native-android/rider/src/main/java/com/queuego/rider/RiderProfileScreen.kt");

for (const table of ["shop_rider_memberships", "shop_delivery_assignments"]) {
  assert(migration.includes("create table if not exists public." + table), "missing additive table " + table);
  assert(migration.includes("alter table public." + table + " enable row level security"), "RLS must be enabled on " + table);
}
for (const fn of [
  "queuego_shop_delivery_state",
  "queuego_shop_delivery_invite",
  "queuego_shop_delivery_invite_action",
  "queuego_shop_delivery_revoke",
  "queuego_shop_delivery_assign"
]) {
  assert(migration.includes("create or replace function public." + fn), "missing RPC " + fn);
  assert(migration.includes("grant execute on function public." + fn), "missing authenticated grant for " + fn);
}
assert.match(migration, /cardinality\(p_order_ids\)[\s\S]{0,160}between 1 and 20/i, "batch assignment must be capped at 20");
assert.match(migration, /gp_rate_snapshot[\s\S]{0,160}0\.1000/i, "GP rate must be snapshotted per order at 10%");
assert.match(migration, /round\(coalesce\(o\.subtotal,0\)\*0\.10,2\)/i, "GP must be calculated per order, not aggregated");
assert.match(migration, /coalesce\(o\.delivery_fee,0\)=0[\s\S]{0,100}coalesce\(o\.rider_delivery_payout,0\)>0/i, "store-funded free delivery must require zero customer fee and positive shop rider funding");
assert.match(migration, /s\.delivery_enabled is true/i, "new invites and assignments must require Delivery to be enabled");
assert.match(migration, /set_config\('queuego\.v22_transition','rpc',true\)/i, "order assignment must use the existing guarded transition context");
assert.match(migration, /set rider_id=v_rider,[\s\S]{0,120}rider_assigned_at/i, "assignment must preserve READY status for the existing pickup proof flow");
assert.doesNotMatch(migration, /set rider_id=v_rider,status='rider_assigned'/i, "shop assignment must not regress an already READY order");
assert.match(migration, /where m\.rider_id=v_rider and m\.status='pending'/i, "rider invitations must be owner-scoped");
assert.match(migration, /where a\.rider_id=v_rider and o\.rider_id=v_rider/i, "rider delivery list must be scoped to the authenticated rider");
assert.doesNotMatch(migration, /\b(drop\s+table|truncate\s+table|delete\s+from\s+public\.orders)\b/i, "migration must be additive and preserve orders");
assert.doesNotMatch(migration, /insert\s+into\s+public\.(settlements|payments)|update\s+public\.(settlements|payments)/i, "no real financial settlement or payment writes");

assert(merchantApi.includes("queuego_shop_delivery_state"), "Merchant must use the shared shop delivery RPC");
assert(merchantApi.includes("queuego_shop_delivery_invite"), "Merchant must invite existing Queue Rider accounts");
assert(merchantApi.includes("queuego_shop_delivery_revoke"), "Merchant must revoke shop membership");
assert(merchantApi.includes("queuego_shop_delivery_assign"), "Merchant must batch assign through the server");
assert(merchantApi.includes("selectedOrderIds.size >= 20"), "Native Merchant selection must cap a batch at 20");
assert(merchantApi.includes("GP 10%"), "Merchant UI must disclose per-order GP");
assert(merchantApi.includes("ยังไม่มีการตัดเงินจริง"), "Merchant UI must not claim real settlement");
assert(merchantApp.includes('"shop-delivery" -> shop?.let { MerchantShopDeliveryScreen(auth, it) }'), "Merchant route must reuse authenticated app navigation");
assert(merchantApp.includes('MerchantMenuTile("ไรเดอร์ของร้าน"'), "Merchant dashboard must expose the feature");

assert(riderApi.includes("queuego_shop_delivery_state"), "Queue Rider must read scoped shop delivery state");
assert(riderApi.includes("queuego_shop_delivery_invite_action"), "Queue Rider must accept or decline shop invites");
assert(riderProfile.includes("RiderShopDeliverySection("), "Queue Rider profile must host the scoped delivery UI");
assert(riderUi.includes("onInviteAction") && riderUi.includes("order.shopName"), "Queue Rider UI must show invitation and shop-scoped assigned orders");
assert(riderUi.includes("เปิดหน้าจัดส่ง Queue Rider"), "Rider UI must reuse the existing delivery app");

console.log("Native merchant-managed delivery source/security contracts: PASS");
