/* Admin team registry. Unverified delegated access is visibly blocked, not cosmetic. */
(()=>{
'use strict';
let state;
const active=()=>currentUser()?.type==='admin'&&currentUser()?.status==='approved';
const e=value=>escapeHtml(String(value??''));
const roles={owner:'เจ้าของระบบ',administrator:'ผู้ดูแลเต็มสิทธิ์ (ไม่จัดการผู้ดูแล)',limited:'ผู้ดูแลจำกัดสิทธิ์',legacy:'Admin เดิม · ยังไม่ระบุเจ้าของ'};
const labels={accounts:'สมาชิกและการอนุมัติ',documents:'เอกสาร Rider',orders:'ออเดอร์',dispatch:'Dispatch / งานพ่วง',credit:'เครดิต',pricing:'ราคา / สวิตช์บริการ',reports:'รายงาน',content:'เนื้อหา / ประกาศ',support:'ช่วยเหลือ',audit:'Audit Log',settings:'ตั้งค่าระบบ',administrators:'ผู้ดูแลและสิทธิ์'};
const actions={view:'ดู',edit:'แก้ไข',approve:'อนุมัติ',reject:'ปฏิเสธ',suspend:'ระงับ',cancel:'ยกเลิก',delete:'ลบ',grant:'เติมเครดิต',export:'ส่งออก',broadcast:'ส่งประกาศ',manage:'จัดการผู้ดูแล'};
const alive=s=>state===s&&active()&&currentUser().id===s.actor&&location.hash.split('/')[0]==='#admin-access'&&document.getElementById('qg-access-rows')?.isConnected;
async function rpc(s,name,body={}){
 if(!alive(s))throw Error('บัญชีหรือหน้าเปลี่ยนแล้ว');
 const accessToken=await qtGetAccessToken();if(!accessToken||!alive(s))throw Error('กรุณาเข้าสู่ระบบใหม่');
 return qtSupabaseTable('rpc/'+name,{method:'POST',accessToken,body});
}
window.qgRenderAdminAccess=function(){
 if(!active())return navigate('login');
 const s=state={actor:currentUser().id,offset:0,version:0,context:null,rows:[],query:'',status:'all'};
 layout('ผู้ดูแลและสิทธิ์','<section class="card"><p id="qg-access-note" role="status">กำลังตรวจสิทธิ์…</p><form id="qg-access-filter"><label>ค้นหาผู้ดูแล<input id="qg-access-query" type="search" maxlength="100"></label><label>สถานะ<select id="qg-access-status"><option value="all">ทั้งหมด</option><option value="active">ใช้งาน</option><option value="suspended">ระงับ</option><option value="revoked">ถอนสิทธิ์</option></select></label><button type="submit">ค้นหา</button></form><button type="button" id="qg-access-add" disabled>เพิ่มผู้ดูแลจากบัญชีเดิม</button><div id="qg-access-rows"></div><div class="row-btns"><button type="button" id="qg-access-prev" disabled>ก่อนหน้า</button><button type="button" id="qg-access-next" disabled>ถัดไป</button></div><div id="qg-access-editor"></div></section>');
 document.getElementById('qg-access-filter').onsubmit=ev=>{ev.preventDefault();s.offset=0;s.query=document.getElementById('qg-access-query').value.trim();s.status=document.getElementById('qg-access-status').value;load(s)};
 document.getElementById('qg-access-prev').onclick=()=>{s.offset=Math.max(0,s.offset-50);load(s)};
 document.getElementById('qg-access-next').onclick=()=>{s.offset+=50;load(s)};
 document.getElementById('qg-access-add').onclick=()=>candidateSearch(s);
 load(s);
};
async function load(s){
 const version=++s.version,note=document.getElementById('qg-access-note'),host=document.getElementById('qg-access-rows');
 const prev=document.getElementById('qg-access-prev'),next=document.getElementById('qg-access-next'),add=document.getElementById('qg-access-add');
 prev.disabled=next.disabled=add.disabled=true;host.replaceChildren();document.getElementById('qg-access-editor').replaceChildren();note.textContent='กำลังโหลดผู้ดูแล…';
 try{
  const context=await rpc(s,'qg_admin_access_context');if(!alive(s)||version!==s.version)return;s.context=context;
  const report=await rpc(s,'qg_admin_access_list',{p_query:s.query,p_status:s.status,p_offset:s.offset});if(!alive(s)||version!==s.version)return;
  if(!Array.isArray(report?.items)||!context?.catalog)throw Error('ข้อมูลผู้ดูแลไม่ครบ');s.rows=report.items.slice(0,50);
  note.textContent=!context.owner_configured?'ยังไม่กำหนดบัญชีเจ้าของระบบ: แสดงรายการได้ แต่ยังเพิ่มหรือเปลี่ยนสิทธิ์ไม่ได้ จนกว่าเจ้าของจะยืนยันบัญชีที่แน่นอน':!context.scoped_enforcement_ready?'ยังไม่เปิดให้เพิ่ม/เปิดใช้งานผู้ดูแลจำกัดสิทธิ์ · ยังระงับหรือถอนสิทธิ์เดิมได้':'โหลดสิทธิ์จาก Backend แล้ว';
  add.disabled=!context.can_manage;
  for(const row of s.rows){const card=document.createElement('article');card.className='card';card.innerHTML='<h3>'+e(row.name||'ไม่มีชื่อ')+'</h3><p>'+e(row.phone||'')+'</p><p>'+e(roles[row.admin_role]||row.admin_role)+' · '+e(row.status)+'</p><small>บัญชี '+e(row.id)+' · รุ่นสิทธิ์ '+e(row.version)+'</small>';
   const detail=document.createElement('button');detail.type='button';detail.textContent=context.can_manage&&row.admin_role!=='owner'?'รายละเอียด / แก้ไข':'รายละเอียดสิทธิ์';detail.onclick=()=>editor(s,row);card.append(detail);host.append(card)}
  if(!s.rows.length)host.textContent='ไม่พบผู้ดูแลตามเงื่อนไข';prev.disabled=s.offset===0;next.disabled=!report.more;
 }catch(error){if(alive(s)&&version===s.version){note.textContent='โหลดผู้ดูแลไม่สำเร็จ: '+error.message;host.replaceChildren();s.context=null;}}
}
function candidateSearch(s){
 if(!alive(s)||!s.context?.can_manage)return;
 const host=document.getElementById('qg-access-editor');host.innerHTML='<h2>เลือกบัญชีผู้ใช้เดิม</h2><form id="qg-access-candidate-form"><label>ชื่อ เบอร์โทร หรือรหัสบัญชี<input id="qg-access-candidate-query" required minlength="3" maxlength="100"></label><button type="submit">ค้นหาบัญชี</button></form><p id="qg-access-candidate-note" role="status"></p><div id="qg-access-candidates"></div>';
 const form=document.getElementById('qg-access-candidate-form'),list=document.getElementById('qg-access-candidates'),note=document.getElementById('qg-access-candidate-note');let version=0;
 form.onsubmit=async ev=>{ev.preventDefault();const current=++version,query=document.getElementById('qg-access-candidate-query').value.trim();note.textContent='กำลังค้นหา…';list.replaceChildren();
  try{const result=await rpc(s,'qg_admin_access_candidates',{p_query:query});if(!alive(s)||current!==version||!list.isConnected)return;if(!Array.isArray(result?.items))throw Error('ข้อมูลบัญชีไม่ครบ');
   note.textContent=result.more?'พบมากกว่า 50 บัญชี กรุณาระบุคำค้นให้เจาะจง':'พบ '+result.items.length+' บัญชี';
   for(const row of result.items.slice(0,50)){const button=document.createElement('button');button.type='button';button.textContent=[row.name,row.phone,row.id].filter(Boolean).join(' · ');button.onclick=()=>editor(s,{...row,admin_role:'limited',permissions:[],version:0,status:'active'});list.append(button)}
  }catch(error){if(alive(s)&&note.isConnected&&current===version)note.textContent='ค้นหาไม่สำเร็จ: '+error.message;}};
}
function editor(s,row){
 if(!alive(s))return;const host=document.getElementById('qg-access-editor'),editable=s.context.can_manage&&row.admin_role!=='owner'&&row.admin_role!=='legacy';
 const catalog=s.context.catalog;host.innerHTML='<h2>'+e(row.name||'รายละเอียดผู้ดูแล')+'</h2><p>บัญชี '+e(row.id)+'</p><p>บทบาท: '+e(roles[row.admin_role]||row.admin_role)+'</p><p>สิทธิ์ที่บันทึก: '+e((row.permissions||[]).join(', ')||'ไม่มีรายการสิทธิ์เฉพาะ')+'</p>';
 if(editable&&!Number.isSafeInteger(row.version)){host.insertAdjacentHTML('beforeend','<p>รุ่นข้อมูลสิทธิ์ไม่ถูกต้อง กรุณาโหลดใหม่</p>');return;}
 if(!editable){host.insertAdjacentHTML('beforeend','<p>บัญชีเจ้าของและ Admin เดิมต้องใช้กระบวนการยืนยันเจ้าของ ไม่สามารถแก้จากแบบฟอร์มนี้</p>');return;}
 host.insertAdjacentHTML('beforeend','<p>ระหว่างเป็น Admin บัญชีนี้จะใช้บทบาทเดิมในแอปไม่ได้ เมื่อถอนสิทธิ์จะคืนบทบาทเดิมโดยเก็บประวัติไว้ ร้านต้องปิดรับออเดอร์และ Rider ต้องออฟไลน์ พร้อมปิดงานค้างก่อนเพิ่มสิทธิ์</p><form id="qg-access-edit"><label>บทบาท<select id="qg-access-role"><option value="limited">ผู้ดูแลจำกัดสิทธิ์</option><option value="administrator">ผู้ดูแลเต็มสิทธิ์ (ไม่จัดการผู้ดูแล)</option></select></label><label>สถานะ<select id="qg-access-state"><option value="active">ใช้งาน</option><option value="suspended">ระงับสิทธิ์ผู้ดูแล</option><option value="revoked">ถอนสิทธิ์ผู้ดูแล</option></select></label><div id="qg-access-permissions"></div><label>เหตุผล<textarea id="qg-access-reason" required minlength="3" maxlength="500"></textarea></label><button type="submit">ตรวจรายการก่อนบันทึก</button></form><div id="qg-access-confirm"></div><p id="qg-access-save-note" role="status"></p>');
 const form=document.getElementById('qg-access-edit'),role=document.getElementById('qg-access-role'),status=document.getElementById('qg-access-state'),permissions=document.getElementById('qg-access-permissions');role.value=row.admin_role;status.value=row.status;
 for(const [section,entries]of Object.entries(catalog)){if(section==='administrators')continue;const field=document.createElement('fieldset'),legend=document.createElement('legend');legend.textContent=labels[section]||section;field.append(legend);for(const action of entries){const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.value=section+'.'+action;input.checked=(row.permissions||[]).includes(input.value);label.append(input,document.createTextNode(actions[action]||action));field.append(label)}permissions.append(field)}
 const sync=()=>{permissions.hidden=role.value!=='limited';document.getElementById('qg-access-confirm').replaceChildren()};role.onchange=sync;sync();
 form.addEventListener('input',()=>document.getElementById('qg-access-confirm')?.replaceChildren());
 form.addEventListener('change',()=>document.getElementById('qg-access-confirm')?.replaceChildren());
 for(const option of status.options)if(option.value!=='active'&&row.version===0)option.disabled=true;
 const statusMode=()=>{const inactive=status.value!=='active';if(inactive){role.value=row.admin_role;permissions.querySelectorAll('input').forEach(c=>c.checked=(row.permissions||[]).includes(c.value));}role.disabled=inactive;permissions.querySelectorAll('input').forEach(c=>c.disabled=inactive);sync();};
 status.onchange=statusMode;statusMode();
 let busy=false,request=null;
 form.onsubmit=ev=>{ev.preventDefault();if(busy)return;const target={p_target_id:row.id,p_role:role.value,p_status:status.value,p_permissions:role.value==='limited'?Array.from(permissions.querySelectorAll('input:checked'),x=>x.value):[],p_expected_version:row.version,p_reason:document.getElementById('qg-access-reason').value.trim()};
  const note=document.getElementById('qg-access-save-note'),confirm=document.getElementById('qg-access-confirm');confirm.replaceChildren();
  if(target.p_role==='limited'&&target.p_status==='active'&&!s.context.scoped_enforcement_ready){note.textContent='ยังบันทึกผู้ดูแลจำกัดสิทธิ์ไม่ได้ จนกว่าการบังคับสิทธิ์ Backend เดิมจะครบ';return;}
  const signature=JSON.stringify(target);if(request?.signature!==signature)request={signature,id:crypto.randomUUID()};
  const text=document.createElement('p');text.textContent='ยืนยันบัญชี '+row.id+' → '+roles[target.p_role]+' / '+target.p_status+' · '+(target.p_permissions.join(', ')||'สิทธิ์เต็มยกเว้นจัดการผู้ดูแล')+' · เหตุผล: '+target.p_reason;const button=document.createElement('button');button.type='button';button.textContent='ยืนยันบันทึกสิทธิ์';confirm.append(text,button);
  button.onclick=async()=>{if(busy||!alive(s))return;busy=true;button.disabled=true;const controls=Array.from(form.elements);controls.forEach(c=>c.disabled=true);note.textContent='กำลังบันทึกกับ Backend…';
   try{const context=await rpc(s,'qg_admin_access_context');if(!context.can_manage)throw Error('สิทธิ์จัดการผู้ดูแลถูกถอนแล้ว');const result=await rpc(s,'qg_admin_access_save',{...target,p_request_id:request.id});if(!alive(s))return;if(result?.user_id!==row.id||result?.status!==target.p_status||!Number.isSafeInteger(result.version))throw Error('Backend ยังไม่ยืนยันผลบันทึก');note.textContent='บันทึกสิทธิ์แล้ว';await load(s);
   }catch(error){if(alive(s)&&note.isConnected)note.textContent='บันทึกไม่สำเร็จ: '+error.message;}finally{busy=false;if(button.isConnected)button.disabled=false;controls.forEach(c=>c.disabled=false);if(status.value!=='active'){role.disabled=true;permissions.querySelectorAll('input').forEach(c=>c.disabled=true);}}};
 };
}
})();
