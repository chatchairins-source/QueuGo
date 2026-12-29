const fs=require('fs'),vm=require('vm'),assert=require('assert'),{JSDOM}=require('jsdom');
const read=p=>fs.readFileSync(p,'utf8');
(async()=>{
const dom=new JSDOM('<div id="qg-service-banner-manager"></div>',{url:'https://example.org'}),w=dom.window;
let server={key:'service_banners',value:{food:{title:'อาหารเดิม',active:true}},updated_at:'2026-12-29T00:00:00Z'},conflict=false;
const messages=[];w.toast=x=>messages.push(x);w.confirm=()=>true;w.qtGetAccessToken=async()=> 'fixture-admin';
w.qtSupabaseTable=async(path,opts={})=>{
 if(!opts.method)return [structuredClone(server)];
 assert.equal(opts.method,'PATCH');assert(path.includes('updated_at=eq.'));
 if(conflict)return [];
 server={...server,...structuredClone(opts.body)};return[structuredClone(server)];
};
const ctx=vm.createContext(w);ctx.window=w;ctx.document=w.document;ctx.setTimeout=()=>{};
vm.runInContext(read('admin/android-banner-pages.js'),ctx);vm.runInContext(read('admin/admin-service-banners.js'),ctx);
await w.qgAdminLoadServiceBanners();
w.qgAdminSelectBannerGroup('customer');
assert(w.document.querySelector('#qg-banner-page').textContent.includes('Express'));
w.qgAdminSelectBannerPage('android_customer_express');
let field=id=>w.document.getElementById(id);
field('qg-service-title-android_customer_express').value='ประกาศส่งด่วน';
field('qg-service-active-android_customer_express').checked=true;
field('qg-service-inherit-android_customer_express').checked=false;
server.value.unrelated={preserved:true}; // another page changed after loading editor
await w.qgAdminSaveServiceBanner('android_customer_express');
assert.equal(server.value.android_customer_express.title,'ประกาศส่งด่วน');assert.equal(server.value.android_customer_express.inherit,false);
assert(server.value.unrelated.preserved);assert.equal(server.value.food.title,'อาหารเดิม');
conflict=true;field('qg-service-title-android_customer_express').value='ยังไม่บันทึก';
await w.qgAdminSaveServiceBanner('android_customer_express');assert.equal(server.value.android_customer_express.title,'ประกาศส่งด่วน');assert(messages.at(-1).includes('โหลดใหม่'));
conflict=false;await w.qgAdminClearServiceBanner('android_customer_express');assert.equal(server.value.android_customer_express.inherit,true);
for(const role of ['customer','merchant','rider']){
 const activity=read(`native-android/${role}/src/main/java/com/queuego/${role}/MainActivity.kt`);
 assert(activity.includes(`QgPageBannerHost("${role}")`));
 assert(w.QG_ANDROID_BANNER_PAGES[role].default);
}
const host=read('native-android/shared/src/main/java/com/queuego/shared/QgPageBanners.kt');
assert(host.includes('repeatOnLifecycle(Lifecycle.State.STARTED)'));assert(host.includes('delay(30_000L)'));
assert(host.includes('key=eq.service_banners&limit=1'));assert(!/LocalStorage|service_role/.test(host));
assert(read('admin/index.html').indexOf('android-banner-pages.js')<read('admin/index.html').indexOf('admin-service-banners.js'));
for(const file of ['CustomerHomeBanner.kt','CustomerServiceCategory.kt'])assert(read(`native-android/customer/src/main/java/com/queuego/customer/${file}`).includes('qgManagedPageBannerVisible()'));
console.log('Android page banners: actual Admin DOM save/hide/inherit, concurrent conflict, preserve other keys, three root hosts and foreground refresh PASS; physical device NOT TESTED');
})().catch(e=>{console.error(e);process.exit(1)});
