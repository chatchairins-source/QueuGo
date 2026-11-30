(function(){
  'use strict';
  const RPC_CHUNK_SIZE=500;
  const state={shopId:null,actorId:null,riders:[],unassigned:[],assigned:[],selected:new Set(),selectedRider:'',freeDelivery:false,settings:{enabled:false,minimum_order_amount:0,max_subsidy_amount:null},settingsDraft:{enabled:false,minimum:'0',maxSubsidy:''},settingsBusy:false,pendingRequest:null,busy:false,loading:false,error:'',loadRequest:0};
  const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const money=value=>Number(value||0).toLocaleString('th-TH',{minimumFractionDigits:0,maximumFractionDigits:2})+' ฿';
  const arr=value=>Array.isArray(value)?value:(value&&Array.isArray(value.data)?value.data:[]);
  const notify=value=>{if(typeof toast==='function')toast(value);else console.info(value)};
  async function request(path,body,tokenOverride){
    const token=tokenOverride===undefined?await qtGetAccessToken():tokenOverride;
    if(!token)throw Error('กรุณาเข้าสู่ระบบใหม่');
    return qtSupabaseTable(path,{method:body===undefined?'GET':'POST',accessToken:token,body:body});
  }
  const rpc=(name,body,token)=>request('rpc/'+name,body||{},token);
  async function requestAll(path,pageSize=200){
    const all=[];
    let offset=0;
    while(true){
      const page=arr(await request(path+'&limit='+pageSize+'&offset='+offset));
      all.push(...page);
      if(page.length<pageSize)break;
      offset+=pageSize;
    }
    return all;
  }
  function currentShop(){
    const user=typeof shopUser==='function'?shopUser():null;
    if(!user)throw Error('กรุณาเข้าสู่ระบบร้านค้า');
    const id=typeof profileId==='function'?profileId(user):(user.shopProfileId||user.shop_profile_id);
    if(!id)throw Error('ยังไม่พบข้อมูลร้านค้า');
    return {user:user,id:String(id)};
  }
  function resetShopData(){
    state.riders=[];state.unassigned=[];state.assigned=[];state.selected.clear();
    state.selectedRider='';state.freeDelivery=false;state.pendingRequest=null;
    state.settings={enabled:false,minimum_order_amount:0,max_subsidy_amount:null};
    state.settingsDraft={enabled:false,minimum:'0',maxSubsidy:''};
    state.settingsBusy=false;state.busy=false;state.loading=false;state.error='';
  }
  function invalidateShopContext(){
    state.loadRequest++;
    state.shopId=null;state.actorId=null;
    resetShopData();
    const page=(location.hash.replace('#','')||'dashboard').split('/')[0];
    if(page==='shop-delivery')render();
  }
  function contextSnapshot(){
    const shop=currentShop();
    const actorId=String(shop.user.id??'');
    if(!actorId)throw Error('ไม่พบผู้ใช้ที่เข้าสู่ระบบ');
    return {shopId:shop.id,actorId};
  }
  function isContextCurrent(context){
    let shop;
    try{shop=currentShop()}catch(_){
      if(state.shopId===context.shopId&&state.actorId===context.actorId)invalidateShopContext();
      return false;
    }
    const matches=shop.id===context.shopId&&String(shop.user.id??'')===context.actorId;
    if(!matches){
      if(state.shopId===context.shopId&&state.actorId===context.actorId)invalidateShopContext();
      return false;
    }
    return state.shopId===context.shopId&&state.actorId===context.actorId;
  }
  async function actionToken(context){
    const token=await qtGetAccessToken();
    if(!token)throw Error('กรุณาเข้าสู่ระบบใหม่');
    return isContextCurrent(context)?token:null;
  }
  function isCurrentShopDelivery(){
    const page=(location.hash.replace('#','')||'dashboard').split('/')[0];
    if(page!=='shop-delivery')return false;
    try{
      const shop=currentShop();
      const matches=shop.id===state.shopId&&String(shop.user.id??'')===String(state.actorId??'');
      if(!matches&&(state.shopId!==null||state.actorId!==null))invalidateShopContext();
      return matches;
    }catch(_){
      if(state.shopId!==null||state.actorId!==null)invalidateShopContext();
      return false;
    }
  }
  function requestId(){
    if(window.crypto&&typeof window.crypto.randomUUID==='function')return window.crypto.randomUUID();
    if(!window.crypto||typeof window.crypto.getRandomValues!=='function')throw Error('อุปกรณ์นี้ไม่รองรับรหัสคำขอที่ปลอดภัย');
    const bytes=new Uint8Array(16);window.crypto.getRandomValues(bytes);
    bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
    return Array.from(bytes).map((b,i)=>([4,6,8,10].includes(i)?'-':'')+b.toString(16).padStart(2,'0')).join('');
  }
  const statusLabel=value=>({
    rider_assigned:'ไรเดอร์รับงานแล้ว',preparing:'ร้านกำลังเตรียม',ready:'พร้อมรับสินค้า',
    assigned:'มอบหมายแล้ว',picked_up:'รับสินค้าแล้ว',in_progress:'กำลังจัดส่ง',
    searching_rider:'กำลังหาไรเดอร์'
  })[String(value||'').toLowerCase()]||String(value||'-');
  function render(){
    const accepted=state.riders.filter(r=>r.status==='accepted');
    const selectedIds=state.pendingRequest?state.pendingRequest.orderIds:Array.from(state.selected);
    const locked=state.busy||!!state.pendingRequest||state.settingsBusy;
    const selectedRider=state.pendingRequest?state.pendingRequest.riderId:state.selectedRider;
    const free=state.pendingRequest?state.pendingRequest.free:state.freeDelivery;
    const selectedOrders=state.unassigned.filter(o=>selectedIds.includes(o.id));
    const freeConfigured=state.settings.enabled===true;
    const freeMinimum=Number(state.settings.minimum_order_amount||0);
    const freeCap=state.settings.max_subsidy_amount==null?null:Number(state.settings.max_subsidy_amount);
    const freeEligible=selectedOrders.length>0&&selectedOrders.every(o=>{
      const paymentOk=['','unpaid','pending','created','awaiting_payment'].includes(String(o.payment_status||'').toLowerCase());
      const subsidy=Number(o.rider_delivery_payout??o.delivery_fee??0);
      return paymentOk&&Number(o.subtotal||0)>=freeMinimum&&(freeCap===null||subsidy<=freeCap);
    });
    const roster=state.riders.map(r=>{
      const label={pending:'รอไรเดอร์ยอมรับ',accepted:'พร้อมรับงานจากร้าน',rejected:'ปฏิเสธ',revoked:'ยกเลิกสิทธิ์'}[r.status]||r.status;
      return '<div class="qg-shop-delivery-row"><div><b>'+esc(r.rider_name||'Queue Rider')+'</b><small>'+esc(r.phone||'บัญชี Queue Rider')+' · '+esc(label)+'</small></div>'+
        (r.status==='pending'||r.status==='accepted'?'<button type="button" class="qg-sd-quiet" '+(locked?'disabled':'')+' onclick="qgShopDeliveryRevoke(\''+esc(r.rider_id)+'\')">ยกเลิกสิทธิ์</button>':'')+'</div>';
    }).join('');
    const orderCards=state.unassigned.map(o=>{
      const checked=selectedIds.includes(o.id);
      return '<label class="qg-sd-order"><input type="checkbox" '+(checked?'checked ':'')+(locked?'disabled ':'')+'onchange="qgShopDeliveryToggleOrder(\''+esc(o.id)+'\',this.checked)">'+
        '<span class="qg-sd-order-main"><b>'+esc(o.order_number||o.id)+'</b><small>'+esc(statusLabel(o.status))+' · '+money(o.subtotal)+' · '+esc(new Date(o.created_at).toLocaleString('th-TH'))+'</small>'+
        '<small>GP ต่อออเดอร์ '+money(o.gp_amount)+' ('+esc(o.gp_rate)+'%) · ค่าส่งไรเดอร์ '+money(o.rider_delivery_payout||o.delivery_fee)+'</small></span></label>';
    }).join('');
    const assignedCards=state.assigned.map(o=>{
      const rider=state.riders.find(r=>String(r.rider_id)===String(o.rider_id));
      const funding=o.merchant_delivery_funded===true
        ?'<small>ร้านรับภาระค่าส่ง '+money(o.merchant_delivery_subsidy_amount)+' · ลูกค้าจ่ายค่าส่ง 0 บาท</small>'
        :'<small>ค่าส่งลูกค้า '+money(o.delivery_fee)+' · ไรเดอร์ '+money(o.rider_delivery_payout||o.delivery_fee)+'</small>';
      return '<div class="qg-shop-delivery-row"><div><b>'+esc(o.order_number||o.id)+'</b><small>'+esc(statusLabel(o.status))+' · '+esc(rider?.rider_name||'Queue Rider')+'</small>'+
        '<small>GP ต่อออเดอร์ '+money(o.gp_amount)+' ('+esc(o.gp_rate)+'%)</small>'+funding+'</div></div>';
    }).join('');
    const riderOptions=accepted.map(r=>'<option value="'+esc(r.rider_id)+'" '+(String(selectedRider)===String(r.rider_id)?'selected':'')+'>'+esc(r.rider_name||'Queue Rider')+' · '+esc(r.phone||'')+'</option>').join('');
    const error=state.error?'<p class="qg-sd-error" role="alert">'+esc(state.error)+'</p>':'';
    const pending=state.pendingRequest?'<p class="qg-sd-note" role="status">มีคำขอมอบหมายที่รอการยืนยัน ระบบจะใช้รหัสคำขอเดิมของแต่ละชุดเมื่อกดตรวจผลอีกครั้ง</p>':'';
    const html='<div class="qg-shop-delivery-page">'+
      '<div class="qg-sd-head"><div><h2>จัดส่งโดยร้าน</h2><p>เชิญไรเดอร์ Queue Rider ที่มีบัญชีอยู่แล้ว และมอบหมายออเดอร์ของร้านให้ทำงานตามคิวเดิม</p></div>'+
      '<button type="button" class="qg-sd-quiet" onclick="qgShopDeliveryRefresh()" '+(state.busy?'disabled':'')+'>โหลดใหม่</button></div>'+
      error+pending+
      '<section class="qg-sd-panel"><h3>เชิญไรเดอร์ที่มีบัญชี Queue Rider</h3><p>กรอกเบอร์โทรศัพท์ที่ไรเดอร์ใช้สมัคร Queue Rider ไรเดอร์ต้องกดยอมรับในแอปเดิมก่อนจึงจะเห็นออเดอร์ของร้าน</p>'+
      '<div class="qg-sd-invite"><input id="qg-shop-delivery-phone" type="tel" inputmode="tel" maxlength="15" placeholder="เบอร์โทรศัพท์ Queue Rider" '+(locked?'disabled':'')+'>'+
      '<button type="button" onclick="qgShopDeliveryInvite()" '+(locked?'disabled':'')+'>ส่งคำเชิญ</button></div>'+
      '<div class="qg-sd-roster">'+(roster||'<p class="qg-sd-empty">ยังไม่มีไรเดอร์ที่เชิญ</p>')+'</div></section>'+
      '<section class="qg-sd-panel"><h3>ตั้งค่าส่งฟรีโดยร้าน</h3><p>กำหนดนโยบายที่ Server จะตรวจสอบกับทุกออเดอร์ก่อนให้ร้านรับภาระค่าส่ง</p>'+
      '<label class="qg-sd-setting-toggle"><input type="checkbox" '+(state.settingsDraft.enabled?'checked ':'')+(state.settingsBusy||state.busy||state.pendingRequest?'disabled ':'')+'onchange="qgShopDeliverySettingsChange(\'enabled\',this.checked)"> เปิดให้ร้านออกค่าส่งแทนลูกค้า</label>'+
      '<div class="qg-sd-settings-grid"><label class="qg-sd-field">ยอดสั่งซื้อขั้นต่ำ (บาท)<input type="number" aria-label="ยอดสั่งซื้อขั้นต่ำสำหรับส่งฟรี" min="0" max="999999.99" step="0.01" value="'+esc(state.settingsDraft.minimum)+'" '+(state.settingsBusy||state.busy||state.pendingRequest?'disabled ':'')+'onchange="qgShopDeliverySettingsChange(\'minimum\',this.value)"></label>'+
      '<label class="qg-sd-field">วงเงินอุดหนุนสูงสุดต่อออเดอร์ (บาท)<input type="number" aria-label="วงเงินอุดหนุนสูงสุดต่อออเดอร์" min="0" max="999999.99" step="0.01" placeholder="ไม่จำกัด" value="'+esc(state.settingsDraft.maxSubsidy)+'" '+(state.settingsBusy||state.busy||state.pendingRequest?'disabled ':'')+'onchange="qgShopDeliverySettingsChange(\'maxSubsidy\',this.value)"></label></div>'+
      '<button type="button" class="qg-sd-quiet qg-sd-save-settings" onclick="qgShopDeliverySaveSettings()" '+(state.settingsBusy||state.busy||state.pendingRequest?'disabled':'')+'>บันทึกการตั้งค่า</button>'+
      '<small class="qg-sd-setting-help">เพดานว่าง = ไม่จำกัด · การปิดใช้งานมีผลกับการมอบหมายส่งฟรีครั้งใหม่ ไม่เปลี่ยนงานที่มอบหมายไปแล้ว</small></section>'+
      '<section class="qg-sd-panel"><h3>มอบหมายออเดอร์หลายรายการ</h3><p>เลือกได้ตามกำลังร้าน · ระบบแบ่งคำขออัตโนมัติชุดละไม่เกิน '+RPC_CHUNK_SIZE+' ออเดอร์ และตรวจสิทธิ์ที่ Server ก่อนบันทึก</p>'+
      '<label class="qg-sd-field">ไรเดอร์ที่ยอมรับคำเชิญ<select id="qg-shop-delivery-rider" onchange="qgShopDeliverySelectRider(this.value)" '+(locked||!accepted.length?'disabled':'')+'><option value="">เลือกไรเดอร์</option>'+riderOptions+'</select></label>'+
      '<div class="qg-sd-order-list">'+(orderCards||'<p class="qg-sd-empty">'+(accepted.length?'ยังไม่มีออเดอร์ที่พร้อมให้ร้านมอบหมาย':'เชิญไรเดอร์และรอการยอมรับก่อน ออเดอร์จึงจะแสดงตามสิทธิ์ของร้าน')+'</p>')+'</div>'+
      '<div class="qg-sd-selection"><b>เลือกแล้ว '+selectedIds.length+' ออเดอร์</b>'+
      '<label><input type="checkbox" '+(free?'checked ':'')+(locked||!selectedIds.length||!freeConfigured?'disabled ':'')+'onchange="qgShopDeliveryToggleFree(this.checked)"> ร้านออกค่าส่งให้ลูกค้า (ส่งฟรี)</label>'+
      '<small>'+(freeConfigured?'นโยบายร้าน: ขั้นต่ำ '+money(freeMinimum)+' · เพดานอุดหนุน '+(freeCap===null?'ไม่จำกัด':money(freeCap))+' ต่อออเดอร์ · Server ตรวจสอบซ้ำทุกครั้ง':'เปิดใช้งานนโยบายส่งฟรีในหัวข้อการตั้งค่าก่อน')+'</small>'+
      (free&&!freeEligible?'<p class="qg-sd-error">ออเดอร์ที่เลือกไม่ผ่านเงื่อนไขขั้นต่ำ วงเงินอุดหนุน หรือสถานะการชำระเงิน กรุณาปรับรายการหรือปิดส่งฟรี</p>':'')+
      '<button type="button" class="qg-sd-primary" onclick="qgShopDeliveryAssign()" '+(locked||!selectedIds.length||!selectedRider||(free&&!freeEligible)?'disabled':'')+'>'+
      (state.pendingRequest?'ตรวจผลคำขอเดิมอีกครั้ง':'มอบหมาย '+selectedIds.length+' ออเดอร์')+'</button></div></section>'+
      '<section class="qg-sd-panel"><h3>ออเดอร์ที่ร้านมอบหมายแล้ว</h3><p>สิทธิ์ที่ถูกยกเลิกจะหยุดการมอบหมายงานใหม่ แต่งานที่ไรเดอร์รับไปแล้วจะยังอยู่ในคิวเพื่อไม่ให้การจัดส่งค้าง</p>'+
      '<div class="qg-sd-order-list">'+(assignedCards||'<p class="qg-sd-empty">ยังไม่มีออเดอร์ที่ร้านมอบหมาย</p>')+'</div></section>'+
      '<p class="qg-sd-foot">การจัดส่งโดยร้านใช้บัญชี Queue Rider และสถานะออเดอร์เดิม · ไม่เปลี่ยนราคาสินค้าหน้าร้าน POS · GP คิดตาม snapshot ของแต่ละออเดอร์</p></div>';
    if(typeof qtShopLayout==='function')qtShopLayout('จัดส่งโดยร้าน',html,'dashboard');
    else if(typeof toast==='function')toast('ไม่สามารถเปิดหน้าจัดส่งโดยร้านได้');
  }
  async function load(){
    const shop=currentShop();
    const actorId=String(shop.user.id??'');
    if(!actorId)throw Error('ไม่พบผู้ใช้ที่เข้าสู่ระบบ');
    const loadRequest=++state.loadRequest;
    if(state.shopId!==shop.id||state.actorId!==actorId)resetShopData();
    state.shopId=shop.id;
    state.actorId=actorId;
    const isCurrent=()=>loadRequest===state.loadRequest&&isCurrentShopDelivery();
    const orderFields='id,order_number,status,subtotal,total_amount,delivery_fee,rider_delivery_payout,gp_rate,gp_amount,merchant_delivery_funded,merchant_delivery_subsidy_amount,payment_status,created_at,rider_id,delivery_assignment_source';
    const base='&shop_id=eq.'+encodeURIComponent(shop.id)+'&sales_channel=eq.QUEUEGO_DELIVERY&order_type=eq.shopping&fulfillment_vertical=in.(food,grocery)&market_order_id=is.null&route_bundle_id=is.null';
    let results;
    try{results=await Promise.all([
      rpc('qg_shop_rider_memberships',{}),
      requestAll('orders?select='+orderFields+base+'&delivery_assignment_source=eq.central&status=eq.searching_rider&rider_id=is.null&order=created_at.asc,id.asc'),
      requestAll('orders?select='+orderFields+base+'&delivery_assignment_source=eq.merchant&status=in.(rider_assigned,preparing,ready,assigned,picked_up,in_progress)&order=created_at.asc,id.asc'),
      rpc('qg_shop_delivery_settings',{})
    ]);}catch(error){if(!isCurrent())return false;throw error;}
    if(!isCurrent())return false;
    state.riders=arr(results[0]);state.unassigned=arr(results[1]);state.assigned=arr(results[2]);
    const policy=Array.isArray(results[3])?results[3][0]:results[3];
    state.settings={enabled:policy?.enabled===true,minimum_order_amount:Number(policy?.minimum_order_amount||0),max_subsidy_amount:policy?.max_subsidy_amount==null?null:Number(policy.max_subsidy_amount)};
    state.settingsDraft={enabled:state.settings.enabled,minimum:String(state.settings.minimum_order_amount),maxSubsidy:state.settings.max_subsidy_amount==null?'':String(state.settings.max_subsidy_amount)};
    if(!state.settings.enabled)state.freeDelivery=false;
    const accepted=state.riders.filter(r=>r.status==='accepted');
    if(!accepted.some(r=>String(r.rider_id)===String(state.selectedRider)))state.selectedRider=accepted[0]?.rider_id||'';
    state.selected=new Set(Array.from(state.selected).filter(id=>state.unassigned.some(o=>String(o.id)===String(id))));
    if(state.pendingRequest&&state.pendingRequest.orderIds.every(id=>state.assigned.some(o=>String(o.id)===String(id)))){
      state.pendingRequest=null;state.selected.clear();state.freeDelivery=false;
    }
    render();
    return true;
  }
  window.qgShopDeliveryRefresh=async function(){
    if(state.busy)return;
    let request=0;
    try{
      const task=load();request=state.loadRequest;state.loading=true;state.error='';render();
      await task;
    }catch(e){if(request===state.loadRequest&&isCurrentShopDelivery()){state.error=String(e?.message||e);render()}}
    finally{if(request===state.loadRequest)state.loading=false}
  };
  window.qgShopDeliveryRender=async function(){
    let request=0;
    try{
      const task=load();request=state.loadRequest;state.loading=true;state.error='';
      await task;
    }catch(e){if(request===state.loadRequest&&isCurrentShopDelivery()){state.error=String(e?.message||e);render()}}
    finally{if(request===state.loadRequest)state.loading=false}
  };
  window.qgShopDeliveryInvite=async function(){
    if(state.busy||state.pendingRequest)return;
    const context=contextSnapshot();
    const input=document.getElementById('qg-shop-delivery-phone');
    const phone=String(input?.value||'').trim();
    if(phone.replace(/\D/g,'').length<9)return notify('กรุณากรอกเบอร์โทรศัพท์ Queue Rider ให้ถูกต้อง');
    state.busy=true;state.error='';render();
    try{
      const token=await actionToken(context);
      if(!token)return;
      await rpc('qg_shop_invite_rider',{p_phone:phone},token);
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      await load();
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      notify('ส่งคำเชิญไปยังบัญชี Queue Rider แล้ว');
    }catch(e){
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      state.error=String(e?.message||e);render();notify('ส่งคำเชิญไม่สำเร็จ: '+state.error.slice(0,100));
    }finally{
      if(isContextCurrent(context)){state.busy=false;if(isCurrentShopDelivery())render();}
    }
  };
  window.qgShopDeliveryRevoke=async function(riderId){
    if(state.busy||state.pendingRequest)return;
    const context=contextSnapshot();
    if(typeof confirm==='function'&&!confirm('ยกเลิกสิทธิ์รับงานใหม่ของไรเดอร์คนนี้? งานที่รับไปแล้วจะยังอยู่ในคิว'))return;
    state.busy=true;state.error='';render();
    try{
      const token=await actionToken(context);
      if(!token)return;
      await rpc('qg_shop_revoke_rider',{p_rider_id:riderId},token);
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      await load();
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      notify('ยกเลิกสิทธิ์รับงานใหม่แล้ว');
    }catch(e){
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      state.error=String(e?.message||e);render();notify('ยกเลิกสิทธิ์ไม่สำเร็จ: '+state.error.slice(0,100));
    }finally{
      if(isContextCurrent(context)){state.busy=false;if(isCurrentShopDelivery())render();}
    }
  };
  window.qgShopDeliveryToggleOrder=function(orderId,checked){
    if(state.busy||state.pendingRequest)return;
    if(checked)state.selected.add(orderId);
    else state.selected.delete(orderId);
    render();
  };
  window.qgShopDeliverySelectRider=function(riderId){if(state.busy||state.pendingRequest)return;state.selectedRider=String(riderId||'');render()};
  window.qgShopDeliverySettingsChange=function(field,value){if(state.settingsBusy||state.busy||state.pendingRequest)return;if(field==='enabled')state.settingsDraft.enabled=value===true;else if(field==='minimum')state.settingsDraft.minimum=String(value??'');else if(field==='maxSubsidy')state.settingsDraft.maxSubsidy=String(value??'')};
  window.qgShopDeliverySaveSettings=async function(){
    if(state.settingsBusy||state.busy||state.pendingRequest)return;
    const context=contextSnapshot();
    const enabled=state.settingsDraft.enabled===true;
    const minimum=Number(state.settingsDraft.minimum);
    const capText=String(state.settingsDraft.maxSubsidy??'').trim();
    const cap=capText===''?null:Number(capText);
    if(!Number.isFinite(minimum)||minimum<0||minimum>999999.99||(!Number.isFinite(cap)&&cap!==null)||cap!==null&&(cap<0||cap>999999.99)){return notify('กรุณาตรวจสอบยอดขั้นต่ำและวงเงินอุดหนุน');}
    state.settingsBusy=true;state.error='';render();
    try{
      const token=await actionToken(context);
      if(!token)return;
      await rpc('qg_shop_update_delivery_settings',{p_enabled:enabled,p_minimum_order_amount:minimum,p_max_subsidy_amount:cap},token);
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      state.freeDelivery=false;
      await load();
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      notify('บันทึกนโยบายส่งฟรีของร้านแล้ว');
    }catch(e){
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      state.error=String(e?.message||e);render();notify('บันทึกการตั้งค่าไม่สำเร็จ: '+state.error.slice(0,110));
    }finally{
      if(isContextCurrent(context)){state.settingsBusy=false;if(isCurrentShopDelivery())render();}
    }
  };
  window.qgShopDeliveryToggleFree=function(checked){if(state.busy||state.pendingRequest||state.settingsBusy)return;if(checked===true&&state.settings.enabled!==true)return notify('กรุณาเปิดใช้งานนโยบายส่งฟรีของร้านก่อน');state.freeDelivery=checked===true;render()};
  window.qgShopDeliveryAssign=async function(){
    if(state.busy)return;
    const context=contextSnapshot();
    if(!state.pendingRequest){
      const ids=Array.from(state.selected).sort();
      if(ids.length<1)return notify('เลือกออเดอร์อย่างน้อยหนึ่งรายการ');
      if(!state.selectedRider)return notify('เลือกไรเดอร์ที่ยอมรับคำเชิญแล้ว');
      const chunkCount=Math.ceil(ids.length/RPC_CHUNK_SIZE);
      state.pendingRequest={requestIds:Array.from({length:chunkCount},()=>requestId()),riderId:state.selectedRider,orderIds:ids,free:state.freeDelivery};
    }
    const req=state.pendingRequest;
    state.busy=true;state.error='';render();
    try{
      const token=await actionToken(context);
      if(!token)return;
      for(let index=0;index<req.requestIds.length;index++){
        const orderIds=req.orderIds.slice(index*RPC_CHUNK_SIZE,(index+1)*RPC_CHUNK_SIZE);
        await rpc('qg_shop_assign_orders',{
          p_request_id:req.requestIds[index],
          p_rider_id:req.riderId,
          p_order_ids:orderIds,
          p_store_funded_free_delivery:req.free
        },token);
        if(!isContextCurrent(context))return;
      }
      if(isCurrentShopDelivery()){
        await load();
        if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
        if(state.pendingRequest===null)notify('มอบหมายออเดอร์ '+req.orderIds.length+' รายการแล้ว');
        else notify('ส่งคำขอแล้ว กำลังตรวจสอบผลเดิม');
      }
    }catch(e){
      if(!isContextCurrent(context)||!isCurrentShopDelivery())return;
      state.error=String(e?.message||e);render();notify('มอบหมายไม่สำเร็จหรือยังยืนยันผลไม่ได้: '+state.error.slice(0,110));
    }finally{
      if(isContextCurrent(context)){state.busy=false;if(isCurrentShopDelivery())render();}
    }
  };
  const baseRoute=window.qtShopRoute;
  if(typeof baseRoute==='function'&&!baseRoute.__qgShopDelivery){
    const wrapped=function(){
      const page=(location.hash.replace('#','')||'dashboard').split('/')[0];
      if(page==='shop-delivery'){
        const user=typeof shopUser==='function'?shopUser():null;
        if(!user||user.status!=='approved')return baseRoute.apply(this,arguments);
        return window.qgShopDeliveryRender();
      }
      return baseRoute.apply(this,arguments);
    };
    wrapped.__qgShopDelivery=true;
    window.qtShopRoute=wrapped;
  }
})();