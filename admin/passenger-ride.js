const qgAdminRideReadRpc=async(fn,args={})=>{
 const read=(name,body)=>typeof qgAdminRpcRead==='function'?qgAdminRpcRead(name,body):qtSupabaseRpc(name,body);
 if(typeof qgAdminIsLimited==='function'&&qgAdminIsLimited()&&['queuego_ride_config','queuego_express_config'].includes(fn)){const state=await read('qg_admin_pricing_state',{});return state?.[fn==='queuego_ride_config'?'ride':'express'];}
 return read(fn,args);
};
/* Existing Admin auth/RPC/rules and document review, with explicit values only. */
(()=>{
 const fields=[
  ['base_fare','ค่าเริ่มต้น (บาท)'],
  ['included_km','ระยะทางที่รวม (กม.)'],
  ['per_km','ค่าระยะทางเพิ่ม (บาท/กม.)'],
  ['minimum_fare','ราคาขั้นต่ำ (บาท)'],
  ['long_distance_threshold_km','เริ่มคิดอัตราระยะไกลที่ (กม.)'],
  ['long_distance_per_km','อัตราระยะไกล (บาท/กม.)'],
  ['platform_fee_percent','ค่าธรรมเนียมจากรายรับ Rider (%)']
 ];
 const can=permission=>typeof qgAdminHasPermission==='function'?qgAdminHasPermission(permission):true;
 let saving=false;
 window.qgRenderScopedPricing=()=>{layout('ราคา / บริการ Express และ Ride','<section id="qg-passenger-controls" class="card"></section>');return qgRenderPassengerControls();};
 const esc=v=>escapeHtml(String(v??''));
 const adminAlive=(host,owner)=>host.isConnected&&currentUser()?.id===owner&&currentUser()?.type==='admin'&&currentUser()?.status==='approved';
 window.qgRenderScopedLicenses=()=>{layout('ตรวจใบขับขี่สาธารณะ','<button type="button" onclick="qgRenderAdminOperations(\'admin-rider-review\')">กลับศูนย์เอกสาร Rider</button><section id="qg-passenger-controls" class="card"></section>');return qgRenderPassengerControls({licensesOnly:true,openLicenses:true});};
 window.qgRenderPassengerControls=async(options={})=>{
  const host=document.getElementById('qg-passenger-controls');if(!host||currentUser()?.type!=='admin'||currentUser()?.status!=='approved')return;
  const owner=currentUser().id;
  host.innerHTML='<section id="qg-ride-config-panel" aria-labelledby="qg-ride-config-title"><h3 id="qg-ride-config-title">รับส่งผู้โดยสาร</h3><p role="status">กำลังอ่านการตั้งค่าจากระบบ…</p></section><section id="qg-ride-license-panel" aria-labelledby="qg-ride-license-title"><h3 id="qg-ride-license-title">ตรวจใบขับขี่สาธารณะ</h3><p>คิวตรวจใบขับขี่สาธารณะสำหรับ Ride โหลดเมื่อผู้ดูแลเลือกเปิดเท่านั้น</p><button type="button" class="btn-secondary" data-license-open>เปิดคิวตรวจใบขับขี่สาธารณะ</button><p>ตรวจเอกสาร Rider ทั่วไปในศูนย์ตรวจเอกสาร Rider</p><button type="button" class="btn-secondary" data-open-rider-review>เปิดศูนย์ตรวจเอกสาร Rider</button></section>';
  const configPanel=host.querySelector('#qg-ride-config-panel');
  const expressPanel=document.createElement('section');
  expressPanel.id='qg-express-config-panel';
  configPanel.insertAdjacentElement('afterend',expressPanel);
  const licensePanel=host.querySelector('#qg-ride-license-panel'),pricingVisible=can('pricing.view')&&!options.licensesOnly;configPanel.hidden=expressPanel.hidden=!pricingVisible;
  licensePanel.hidden=!can('documents.view');
  licensePanel.querySelector('[data-license-open]').onclick=loadLicenses;
  licensePanel.querySelector('[data-open-rider-review]').onclick=()=>{if(adminAlive(host,owner))navigate('admin-rider-review')};
  async function loadConfig(){
   if(!adminAlive(host,owner))return;configPanel.innerHTML='<h3 id="qg-ride-config-title">รับส่งผู้โดยสาร</h3><p role="status">กำลังอ่านการตั้งค่าจากระบบ…</p>';
   try{
    const config=await qgAdminRideReadRpc('queuego_ride_config',{});if(!adminAlive(host,owner))return;
    if(!config||Array.isArray(config)||typeof config.enabled!=='boolean')throw Error('ข้อมูลบริการผู้โดยสารไม่ครบ');
    const state=!config.configured?'ข้อมูลค่าโดยสารยังไม่ครบ · ระบบควรปิดรับงาน':config.enabled?'เปิดบริการ':'ปิดบริการ';
    configPanel.innerHTML='<h3 id="qg-ride-config-title">รับส่งผู้โดยสาร</h3><p>ค่าโดยสารเงินสดแยกต่อเที่ยว · ระยะไม่เกินระยะที่รวมใช้ค่าเริ่มต้น จากนั้นคิดเฉพาะส่วนเกินตามอัตราปกติ · เมื่อเกินจุดเริ่มระยะไกล คิดระยะทางทั้งเที่ยว × อัตราระยะไกล · ใช้ราคาขั้นต่ำแล้วปัดเป็นบาทเต็ม</p><form id="qg-ride-policy"><label>เปิดบริการ <input id="qg-ride-enabled" type="checkbox" '+(config.enabled?'checked':'')+'></label><div class="qt-settings-grid">'+fields.map(([k,label])=>'<label>'+label+'<input name="'+k+'" type="number" min="0" max="'+(k==='platform_fee_percent'?'99.99':'100000')+'" step="0.01" required value="'+(Number(config[k])>=0?esc(config[k]):'')+'"></label>').join('')+'</div><p>ค่าธรรมเนียมมากกว่า 0% จะบันทึกได้เมื่อเชื่อมระบบเครดิต Rider แล้วเท่านั้น</p><button class="btn-primary" type="submit">บันทึกบริการผู้โดยสาร</button><p id="qg-ride-policy-status" role="status">'+esc(state)+'</p></form>';
    const form=configPanel.querySelector('#qg-ride-policy');if(!can('pricing.edit')){form.querySelectorAll('input,button').forEach(el=>el.disabled=true);form.querySelector('button[type=submit]').hidden=true;}
    form.onsubmit=async event=>{
     event.preventDefault();if(!adminAlive(host,owner)||!can('pricing.edit')||saving)return;saving=true;
     const button=form.querySelector('button'),status=form.querySelector('[role=status]'),toggle=form.querySelector('#qg-ride-enabled');button.disabled=true;status.textContent='กำลังบันทึก…';
     try{
      const pricing=Object.fromEntries(fields.map(([k])=>[k,Number(form.elements.namedItem(k).value)]));
      if(Object.values(pricing).some(n=>!Number.isFinite(n)))throw Error('กรอกราคาให้ครบ');
      const result=await qtSupabaseRpc('queuego_admin_configure_ride',{p_enabled:toggle.checked,p_pricing:pricing});
      if(!adminAlive(host,owner))return;
      if(!result||typeof result.enabled!=='boolean'||result.configured!==true)throw Error('ระบบยังไม่ยืนยันการตั้งค่าครบ');
      status.textContent=result.configured?(result.enabled?'บันทึกแล้ว · เปิดบริการ':'บันทึกแล้ว · ปิดบริการ'):'บันทึกแล้ว แต่ค่าโดยสารยังตั้งค่าไม่ครบ';
      window.qgAdminClearReadCache?.();
      await loadConfig();
     }catch(e){if(adminAlive(host,owner)){toggle.checked=config.enabled===true;status.textContent='ยังบันทึกไม่ได้: '+e.message;}}
     finally{saving=false;if(button.isConnected)button.disabled=false;}
    };
   }catch(e){if(!adminAlive(host,owner))return;configPanel.innerHTML='<h3 id="qg-ride-config-title">รับส่งผู้โดยสาร</h3><p role="alert">อ่านการตั้งค่า Ride ไม่สำเร็จ: '+esc(e.message)+'</p><button type="button" class="btn-secondary" data-ride-retry>ลองอีกครั้ง</button>';configPanel.querySelector('[data-ride-retry]').onclick=loadConfig;}
  }

  async function loadExpressConfig(){
   if(!adminAlive(host,owner))return;expressPanel.innerHTML='<h3 id="qg-express-config-title">Express ส่งด่วน</h3><p role="status">กำลังอ่านการตั้งค่าจากระบบ…</p>';
   try{
    const config=await qgAdminRideReadRpc('queuego_express_config',{});if(!adminAlive(host,owner))return;
    if(!config||Array.isArray(config)||typeof config.enabled!=='boolean')throw Error('ข้อมูล Express ไม่ครบ');
    const state=!config.configured?'ข้อมูลค่าส่งยังไม่ครบ · ระบบควรปิดรับงาน':config.enabled?'เปิดบริการ':'ปิดบริการ';
    expressPanel.innerHTML='<h3 id="qg-express-config-title">Express ส่งด่วน</h3><p>ค่าส่งเงินสดแยกต่อเที่ยว · อัตราระยะไกลคิดเฉพาะระยะที่เกินจุดเริ่ม ไม่ย้อนหลังทั้งเที่ยว · ใช้ราคาขั้นต่ำแล้วปัดทศนิยม 2 ตำแหน่ง</p><form id="qg-express-policy"><label>เปิดบริการ <input id="qg-express-enabled" type="checkbox" '+(config.enabled?'checked':'')+'></label><div class="qt-settings-grid">'+fields.map(([k,label])=>'<label>'+label+'<input name="'+k+'" type="number" min="0" max="'+(k==='platform_fee_percent'?'99.99':'100000')+'" step="0.01" required value="'+(Number(config[k])>=0?esc(config[k]):'')+'"></label>').join('')+'</div><p>ค่าธรรมเนียมมากกว่า 0% จะบันทึกได้เมื่อเชื่อมระบบเครดิต Rider แล้วเท่านั้น</p><button class="btn-primary" type="submit">บันทึก Express</button><p id="qg-express-policy-status" role="status">'+esc(state)+'</p></form>';
    const form=expressPanel.querySelector('#qg-express-policy');if(!can('pricing.edit')){form.querySelectorAll('input,button').forEach(el=>el.disabled=true);form.querySelector('button[type=submit]').hidden=true;}
    form.onsubmit=async event=>{
     event.preventDefault();if(!adminAlive(host,owner)||!can('pricing.edit')||saving)return;saving=true;
     const button=form.querySelector('button'),status=form.querySelector('[role=status]'),toggle=form.querySelector('#qg-express-enabled');button.disabled=true;status.textContent='กำลังบันทึก…';
     try{
      const pricing=Object.fromEntries(fields.map(([k])=>[k,Number(form.elements.namedItem(k).value)]));
      if(Object.values(pricing).some(n=>!Number.isFinite(n)))throw Error('กรอกราคาให้ครบ');
      const result=await qtSupabaseRpc('queuego_admin_configure_express',{p_enabled:toggle.checked,p_pricing:pricing});
      if(!adminAlive(host,owner))return;
      if(!result||typeof result.enabled!=='boolean'||result.configured!==true)throw Error('ระบบยังไม่ยืนยันการตั้งค่าครบ');
      status.textContent=result.configured?(result.enabled?'บันทึกแล้ว · เปิดบริการ':'บันทึกแล้ว · ปิดบริการ'):'บันทึกแล้ว แต่ค่าส่งยังตั้งค่าไม่ครบ';
      window.qgAdminClearReadCache?.();
      await loadExpressConfig();
     }catch(e){if(adminAlive(host,owner)){toggle.checked=config.enabled===true;status.textContent='ยังบันทึกไม่ได้: '+e.message;}}
     finally{saving=false;if(button.isConnected)button.disabled=false;}
    };
   }catch(e){if(!adminAlive(host,owner))return;expressPanel.innerHTML='<h3 id="qg-express-config-title">Express ส่งด่วน</h3><p role="alert">อ่านการตั้งค่า Express ไม่สำเร็จ: '+esc(e.message)+'</p><button type="button" class="btn-secondary" data-ride-retry>ลองอีกครั้ง</button>';expressPanel.querySelector('[data-ride-retry]').onclick=loadExpressConfig;}
  }

  async function loadLicenses(){
    if(!adminAlive(host,owner)||!can('documents.view'))return;
    licensePanel.innerHTML='<h3 id="qg-ride-license-title">ตรวจใบขับขี่สาธารณะ</h3><p role="status">กำลังอ่านหลักฐานจากระบบ…</p>';
    try{
      const licenses=await qgAdminRideReadRpc('queuego_admin_public_licenses',{});
      if(!adminAlive(host,owner))return;
      if(!Array.isArray(licenses))throw Error('ข้อมูลตรวจใบขับขี่สาธารณะไม่ครบ');
      licensePanel.innerHTML='<h3 id="qg-ride-license-title">ตรวจใบขับขี่สาธารณะ</h3>'+
        '<p>อนุมัติได้เมื่อ Rider ส่งหลักฐานใบขับขี่สาธารณะแล้ว วันหมดอายุต้องตรงกับเอกสาร และเว้นว่างเพื่อถอนอนุมัติ</p>'+
        (licenses.length?licenses.map(r=>{
          const evidence=r.evidence_path
            ?'<button type="button" class="btn-secondary" data-evidence="'+esc(r.evidence_path)+'">ดูหลักฐานใบขับขี่สาธารณะ</button>'
            :'<p>ยังไม่มีหลักฐานใบขับขี่สาธารณะ</p>';
          const submitted=r.submitted_at?'<small>ส่งเอกสาร '+esc(new Date(r.submitted_at).toLocaleString('th-TH'))+' · '+esc(r.submission_status||'pending')+'</small>':'';
          return '<form class="qg-public-license" data-rider="'+esc(r.rider_id)+'"><b>'+esc(r.name)+'</b><p>'+
            (r.approved?'ผ่านการตรวจ':'ยังไม่มีใบขับขี่สาธารณะที่ใช้ได้')+'</p>'+evidence+submitted+
            '<label>วันหมดอายุ <input name="expiry" type="date" value="'+esc(r.expires_on)+'"></label>'+
            '<label>บันทึกการตรวจ <input name="note" required minlength="3" maxlength="500"></label>'+
            '<button type="submit" class="btn-secondary">บันทึกผลตรวจ</button><p role="status"></p></form>';
        }).join(''):'<p>ยังไม่มี Rider ส่งหลักฐานใบขับขี่สาธารณะเข้าคิวตรวจ</p>');
      licensePanel.querySelectorAll('[data-evidence]').forEach(btn=>btn.onclick=()=>{
        if(!adminAlive(host,owner))return;
        if(typeof qgAdminOpenEvidence==='function')qgAdminOpenEvidence(btn.dataset.evidence);
      });
      licensePanel.querySelectorAll('.qg-public-license').forEach(form=>{
        const approve=can('documents.approve'),reject=can('documents.reject');if(!approve&&!reject){form.querySelectorAll('input,button[type=submit]').forEach(el=>el.disabled=true);form.querySelector('button[type=submit]').hidden=true;}
        if(reject&&!approve){const expiry=form.elements.namedItem('expiry');expiry.value='';expiry.disabled=true;const warning=document.createElement('p');warning.textContent='บัญชีนี้บันทึกได้เฉพาะปฏิเสธ/ถอนอนุมัติ';form.prepend(warning);}
        form.onsubmit=async event=>{
        event.preventDefault();if(!adminAlive(host,owner))return;
        const button=form.querySelector('button[type="submit"]'),status=form.querySelector('[role="status"]');
        if(button.disabled)return;button.disabled=true;
        try{
          const decisionPermission=form.elements.namedItem('expiry').value?'documents.approve':'documents.reject';if(!can(decisionPermission))throw Error('ไม่มีสิทธิ์สำหรับผลตรวจนี้');
          await qtSupabaseRpc('queuego_admin_review_public_license',{
            p_rider_id:form.dataset.rider,p_expires_on:form.elements.namedItem('expiry').value||null,
            p_note:form.elements.namedItem('note').value
          });
          if(!adminAlive(host,owner))return;
          status.textContent='บันทึกผลตรวจแล้ว';
          window.qgAdminClearReadCache?.();
          await loadLicenses();
        }catch(e){if(adminAlive(host,owner))status.textContent='บันทึกไม่ได้: '+String(e.message||e);}
        finally{if(button.isConnected)button.disabled=false;}
      };});
    }catch(e){
      if(!adminAlive(host,owner))return;
      licensePanel.innerHTML='<h3 id="qg-ride-license-title">ตรวจใบขับขี่สาธารณะ</h3><p role="alert">อ่านหลักฐานไม่สำเร็จ: '+esc(e.message||e)+'</p><button class="btn-secondary" type="button" data-license-retry>ลองอีกครั้ง</button>';
      licensePanel.querySelector('[data-license-retry]').onclick=loadLicenses;
    }
  }
  await Promise.all([...(pricingVisible?[loadConfig(),loadExpressConfig()]:[]),...(options.openLicenses&&can('documents.view')?[loadLicenses()]:[])]);
 };
})();
