/* UI policy mirrors backend context. It never grants backend authority. */
(()=>{'use strict';
let context=null,actor=null,sequence=0,lastSignature=null;
const baseRoute=window.qtRouteRender,baseMenu=window.qgAdminMenuItems,baseSection=window.qgAdminSection;
const user=()=>currentUser();
const scope=()=>location.hash.slice(1).split('/')[0]||'login';
const same=(id,seq,page)=>user()?.id===id&&sequence===seq&&scope()===page;
const escape=value=>escapeHtml(String(value??''));
window.qgAdminCanRoute=function(page,tab=''){
 if(!context||actor!==user()?.id)return false;
 if(context.role==='legacy'||context.role==='owner')return true;
 if(context.role==='administrator')return page!=='admin-access'&&tab!=='qt-sec-permissions';
 // Only migrated data adapters are enabled. Keep limited enrollment gated until all are ready.
 return (page==='admin-support'&&context.permissions.includes('support.view'))||(page==='admin-pricing'&&context.permissions.includes('pricing.view'))||(page==='admin-credit'&&context.permissions.includes('credit.view'))||(page==='admin-dispatch'&&context.permissions.includes('dispatch.view'))||(page==='admin-system'&&context.permissions.includes('settings.view'))||(page==='admin-governance'&&tab==='qt-sec-audit'&&context.permissions.includes('audit.view'))||(page==='admin-cash'&&context.permissions.includes('reports.view'))||(page==='admin-rider-review'&&context.permissions.includes('documents.view'))||page==='admin'||(page==='admin-orders'&&context.permissions.includes('orders.view'))||(page==='admin-governance'&&context.permissions.includes('accounts.view')&&['','qt-sec-overview','qt-sec-users','qt-sec-shops','qt-sec-delivery','qt-sec-approval','qt-sec-security'].includes(tab));
};
window.qgAdminIsLimited=()=>context?.role==='limited'&&actor===user()?.id;
window.qgAdminHasPermission=function(permission){if(!context||actor!==user()?.id)return false;if(context.role==='limited')return context.permissions.includes(permission);return !permission.startsWith('administrators.')||context.role==='owner';};
window.qgAdminMenuItems=()=>baseMenu().filter(([, ,page,tab])=>qgAdminCanRoute(page,tab));
window.qgAdminSection=function(tab){if(context?.role==='limited'){sessionStorage.setItem('qt_admin_active_tab',tab);if(scope()==='admin-governance')router();else navigate('admin-governance');return;}if(!qgAdminCanRoute('admin-governance',tab)){navigate('admin-governance');return;}return baseSection(tab);};
function purge(){
 window.qgAdminClearPendingAccountCommands?.();
 if(window.qgAdminResetAuthorization)window.qgAdminResetAuthorization();else window.qgAdminClearReadCache?.();
 document.querySelectorAll('.qg-v22-admin-modal,.qg-admin-detail').forEach(node=>node.remove());
 const own=user();if(typeof qtResetCache==='function'){qtResetCache();if(own)QT_DB_CACHE.qt_users=[own];}
}
function denied(message){layout('สิทธิ์ผู้ดูแล','<section class="card"><h2>ยังเปิดหน้านี้ไม่ได้</h2><p role="alert">'+escape(message)+'</p><button type="button" id="qg-permission-retry">ตรวจสิทธิ์อีกครั้ง</button><button type="button" onclick="qgAdminSwitchAccount()">เปลี่ยนบัญชี</button></section>');document.getElementById('qg-permission-retry').onclick=()=>router();}
window.qtRouteRender=async function(){
 const current=user(),page=scope(),seq=++sequence;
 if(current?.type!=='admin'||current?.status!=='approved'){context=null;actor=null;lastSignature=null;window.QG_ADMIN_ROUTE_READY=false;return baseRoute();}
 const id=current.id;window.QG_ADMIN_ROUTE_READY=false;
 document.getElementById('app').innerHTML='<main class="qt-main"><p role="status">กำลังตรวจสิทธิ์ผู้ดูแล…</p></main>';
 try{
  const token=await qtGetAccessToken();if(!same(id,seq,page))return;if(!token)throw Error('กรุณาเข้าสู่ระบบใหม่');
  const fresh=await qtSupabaseTable('rpc/qg_admin_access_context',{method:'POST',accessToken:token,body:{}});
  if(!same(id,seq,page))return;
  if(fresh?.user_id!==id||fresh.status!=='active'||!['legacy','owner','administrator','limited'].includes(fresh.role)||!Array.isArray(fresh.permissions))throw Error('Backend ไม่ยืนยันสิทธิ์ของบัญชีนี้');
  const signature=JSON.stringify([id,fresh.role,fresh.status,[...fresh.permissions].sort()]);
  if(lastSignature!==null&&lastSignature!==signature)purge();
  context=fresh;actor=id;lastSignature=signature;
  if(!qgAdminCanRoute(page,page==='admin-governance'?qtAdminCurrentSection():'')){purge();denied(fresh.role==='limited'?'หน้านี้ยังไม่มีส่วนอ่านข้อมูลที่รองรับสิทธิ์จำกัด หรือบัญชีไม่มีสิทธิ์ที่จำเป็น':'บัญชีนี้ไม่มีสิทธิ์จัดการผู้ดูแล');return;}
  if(fresh.role==='limited'&&page==='admin'){
   layout('พื้นที่ทำงานผู้ดูแล','<section class="card"><p>แสดงเมนูตามสิทธิ์ที่ Backend ยืนยันแล้ว</p><p>หมวดอื่นยังไม่เปิดให้ผู้ดูแลจำกัดสิทธิ์ จนกว่าส่วนอ่านและคำสั่งของหมวดนั้นจะตรวจครบ</p>'+(fresh.permissions.includes('support.view')?'<p><a href="#admin-support">ช่วยเหลือและรายงานแชต</a></p>':'')+(fresh.permissions.includes('settings.view')?'<p><a href="#admin-system">สถานะระบบ</a></p>':'')+(fresh.permissions.includes('audit.view')?'<p><button type="button" onclick="qgAdminSection(\'qt-sec-audit\')">ประวัติการทำงาน</button></p>':'')+(fresh.permissions.includes('pricing.view')?'<p><a href="#admin-pricing">ราคา / Express และ Ride</a></p>':'')+(fresh.permissions.includes('credit.view')?'<p><a href="#admin-credit">เครดิตร้านค้า / Rider</a></p>':'')+(fresh.permissions.includes('dispatch.view')?'<p><a href="#admin-dispatch">Dispatch</a></p>':'')+(fresh.permissions.includes('reports.view')?'<p><a href="#admin-cash">รายงานเงินสด Delivery</a></p>':'')+(fresh.permissions.includes('accounts.view')?'<p><a href="#admin-governance">สมาชิกและการอนุมัติ</a></p>':'')+(fresh.permissions.includes('orders.view')?'<a href="#admin-orders">ดูออร์เดอร์</a>':'<p>ยังไม่มีหมวดที่เปิดใช้งานได้สำหรับสิทธิ์นี้</p>')+'</section>');return;
  }
  if(fresh.role==='limited'&&page==='admin-support')return qgRenderScopedSupport();
  if(fresh.role==='limited'&&page==='admin-pricing')return qgRenderScopedPricing();
  if(fresh.role==='limited'&&page==='admin-governance'&&qtAdminCurrentSection()==='qt-sec-audit')return qgRenderScopedAudit();
  if(fresh.role==='limited'&&page==='admin-governance')return qgRenderScopedAccounts(fresh,qtAdminCurrentSection());
  window.QG_ADMIN_ROUTE_READY=fresh.role!=='limited';
  return await baseRoute();
 }catch(error){if(!same(id,seq,page))return;context=null;actor=null;lastSignature=null;purge();denied('ตรวจสิทธิ์ไม่สำเร็จ: '+error.message);}
};
let checkingContext=false;
async function recheckContext(){
 const id=user()?.id,seq=sequence;if(checkingContext||user()?.type!=='admin'||document.visibilityState==='hidden')return;
 checkingContext=true;
 try{const token=await qtGetAccessToken();if(!token)throw Error('กรุณาเข้าสู่ระบบใหม่');const fresh=await qtSupabaseTable('rpc/qg_admin_access_context',{method:'POST',accessToken:token,body:{}});if(user()?.id!==id||seq!==sequence)return;
 const signature=JSON.stringify([fresh?.user_id,fresh?.role,fresh?.status,[...(fresh?.permissions||[])].sort()]);
 if(signature!==lastSignature){context=null;actor=null;purge();router();}
 }catch(error){if(user()?.id===id&&seq===sequence){context=null;actor=null;lastSignature=null;purge();router();}}
 finally{checkingContext=false;}
}
window.addEventListener('focus',recheckContext);
document.addEventListener('visibilitychange',recheckContext);
// Preserve unchanged drafts; a changed/revoked context purges cached data and open modals.
window.setInterval(recheckContext,45000);
window.addEventListener('storage',event=>{if(event.key!==QT_ADMIN_SESSION_KEY)return;context=null;actor=null;lastSignature=null;sequence++;window.QG_ADMIN_ROUTE_READY=false;purge();router();});
})();
