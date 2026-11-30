(function(){
  'use strict';
  const RPC_CHUNK_SIZE=500;
  const state={shopId:null,riders:[],unassigned:[],assigned:[],selected:new Set(),selectedRider:'',freeDelivery:false,pendingRequest:null,busy:false,loading:false,error:''};
  const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const money=value=>Number(value||0).toLocaleString('th-TH',{minimumFractionDigits:0,maximumFractionDigits:2})+' ฿';
  const arr=value=>Array.isArray(value)?value:(value&&Array.isArray(value.data)?value.data:[]);
  const notify=value=>{if(typeof toast==='function')toast(value);else console.info(value)};
  async function request(path,body){
    const token=await qtGetAccessToken();
    if(!token)throw Error('กรุณาเข้าสู่ระบบใหม่');
    return qtSupabaseTable(path,{method:body===undefined?'GET':'POST',accessToken:token,body:body});
  }
  const rpc=(name,body)=>request('rpc/'+name,body||{});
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
    const locked=state.busy||!!state.pendingRequest;
    const selectedRider=state.pendingRequest?state.pendingRequest.riderId:state.selectedRider;
    const free=state.pendingRequest?state.pendingRequest.free:state.freeDelivery;
    const selectedOrders=state.unassigned.filter(o=>selectedIds.includes(o.id));
    const freeEligible=selectedOrders.every(o=>['','unpaid','pending','created','awaiting_payment'].includes(String(o.payment_status||'').toLowerCase()));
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
      '<section class="qg-sd-panel"><h3>มอบหมายออเดอร์หลายรายการ</h3><p>เลือกได้ตามกำลังร้าน · ระบบแบ่งคำขออัตโนมัติชุดละไม่เกิน '+RPC_CHUNK_SIZE+' ออเดอร์ และตรวจสิทธิ์ที่ Server ก่อนบันทึก</p>'+
      '<label class="qg-sd-field">ไรเดอร์ที่ยอมรับคำเชิญ<select id="qg-shop-delivery-rider" onchange="qgShopDeliverySelectRider(this.value)" '+(locked||!accepted.length?'disabled':'')+'><option value="">เลือกไรเดอร์</option>'+riderOptions+'</select></label>'+
      '<div class="qg-sd-order-list">'+(orderCards||'<p class="qg-sd-empty">'+(accepted.length?'ยังไม่มีออเดอร์ที่พร้อมให้ร้านมอบหมาย':'เชิญไรเดอร์และรอการยอมรับก่อน ออเดอร์จึงจะแสดงตามสิทธิ์ของร้าน')+'</p>')+'</div>'+
      '<div class="qg-sd-selection"><b>เลือกแล้ว '+selectedIds.length+' ออเดอร์</b>'+
      '<label><input type="checkbox" '+(free?'checked ':'')+(locked||!selectedIds.length?'disabled ':'')+'onchange="qgShopDeliveryToggleFree(this.checked)"> ร้านออกค่าส่งให้ลูกค้า (ส่งฟรี)</label>'+
      '<small>เมื่อเลือกส่งฟรี ระบบลดเฉพาะค่าส่งลูกค้าและยอดชำระที่ยังไม่ชำระ รักษาค่าตอบแทนไรเดอร์เดิม และบันทึกเงินที่ร้านรับภาระเป็นรายออเดอร์</small>'+
      (free&&!freeEligible?'<p class="qg-sd-error">มีออเดอร์ที่ไม่อยู่ในสถานะรอชำระ กรุณาตรวจสอบก่อนเลือกส่งฟรี</p>':'')+
      '<button type="button" class="qg-sd-primary" onclick="qgShopDeliveryAssign()" '+(locked||!selectedIds.length||!selectedRider||(free&&!freeEligible)?'disabled':'')+'>'+
      (state.pendingRequest?'ตรวจผลคำขอเดิมอีกครั้ง':'มอบหมาย '+selectedIds.length+' ออเดอร์')+'</button></div></section>'+
      '<section class="qg-sd-panel"><h3>ออเดอร์ที่ร้านมอบหมายแล้ว</h3><p>สิทธิ์ที่ถูกยกเลิกจะหยุดการมอบหมายงานใหม่ แต่งานที่ไรเดอร์รับไปแล้วจะยังอยู่ในคิวเพื่อไม่ให้การจัดส่งค้าง</p>'+
      '<div class="qg-sd-order-list">'+(assignedCards||'<p class="qg-sd-empty">ยังไม่มีออเดอร์ที่ร้านมอบหมาย</p>')+'</div></section>'+
      '<p class="qg-sd-foot">การจัดส่งโดยร้านใช้บัญชี Queue Rider และสถานะออเดอร์เดิม · ไม่เปลี่ยนราคาสินค้าหน้าร้าน POS · GP คิดตาม snapshot ของแต่ละออเดอร์</p></div>';
    if(typeof qtShopLayout==='function')qtShopLayout('จัดส่งโดยร้าน',html,'dashboard');
    else if(typeof toast==='function')toast('ไม่สามารถเปิดหน้าจัดส่งโดยร้านได้');
  }
  async function load(){
    const shop=currentShop();state.shopId=shop.id;
    const orderFields='id,order_number,status,subtotal,total_amount,delivery_fee,rider_delivery_payout,gp_rate,gp_amount,merchant_delivery_funded,merchant_delivery_subsidy_amount,payment_status,created_at,rider_id,delivery_assignment_source';
    const base='&shop_id=eq.'+encodeURIComponent(shop.id)+'&sales_channel=eq.QUEUEGO_DELIVERY&order_type=eq.shopping&fulfillment_vertical=in.(food,grocery)&market_order_id=is.null&route_bundle_id=is.null';
    const results=await Promise.all([
      rpc('qg_shop_rider_memberships',{}),
      requestAll('orders?select='+orderFields+base+'&delivery_assignment_source=eq.central&status=eq.searching_rider&rider_id=is.null&order=created_at.asc,id.asc'),
      requestAll('orders?select='+orderFields+base+'&delivery_assignment_source=eq.merchant&status=in.(rider_assigned,preparing,ready,assigned,picked_up,in_progress)&order=created_at.asc,id.asc')
    ]);
    state.riders=arr(results[0]);state.unassigned=arr(results[1]);state.assigned=arr(results[2]);
    const accepted=state.riders.filter(r=>r.status==='accepted');
    if(!accepted.some(r=>String(r.rider_id)===String(state.selectedRider)))state.selectedRider=accepted[0]?.rider_id||'';
    state.selected=new Set(Array.from(state.selected).filter(id=>state.unassigned.some(o=>String(o.id)===String(id))));
    if(state.pendingRequest&&state.pendingRequest.orderIds.every(id=>state.assigned.some(o=>String(o.id)===String(id)))){
      state.pendingRequest=null;state.selected.clear();state.freeDelivery=false;
    }
    render();
  }
  window.qgShopDeliveryRefresh=async function(){
    if(state.busy)return;
    state.loading=true;state.error='';render();
    try{await load()}catch(e){state.error=String(e?.message||e);render()}
    finally{state.loading=false}
  };
  window.qgShopDeliveryRender=async function(){
    state.loading=true;state.error='';render();
    try{await load()}catch(e){state.error=String(e?.message||e);render()}
    finally{state.loading=false}
  };
  window.qgShopDeliveryInvite=async function(){
    if(state.busy||state.pendingRequest)return;
    const input=document.getElementById('qg-shop-delivery-phone');
    const phone=String(input?.value||'').trim();
    if(phone.replace(/\D/g,'').length<9)return notify('กรุณากรอกเบอร์โทรศัพท์ Queue Rider ให้ถูกต้อง');
    state.busy=true;state.error='';render();
    try{
      await rpc('qg_shop_invite_rider',{p_phone:phone});
      await load();notify('ส่งคำเชิญไปยังบัญชี Queue Rider แล้ว');
    }catch(e){state.error=String(e?.message||e);render();notify('ส่งคำเชิญไม่สำเร็จ: '+state.error.slice(0,100))}
    finally{state.busy=false;render()}
  };
  window.qgShopDeliveryRevoke=async function(riderId){
    if(state.busy||state.pendingRequest)return;
    if(typeof confirm==='function'&&!confirm('ยกเลิกสิทธิ์รับงานใหม่ของไรเดอร์คนนี้? งานที่รับไปแล้วจะยังอยู่ในคิว'))return;
    state.busy=true;state.error='';render();
    try{await rpc('qg_shop_revoke_rider',{p_rider_id:riderId});await load();notify('ยกเลิกสิทธิ์รับงานใหม่แล้ว')}
    catch(e){state.error=String(e?.message||e);render();notify('ยกเลิกสิทธิ์ไม่สำเร็จ: '+state.error.slice(0,100))}
    finally{state.busy=false;render()}
  };
  window.qgShopDeliveryToggleOrder=function(orderId,checked){
    if(state.busy||state.pendingRequest)return;
    if(checked)state.selected.add(orderId);
    else state.selected.delete(orderId);
    render();
  };
  window.qgShopDeliverySelectRider=function(riderId){if(state.busy||state.pendingRequest)return;state.selectedRider=String(riderId||'');render()};
  window.qgShopDeliveryToggleFree=function(checked){if(state.busy||state.pendingRequest)return;state.freeDelivery=checked===true;render()};
  window.qgShopDeliveryAssign=async function(){
    if(state.busy)return;
    if(!state.pendingRequest){
      const ids=Array.from(state.selected).sort();
      if(ids.length<1)return notify('เลือกออเดอร์อย่างน้อยหนึ่งรายการ');
      if(!state.selectedRider)return notify('เลือกไรเดอร์ที่ยอมรับคำเชิญแล้ว');
      const chunkCount=Math.ceil(ids.length/RPC_CHUNK_SIZE);
      state.pendingRequest={
        requestIds:Array.from({length:chunkCount},()=>requestId()),
        riderId:state.selectedRider,
        orderIds:ids,
        free:state.freeDelivery
      };
    }
    const req=state.pendingRequest;
    state.busy=true;state.error='';render();
    try{
      for(let index=0;index<req.requestIds.length;index++){
        const orderIds=req.orderIds.slice(index*RPC_CHUNK_SIZE,(index+1)*RPC_CHUNK_SIZE);
        await rpc('qg_shop_assign_orders',{
          p_request_id:req.requestIds[index],
          p_rider_id:req.riderId,
          p_order_ids:orderIds,
          p_store_funded_free_delivery:req.free
        });
      }
      await load();
      if(state.pendingRequest===null)notify('มอบหมายออเดอร์ '+req.orderIds.length+' รายการแล้ว');
      else notify('ส่งคำขอแล้ว กำลังตรวจสอบผลเดิม');
    }catch(e){
      state.error=String(e?.message||e);
      render();
      notify('มอบหมายไม่สำเร็จหรือยังยืนยันผลไม่ได้: '+state.error.slice(0,110));
    }finally{state.busy=false;render()}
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