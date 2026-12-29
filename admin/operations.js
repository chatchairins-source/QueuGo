/* Reuse authoritative Orders, Rider review RPCs, Ride and Credit flows. No client state/financial bypass. */
(()=>{
'use strict';
const qgAdminOpsReadRpc=async(fn,args={})=>{const read=(name,body)=>typeof qgAdminRpcRead==='function'?qgAdminRpcRead(name,body):qtSupabaseRpc(name,body);if(typeof qgAdminIsLimited==='function'&&qgAdminIsLimited()&&['qg_admin_live_counts','qg_admin_notification_health'].includes(fn)){const state=await read('qg_admin_system_state',{});return state?.[fn==='qg_admin_live_counts'?'counts':'health'];}return read(fn,args);};
const can=permission=>typeof qgAdminHasPermission==='function'?qgAdminHasPermission(permission):true;
const permitted=()=>currentUser()?.type==='admin'&&currentUser()?.status==='approved';
const reviewQueues={
 identity:{title:'ยืนยันตัวตน',rpc:'qg_admin_rider_reverification_queue',review:'qg_admin_review_rider_reverification',request:'qg_admin_request_rider_reverification',photo:'selfie_path'},
 inspection:{title:'ตรวจสภาพรถ',rpc:'qg_admin_rider_vehicle_inspection_queue',review:'qg_admin_review_rider_vehicle_inspection',request:'qg_admin_request_rider_vehicle_inspection',photo:'vehicle_photo_path'},
 vehicle:{title:'อนุมัติยานพาหนะ',rpc:'qg_admin_rider_vehicle_queue',review:'qg_admin_review_rider_vehicle',photo:'photo_path'},
 documents:{title:'วันหมดอายุเอกสาร',rpc:'qg_admin_rider_document_queue'}
};
let generation=0,dispatchView='offers';
const reviewOffsets={identity:0,inspection:0,vehicle:0,documents:0},reviewPageSize=50;
const labels={'admin-dispatch':'Dispatch','admin-ride':'Ride · รับส่งผู้โดยสาร','admin-express':'Express · ส่งพัสดุ','admin-laundry':'ฝากซัก','admin-system':'สถานะระบบ','admin-rider-review':'ตรวจเอกสารและยานพาหนะ Rider'};
const qgRiderOnlineBlockStatuses=new Set(['required','pending','rejected']);
function qgRiderOnlineReadiness(kind,row){
 const status=String(row?.status||'').toLowerCase();
 if(kind==='identity'){
  const blocked=qgRiderOnlineBlockStatuses.has(status);
  const detail=blocked?(status==='pending'?'รอ Admin ตรวจยืนยันตัวตน':status==='rejected'?'ยืนยันตัวตนถูกส่งกลับแก้ไข':'ต้องยืนยันตัวตนก่อนเปิดรับงาน'):'ไม่มีสถานะยืนยันตัวตนที่ server ใช้บล็อกการออนไลน์';
  return {blocked,detail};
 }
 if(kind==='inspection'){
  const blocked=qgRiderOnlineBlockStatuses.has(status);
  const detail=blocked?(status==='pending'?'รอ Admin ตรวจสภาพรถ':status==='rejected'?'ตรวจสภาพรถถูกส่งกลับแก้ไข':'ต้องตรวจสภาพรถก่อนเปิดรับงาน'):'ไม่มีสถานะตรวจสภาพรถที่ server ใช้บล็อกการออนไลน์';
  return {blocked,detail};
 }
 if(kind==='vehicle'){
  if(row?.is_selected!==true)return {blocked:false,detail:'รถคันนี้ไม่ใช่รถที่เลือกใช้งาน จึงไม่ใช่ตัวบล็อก online gate'};
  const blocked=status!=='approved'&&row?.legacy_seed!==true;
  return {blocked,detail:blocked?'รถที่เลือกยังไม่ผ่านอนุมัติ':'รถที่เลือกไม่ถูก server guard นี้บล็อก'};
 }
 if(kind==='documents'){
  const today=new Date().toISOString().slice(0,10);
  const expired=[];
  for(const [key,label] of [['national_id_expires_on','บัตรประชาชน'],['driver_license_expires_on','ใบขับขี่'],['vehicle_prb_expires_on','พ.ร.บ. รถที่เลือก']]){
   const value=String(row?.[key]||'');
   if(/^\d{4}-\d{2}-\d{2}$/.test(value)&&value<today)expired.push(label+' '+value);
  }
  return {blocked:expired.length>0,detail:expired.length?'เอกสารหมดอายุ: '+expired.join(' · '):'ไม่มีเอกสารที่หมดอายุและ server ใช้บล็อกการออนไลน์'};
 }
 return {blocked:false,detail:'ไม่มี online gate สำหรับหมวดนี้'};
}
window.qgRenderAdminOperations=function(page){
 if(!permitted())return navigate('login');
 const title=labels[page];if(!title)return;
 layout(title,'<section class="card" id="qg-operations"><div class="row-btns"><button type="button" id="qg-ops-refresh">รีเฟรช</button>'+(can('pricing.view')?'<button type="button" onclick="qgAdminSection(\'qt-sec-settings\')">บริการและราคา</button>':'')+'</div><p role="status" id="qg-ops-status">กำลังโหลดเฉพาะหมวดนี้…</p><div id="qg-ops-body"></div></section>');
 document.getElementById('qg-ops-refresh').onclick=()=>load(page);
 load(page);
};
async function load(page){
 const host=document.getElementById('qg-ops-body'),status=document.getElementById('qg-ops-status'),owner=currentUser()?.id;
 if(!host||!permitted())return;const refresh=document.getElementById('qg-ops-refresh');if(refresh?.disabled)return;if(refresh)refresh.disabled=true;const version=++generation;const alive=()=>version===generation&&host.isConnected&&permitted()&&currentUser().id===owner;
 try{
  if(page==='admin-rider-review'){
   host.innerHTML='<p class="qt-admin-note"><strong>Online readiness จาก server</strong> · หน้านี้อธิบายเฉพาะตัวบล็อกที่ server บังคับจริง: ยืนยันตัวตน, ตรวจสภาพรถ, รถที่เลือก และเอกสารหมดอายุ. Network / Firebase / การแจ้งเตือน / GPS / Google Maps / ปุ่มกลับ QueueGo เป็น device-side และต้องตรวจบนเครื่อง Rider. Ride / Express / Laundry อาจมี gate เฉพาะบริการเพิ่มเติมและห้าม force-enable จากหน้านี้</p><label>งานตรวจ<select id="qg-review-kind">'+Object.entries(reviewQueues).map(([key,q])=>'<option value="'+key+'">'+q.title+'</option>').join('')+'</select></label><div id="qg-review-list"></div>';
   if(can('documents.view')){const licenseButton=document.createElement('button');licenseButton.type='button';licenseButton.textContent='คิวใบขับขี่สาธารณะ';licenseButton.onclick=()=>{if(alive())qgRenderScopedLicenses();};host.prepend(licenseButton);}
   reviewOffsets.identity=0;
   host.querySelector('select').onchange=()=>{const kind=host.querySelector('select').value;reviewOffsets[kind]=0;loadReview(kind,alive)};await loadReview('identity',alive);
  }else if(page==='admin-ride'){
   host.innerHTML='<div id="qg-passenger-controls"></div><div id="qg-service-jobs"></div>';
   await Promise.all([qgRenderPassengerControls(),jobs('ride',host.querySelector('#qg-service-jobs'),alive)]);
  }else if(page==='admin-dispatch'){
   host.innerHTML='<section class="card" id="qg-dispatch-state">กำลังอ่านสวิตช์งานพ่วง…</section><section class="card" id="qg-dispatch-overview">กำลังอ่าน targeted offers…</section><div id="qg-dispatch-orders"></div>';
   await Promise.all([dispatchControls(host.querySelector('#qg-dispatch-state'),alive),dispatchOverview(host.querySelector('#qg-dispatch-overview'),alive),can('orders.view')?jobs(null,host.querySelector('#qg-dispatch-orders'),alive):Promise.resolve()]);
  }else if(page==='admin-system'){
   const summary=await qgAdminOpsReadRpc('qg_admin_live_counts',{});if(!alive())return;host.replaceChildren();
   const p=document.createElement('p');p.textContent='ร้านเปิด '+Number(summary.shops_open||0)+' · Rider ออนไลน์ '+Number(summary.riders_online||0);host.append(p);
   const note=document.createElement('p');note.textContent='จำนวนนี้เป็นสถานะที่บันทึกในระบบ ยังไม่ใช่หลักฐานว่า Push, GPS หรือ worker ทำงานปกติ';host.append(note);
   for(const [key,value]of Object.entries(summary.orders||{})){const line=document.createElement('p');line.textContent=key+' · '+Number(value);host.append(line)}
   const health=document.createElement('section');health.className='card';host.append(health);await notificationHealth(health,alive);
  }else if(page==='admin-laundry'||page==='admin-express'){
   const kind=page==='admin-laundry'?'laundry':'express';
   host.innerHTML='<section class="card" id="qg-service-availability" role="status">กำลังตรวจสถานะเปิดบริการจาก backend…</section><div id="qg-service-jobs"></div>';
   const availability=host.querySelector('#qg-service-availability');
   await Promise.all([serviceAvailability(kind,availability,alive),jobs(kind,host.querySelector('#qg-service-jobs'),alive)]);
  }else await jobs(null,host,alive);
  if(alive())status.textContent='ข้อมูลจากระบบล่าสุด';
 }catch(e){if(alive())status.textContent='ยังโหลดหมวดนี้ไม่ได้: '+e.message+' · ระบบที่ยังไม่เปิดใช้งานต้องผ่าน Release Gate ก่อน';}
 finally{if(refresh?.isConnected)refresh.disabled=false}
}
async function serviceAvailability(kind,host,alive){
 try{
  const enabled=await qgAdminOpsReadRpc('queuego_feature_enabled',{p_feature:kind});
  if(!alive()||!host.isConnected)return;
  if(typeof enabled!=='boolean')throw Error('สถานะบริการไม่ครบ');
  host.textContent=enabled?'เปิดบริการในระบบแล้ว · การรับงานยังขึ้นกับร้านหรือผู้ให้บริการที่พร้อม':'ปิดบริการในระบบ · ตรวจการเปิดบริการและช่วงเวลาที่ตั้งไว้ในบริการและราคา';
  host.dataset.state=enabled?'enabled':'disabled';
 }catch(e){if(alive()&&host.isConnected){host.dataset.state='unknown';host.textContent='ตรวจสถานะเปิดบริการไม่ได้: '+e.message+' · กดรีเฟรชเพื่อลองใหม่';}}
}
async function dispatchControls(host,alive){
 host.dataset.switchDirty='false';host.textContent='กำลังอ่านสวิตช์งานพ่วงจาก Backend…';
 let report;try{report=await qgAdminOpsReadRpc('qg_admin_dispatch_state',{});}catch(error){if(alive()&&host.isConnected)host.textContent='อ่านสถานะงานพ่วงไม่สำเร็จ: '+error.message;throw error;}if(!alive()||!host.isConnected)return;
 if(typeof report?.enabled!=='boolean'){host.textContent='ข้อมูลสวิตช์งานพ่วงไม่ครบ';throw Error('ข้อมูลสวิตช์งานพ่วงไม่ครบ');}host.replaceChildren();
 const title=document.createElement('h3'),state=document.createElement('p');title.textContent='งานพ่วง / ส่งประหยัด';state.id='qg-dispatch-switch-status';state.textContent=report.enabled?'สถานะ Backend: เปิด':'สถานะ Backend: ปิด';host.append(title,state);
 if(!can('dispatch.edit'))return report.enabled;
 const form=document.createElement('form'),label=document.createElement('label'),input=document.createElement('input'),save=document.createElement('button'),note=document.createElement('p'),confirmation=document.createElement('div');input.type='checkbox';input.id='qg-feature-bundle';input.setAttribute('role','switch');input.setAttribute('aria-describedby','qg-dispatch-switch-status');input.checked=report.enabled;label.className='qt-settings-toggle qg-bundle-switch-label';label.append('เปิดงานพ่วง ',input);save.type='submit';save.textContent='ตรวจรายการก่อนบันทึก';note.setAttribute('role','status');form.append(label,save);host.append(form,confirmation,note);
 input.onchange=()=>{host.dataset.switchDirty='true';confirmation.replaceChildren();};form.onsubmit=event=>{event.preventDefault();host.dataset.switchDirty='true';if(!alive()||save.disabled)return;const desired=input.checked;confirmation.replaceChildren();const text=document.createElement('p');text.textContent='ยืนยัน'+(desired?'เปิด':'ปิด')+'งานพ่วงทันที · ยกเลิกเวลาที่ตั้งล่วงหน้าของงานพ่วง · งานที่รับแล้วทำต่อด้วยราคาเดิม';const confirm=document.createElement('button');confirm.type='button';confirm.textContent='ยืนยันบันทึกสวิตช์';confirmation.append(text,confirm);
 confirm.onclick=async()=>{if(!alive()||confirm.disabled)return;confirm.disabled=save.disabled=input.disabled=true;const refresh=document.getElementById('qg-ops-refresh');if(refresh)refresh.disabled=true;let committed=false,errorText='';
 try{const result=await qtSupabaseRpc('queuego_admin_set_saver_enabled',{p_enabled:desired});if(typeof result?.changed!=='boolean'||result.enabled!==desired)throw Error('Backend ยังไม่ยืนยันสถานะ');committed=true;}catch(error){errorText=error.message||'ไม่ทราบผลบันทึก';}
 if(!alive()||!host.isConnected)return;window.qgAdminClearReadCache?.();
 try{const current=await dispatchControls(host,alive);if(!alive()||!host.isConnected)return;const outcome=document.createElement('p');outcome.setAttribute('role','status');outcome.textContent=(committed?'Backend ยืนยันบันทึกแล้ว':'ยังไม่ได้รับคำยืนยันการบันทึก: '+errorText)+' · สถานะล่าสุด: '+(current?'เปิด':'ปิด');host.append(outcome);}catch(error){if(alive()&&host.isConnected)host.textContent=(committed?'บันทึกแล้ว แต่โหลดสถานะล่าสุดไม่ได้: ':'ยังไม่ยืนยันการบันทึกและตรวจสถานะล่าสุดไม่ได้: ')+error.message;}
 if(refresh?.isConnected)refresh.disabled=false;
 };};return report.enabled;
}
async function dispatchOverview(host,alive){
 try{const report=await qgAdminOpsReadRpc('qg_admin_dispatch_overview',{p_limit:100});if(!alive()||!host.isConnected)return;
  if(!report||!Array.isArray(report.offers)||!Array.isArray(report.history)||!Array.isArray(report.bundles))throw Error('ข้อมูล Dispatch ไม่ครบ');
  host.replaceChildren();const label=document.createElement('label'),select=document.createElement('select'),list=document.createElement('div'),stamp=document.createElement('p');label.textContent='สถานะการจัดสรรงาน ';label.append(select);stamp.textContent='อ่านล่าสุด '+new Date(report.as_of).toLocaleString('th-TH')+' · สูงสุด 100 รายการต่อหมวด';
  for(const [key,title]of [['offers','Targeted offers'],['history','ผลตอบรับ / timeout'],['bundles','งานพ่วง']]){const option=document.createElement('option');option.value=key;option.textContent=title+' ('+report[key].length+')';select.append(option)}
  const paint=()=>{list.replaceChildren();for(const row of report[select.value]){const card=document.createElement('article');card.className='card';const text=document.createElement('p');text.textContent=[row.order_id||row.primary_order_id||row.id,row.rider_id,row.outcome||row.status||(row.expired?'หมดเวลาแล้ว':'รอตอบรับ'),row.attempt?'ครั้งที่ '+row.attempt:'',row.expires_at?'หมดเวลา '+new Date(row.expires_at).toLocaleString('th-TH'):''].filter(Boolean).join(' · ');card.append(text);
   const order=row.order_id||row.primary_order_id;if(order&&can('orders.view')){const button=document.createElement('button');button.type='button';button.textContent='รายละเอียดออเดอร์';button.onclick=()=>{if(alive())qgAdminTrace(order)};card.append(button)}list.append(card)}if(!report[select.value].length)list.textContent='ไม่มีรายการในหมวดนี้';};
  select.value=dispatchView;select.onchange=()=>{dispatchView=select.value;paint()};host.append(label,stamp,list);paint();
 }catch(e){if(alive()&&host.isConnected)host.textContent='ตัวอ่าน Dispatch ยังไม่พร้อม: '+e.message;}
}
async function notificationHealth(host,alive){
 host.textContent='กำลังอ่านสถานะคิวแจ้งเตือน…';
 try{const report=await qgAdminOpsReadRpc('qg_admin_notification_health',{});if(!alive()||!host.isConnected)return;
  if(!report||!Array.isArray(report.channels))throw Error('ข้อมูลคิวแจ้งเตือนไม่ครบ');host.replaceChildren();const title=document.createElement('h3'),note=document.createElement('p');title.textContent='คิวแจ้งเตือน';note.textContent='pending/leased รวมงานค้างทั้งหมด · sent/dead เฉพาะ 7 วันล่าสุด · ไม่ใช่หลักฐานว่าเครื่องผู้ใช้ได้รับแล้ว';host.append(title,note);
  for(const row of report.channels){const line=document.createElement('p');line.textContent=row.channel+' · '+row.status+' · '+Number(row.n)+' รายการ · ถึงเวลาลองส่ง '+Number(row.due)+(row.oldest?' · เก่าสุด '+new Date(row.oldest).toLocaleString('th-TH'):'');host.append(line)}
  if(!report.channels.length){const empty=document.createElement('p');empty.textContent='ไม่พบงานค้างหรือรายการในช่วงที่ตรวจ';host.append(empty)}
 }catch(e){if(alive()&&host.isConnected)host.textContent='ตัวอ่านคิวแจ้งเตือนยังไม่พร้อม: '+e.message;}
}
async function jobs(kind,host,alive){
 let cursor=null,history=[],requestVersion=0;
 const table=kind==='laundry'?'laundry_orders':'orders';
 async function read(){
  const version=++requestVersion,requested=cursor;
  const current=()=>alive()&&host.isConnected&&version===requestVersion;
  host.querySelectorAll('button').forEach(b=>b.disabled=true);
  try{
   const token=await qtGetAccessToken();if(!current())return;
   const after=requested?'&or='+encodeURIComponent('(created_at.lt.'+requested.at+',and(created_at.eq.'+requested.at+',id.lt.'+requested.id+'))'):'';
   const query=table+'?select=id,status,created_at'+(kind&&kind!=='laundry'?'&fulfillment_vertical=eq.'+kind:'')+'&order=created_at.desc,id.desc&limit=101'+after;
   const raw=await qtSupabaseTable(query,{accessToken:token});if(!current())return;
   const rows=(Array.isArray(raw)?raw:[]).slice(0,100);host.dataset.jobHistoryPage=String(history.length+1);host.replaceChildren();
   const note=document.createElement('p');note.textContent='หน้า '+(history.length+1)+' · สูงสุด 100 รายการต่อหน้า · '+(kind==='laundry'?'เลือกดูรายละเอียดเพื่ออ่านข้อมูลออเดอร์และประวัติสถานะ':'เปิดรายละเอียดเพื่อดูประวัติและหลักฐาน');host.append(note);
   for(const row of rows){const card=document.createElement('article');card.className='card';const title=document.createElement('b');title.textContent=row.id;const line=document.createElement('p');line.textContent=row.status+' · '+new Date(row.created_at).toLocaleString('th-TH');card.append(title,line);
    if(kind==='laundry'){
     const button=document.createElement('button');button.type='button';button.textContent='ดูรายละเอียดและประวัติ';const detail=document.createElement('div');detail.className='qg-laundry-admin-detail';detail.hidden=true;let loaded=false,busy=false;
     button.onclick=async()=>{
      if(!current()||busy)return;if(loaded){detail.hidden=!detail.hidden;return}busy=true;button.disabled=true;detail.hidden=false;detail.textContent='กำลังโหลดรายละเอียดจากฐานข้อมูล…';
      try{
       const [orders,events]=await Promise.all([
        qtSupabaseTable('laundry_orders?select=id,order_number,status,service_name_snapshot,service_type,pricing_type_snapshot,estimated_quantity,actual_quantity,estimated_kg,actual_kg,estimated_amount,final_amount,estimated_total_amount,final_total_amount,pickup_fee_snapshot,return_fee_snapshot,round_trip_fee_snapshot,delivery_fee_total_snapshot,pickup_address,note,created_at,updated_at&id=eq.'+encodeURIComponent(row.id)+'&limit=1',{accessToken:await qtGetAccessToken()}),
        qtSupabaseTable('laundry_order_events?select=from_status,to_status,actor_role,note,created_at&laundry_order_id=eq.'+encodeURIComponent(row.id)+'&order=created_at.asc,id.asc&limit=100',{accessToken:await qtGetAccessToken()})
       ]);
       if(!current())return;const order=Array.isArray(orders)?orders[0]:null;if(!order)throw Error('ไม่พบออเดอร์หรือบัญชีนี้ไม่มีสิทธิ์อ่าน');detail.replaceChildren();
       const add=(label,value)=>{if(value==null||value==='')return;const p=document.createElement('p');p.textContent=label+' · '+value;detail.append(p)};
       const amount=value=>value==null?null:'฿'+Number(value).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
       add('เลขออเดอร์',order.order_number||order.id);add('บริการ',order.service_name_snapshot||order.service_type);add('สถานะ',order.status);add('จำนวนประมาณ',order.estimated_quantity??order.estimated_kg);add('จำนวนจริง',order.actual_quantity??order.actual_kg);add('ค่าบริการประมาณ',amount(order.estimated_amount));add('ค่าบริการจริง',amount(order.final_amount));add('ยอดรวมประมาณ',amount(order.estimated_total_amount));add('ยอดรวมจริง',amount(order.final_total_amount));add('ค่ารับผ้า',amount(order.pickup_fee_snapshot));add('ค่าส่งคืน',amount(order.return_fee_snapshot));add('ค่ารอบไป-กลับ',amount(order.round_trip_fee_snapshot));add('ค่าจัดส่งรวม',amount(order.delivery_fee_total_snapshot));add('ที่อยู่รับผ้า',order.pickup_address);add('หมายเหตุ',order.note);add('สร้างเมื่อ',order.created_at?new Date(order.created_at).toLocaleString('th-TH'):null);add('แก้ไขล่าสุด',order.updated_at?new Date(order.updated_at).toLocaleString('th-TH'):null);
       const heading=document.createElement('h3');heading.textContent='ประวัติสถานะ';detail.append(heading);const historyRows=Array.isArray(events)?events:[];
       if(!historyRows.length){const empty=document.createElement('p');empty.textContent='ยังไม่มีประวัติสถานะ';detail.append(empty)}else for(const event of historyRows){const p=document.createElement('p');p.textContent=[event.from_status||'เริ่มรายการ',event.to_status,event.actor_role,event.note,event.created_at?new Date(event.created_at).toLocaleString('th-TH'):null].filter(Boolean).join(' · ');detail.append(p)}
       loaded=true;button.textContent='ซ่อนรายละเอียดและประวัติ';
      }catch(error){if(current()){detail.textContent='โหลดรายละเอียดไม่ได้: '+(error.message||error)+' · กดปุ่มเพื่อลองอีกครั้ง';button.textContent='ลองโหลดรายละเอียดอีกครั้ง'}}
      finally{busy=false;if(button.isConnected)button.disabled=false}
     };card.append(button,detail)
    }else{const button=document.createElement('button');button.type='button';button.textContent='รายละเอียดและประวัติ';button.onclick=()=>{if(current())qgAdminTrace(row.id)};card.append(button)}host.append(card)
   }
   if(!rows.length){const p=document.createElement('p');p.textContent='ไม่มีรายการในหมวดนี้';host.append(p)}
   const nav=document.createElement('div');nav.className='row-btns';
   const prev=document.createElement('button');prev.type='button';prev.textContent='ใหม่กว่า';prev.disabled=!history.length;
   prev.onclick=()=>{if(!current()||prev.disabled)return;cursor=history.pop();read()};
   const next=document.createElement('button');next.type='button';next.textContent='เก่ากว่า';next.disabled=!(raw?.length>100&&rows.length);
   next.onclick=()=>{if(!current()||next.disabled)return;const last=rows[rows.length-1];history.push(cursor);cursor={at:last.created_at,id:last.id};read()};
   nav.append(prev,next);host.append(nav);
  }catch(e){if(current()){host.replaceChildren();const p=document.createElement('p'),retry=document.createElement('button');p.textContent='โหลดประวัติไม่ได้: '+e.message;retry.type='button';retry.textContent='ลองอีกครั้ง';retry.onclick=()=>{if(current())read()};host.append(p,retry)}}
 }
 await read();
}
async function loadReview(kind,alive,requestedOffset){
 const q=reviewQueues[kind],host=document.getElementById('qg-review-list');if(!q||!host||!alive())return;
 const offset=Number.isInteger(requestedOffset)?Math.max(0,requestedOffset):Math.max(0,reviewOffsets[kind]||0);reviewOffsets[kind]=offset;host.textContent='กำลังโหลดงานตรวจ…';
 try{
  const report=await qgAdminOpsReadRpc('qg_admin_rider_review_page',{p_kind:kind,p_limit:reviewPageSize,p_offset:offset});
  if(!alive()||!host.isConnected||document.getElementById('qg-review-kind')?.value!==kind)return;
  if(!report||!Array.isArray(report.items))throw Error('ข้อมูลคิวตรวจ Rider ไม่ครบ');
  const rows=report.items;if(!rows.length&&offset>0){reviewOffsets[kind]=Math.max(0,offset-reviewPageSize);return loadReview(kind,alive,reviewOffsets[kind])}
  host.replaceChildren();
  const note=document.createElement('p');note.textContent='แสดงสูงสุด '+reviewPageSize+' รายการต่อหน้า · เริ่มที่รายการ '+(offset+1);host.append(note);
  for(const row of rows){
   const card=document.createElement('article');card.className='card';const title=document.createElement('b');title.textContent=row.rider_name||row.rider_id;const detail=document.createElement('p');detail.textContent=[row.status||'',row.vehicle_plate||'',row.selected_vehicle_plate||'',row.reason||''].filter(Boolean).join(' · ');card.append(title,detail);const readiness=qgRiderOnlineReadiness(kind,row),readinessNode=document.createElement('p');readinessNode.className='qt-admin-note';readinessNode.dataset.onlineReadiness=readiness.blocked?'blocked':'clear';readinessNode.textContent=(readiness.blocked?'บล็อกการออนไลน์ · ':'ไม่บล็อกการออนไลน์จากหมวดนี้ · ')+readiness.detail;card.append(readinessNode);
   const action=(text,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=async()=>{if(!alive()||b.disabled)return;b.disabled=true;try{await fn();if(alive())await loadReview(kind,alive,reviewOffsets[kind])}catch(e){if(alive())toast(e.message)}finally{if(b.isConnected)b.disabled=false}};card.append(b)};
   if(row.rider_id&&can('documents.view'))action('ดูเอกสารสมัคร',()=>qgAdminOpenRiderApplicationDocuments(row.rider_id));
   if(row[q.photo])action('ดูหลักฐาน',()=>qgAdminOpenEvidence(row[q.photo]));
   if(kind==='documents'&&can('documents.edit'))for(const [key,label]of [['national_id','บัตรประชาชน'],['driver_license','ใบขับขี่'],['vehicle_prb','พ.ร.บ.']]){
    const form=document.createElement('form'),labelNode=document.createElement('label'),input=document.createElement('input'),button=document.createElement('button');labelNode.textContent=label;input.type='date';input.value=row[key+'_expires_on']||'';labelNode.append(input);button.type='submit';button.textContent='บันทึกวันหมดอายุ';form.append(labelNode,button);form.onsubmit=async e=>{e.preventDefault();if(!alive()||button.disabled)return;button.disabled=true;try{await qtSupabaseRpc('qg_admin_set_rider_document_expiry',{p_rider_id:row.rider_id,p_document_key:key,p_expires_on:input.value||null,p_vehicle_id:key==='vehicle_prb'?row.selected_vehicle_id:null});if(alive()){toast('บันทึกวันหมดอายุแล้ว');await loadReview(kind,alive,reviewOffsets[kind])}}catch(err){if(alive())toast(err.message)}finally{if(button.isConnected)button.disabled=false}};card.append(form)
   }else if(kind!=='documents'){
    if(q.request&&can('documents.edit'))action('ขอตรวจใหม่',async()=>{const reason=await qgAdminInput({title:'ขอ'+q.title,label:'เหตุผล'});if(reason===null||!alive())return;if(reason.trim().length<3)throw Error('กรุณาระบุเหตุผลอย่างน้อย 3 ตัวอักษร');await qtSupabaseRpc(q.request,{p_rider_id:row.rider_id,p_reason:reason.trim()})});
    if(kind==='vehicle'||row.request_id)for(const [decision,text]of [['approved','อนุมัติ'],['rejected','ส่งกลับแก้ไข']].filter(([decision])=>can('documents.'+(decision==='approved'?'approve':'reject'))))action(text,async()=>{const note=await qgAdminInput({title:text+' · '+q.title,label:'บันทึกผลตรวจ / เหตุผล'});if(note===null||!alive())return;if(note.trim().length<3)throw Error('กรุณาระบุผลตรวจอย่างน้อย 3 ตัวอักษร');await qtSupabaseRpc(q.review,{[kind==='vehicle'?'p_vehicle_id':'p_request_id']:kind==='vehicle'?row.vehicle_id:row.request_id,p_decision:decision,p_note:note.trim()})});
   }host.append(card);
  }
  const nav=document.createElement('div');nav.className='row-btns';
  const prev=document.createElement('button');prev.type='button';prev.textContent='ก่อนหน้า';prev.disabled=offset===0;prev.onclick=()=>{if(alive()&&!prev.disabled){reviewOffsets[kind]=Math.max(0,offset-reviewPageSize);loadReview(kind,alive,reviewOffsets[kind])}};
  const next=document.createElement('button');next.type='button';next.textContent='ถัดไป';next.disabled=!report.more;next.onclick=()=>{if(alive()&&!next.disabled){reviewOffsets[kind]=Number.isInteger(report.next_offset)?report.next_offset:offset+reviewPageSize;loadReview(kind,alive,reviewOffsets[kind])}};
  nav.append(prev,next);host.append(nav);
  if(!rows.length){const empty=document.createElement('p');empty.textContent='ไม่มีรายการตรวจ';host.append(empty)}
 }catch(e){if(alive()&&host.isConnected)host.textContent='โหลดงานตรวจไม่ได้: '+e.message}
}
// Private offer/outbox projections have no client-readable changefeed. Refresh only these visible snapshots.
setInterval(()=>{const page=location.hash.slice(1);if(!document.hidden&&navigator.onLine&&permitted()&&['admin-system','admin-dispatch'].includes(page)&&!document.querySelector('[data-job-history-page]:not([data-job-history-page="1"])')&&document.querySelector('#qg-dispatch-state')?.dataset.switchDirty!=='true')load(page)},60000);
})();
