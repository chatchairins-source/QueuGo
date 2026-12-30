const fs=require('node:fs'),assert=require('node:assert/strict');
const s=fs.readFileSync('supabase/migrations/20261230225314_express_shopless_order_hours_guard.sql','utf8');
assert.match(s,/md5\(def\)\s*<>\s*'c31d77a36da889b7c600d18f5854fb34'/);
assert.match(s,/new\.order_type='service' and new\.fulfillment_vertical='express' and new\.shop_id is null/);
assert.match(s,/if new\.fulfillment_vertical='ride' or \(new\.order_type='service'/);
assert.match(s,/execute replace\(def,old_guard/);
console.log('Express shop guard: narrow scope and source drift checks PASS');
