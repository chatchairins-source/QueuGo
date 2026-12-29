'use strict';
const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const read=p=>fs.readFileSync(p,'utf8');const shared='native-android/shared/src/main/java/com/queuego/shared/';
const sw=read(shared+'QgSwitch.kt');
assert(sw.includes('width = 46.dp, height = 28.dp')&&sw.includes('.size(22.dp)'));
assert(sw.includes('minWidth = 48.dp, minHeight = 48.dp')&&sw.includes('role = Role.Switch'));
assert(sw.includes('if (checked) QgRed')&&sw.includes('enabled = available')&&sw.includes('onCheckedChange?.invoke(it)'));
assert(!sw.includes('mutableStateOf(checked)')&&!sw.includes('.scale('));
function files(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):e.name.endsWith('.kt')?[path.join(dir,e.name)]:[])}
let controls=0;for(const role of ['customer','merchant','rider'])for(const p of files('native-android/'+role+'/src/main/java')){const s=read(p);assert(!/\bSwitch\(/.test(s),p+' must use the shared switch');controls+=(s.match(/QgSwitch\(/g)||[]).length;}
assert.equal(controls,12);
const map=read('native-android/rider-navigation-map/src/main/java/com/queuego/ridernavigationmap/RiderNavigationMap.kt');
assert(map.includes('arrowBitmap.density = context.resources.displayMetrics.densityDpi'));
assert(map.includes('riderPuckArrowPixels(context.resources.displayMetrics.density)')&&map.includes('circleRadius(RIDER_PUCK_RADIUS_DP)'));
assert(map.includes('iconSize(1f)')&&map.includes('iconRotate(Expression.get("bearing"))')&&map.includes('interpolateRiderPuckBearing('));
const products=read('native-android/merchant/src/main/java/com/queuego/merchant/MerchantProductsScreen.kt');
assert(products.includes('.weight(1f).fillMaxWidth()')&&!products.includes('.align(Alignment.BottomCenter)'));
assert(products.includes('Modifier.size(52.dp)')&&products.includes('maxLines = 2')&&products.includes('QgSwitch('));
const pos=read('native-android/merchant/src/main/java/com/queuego/merchant/MerchantPosScreen.kt');
assert(pos.includes('icon = "utensils"')&&pos.includes('icon = "bag"')&&!/[🍽🛍🛵🖨]/u.test(pos));
for(const role of ['customer','merchant','rider']){
 const s=read('native-android/'+role+'/src/main/java/com/queuego/'+role+'/QueueGo'+role[0].toUpperCase()+role.slice(1)+'App.kt');
 assert(s.includes('.consumeWindowInsets(insets).imePadding()'));
}
console.log('Native compact UI: shared controlled '+controls+' switches, density metadata, product footer flow, standard POS icons and preserved Scaffold inset consumption PASS; device rendering NOT TESTED');
