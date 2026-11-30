(()=> {
'use strict';
const MAX_BATCH=20;
const state={data:null,settings:null,report:[],reportTotals:{},busy:false,loading:false,selectedOrderIds:new Set(),selectedMembershipId:''};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=v=>Number(v||0).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
const object=v=>Array.isArray(v)?(v[0]||{}):(v||{});
async function rpc(name,body={}){
  const accessToken=await qtGetAccessToken();
  if(!accessToken)throw Error('กรุณาเข้าสู่ระบบใหม่');
  return qtSupabaseTable('rpc/'+name,{method:'POST',accessToken,body});
}
function shopUser(){const u=typeof currentUser==='function'?currentUser():null;return u&&u.type==='shop'?u:null}
function toastError(e){const msg=String(e?.message||e||'ดำเนินการไม่สำเร็จ').slice(0,180);if(typeof toast==='function')toast('จัดส่งโดยร้าน: '+msg);else console.error(msg)}
async function load(){
  const [data,settings,report]=await Promise.all([
    rpc('queuego_shop_delivery_state',{}),
    rpc('queuego_shop_delivery_settings',{}),
    rpc('queuego_shop_delivery_report',{})
  ]);
  state.data=object(data);state.settings=object(settings);state.report=Array.isArray(object(report).orders)?object(report).orders:[];state.reportTotals=object(report).totals||{};
  const accepted=(state.data.riders||[]).filter(r=>r.status==='accepted');
  if(!accepted.some(r=>r.membership_id===state.selectedMembershipId))state.selectedMembershipId=accepted[0]?.membership_id||'';
  const ready=new Set((state.data.orders||[]).map(o=>String(o.order_id||o.id)));
  state.selectedOrderIds=new Set([...state.selectedOrderIds].filter(id=>ready.has(id)).slice(0,MAX_BATCH));
}
function eligible(o){
  const s=state.settings||{},subtotal=Number(o.subtotal||0),payout=Number(o.rider_delivery_payout||0);
  return s.free_delivery_enabled===true&&Number(o.delivery_fee||0)===0&&subtotal>=Number(s.minimum_order||0)&&payout>0&&payout<=Number(s.max_subsidy||0);
}
function render(){
  const d=state.data||{},s=state.settings||{},riders=Array.isArray(d.riders)?d.riders:[],orders=Array.isArray(d.orders)?d.orders:[];
  const accepted=riders.filter(r=>r.status==='accepted'),pending=riders.filter(r=>r.status==='pending');
  const assigned=state.report;
  const selected=Number(state.reportTotals.gp_amount??assigned.reduce((sum,o)=>sum+Number(o.gp_amount||0),0)),subsidy=Number(state.reportTotals.shop_delivery_subsidy??assigned.reduce((sum,o)=>sum+Number(o.shop_delivery_subsidy||0),0));
  let html='<div class="qgsd-head"><button type="button" class="qgm-iconbtn" onclick="location.hash=\'#pos\'">← POS</button><div><h2>จัดส่งโดยร้านค้า</h2><small>ใช้บัญชี Queue Rider เดิม · จำกัดสิทธิ์เฉพาะร้านนี้</small></div></div>';
  if(!s.delivery_enabled)html+='<div class="qgsd-alert">ร้านยังไม่ได้เปิด QueueGo Delivery กรุณาเปิด Delivery ในการตั้งค่าร้านก่อน</div>';
  html+='<section class="qgm-card qgsd-card"><h3>ตั้งค่าส่งฟรีโดยร้านรับภาระ</h3><p>กำหนดว่าออเดอร์ส่งฟรีแบบใดที่ร้านยอมรับ และวงเงินค่าส่งสูงสุดที่ร้านรับผิดชอบต่อออเดอร์</p>';
  html+='<label class="qgsd-toggle"><input id="qgsd-free-enabled" type="checkbox" '+(s.free_delivery_enabled?'checked':'')+(s.delivery_enabled?'':' disabled')+'> อนุญาตรับออเดอร์ที่ลูกค้าไม่เสียค่าจัดส่ง โดยร้านรับภาระค่าตอบแทนไรเดอร์</label>';
  html+='<div class="qgsd-grid"><label>ยอดสินค้าขั้นต่ำ (บาท)<input id="qgsd-minimum" type="number" min="0" max="100000" step="0.01" value="'+esc(s.minimum_order??0)+'"></label><label>ร้านรับภาระค่าส่งสูงสุด / ออเดอร์ (บาท)<input id="qgsd-max-subsidy" type="number" min="0.01" max="100000" step="0.01" value="'+esc(s.max_subsidy??0)+'"></label></div>';
  html+='<p class="qgsd-note">ข้อจำกัดความปลอดภัย: หน้านี้รับเฉพาะออเดอร์ที่ระบบสร้างไว้แล้วโดยมีค่าจัดส่งลูกค้าเป็น 0 บาทและมี rider payout มากกว่า 0 เท่านั้น การตั้งค่านี้ไม่เปลี่ยนราคา Checkout, ราคาหน้าร้าน POS หรือยอดชำระ และยังไม่มีการตัดเงินจริง/ชำระเงินจริง</p><button id="qgsd-save-settings" type="button" class="qgm-primary" '+(state.busy?'disabled':'')+'>บันทึกการตั้งค่า</button></section>';
  html+='<section class="qgm-card qgsd-card"><h3>เชิญไรเดอร์ของร้าน</h3><p>กรอกเบอร์โทรของบัญชี Queue Rider ที่สมัครและผ่านการอนุมัติแล้ว เจ้าของร้านสามารถเชื่อมบัญชีไรเดอร์ของตนเองได้ หากมีบัญชี Rider อยู่แล้ว</p><div class="qgsd-invite"><input id="qgsd-phone" inputmode="tel" maxlength="20" placeholder="เบอร์โทร Queue Rider"><button id="qgsd-invite" type="button" class="qgm-primary" '+(state.busy||!s.delivery_enabled?'disabled':'')+'>ส่งคำเชิญ</button></div>';
  html+='<div class="qgsd-riders">'+(riders.length?riders.map(r=>'<article><div><b>'+esc(r.rider_name||'Queue Rider')+'</b><small>'+esc(r.phone||'')+' · '+esc(r.status)+'</small></div><button type="button" class="qgm-outline" data-qgsd-revoke="'+esc(r.membership_id)+'" '+(state.busy?'disabled':'')+'>ยกเลิกสิทธิ์</button></article>').join(''):'<p class="qgsd-empty">ยังไม่มีไรเดอร์ของร้าน</p>')+'</div>';
  html+='</section><section class="qgm-card qgsd-card"><div class="qgsd-section-head"><div><h3>มอบหมายหลายออเดอร์</h3><small>เลือกได้สูงสุด 20 ออเดอร์ต่อชุด · ไรเดอร์ต้องยอมรับคำเชิญและออนไลน์</small></div><span class="qgsd-count">'+state.selectedOrderIds.size+'/'+MAX_BATCH+'</span></div>';
  html+='<label>เลือกไรเดอร์<select id="qgsd-rider" '+(state.busy||!accepted.length?'disabled':'')+'><option value="">เลือกไรเดอร์ที่ยอมรับแล้ว</option>'+accepted.map(r=>'<option value="'+esc(r.membership_id)+'" '+(r.membership_id===state.selectedMembershipId?'selected':'')+'>'+esc(r.rider_name||'Queue Rider')+' · '+esc(r.phone||'')+'</option>').join('')+'</select></label>';
  html+='<div class="qgsd-orders">'+(orders.length?orders.map(o=>{
    const id=String(o.order_id||o.id),ok=eligible(o),checked=state.selectedOrderIds.has(id);
    return '<label class="qgsd-order '+(ok?'':'is-blocked')+'"><input type="checkbox" data-qgsd-order="'+esc(id)+'" '+(checked?'checked':'')+' '+(!ok||state.busy?'disabled':'')+'><span><b>'+esc(o.order_number||id.slice(0,8))+'</b><small>ยอดสินค้า ฿'+money(o.subtotal)+' · ค่าจัดส่งลูกค้า ฿'+money(o.delivery_fee)+' · ร้านจ่ายไรเดอร์ ฿'+money(o.rider_delivery_payout)+'</small><small>'+(ok?'เข้าเกณฑ์ส่งฟรีโดยร้าน':'ไม่เข้าเกณฑ์ตามการตั้งค่าร้าน')+'</small></span></label>';
  }).join(''):'<p class="qgsd-empty">ยังไม่มีออเดอร์ READY ที่ลูกค้าไม่เสียค่าส่งและมีค่าตอบแทนไรเดอร์</p>')+'</div>';
  html+='<button id="qgsd-assign" type="button" class="qgm-primary" '+(state.busy||!s.free_delivery_enabled||!state.selectedMembershipId||state.selectedOrderIds.size<1?'disabled':'')+'>มอบหมาย '+state.selectedOrderIds.size+' ออเดอร์ให้ไรเดอร์</button><p class="qgsd-note">ระบบตรวจสิทธิ์ร้าน/ไรเดอร์และเงื่อนไขทุกออเดอร์ซ้ำที่ Server ก่อนมอบหมาย การยกเลิกสิทธิ์หยุดงานใหม่ แต่ไม่ซ่อนงานที่ไรเดอร์รับไปแล้ว</p></section>';
  html+='<section class="qgm-card qgsd-card"><h3>สรุปบัญชีต่อออเดอร์ใน POS</h3><div class="qgsd-totals"><div><small>GP 10% ตาม snapshot</small><b>฿'+money(selected)+'</b></div><div><small>ร้านรับภาระค่าส่งตาม snapshot</small><b>฿'+money(subsidy)+'</b></div></div>';
  html+='<p class="qgsd-note">ยอดรวมสะสมจาก snapshot ทุกออเดอร์; ตารางแสดงรายการล่าสุดไม่เกิน 200 ออเดอร์ คำนวณ GP 10% แยกทีละออเดอร์ ไม่สร้างบัญชีรับ-จ่ายหรือ settlement ใหม่</p>';
  html+='<div class="qgsd-assigned">'+(assigned.length?assigned.map(o=>'<article><div><b>'+esc(o.order_number||o.order_id)+'</b><small>'+esc(o.rider_name||'Queue Rider')+' · '+esc(o.status||'')+'</small></div><div><b>GP ฿'+money(o.gp_amount)+'</b><small>ร้านออกค่าส่ง ฿'+money(o.shop_delivery_subsidy)+'</small></div></article>').join(''):'<p class="qgsd-empty">ยังไม่มีออเดอร์ที่ร้านมอบหมาย</p>')+'</div></section>';
  window.qtShopLayout('จัดส่งโดยร้าน',html,'shop-profile');
  bind();
}
function bind(){
  document.getElementById('qgsd-save-settings')?.addEventListener('click',saveSettings);
  document.getElementById('qgsd-invite')?.addEventListener('click',invite);
  document.getElementById('qgsd-rider')?.addEventListener('change',e=>{state.selectedMembershipId=e.target.value});
  document.querySelectorAll('[data-qgsd-order]').forEach(el=>el.addEventListener('change',()=>{
    const id=el.dataset.qgsdOrder;
    if(el.checked){if(state.selectedOrderIds.size>=MAX_BATCH){el.checked=false;return toastError('เลือกได้ไม่เกิน 20 ออเดอร์ต่อชุด')}state.selectedOrderIds.add(id)}
    else state.selectedOrderIds.delete(id);
    render();
  }));
  document.querySelectorAll('[data-qgsd-revoke]').forEach(el=>el.addEventListener('click',()=>revoke(el.dataset.qgsdRevoke)));
  document.getElementById('qgsd-assign')?.addEventListener('click',assign);
}
async function refresh(){state.loading=true;try{await load();render()}catch(e){window.qtShopLayout('จัดส่งโดยร้าน','<section class="qgm-card qgsd-card"><h3>โหลดข้อมูลจัดส่งไม่สำเร็จ</h3><p>'+esc(e.message||e)+'</p><button type="button" class="qgm-outline" onclick="qgRenderShopDelivery()">ลองใหม่</button></section>','shop-profile')}finally{state.loading=false}}
async function mutate(action){if(state.busy)return;state.busy=true;try{await action();await load()}catch(e){toastError(e)}finally{state.busy=false;render()}}
async function saveSettings(){
  const enabled=Boolean(document.getElementById('qgsd-free-enabled')?.checked);
  const minimum=Number(document.getElementById('qgsd-minimum')?.value);
  const max=Number(document.getElementById('qgsd-max-subsidy')?.value);
  if(!Number.isFinite(minimum)||minimum<0||minimum>100000)return toastError('ยอดขั้นต่ำไม่ถูกต้อง');
  if(!Number.isFinite(max)||max<0||max>100000||(enabled&&max<=0))return toastError('วงเงินค่าส่งสูงสุดไม่ถูกต้อง');
  await mutate(()=>rpc('queuego_shop_delivery_save_settings',{p_enabled:enabled,p_minimum_order:minimum,p_max_subsidy:max}));
}
async function invite(){
  const phone=String(document.getElementById('qgsd-phone')?.value||'').trim();
  if(phone.replace(/\D/g,'').length<9)return toastError('กรุณากรอกเบอร์โทรบัญชี Queue Rider ให้ครบ');
  await mutate(()=>rpc('queuego_shop_delivery_invite',{p_phone:phone}));
}
async function revoke(id){
  if(!confirm('ยืนยันยกเลิกสิทธิ์ไรเดอร์ของร้าน? งานที่รับไปแล้วจะยังแสดงจนจบงาน'))return;
  await mutate(()=>rpc('queuego_shop_delivery_revoke',{p_membership_id:id}));
}
async function assign(){
  const ids=[...state.selectedOrderIds];
  if(!state.selectedMembershipId||ids.length<1||ids.length>MAX_BATCH)return toastError('เลือกไรเดอร์และออเดอร์ 1–20 รายการ');
  await mutate(()=>rpc('queuego_shop_delivery_assign',{p_membership_id:state.selectedMembershipId,p_order_ids:ids}));
}
window.qgRenderShopDelivery=async function(){
  if(!shopUser()){location.hash='#login';return}
  window.qtShopLayout('จัดส่งโดยร้าน','<section class="qgm-card qgsd-card">กำลังโหลดข้อมูลจัดส่ง...</section>','shop-profile');
  await refresh();
};
})();
