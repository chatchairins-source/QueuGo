/* Sensitive Rider documents are fetched on demand under the current Admin's RLS. */
(()=>{
 'use strict';
 const fields=[['profileImage','ภาพผู้สมัคร'],['idCardFrontImage','บัตรประชาชนด้านหน้า'],['idCardBackImage','บัตรประชาชนด้านหลัง'],['driverLicenseImage','ใบขับขี่'],['compulsoryInsuranceImage','เอกสาร พ.ร.บ.'],['vehiclePhoto','ภาพยานพาหนะ']];
 function imageSource(value){
  if(typeof value!=='string')return '';
  if(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=\r\n]+$/i.test(value))return value;
  try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password?url.href:''}catch{return ''}
 }
 window.qgAdminOpenRiderApplicationDocuments=function(riderId){
  if(!qtUuidLike(riderId))return;const dialog=document.createElement('dialog');dialog.className='qg-admin-detail';
  const close=document.createElement('button');close.type='button';close.textContent='ปิดเอกสาร';close.onclick=()=>dialog.close();const body=document.createElement('section');dialog.append(close,body);dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();qgAdminLoadRiderDocuments(body,{type:'rider',riderProfileId:riderId});
 };
 window.qgAdminLoadRiderDocuments=async function(container,user){
  const session=qtSessionRead(),owner=session?.authUserId;
  const alive=()=>container.isConnected&&qtSessionRead()?.role==='admin'&&qtSessionRead()?.authUserId===owner;
  if(session?.role!=='admin'||user?.type!=='rider'||(!qtUuidLike(user.id)&&!qtUuidLike(user.riderProfileId)))return;
  container.setAttribute('aria-live','polite');container.textContent='กำลังโหลดเอกสารผู้สมัคร…';
  try{
   const token=await qtGetAccessToken();if(!alive())return;if(!token)throw Error('missing session');
   const result=await qtSupabaseTable('rpc/qg_admin_rider_application_documents',{method:'POST',accessToken:token,body:{p_user_id:qtUuidLike(user.id)?user.id:null,p_rider_id:qtUuidLike(user.id)?null:user.riderProfileId}});
   if(!result?.metadata||Array.isArray(result.metadata))throw Error('ข้อมูลเอกสารไม่ครบ');
   if(!alive())return;
   container.replaceChildren();
   const heading=document.createElement('h3');heading.textContent='เอกสารสมัครไรเดอร์';container.append(heading);
   const grid=document.createElement('div');grid.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px';container.append(grid);
   const metadata=result.metadata;
   for(const [key,label]of fields){
    const card=document.createElement('figure');card.style.margin='0';
    const caption=document.createElement('figcaption');caption.textContent=label;card.append(caption);
    const src=imageSource(metadata[key]);
    if(!src){const missing=document.createElement('p');missing.textContent='ยังไม่มีภาพเอกสารนี้';card.append(missing)}
    else{
     const button=document.createElement('button');button.type='button';button.setAttribute('aria-label','ขยาย'+label);button.style.cssText='display:block;width:100%;padding:0;background:transparent;border:1px solid #ddd;border-radius:12px;overflow:hidden';
     const image=document.createElement('img');image.alt=label;image.referrerPolicy='no-referrer';image.style.cssText='display:block;width:100%;height:180px;object-fit:contain';
     image.onerror=()=>{button.disabled=true;image.remove();button.textContent='โหลดภาพไม่สำเร็จ กรุณาปิดแล้วเปิดข้อมูลอีกครั้ง'};
     image.src=src;button.append(image);card.append(button);
     button.onclick=()=>{
      if(!alive())return;
      const modal=document.createElement('dialog');modal.className='qg-admin-detail';
      const close=document.createElement('button');close.type='button';close.textContent='ปิดภาพ';close.onclick=()=>modal.close();
      const full=document.createElement('img');full.alt=label;full.referrerPolicy='no-referrer';full.style.cssText='display:block;max-width:100%;max-height:75vh;object-fit:contain';full.src=src;modal.append(close,full);
      const parent=container.closest('dialog'),closeWithParent=()=>modal.close();
      parent?.addEventListener('close',closeWithParent,{once:true});
      modal.addEventListener('close',()=>{full.removeAttribute('src');modal.remove();parent?.removeEventListener('close',closeWithParent)},{once:true});
      document.body.append(modal);modal.showModal();
     };
    }
    grid.append(card);
   }
  }catch{
   if(alive())container.textContent='โหลดเอกสารไม่สำเร็จ กรุณาปิดแล้วเปิดข้อมูลอีกครั้ง';
  }
 };
})();
