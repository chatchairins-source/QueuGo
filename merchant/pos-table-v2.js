/* QueueGo counter sales — Supabase is the only source of order and payment data. */
(()=>{
  'use strict';
  const state={shop:null,shopName:'',shopCategory:'',owner:false,staff:null,staffRows:[],tables:[],products:[],orders:[],items:[],selected:null,mode:'DINE_IN',table:null,noTable:false,view:'counter',channel:null,client:null,loading:false,pendingCreate:null,shift:null,shiftHistory:[],cashEvents:[],pendingMovement:null,shiftLoading:false,shiftError:'',reportDays:1,reportRows:[],deliveryHistoryOffset:0,deliveryHistoryHasNext:false,deliveryHistoryLoading:false,deliveryHistoryRequest:0,deliveryHistoryShop:null,deliveryHistoryActor:null,codes:[],codesLoaded:false,codesLoading:false,codeProduct:null,scanQueue:[],scanBusy:false,scanAddInProgress:false,scanContext:null,offlineDrafts:[],activeDraft:null,offlineOnly:false,offlineCachedAt:null,draftSaving:false,productCategory:'all'};
  let generation=0,loadTask=null,reloadRequested=false,subscribeTask=null,reconnectTimer=null,cancelSdkLoad=null;
  const requestStore='queuego-pos-pending-create';
  try{state.pendingCreate=JSON.parse(sessionStorage.getItem(requestStore)||'null')}catch(_){sessionStorage.removeItem(requestStore)}
  const movementStore='queuego-pos-pending-cash-movement';
  try{state.pendingMovement=JSON.parse(sessionStorage.getItem(movementStore)||'null')}catch(_){sessionStorage.removeItem(movementStore)}
  let pendingOptionResolver=null;
  let cartExpanded=false;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=v=>Number(v||0).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2})+' ฿';
  const token=()=>qtGetAccessToken();
  async function request(path,body){const t=await token();if(!t)throw Error('กรุณาเข้าสู่ระบบ');return qtSupabaseTable(path,{method:body===undefined?'GET':'POST',accessToken:t,body});}
  const rpc=(name,body)=>request('rpc/'+name,body);
  async function readPosProducts(shop){
    const base='products?select=id,name,price,pos_price,available,pos_available,delivery_available,delivery_price,image,category,variants,stock,';
    const scope='&shop_id=eq.'+encodeURIComponent(shop)+'&order=name.asc';
    try{return await request(base+'inventory_stock_tracking,grocery_master_id,grocery_stock_tracking'+scope)}
    catch(e){
      if(e?.code!=='42703'||!String(e?.message||'').includes('inventory_stock_tracking'))throw e;
      const rows=await request(base+'grocery_master_id,grocery_stock_tracking'+scope);
      return (rows||[]).map(p=>({...p,inventory_stock_tracking:false}));
    }
  }
  const active=o=>o.payment_status==='UNPAID'&&o.status!=='cancelled';
  const productCategoryLabel=v=>String(v??'').trim()||'ไม่จัดหมวด';
  const productCategoryKey=v=>productCategoryLabel(v).toLocaleLowerCase('th-TH');
  const productCategories=()=>[...new Map(state.products.filter(p=>p.available&&p.pos_available).map(p=>[productCategoryKey(p.category),productCategoryLabel(p.category)])).entries()].sort((a,b)=>a[1].localeCompare(b[1],'th-TH'));
  function applyProductFilters(){const query=String(document.getElementById('qg-pos-search')?.value||'').trim().toLocaleLowerCase('th-TH');document.querySelectorAll('.qg-pos-product-card[data-name]').forEach(el=>{el.hidden=!( (el.dataset.search||el.dataset.name).includes(query) && (state.productCategory==='all'||el.dataset.category===state.productCategory) )});document.querySelectorAll('.qg-pos-category').forEach(el=>{const selected=el.dataset.categoryKey===state.productCategory;el.classList.toggle('selected',selected);el.setAttribute('aria-pressed',String(selected))})}
  const can=key=>state.owner||(state.staff?.permissions?.[key]===true)||(!(key in (state.staff?.permissions||{}))&&({'receive_order':'WAITER','send_kitchen':'WAITER','serve_order':'WAITER','cook_order':'KITCHEN','ready_order':'KITCHEN','close_bill':'CASHIER'}[key]===state.staff?.staff_role));
  const kitchenEnabled=()=>['food','cafe'].includes(String(state.shopCategory||'').trim().toLowerCase());
  const allowedStaffRoles=()=>kitchenEnabled()?['WAITER','CASHIER','KITCHEN']:['WAITER','CASHIER'];
  const root=()=>location.hash.replace('#','').split('/')[0];
  const selected=()=>state.orders.find(x=>x.id===state.selected);
  function linesFor(orderId){const grouped=new Map();for(const i of state.items.filter(x=>x.order_id===orderId)){const key=[i.product_id,i.description,i.unit_price,i.pos_batch,i.pos_kitchen_status].join('|');const old=grouped.get(key);if(old){old.quantity+=Number(i.quantity);old.total_price+=Number(i.total_price)}else grouped.set(key,{...i,quantity:Number(i.quantity),total_price:Number(i.total_price)})}return [...grouped.values()]};
  const lines=()=>linesFor(state.selected);
  const tableName=id=>state.tables.find(x=>x.id===id)?.label||'ไม่ระบุโต๊ะ';
  function tableStatus(table,bill){
    if(!bill)return table.active?{label:'ว่าง',tone:'available'}:{label:'ปิดใช้งาน',tone:'disabled'};
    if(kitchenEnabled()){
      const status=String(bill.kitchen_status||'').toUpperCase();
      if(status==='SERVED')return {label:'รอชำระเงิน',tone:'payment'};
      if(status==='READY')return {label:'พร้อมเสิร์ฟ',tone:'ready'};
      if(status==='COOKING'||status==='SENT_TO_KITCHEN')return {label:'กำลังเตรียม',tone:'preparing'};
      if(status==='NEW')return {label:'รอส่งครัว',tone:'new'};
    }
    return {label:'มีบิล',tone:'occupied'};
  }
  const draftScope=()=>({shopId:state.shop,actorId:qtSessionRead()?.authUserId,deviceId:window.QGPosOfflineDraftStore?.deviceId()});
  const draftTotal=d=>Number((d?.items||[]).reduce((sum,i)=>sum+i.priceSnapshot*i.quantity,0).toFixed(2));
  function draftReview(d){const issues=[];for(const item of d?.items||[]){const p=state.products.find(x=>x.id===item.productId);if(!p||p.available!==true||p.pos_available!==true){issues.push(item.nameSnapshot+' ไม่มีขายหน้าร้านแล้ว');continue}if(p.name!==item.nameSnapshot)issues.push(item.nameSnapshot+' เปลี่ยนชื่อสินค้า');const groups=posOptionGroups(p),groupMap=new Map(groups.map(g=>[g.key,g]));let valid=true,delta=0;for(const [key,g]of groupMap){const raw=item.options?.[key],selected=Array.isArray(raw)?raw:(raw==null?[]:[raw]),limits=posOptionLimits(g);if(selected.length<limits.min||selected.length>limits.max||new Set(selected).size!==selected.length){valid=false;break}for(const value of selected){const option=g.options.find(o=>o.key===value);if(!option){valid=false;break}delta+=Number(option.price_delta??option.price??0)}}if(!valid||Object.keys(item.options||{}).some(k=>!groupMap.has(k))){issues.push(item.nameSnapshot+' มีตัวเลือกที่ไม่มีหรือไม่ครบ');continue}const current=Number(p.pos_price??p.price);if(!Number.isFinite(current)||Math.abs(current-item.basePriceSnapshot)>0.001||Math.abs(current+delta-item.priceSnapshot)>0.001)issues.push(item.nameSnapshot+' ราคาเปลี่ยน');}return [...new Set(issues)]}
  async function refreshOfflineDrafts(){try{state.offlineDrafts=await window.QGPosOfflineDraftStore.list(draftScope());if(state.activeDraft)state.activeDraft=state.offlineDrafts.find(d=>d.id===state.activeDraft.id)||null}catch(e){console.warn('POS offline draft read failed',e)}}
  async function restoreOfflineSnapshot(actor){
    const store=window.QGPosOfflineDraftStore;if(!store||!actor)return false;
    try{const device=store.deviceId(),shop=store.lastShop(actor,device);if(!shop)return false;const scope={shopId:shop,actorId:actor,deviceId:device},[catalog,drafts]=await Promise.all([store.getCatalog(scope),store.list(scope)]);if(!catalog)return false;
      Object.assign(state,{shop,shopName:'ร้านค้า',shopCategory:'',owner:false,staff:null,staffRows:[],tables:catalog.tables||[],products:catalog.products||[],orders:[],items:[],offlineDrafts:drafts,offlineOnly:true,offlineCachedAt:catalog.savedAt,selected:null,view:'counter'});render();return true;
    }catch(e){console.warn('POS offline snapshot unavailable',e);return false}
  }
  function shell(title,body){document.title=title+' - QueueGo';document.body.className='qgm-app qg-pos-body';document.getElementById('app').innerHTML=`<main class="qg-pos"><header class="qg-pos-header"><button type="button" onclick="qgPosExit()" aria-label="กลับ">‹</button><strong>QueueGo POS</strong><button type="button" onclick="qgPosReload()" aria-label="โหลดข้อมูลใหม่">↻</button>${state.shop?'<button type="button" class="qg-pos-printer" onclick="document.getElementById(&quot;qg-printer-btn&quot;)?.click()" aria-label="เครื่องพิมพ์">🖨</button>':''}</header>${!navigator.onLine?`<p class="qg-pos-connection" role="alert">ไม่มีอินเทอร์เน็ต · บันทึกได้เฉพาะร่างตะกร้า${state.offlineCachedAt?' · แคตตาล็อก '+new Date(state.offlineCachedAt).toLocaleString('th-TH'):''} · ยังไม่สร้างบิล ไม่รับเงิน และไม่ส่งครัว</p>`:''}${body}</main>`}
  function message(e){const s=String(e?.message||e||'ผิดพลาด');toast(s);const box=document.querySelector('#qg-pos-error');if(box)box.textContent=s}
  function busy(v){state.loading=v;if(!v&&reloadRequested&&!loadTask){reloadRequested=false;window.qgPosReload()}document.querySelectorAll('.qg-pos button[data-write]').forEach(b=>b.disabled=v)}
  window.qgPosRetryPending=async()=>{const p=state.pendingCreate;if(!p||state.loading)return;if(p.shop!==state.shop||p.actor!==qtSessionRead()?.authUserId){state.pendingCreate=null;sessionStorage.removeItem(requestStore);return message('รายการค้างเป็นของบัญชีหรือร้านอื่น ระบบยกเลิกรายการในอุปกรณ์นี้แล้ว')}if(!navigator.onLine)return message('ไม่มีการเชื่อมต่อ');busy(true);try{if(p.kind==='options'){const result=await rpc('pos_add_product_with_options',{p_order:p.order||null,p_type:p.type,p_table:p.type==='DINE_IN'?p.table:null,p_product:p.product,p_note:p.note,p_options:p.options,p_request:p.request});state.selected=result.order_id}else state.selected=await rpc('pos_create_bill_once',{p_request:p.request,p_type:p.type,p_table:p.type==='DINE_IN'?p.table:null,p_product:p.product,p_note:p.note});state.mode=p.type;state.table=p.table;state.noTable=p.type==='DINE_IN'&&!p.table;state.pendingCreate=null;sessionStorage.removeItem(requestStore);await load()}catch(e){message(e)}finally{busy(false)}};
  async function readSnapshot(epoch,actor){
    const current=()=>epoch===generation&&root()==='pos'&&actor===qtSessionRead()?.authUserId;
    const noteDraft=document.getElementById('qg-pos-note')?.value||'';
    const searchDraft=document.getElementById('qg-pos-search')?.value||'';
    const shop=await rpc('pos_my_shop',{});if(!shop)throw Error('บัญชีนี้ยังไม่มีสิทธิ์ POS ของร้าน');if(!current())return;
    const profileRows=await request('shop_profiles?select=shop_name,public_category,metadata&id=eq.'+encodeURIComponent(shop));
    const shopProfile=profileRows?.[0]||{};
    const shopName=shopProfile.shop_name||'ร้านค้า';
    const shopCategory=String(shopProfile.public_category||shopProfile.metadata?.category||'').trim().toLowerCase();
    const owner=await rpc('pos_is_owner',{});if(!current())return;
    const [tables,products,orders,staff,openBills]=await Promise.all([
      request('pos_tables?select=id,label,active,qr_token&shop_id=eq.'+shop+'&order=label.asc'),
      readPosProducts(shop),
      request('orders?select=id,order_number,order_type,table_id,staff_id,status,kitchen_status,payment_status,payment_method,bill_status,cash_tendered,cash_change,paid_at,subtotal,total_amount,discount_amount,created_at&shop_id=eq.'+shop+'&sales_channel=eq.POS&order=created_at.desc&limit=200'),
      request('pos_staff?select=user_id,shop_id,display_name,staff_role,permissions,active&shop_id=eq.'+shop),
      request('orders?select=id,order_number,order_type,table_id,staff_id,status,kitchen_status,payment_status,payment_method,bill_status,cash_tendered,cash_change,paid_at,subtotal,total_amount,discount_amount,created_at&shop_id=eq.'+shop+'&sales_channel=eq.POS&payment_status=eq.UNPAID&status=neq.cancelled&order=created_at.desc')
    ]);
    if(!current())return;
    const mergedOrders=[...(openBills||[]),...(orders||[]).filter(o=>!(openBills||[]).some(b=>b.id===o.id))];
    const staffRows=staff||[],member=owner?null:staffRows.find(s=>s.user_id===actor&&s.active);
    if(!owner&&!member)throw Error('บัญชีพนักงานถูกปิดสิทธิ์');
    const ids=mergedOrders.map(o=>o.id);
    const items=ids.length?await request('order_items?select=id,order_id,product_id,item_name,description,quantity,unit_price,total_price,pos_kitchen_status,pos_batch,created_at&order_id=in.('+ids.join(',')+')&order=created_at.asc'):[];
    if(!current())return;
    const previousShop=state.shop;Object.assign(state,{shop,shopName,shopCategory,owner,staff:member,staffRows,tables:tables||[],products:products||[],orders:mergedOrders,items:items||[],offlineOnly:false,offlineCachedAt:null});if(previousShop!==shop){state.codes=[];state.codesLoaded=false;state.codeProduct=null;state.productCategory='all'}else if(state.productCategory!=='all'&&!productCategories().some(([key])=>key===state.productCategory))state.productCategory='all'
    try{const store=window.QGPosOfflineDraftStore;if(store){const scope=draftScope();store.rememberShop(scope);await store.saveCatalog(scope,state.products,state.tables);state.offlineDrafts=await store.list(scope);if(state.activeDraft)state.activeDraft=state.offlineDrafts.find(d=>d.id===state.activeDraft.id)||null}}catch(e){console.warn('POS offline cache not available',e)}
    if(state.pendingCreate&&(state.pendingCreate.shop!==shop||state.pendingCreate.actor!==actor)){
      state.pendingCreate=null;sessionStorage.removeItem(requestStore);
    }
    if(state.selected&&!state.orders.some(x=>x.id===state.selected))state.selected=null;
    render();
    if(noteDraft&&document.getElementById('qg-pos-note'))document.getElementById('qg-pos-note').value=noteDraft;
    if(searchDraft&&document.getElementById('qg-pos-search')){document.getElementById('qg-pos-search').value=searchDraft;window.qgPosFilter(searchDraft)}
    window.qgPrinterMount?.(shop,shopName);
    subscribe();
  }
  function load(){
    if(loadTask)return loadTask;
    const epoch=generation,actor=qtSessionRead()?.authUserId;
    const task=readSnapshot(epoch,actor).finally(()=>{if(loadTask===task)loadTask=null;if(epoch===generation&&reloadRequested&&!state.loading){reloadRequested=false;window.qgPosReload()}});
    loadTask=task;return task;
  }
  function changed(payload){
    window.qgPrinterOrderChanged?.(payload);
    if(loadTask||state.loading){reloadRequested=true;return}
    window.qgPosReload();
  }
  function tabs(){return `<nav class="qg-pos-tabs" aria-label="เมนู POS">${[['counter','ขายหน้าร้าน'],['tables','โต๊ะ'],['kitchen','ครัว'],['bills','คิดเงิน'],['shifts','กะเงินสด'],['codes','รหัสสินค้า'],['reports','ยอดขาย'],['history','ประวัติ'],['staff','พนักงาน']].filter(x=>(x[0]!=='kitchen'||kitchenEnabled())&&(state.owner||(['shifts'].includes(x[0])&&can('close_bill'))||(['codes','staff'].includes(x[0])&&can('manage_staff'))||!['reports','history','staff','shifts','codes'].includes(x[0]))).map(([key,label])=>`<button type="button" class="${state.view===key?'current':''}" ${state.view===key?'aria-current="page"':''} onclick="qgPosView('${key}')">${label}</button>`).join('')}</nav>`}
  function offlineDraftView(){
    const d=state.activeDraft;
    if(d){
      const issues=state.offlineOnly?['ต้องเชื่อมต่อเพื่อยืนยันสิทธิ์ ราคา และสินค้า']:draftReview(d),pending=d.items.some(i=>i.requestIds?.length),blockers=issues.filter(x=>!x.includes('เปลี่ยนชื่อสินค้า')&&!x.includes('ราคาเปลี่ยน'));
      const ready=Boolean(navigator.onLine&&!state.offlineOnly&&!state.loading&&!state.pendingCreate&&d.items.length&&can('receive_order')&&!blockers.length);
      return `<section class="qg-pos-panel qg-pos-offline-draft"><div class="qg-pos-draft-heading"><div><b>${pending?'ร่างที่รอตรวจบิลเดิม':'ร่างตะกร้า · ยังไม่ส่ง'}</b><small>${d.type==='DINE_IN'?'ทานที่ร้าน · '+(d.tableId?tableName(d.tableId):'ไม่ระบุโต๊ะ'):'รับกลับ'} · ${state.offlineOnly?'ออฟไลน์':'ทบทวนก่อนส่ง'}</small></div><button type="button" ${pending?'disabled':''} onclick="qgPosDraftDiscard('${d.id}')">ลบร่าง</button></div>${d.items.length?`<div class="qg-pos-draft-lines">${d.items.map((i,index)=>`<article><div><b>${esc(i.nameSnapshot)} × ${i.quantity}</b><small>${esc(i.optionLabel||'ตัวเลือกยังไม่เลือก')}</small></div><strong>${money(i.priceSnapshot*i.quantity)}</strong><button type="button" ${pending?'disabled':''} aria-label="ลบ ${esc(i.nameSnapshot)}" onclick="qgPosDraftRemoveLine(${index})">ลบ</button></article>`).join('')}</div><div class="qg-pos-draft-total"><span>ยอดตามราคาที่บันทึกไว้ · ยังไม่ใช่ยอดขาย</span><b>${money(draftTotal(d))}</b></div>`:'<p>เลือกรายการจากเมนูเพื่อเก็บเป็นร่างในอุปกรณ์นี้</p>'}<p class="qg-pos-draft-state">${issues.length?esc(issues.join(' · ')):'ตรวจสอบราคา สต็อก และสิทธิ์อีกครั้งก่อนส่ง'} · ยังไม่มีบิล การรับชำระ หรือส่งครัว</p>${d.items.length?`<button type="button" class="qg-pos-draft-submit" ${ready?'':'disabled'} onclick="qgPosDraftSubmit('${d.id}')">${pending?'ตรวจบิลเดิมและลองส่งซ้ำ':'ตรวจและส่งเป็นบิลจริง'}</button>`:''}</section>`;
    }
    if(!state.offlineDrafts.length)return '';
    return `<section class="qg-pos-panel qg-pos-offline-drafts"><h3>ร่างตะกร้าในอุปกรณ์นี้</h3>${state.offlineDrafts.map(x=>`<article><div><b>ยังไม่ส่ง · ${x.items.length} รายการ</b><small>${new Date(x.updatedAt).toLocaleString('th-TH')}</small></div><button type="button" onclick="qgPosDraftResume('${x.id}')">เปิดร่าง</button><button type="button" onclick="qgPosDraftDiscard('${x.id}')">ลบ</button></article>`).join('')}</section>`;
  }
  function counter(){const bill=selected(),occupied=new Map(state.orders.filter(o=>active(o)&&o.table_id).map(o=>[o.table_id,o]));return `<div class="qg-pos-workspace">${tabs()}<div class="qg-pos-counter"><div id="qg-pos-error" role="alert"></div>${state.pendingCreate?`<div class="qg-pos-connection">กำลังตรวจบิลก่อนหน้าที่ผลลัพธ์ไม่แน่ชัด <button type="button" data-write onclick="qgPosRetryPending()">ตรวจบิลเดิม</button></div>`:''}<div class="qg-pos-panel"><div class="qg-pos-switch"><button class="${state.mode==='DINE_IN'?'on':''}" onclick="qgPosMode('DINE_IN')">ทานที่ร้าน</button><button class="${state.mode==='TAKEAWAY'?'on':''}" onclick="qgPosMode('TAKEAWAY')">รับกลับ</button></div>${!state.selected&&!state.activeDraft?'<button type="button" class="qg-pos-add qg-pos-draft-start" onclick="qgPosDraftStart()">เริ่มร่างตะกร้า · ยังไม่ส่ง</button>':''}${offlineDraftView()}${state.mode==='DINE_IN'?`<h2 class="qg-pos-table-heading">เลือกโต๊ะ</h2><div class="qg-pos-tables"><button class="${state.noTable?'selected':''}" onclick="qgPosNoTable()"><b>ไม่ระบุโต๊ะ</b><small>ทานที่ร้าน</small></button>${state.tables.filter(t=>t.active).map(t=>{const o=occupied.get(t.id),status=tableStatus(t,o);return `<div class="qg-pos-counter-table"><button class="${(bill?.table_id||state.table)===t.id?'selected':''}" onclick="qgPosTable('${t.id}')"><b>${esc(t.label)}</b><small class="qg-pos-table-status qg-pos-table-status-${status.tone}">${esc(status.label)}${o?' · '+esc(o.order_number):''}</small></button><button type="button" class="qg-pos-table-qr-direct" onclick="event.stopPropagation();qgPosQR('${t.id}')">ดู QR</button></div>`}).join('')}</div>${!state.tables.some(t=>t.active)&&can('manage_staff')?'<button type="button" class="qg-pos-add" onclick="qgPosEditTable()">＋ เพิ่มโต๊ะ</button>':''}`:`<button class="qg-pos-add" onclick="qgPosNewTakeaway()">＋ เปิดบิลรับกลับ</button>`}</div><div class="qg-pos-grid"><section class="qg-pos-catalog"><input id="qg-pos-search" type="search" aria-label="ค้นหาสินค้า" placeholder="ค้นหาสินค้า" oninput="qgPosFilter(this.value)"><section class="qg-pos-scan"><label for="qg-pos-code-input">สแกนบาร์โค้ด / SKU</label><div class="qg-pos-scan-row"><input id="qg-pos-code-input" type="text" inputmode="search" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="สแกนรหัสสินค้า แล้วกด Enter" aria-describedby="qg-pos-scan-status" onkeydown="if(event.key==='Enter'){event.preventDefault();qgPosScanLookup()}"><button type="button" onclick="qgPosScanLookup()">เพิ่มสินค้า</button></div><div id="qg-pos-scan-status" role="status" aria-live="polite"></div><small>รองรับเครื่องสแกนแบบคีย์บอร์ดและการกรอกรหัสด้วยมือ</small></section><div class="qg-pos-categories" role="group" aria-label="หมวดหมู่สินค้า"><button type="button" class="qg-pos-category selected" data-category-key="all" aria-pressed="true" onclick="qgPosCategory('all')">ทั้งหมด</button>${productCategories().map(([key,label])=>`<button type="button" class="qg-pos-category" data-category-key="${esc(key)}" aria-pressed="false" onclick="qgPosCategory(${esc(JSON.stringify(key))})">${esc(label)}</button>`).join('')}</div>${kitchenEnabled()?'<input id="qg-pos-note" placeholder="หมายเหตุสำหรับครัว (ถ้ามี)" maxlength="500">':''}<div class="qg-pos-products">${state.products.filter(p=>p.available&&p.pos_available).map(p=>{const tracked=p.inventory_stock_tracking===true||(p.grocery_master_id&&p.grocery_stock_tracking===true),stock=Number(p.stock||0),soldOut=tracked&&stock<=0;return `<article class="qg-pos-product-card" data-name="${esc(p.name.toLocaleLowerCase('th-TH'))}" data-search="${esc((p.name+' '+productCategoryLabel(p.category)).toLocaleLowerCase('th-TH'))}" data-category="${esc(productCategoryKey(p.category))}"><button type="button" class="qg-pos-product-main" ${soldOut?'disabled aria-label="สินค้าหมดสต็อก"':''} onclick="qgPosAdd('${p.id}')">${p.image?`<img loading="lazy" src="${esc(p.image)}" alt="">`:'<span class="qg-pos-product-image-placeholder" aria-hidden="true">□</span>'}<span class="qg-pos-product-copy"><b>${esc(p.name)}</b><small>${money(p.pos_price??p.price)}${tracked?` · เหลือ ${stock}`:''}</small></span>${soldOut?'':'<span class="qg-pos-product-plus" aria-hidden="true">+</span>'}</button>${can('edit_price')?`<button type="button" class="qg-pos-price-edit" aria-label="แก้ราคาหน้าร้าน ${esc(p.name)}" onclick="qgPosChangePrice('${p.id}')">แก้ราคา</button>`:''}</article>`}).join('')||'<p>ยังไม่มีสินค้าที่ขายหน้าร้าน</p>'}</div></section><section class="qg-pos-cart" data-expanded="${cartExpanded}">
      <button type="button" class="qg-pos-cart-toggle" aria-controls="qg-pos-cart-detail" aria-expanded="${cartExpanded}" onclick="qgPosToggleCart(this)">
        <span>รายการในบิล (${lines().reduce((sum,line)=>sum+line.quantity,0)})</span><b>${money(bill?.total_amount)}</b>
      </button>
      <div id="qg-pos-cart-detail"><h2>บิล ${bill?esc(bill.order_number):'ใหม่'}</h2>${bill?`<p class="qg-pos-sub">${esc(bill.order_type==='DINE_IN'?'ทานที่ร้าน • '+tableName(bill.table_id):'รับกลับ')}${kitchenEnabled()?' · '+esc(bill.kitchen_status):''}</p><div class="qg-pos-lines">${lines().map(i=>`<div><span><b>${esc(i.item_name)} × ${i.quantity}</b><small>${esc(i.description||'')}</small></span><strong>${money(i.total_price)}</strong>${bill.kitchen_status==='NEW'?`<div class="qg-pos-quantity"><button type="button" aria-label="เพิ่มจำนวน ${esc(i.item_name)}" onclick="qgPosAdd('${i.product_id}','${encodeURIComponent(i.description||'').replace(/'/g,'%27')}')">＋</button><button type="button" aria-label="ลดจำนวน ${esc(i.item_name)}" onclick="qgPosReduce('${i.product_id}','${encodeURIComponent(i.description||'').replace(/'/g,'%27')}')">−</button></div>`:''}</div>`).join('')||'<p>เลือกสินค้าเพื่อเริ่มบิล</p>'}</div><div class="qg-pos-total"><span>ยอดรวม${bill.discount_amount?' · ลด '+money(bill.discount_amount):''}</span><b>${money(bill.total_amount)}</b></div><div class="qg-pos-actions">${kitchenEnabled()&&bill.kitchen_status==='NEW'&&can('send_kitchen')?`<button data-write onclick="qgPosAction('send')">ส่งเข้าครัว</button>`:''}${kitchenEnabled()&&bill.kitchen_status==='READY'&&can('serve_order')?`<button data-write onclick="qgPosAction('serve')">เสิร์ฟแล้ว</button>`:''}${can('discount')?`<button class="quiet" data-write onclick="qgPosDiscount()">ส่วนลด</button>`:''}${can('cancel_bill')?`<button class="quiet" data-write onclick="qgPosAction('cancel')">ยกเลิกบิล</button>`:''}</div>`:'<p>เลือกโต๊ะหรือเปิดบิลรับกลับ แล้วแตะเมนูสินค้า</p>'}</div>${bill&&can('close_bill')&&(!kitchenEnabled()||['READY','SERVED'].includes(bill.kitchen_status))?`<button data-write class="qg-pos-checkout" onclick="qgPosPay()">ชำระเงิน</button>`:''}</section></div><h2>บิลที่ยังไม่ปิด</h2><div class="qg-pos-bills">${state.orders.filter(active).map(o=>`<button onclick="qgPosOpen('${o.id}')">${esc(o.order_type==='DINE_IN'?'ทานที่ร้าน • '+tableName(o.table_id):'รับกลับ')} · ${esc(o.order_number)}<b>${money(o.total_amount)}</b></button>`).join('')||'<p>ยังไม่มีบิล</p>'}</div></div></div>`}
  function kitchen(){
    if(!kitchenEnabled())return counter();
    const pos=state.orders.filter(o=>active(o)&&o.kitchen_status!=='NEW'&&o.kitchen_status!=='SERVED').map(o=>{
      const group=state.items.filter(i=>i.order_id===o.id),last=Math.max(0,...group.map(i=>Number(i.pos_batch||0)));
      const batch=group.filter(i=>Number(i.pos_batch||0)===last&&i.pos_kitchen_status!=='SERVED');
      return `<article class="qg-pos-panel qg-pos-kitchen"><div><b>${esc(o.order_type==='DINE_IN'?'ทานที่ร้าน • '+tableName(o.table_id):'รับกลับ')}</b><span>${esc(o.kitchen_status)}</span></div><small>${esc(o.order_number)}</small>${batch.map(i=>`<p>${esc(i.item_name)} × ${i.quantity} ${i.description?'· '+esc(i.description):''}</p>`).join('')}${o.kitchen_status==='SENT_TO_KITCHEN'&&can('cook_order')?`<button data-write onclick="qgPosAction('cook','${o.id}')">เริ่มทำ</button>`:o.kitchen_status==='COOKING'&&can('ready_order')?`<button data-write onclick="qgPosAction('ready','${o.id}')">พร้อมเสิร์ฟ</button>`:o.kitchen_status==='READY'&&can('serve_order')?`<button data-write onclick="qgPosAction('serve','${o.id}')">เสิร์ฟแล้ว</button>`:''}</article>`;
    });
    return `${tabs()}<div id="qg-pos-error" role="alert"></div><h2>คิวครัวหน้าร้าน</h2>${pos.join('')||'<p>ยังไม่มีบิลหน้าร้านเข้าครัว</p>'}`;
  }

  function staff(){if(!state.owner&&!can('manage_staff'))return '<p>ไม่มีสิทธิ์จัดการพนักงาน</p>';return `${tabs()}<div id="qg-pos-error" role="alert"></div><section class="qg-pos-panel"><h2>บัญชีพนักงาน</h2><p>พนักงานสมัครด้วยอีเมลของตนเอง แล้วใช้รหัสเชิญที่ร้านออกให้</p><label>หน้าที่พนักงาน<select id="qg-pos-invite-role"><option value="WAITER">พนักงานเสิร์ฟ</option><option value="CASHIER">แคชเชียร์</option>${kitchenEnabled()?'<option value="KITCHEN">ครัว</option>':''}</select></label><button data-write onclick="qgPosInvite()">สร้างรหัสเชิญ (ใช้ครั้งเดียว ภายใน 24 ชม.)</button><div id="qg-pos-invite"></div><div id="qg-pos-staff-list"></div></section>`}
  function codesView(){if(!can('manage_staff'))return '<p>ไม่มีสิทธิ์จัดการรหัสสินค้า</p>';const p=state.products.find(x=>x.id===state.codeProduct);return `${tabs()}<div id="qg-pos-error" role="alert"></div><section class="qg-pos-panel"><h2>รหัสสินค้า · SKU / บาร์โค้ด</h2><p class="qg-pos-code-help">ผูกรหัสหลายรายการเข้ากับสินค้าในร้าน ระบบใช้รหัสที่สแกนเพื่อเพิ่มสินค้านี้ลงบิลด้วยราคาหน้าร้านปัจจุบัน</p><label for="qg-pos-code-product-search">ค้นหาสินค้าในร้าน</label><input id="qg-pos-code-product-search" type="search" placeholder="พิมพ์ชื่อสินค้า" oninput="qgPosCodeFilter(this.value)"><div id="qg-pos-code-products"></div>${p?`<section class="qg-pos-code-selected"><div><b>${esc(p.name)}</b><small>${money(p.pos_price??p.price)}</small></div><label>ชนิดรหัส<select id="qg-pos-code-type"><option value="barcode">บาร์โค้ด (EAN/UPC 8–14 หลัก)</option><option value="sku">SKU ของร้าน</option></select></label><label>รหัสสินค้า<input id="qg-pos-code-value" maxlength="64" autocomplete="off" autocapitalize="characters" placeholder="สแกนหรือกรอกรหัส"></label><button class="qg-pos-add" data-write onclick="qgPosCodeSave()">บันทึกรหัสให้สินค้านี้</button><button class="qg-pos-code-back" type="button" onclick="qgPosCodeSelect(null)">เลือกสินค้าอื่น</button></section>`:''}<h3 class="qg-pos-code-heading">รหัสที่บันทึกแล้ว</h3><div id="qg-pos-codes-list">${state.codesLoading?'กำลังโหลดรหัสสินค้า...':state.codesLoaded?'':'กำลังโหลดรหัสสินค้า...'}</div></section>`}
  function reports(){return `${tabs()}<div id="qg-pos-error" role="alert"></div><section class="qg-pos-panel qg-pos-report-panel"><h2>ยอดขายและสินค้าขายดี</h2><div class="qg-pos-switch qg-pos-report-periods" role="group" aria-label="ช่วงยอดขาย">${[1,7,30].map(n=>`<button type="button" data-report-days="${n}" class="${state.reportDays===n?'on':''}" aria-pressed="${state.reportDays===n}" onclick="qgPosReport(${n})">${n===1?'วันนี้':n+' วัน'}</button>`).join('')}</div><div id="qg-pos-report" role="region" aria-live="polite">กำลังโหลด...</div></section><section class="qg-pos-panel"><h2>การจัดส่งโดยร้าน</h2><p>รายงานแบบอ่านอย่างเดียวจากออเดอร์ QueueGo Delivery ที่ร้านมอบหมาย แสดง GP และเงินที่ร้านรับภาระแยกเป็นรายออเดอร์</p><div id="qg-pos-shop-delivery" role="region" aria-live="polite">กำลังโหลด...</div></section><h2>บิลที่ชำระแล้ว</h2><div class="qg-pos-bills">${state.orders.filter(o=>o.payment_status==='PAID').map(o=>`<div class="qg-pos-row"><button onclick="qgPosReceipt('${o.id}')">${esc(o.order_number)} · ${esc(o.order_type==='DINE_IN'?tableName(o.table_id):'รับกลับ')} · ${money(o.total_amount)}</button>${can('refund')?`<button onclick="qgPosRefund('${o.id}')">บันทึกคืนเงินจริง</button>`:''}</div>`).join('')||'<p>ยังไม่มีบิล</p>'}</div>`}
  const DELIVERY_HISTORY_PAGE_SIZE=50;
  window.qgPosShopDeliverySummary=async()=>{
    const el=document.getElementById('qg-pos-shop-delivery');
    if(!el||!state.owner||!state.shop)return;
    const requestShop=String(state.shop);
    const requestActor=qtSessionRead()?.authUserId??null;
    if(state.deliveryHistoryShop!==requestShop||state.deliveryHistoryActor!==requestActor){
      state.deliveryHistoryShop=requestShop;
      state.deliveryHistoryActor=requestActor;
      state.deliveryHistoryOffset=0;
      state.deliveryHistoryHasNext=false;
    }
    const requestId=++state.deliveryHistoryRequest;
    const requestGeneration=generation;
    const offset=state.deliveryHistoryOffset;
    const isCurrent=()=>requestId===state.deliveryHistoryRequest
      &&requestGeneration===generation
      &&requestShop===String(state.shop)
      &&requestActor===(qtSessionRead()?.authUserId??null)
      &&root()==='pos'
      &&state.owner===true;
    state.deliveryHistoryLoading=true;
    el.setAttribute('aria-busy','true');
    el.innerHTML='<p>กำลังโหลดประวัติการจัดส่ง...</p>';
    try{
      const rows=await request(
        'orders?select=id,order_number,status,delivery_fee,rider_delivery_payout,gp_rate,gp_amount,merchant_delivery_funded,merchant_delivery_subsidy_amount,created_at'+
        '&shop_id=eq.'+encodeURIComponent(requestShop)+
        '&sales_channel=eq.QUEUEGO_DELIVERY&delivery_assignment_source=eq.merchant'+
        '&order=created_at.desc,id.desc&limit='+(DELIVERY_HISTORY_PAGE_SIZE+1)+'&offset='+offset
      );
      if(!isCurrent()||!el.isConnected)return;
      const result=Array.isArray(rows)?rows:[];
      state.deliveryHistoryHasNext=result.length>DELIVERY_HISTORY_PAGE_SIZE;
      const page=result.slice(0,DELIVERY_HISTORY_PAGE_SIZE);
      const cards=page.map(o=>'<div class="qg-pos-row"><span><b>'+esc(o.order_number||o.id)+'</b><small>'+esc(o.status)+' · '+new Date(o.created_at).toLocaleString('th-TH')+'</small><small>GP '+esc(o.gp_rate)+'% · '+money(o.gp_amount)+'</small><small>'+(o.merchant_delivery_funded?'ร้านรับภาระค่าส่ง '+money(o.merchant_delivery_subsidy_amount):'ค่าส่งลูกค้า '+money(o.delivery_fee))+'</small></span><strong>ไรเดอร์ '+money(o.rider_delivery_payout??o.delivery_fee??0)+'</strong></div>').join('');
      const first=page.length?offset+1:0,last=offset+page.length;
      const empty=offset===0?'<p>ยังไม่มีออเดอร์ที่ร้านมอบหมาย</p>':'<p>ไม่พบรายการในหน้านี้ ลองย้อนกลับไปหน้าก่อนหน้า</p>';
      el.innerHTML=(cards||empty)+
        '<div class="qg-pos-switch qg-pos-report-periods" role="group" aria-label="หน้าประวัติการจัดส่ง">'+
        '<span aria-live="polite">รายการ '+first+'–'+last+(state.deliveryHistoryHasNext?' · ยังมีรายการถัดไป':'')+'</span>'+
        '<button type="button" onclick="qgPosShopDeliveryPage(-1)" '+(offset===0?'disabled':'')+'>ก่อนหน้า</button>'+
        '<button type="button" onclick="qgPosShopDeliveryPage(1)" '+(!state.deliveryHistoryHasNext?'disabled':'')+'>ถัดไป</button></div>';
    }catch(e){
      if(isCurrent()&&el.isConnected){
        el.innerHTML='<p role="alert">โหลดรายงานการจัดส่งไม่สำเร็จ</p>';
        message(e);
      }
    }finally{
      if(isCurrent()){
        state.deliveryHistoryLoading=false;
        if(el.isConnected)el.setAttribute('aria-busy','false');
      }
    }
  };
  window.qgPosShopDeliveryPage=async direction=>{
    const step=Number(direction);
    if(!Number.isInteger(step)||![-1,1].includes(step)||state.deliveryHistoryLoading)return;
    if(step<0){
      if(state.deliveryHistoryOffset===0)return;
      state.deliveryHistoryOffset=Math.max(0,state.deliveryHistoryOffset-DELIVERY_HISTORY_PAGE_SIZE);
    }else{
      if(!state.deliveryHistoryHasNext)return;
      state.deliveryHistoryOffset+=DELIVERY_HISTORY_PAGE_SIZE;
    }
    await window.qgPosShopDeliverySummary();
  };
  function shifts(){return `${tabs()}<div id="qg-pos-error" role="alert"></div><section class="qg-pos-panel"><div class="qg-pos-shift-head"><div><p class="qg-pos-eyebrow">เครื่องคิดเงิน</p><h2>กะรับเงินสด</h2></div><button class="qg-pos-shift-reload" onclick="qgPosShiftLoad()" aria-label="โหลดกะใหม่">↻</button></div><div id="qg-pos-shift-content">${state.shiftLoading?'กำลังโหลดข้อมูลกะ...':state.shiftError?`<p role="alert">${esc(state.shiftError)}</p><button class="qg-pos-add" onclick="qgPosShiftLoad()">ลองอีกครั้ง</button>`:'กำลังโหลดข้อมูลกะ...'}</div></section><section class="qg-pos-panel"><h2>วิธีนับยอด</h2><p>ยอดคาดหมาย = เงินตั้งต้น + เงินสดสุทธิจากบิลในกะนี้ ระบบคำนวณจากรายการชำระและรายการคืนเงินจริงใน POS</p><p>ยอดต่างและหมายเหตุจะถูกเก็บในประวัติกะ เพื่อให้ร้านตรวจสอบย้อนหลังได้</p></section>`}

  function tablesView(){
    const manageable=can('manage_staff');
    const cards=state.tables.map(t=>{const bill=state.orders.find(o=>active(o)&&o.table_id===t.id),status=tableStatus(t,bill);
      return `<div class="qg-pos-table-card"><button type="button" onclick="qgPosTable('${t.id}')"><b>${esc(t.label)}</b><small class="qg-pos-table-status qg-pos-table-status-${status.tone}" aria-label="สถานะ ${esc(t.label)}: ${esc(status.label)}">${esc(status.label)}${bill?' · '+esc(bill.order_number):''}</small></button><button type="button" class="qg-pos-table-qr-main" onclick="qgPosQR('${t.id}')" aria-label="ดู QR Code ${esc(t.label)}">ดู QR Code</button>${manageable?`<button type="button" class="qg-pos-table-edit" onclick="qgPosEditTable('${t.id}')" aria-label="แก้ไข ${esc(t.label)}">แก้ไข</button><button type="button" class="qg-pos-table-delete" onclick="qgPosDeleteTable('${t.id}')" aria-label="ลบ ${esc(t.label)}">ลบโต๊ะ</button>`:''}</div>`;
    });
    return `${tabs()}<div id="qg-pos-error" role="alert"></div><h2>โต๊ะ</h2>${manageable?'<button type="button" class="qg-pos-add" data-write onclick="qgPosEditTable()">＋ เพิ่มโต๊ะ</button>':''}<div class="qg-pos-tables qg-pos-table-list">${cards.join('')||'<p>ยังไม่มีโต๊ะที่ตั้งไว้</p>'}</div><button class="qg-pos-add" onclick="qgPosNoTable();qgPosView('counter')">＋ รับออเดอร์แบบไม่ระบุโต๊ะ</button>`;
  }
  function billsView(){return `${tabs()}<h2>บิลรอคิดเงิน</h2><div class="qg-pos-bills">${state.orders.filter(o=>active(o)&&(!kitchenEnabled()||['READY','SERVED'].includes(o.kitchen_status))).map(o=>`<button onclick="qgPosOpen('${o.id}')">${esc(o.order_type==='DINE_IN'?tableName(o.table_id):'รับกลับ')} · ${esc(o.order_number)} <b>${money(o.total_amount)}</b></button>`).join('')||'<p>ยังไม่มีบิลรอชำระ</p>'}</div>`}
  function historyView(){return `${tabs()}<section class="qg-pos-panel"><h2>ประวัติออเดอร์</h2><div class="qg-pos-switch"><input type="date" id="qg-pos-history-date" value="${new Date(Date.now()+7*3600000).toISOString().slice(0,10)}" onchange="qgPosHistory()"><select id="qg-pos-history-type" onchange="qgPosHistory()"><option value="ALL">ทั้งหมด</option><option value="DINE_IN">ทานที่ร้าน</option><option value="TAKEAWAY">รับกลับ</option></select></div><div id="qg-pos-history-list">กำลังโหลด...</div></section>`}
  window.qgPosHistory=async()=>{const el=document.getElementById('qg-pos-history-list');if(!el||!state.owner)return;try{const day=document.getElementById('qg-pos-history-date').value,type=document.getElementById('qg-pos-history-type').value;const start=new Date(day+'T00:00:00+07:00'),end=new Date(start.getTime()+86400000);const rows=await request('orders?select=id,order_number,order_type,sales_channel,status,total_amount,created_at,staff_id&shop_id=eq.'+state.shop+'&sales_channel=eq.POS&created_at=gte.'+encodeURIComponent(start.toISOString())+'&created_at=lt.'+encodeURIComponent(end.toISOString())+'&order=created_at.desc&limit=200');if(!el.isConnected)return;el.innerHTML=rows.filter(o=>type==='ALL'||o.order_type===type).map(o=>`<div class="qg-pos-row"><span><b>${esc(o.order_number)}</b><small>${esc(o.order_type)} · ${new Date(o.created_at).toLocaleTimeString('th-TH')} · ${esc(o.status)} · ${esc(state.staffRows.find(s=>s.user_id===o.staff_id)?.display_name||'ร้าน')}</small></span><strong>${money(o.total_amount)}</strong></div>`).join('')||'<p>ไม่พบออเดอร์ในวันที่เลือก</p>'}catch(e){message(e)}};
  window.qgPosNoTable=()=>{if(state.scanBusy)return message('รอสแกนรายการปัจจุบันให้เสร็จก่อน');if(state.activeDraft?.items.length&&state.activeDraft.tableId)return message('ลบร่างหรือแยกทำร่างใหม่ก่อนเปลี่ยนโต๊ะ');state.mode='DINE_IN';state.table=null;state.noTable=true;state.selected=null;if(state.activeDraft){state.activeDraft.type='DINE_IN';state.activeDraft.tableId=null;window.QGPosOfflineDraftStore.save(state.activeDraft).then(refreshOfflineDrafts).catch(message)}render()};
  window.qgPosChangePreview=()=>{const o=selected(),m=document.getElementById('qg-pos-method')?.value,input=document.getElementById('qg-pos-cash'),label=document.getElementById('qg-pos-cash-label'),display=document.getElementById('qg-pos-change');if(!o||!label)return;label.hidden=display.hidden=m!=='cash';if(m==='cash')display.innerHTML='เงินทอน <strong>'+(!input.value?'—':money(Math.max(0,Number(input.value)-Number(o.total_amount))))+'</strong>'};
  function render(){if(root()!=='pos')return;if(!kitchenEnabled()&&state.view==='kitchen')state.view='counter';shell('หน้าร้าน',state.view==='counter'?counter():state.view==='tables'?tablesView():state.view==='kitchen'?kitchen():state.view==='bills'?billsView():state.view==='shifts'?shifts():state.view==='codes'?codesView():state.view==='reports'?reports():state.view==='history'?historyView():staff());if(state.view==='reports'){window.qgPosReport(1);window.qgPosShopDeliverySummary()}if(state.view==='shifts')window.qgPosShiftLoad();if(state.view==='codes'){window.qgPosCodesLoad();window.qgPosCodeFilter(document.getElementById('qg-pos-code-product-search')?.value||'')}if(state.view==='history')window.qgPosHistory();if(state.view==='staff')staffList()}
  function staffList(){const el=document.getElementById('qg-pos-staff-list');if(!el)return;el.innerHTML=state.staffRows.map(s=>`<div class="qg-pos-row"><b>${esc(s.display_name)} · ${esc(s.staff_role)} ${s.active?'':'(ปิดสิทธิ์)'}</b><button data-write onclick="qgPosStaffEdit('${s.user_id}')">สิทธิ์</button></div>`).join('')}
  function subscribe(){
    if(subscribeTask||!state.shop||document.hidden||!navigator.onLine)return;
    const epoch=generation,shop=state.shop,actor=qtSessionRead()?.authUserId;
    const current=()=>epoch===generation&&root()==='pos'&&shop===state.shop&&actor===qtSessionRead()?.authUserId;
    const task=(async()=>{
      if(state.channel){const channel=state.channel,client=state.client,accessToken=await token();if(current()&&state.channel===channel&&state.client===client)await client.realtime.setAuth(accessToken);return}
      if(!window.supabase?.createClient)await new Promise((resolve,reject)=>{
        const sc=document.createElement('script');let finished=false;
        const finish=error=>{if(finished)return;finished=true;clearTimeout(timer);sc.onload=sc.onerror=null;if(cancelSdkLoad===cancel)cancelSdkLoad=null;if(error){sc.remove();reject(error)}else resolve()};
        const cancel=()=>finish(Error('ออกจากหน้าร้านแล้ว'));cancelSdkLoad=cancel;
        const timer=setTimeout(()=>finish(Error('โหลด Realtime เกินเวลา กรุณาลองใหม่')),10000);
        sc.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.10/dist/umd/supabase.min.js';sc.onload=()=>finish();sc.onerror=()=>finish(Error('โหลด Realtime ไม่สำเร็จ กรุณาลองใหม่'));document.head.append(sc);
      });
      if(!current())return;
      const client=window.supabase.createClient(QT_SUPABASE_CONFIG.URL,QT_SUPABASE_CONFIG.KEY,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
      await client.realtime.setAuth(await token());
      if(!current()){await client.removeAllChannels();return}
      state.client=client;
      const channel=client.channel('pos-'+shop+'-'+crypto.randomUUID())
        .on('postgres_changes',{event:'*',schema:'public',table:'orders',filter:'shop_id=eq.'+shop},p=>{if(current()&&state.client===client)changed(p)})
        .on('postgres_changes',{event:'*',schema:'public',table:'pos_tables',filter:'shop_id=eq.'+shop},()=>{if(current()&&state.client===client)changed()})
        .on('postgres_changes',{event:'*',schema:'public',table:'pos_staff',filter:'shop_id=eq.'+shop},()=>{if(current()&&state.client===client)changed()});
      state.channel=channel;
      channel.subscribe(status=>{if(!current()||state.client!==client)return;if(status==='SUBSCRIBED'){clearTimeout(reconnectTimer);reconnectTimer=null;changed()}else if(['CHANNEL_ERROR','TIMED_OUT','CLOSED'].includes(status)){state.channel=null;state.client=null;client.removeChannel(channel);message('การเชื่อมต่อ Realtime ขัดข้อง กำลังเชื่อมต่อใหม่');scheduleReconnect()}});
    })().catch(e=>{if(current()){message(e);scheduleReconnect()}}).finally(()=>{if(subscribeTask===task)subscribeTask=null});
    subscribeTask=task;
  }
  function scheduleReconnect(){if(reconnectTimer!==null||root()!=='pos'||document.hidden||!navigator.onLine)return;const epoch=generation;reconnectTimer=setTimeout(()=>{reconnectTimer=null;if(epoch===generation&&root()==='pos'&&!document.hidden&&navigator.onLine)window.qgPosReload()},15000)}
  function disconnect(){cartExpanded=false;generation++;cancelSdkLoad?.();clearTimeout(reconnectTimer);reconnectTimer=null;reloadRequested=false;loadTask=null;subscribeTask=null;if(state.channel)state.client?.removeChannel(state.channel);state.channel=null;state.client=null;state.shop=null;state.selected=null;window.qgPrinterDisconnect?.()}
  window.qgPosDisconnect=disconnect;
  window.qgPosRoute=function(){if(root()==='pos-staff-join')return joinView();if(root()==='pos'){if(!qtSessionRead()?.accessToken)return window.renderShopLogin();shell('หน้าร้าน','<p>กำลังโหลดหน้าร้าน...</p>');load().catch(e=>{if(root()!=='pos')return;shell('หน้าร้าน',`<div id="qg-pos-error" role="alert"></div><button onclick="qgPosExit()">กลับ</button>`);message(e)});return}if(qtSessionRead()?.role==='pos_staff'){location.hash='#pos';return}disconnect();return};


  window.qtShopDoLogin=async function(e){
    const returnToPos=location.hash.replace('#','').split('/')[0]==='pos';
    e.preventDefault();if(window.qgmLoginPending)return false;
    const value=document.getElementById('qt-shop-login')?.value.trim(),password=document.getElementById('qt-shop-password')?.value;if(!value||!password)return false;
    const btn=e.submitter||e.currentTarget?.querySelector('[type=submit]');window.qgmLoginPending=true;btn.disabled=true;btn.textContent='กำลังเข้าสู่ระบบ…';
    try{
      const email=value.includes('@')?value:qtAuthEmailFromPhone(value),auth=await qtSupabaseAuth('token?grant_type=password',{email,password});
      const [identity,rows]=await Promise.all([qtLoadOwnMerchantIdentity(auth.access_token,auth.user.id),qtSupabaseTable('pos_staff?select=user_id,shop_id,active&user_id=eq.'+auth.user.id,{accessToken:auth.access_token})]);
      const profile=identity?.profile||null;
      if(profile?.role==='admin')throw Error('บัญชีนี้เป็นบัญชี Admin กรุณาเข้าสู่ระบบที่หน้า Admin');
      if(profile&&['suspended','deleted'].includes(profile.status))throw Error('บัญชีถูกระงับหรือปิดใช้งาน');
      if(rows?.length){
        if(!rows[0].active)throw Error('บัญชีพนักงานถูกปิดสิทธิ์');
        setSession({userId:auth.user.id,authUserId:auth.user.id,accessToken:auth.access_token,refreshToken:auth.refresh_token,expiresAt:auth.expires_at*1000,role:'pos_staff'});location.hash='#pos';window.qtShopRoute();return false;
      }
      if(!profile||!identity?.user)throw Error('ไม่พบบัญชีร้านค้าในฐานข้อมูล');const u=identity.user;
      if(u.type!=='shop')throw Error('บัญชีนี้ยังไม่ได้เข้าร่วมร้านค้า กรุณาใส่รหัสเชิญ');
      if(!u.shopProfileId)throw Error('ไม่พบข้อมูลร้านค้า กรุณาติดต่อแอดมิน');
      QT_DB_CACHE.qt_users=[u];if(identity.shop)QT_SYNC.profileMaps={shopById:new Map([[identity.shop.id,u.id]]),shopByUserId:new Map([[u.id,identity.shop.id]])};qtMarkClean('qt_users');setSession({userId:u.id,authUserId:profile.auth_user_id,accessToken:auth.access_token,refreshToken:auth.refresh_token||null,expiresAt:auth.expires_at?Number(auth.expires_at)*1000:qtJwtExpiryMs(auth.access_token),role:profile.role});try{localStorage.removeItem('qg-merchant-fast-v21:'+profile.auth_user_id)}catch(_){}navigate(returnToPos?'pos':'dashboard');setTimeout(()=>qtBackgroundHydrate({light:false}),0);
    }catch(err){message(err);return false}
    finally{window.qgmLoginPending=false;if(btn.isConnected){btn.disabled=false;btn.textContent='เข้าสู่ระบบ'}}return false;
  };
  function joinView(){shell('พนักงานหน้าร้าน',`<section class="qg-pos-panel"><h1>เข้าร่วมร้านค้า</h1><p>ใช้บัญชีพนักงานของคุณเองและรหัสเชิญจากเจ้าของร้าน</p><form id="qg-pos-join-form"><label>ชื่อพนักงาน<input name="name" required maxlength="100"></label><label>อีเมล<input name="email" type="email" required autocomplete="email"></label><label>รหัสผ่าน<input name="password" type="password" minlength="8" required autocomplete="new-password"></label><label>รหัสเชิญ<input name="secret" required autocomplete="off"></label><button type="submit">สมัครและเข้าร่วมร้าน</button></form><div id="qg-pos-error" role="alert"></div><button class="quiet" onclick="navigate('login')">กลับไปเข้าสู่ระบบ</button></section>`);document.getElementById('qg-pos-join-form').onsubmit=async e=>{e.preventDefault();const f=e.currentTarget,b=f.querySelector('button[type=submit]');b.disabled=true;try{const email=f.elements.namedItem('email').value.trim().toLowerCase(),password=f.elements.namedItem('password').value,name=f.elements.namedItem('name').value.trim(),secret=f.elements.namedItem('secret').value.trim();let auth;try{auth=await qtSupabaseAuth('token?grant_type=password',{email,password})}catch(err){auth=await qtSupabaseAuth('signup',{email,password,data:{name,role:'customer'}})}auth=auth.session||auth;if(!auth.access_token){message('สมัครบัญชีแล้ว กรุณายืนยันอีเมล จากนั้นกลับมาใส่ข้อมูลเดิมเพื่อเข้าร่วมร้าน');return}setSession({userId:auth.user.id,authUserId:auth.user.id,accessToken:auth.access_token,refreshToken:auth.refresh_token,expiresAt:auth.expires_at*1000,role:'pos_staff'});await rpc('pos_join_shop',{p_secret:secret,p_display_name:name});location.hash='#pos';window.qtShopRoute()}catch(err){if(qtSessionRead()?.role==='pos_staff')qtSessionClear();message(err)}finally{b.disabled=false}}}
  window.qgPosExit=()=>{if(qtSessionRead()?.role==='pos_staff'){disconnect();qtSessionClear();location.hash='#login'}else navigate('dashboard')};
  window.qgPosReload=async()=>{if(root()!=='pos'||state.loading)return;try{await load()}catch(e){if(navigator.onLine===false&&await restoreOfflineSnapshot(qtSessionRead()?.authUserId))return;message(e);if(!state.channel)scheduleReconnect()}};
  window.qgPosToggleCart=button=>{
    cartExpanded=!cartExpanded;
    button.setAttribute('aria-expanded',String(cartExpanded));
    button.closest('.qg-pos-cart').dataset.expanded=String(cartExpanded);
  };
  window.qgPosView=v=>{if(!['counter','tables','kitchen','bills','shifts','codes','reports','history','staff'].includes(v))return;if(state.scanBusy&&v!=='counter')return message('รอสแกนรายการปัจจุบันให้เสร็จก่อน');state.view=v;render()};window.qgPosMode=m=>{if(state.scanBusy)return message('รอสแกนรายการปัจจุบันให้เสร็จก่อน');if(state.activeDraft?.items.length)return message('ลบร่างหรือแยกทำร่างใหม่ก่อนเปลี่ยนประเภทบิล');state.mode=m;state.selected=null;state.table=null;state.noTable=false;if(state.activeDraft){state.activeDraft.type=m;state.activeDraft.tableId=null}render()};
  window.qgPosTable=id=>{if(state.scanBusy)return message('รอสแกนรายการปัจจุบันให้เสร็จก่อน');if(state.activeDraft?.items.length&&state.activeDraft.tableId!==id)return message('ลบร่างหรือแยกทำร่างใหม่ก่อนเปลี่ยนโต๊ะ');const t=state.tables.find(x=>x.id===id);if(!t)return message('ไม่พบโต๊ะของร้าน');const bill=state.orders.find(o=>o.table_id===id&&active(o));if(!t.active&&!bill)return message('โต๊ะนี้ปิดใช้งานอยู่');if(bill&&!confirm(t.label+' มีบิล '+bill.order_number+' เปิดอยู่\nต้องการเปิดบิลเดิมหรือไม่?'))return;state.mode='DINE_IN';state.table=id;state.noTable=false;state.selected=bill?.id||null;if(state.activeDraft){state.activeDraft.type='DINE_IN';state.activeDraft.tableId=id;window.QGPosOfflineDraftStore.save(state.activeDraft).then(refreshOfflineDrafts).catch(message)}state.view='counter';render()};
  window.qgPosNewTakeaway=()=>{if(state.scanBusy)return message('รอสแกนรายการปัจจุบันให้เสร็จก่อน');if(state.activeDraft?.items.length)return message('ลบร่างหรือแยกทำร่างใหม่ก่อนเปลี่ยนประเภทบิล');state.mode='TAKEAWAY';state.table=null;state.selected=null;if(state.activeDraft){state.activeDraft.type='TAKEAWAY';state.activeDraft.tableId=null}render()};
  window.qgPosOpen=id=>{if(state.scanBusy)return message('รอสแกนรายการปัจจุบันให้เสร็จก่อน');const o=state.orders.find(x=>x.id===id);if(!o)return;state.mode=o.order_type;state.table=o.table_id;state.noTable=o.order_type==='DINE_IN'&&!o.table_id;state.selected=id;state.view='counter';render()};
  window.qgPosFilter=()=>applyProductFilters();
  window.qgPosCategory=key=>{state.productCategory=String(key||'all');applyProductFilters()};
  const scanContextCurrent=c=>Boolean(c&&root()==='pos'&&state.view==='counter'&&state.shop===c.shop&&qtSessionRead()?.authUserId===c.actor&&state.mode===c.mode&&state.table===c.table&&state.noTable===c.noTable&&(state.scanAddInProgress||state.selected===c.expectedSelected));
  const scanStatus=s=>{const el=document.getElementById('qg-pos-scan-status');if(el)el.textContent=s};
  function posOptionGroups(product){
    const variants=Array.isArray(product?.variants)?product.variants:[],groups=variants.filter(g=>g&&g.schema==='queuego.menu-options.v1'&&Array.isArray(g.options));
    if(groups.length)return groups;
    const legacy=variants.filter(x=>typeof x==='string'&&x.trim());
    return legacy.length?[{key:'variant',name:'ตัวเลือกสินค้า',type:'single',required:true,options:legacy.map((name,i)=>({key:name,name,price_delta:0}))}]:[];
  }
  function posOptionLimits(group){const count=Array.isArray(group?.options)?group.options.length:0;if(group?.type==='single')return{min:group.required===true?1:0,max:1};const min=group?.min==null||group.min===''?NaN:Number(group.min),max=group?.max==null||group.max===''?NaN:Number(group.max);return{min:Number.isInteger(min)&&min>=0?min:(group?.required===true?1:0),max:Number.isInteger(max)&&max>=0?Math.min(max,count):count}}
  function choosePosOptions(product,groups){
    if(pendingOptionResolver)return Promise.resolve(null);
    return new Promise(resolve=>{
      pendingOptionResolver=resolve;
      const groupsHtml=groups.map(g=>{const limits=posOptionLimits(g);return `<fieldset data-option-group="${esc(g.key)}" data-min-select="${limits.min}" data-max-select="${limits.max}"><legend>${esc(g.name)}${limits.min>0?' · เลือกอย่างน้อย '+limits.min:''}${limits.max<g.options.length?' · ไม่เกิน '+limits.max:''}</legend><div>${g.options.map((o,i)=>`<label><input type="${g.type==='multi'?'checkbox':'radio'}" name="qg-pos-option-${esc(g.key)}" value="${esc(o.key)}" ${g.type==='single'&&g.required&&i===0?'checked':''}><span>${esc(o.name)}</span><small>${Number(o.price_delta??o.price??0)?'+ '+money(o.price_delta??o.price):'ราคาเดิม'}</small></label>`).join('')}</div></fieldset>`}).join('');
      const dialog=document.createElement('section');dialog.className='qg-pos-option-overlay';dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');dialog.setAttribute('aria-labelledby','qg-pos-option-title');dialog.innerHTML=`<div class="qg-pos-option-dialog"><header><h2 id="qg-pos-option-title">เลือกตัวเลือก · ${esc(product.name)}</h2><p>ราคาตั้งต้น ${money(product.pos_price??product.price)} · ราคาเพิ่มคำนวณจากข้อมูลร้าน</p></header><div class="qg-pos-option-groups">${groupsHtml}</div><div class="qg-pos-option-actions"><button type="button" onclick="qgPosOptionFinish(false)">ยกเลิก</button><button type="button" class="confirm" onclick="qgPosOptionFinish(true)">เพิ่มลงบิล</button></div></div>`;document.body.append(dialog);
      dialog.querySelector('input')?.focus();
    });
  }
  window.qgPosOptionFinish=approved=>{
    const dialog=document.querySelector('.qg-pos-option-overlay'),resolve=pendingOptionResolver;if(!dialog||!resolve)return;
    let selections=null;
    if(approved){selections={};for(const field of dialog.querySelectorAll('[data-option-group]')){const key=field.dataset.optionGroup,inputs=[...field.querySelectorAll('input:checked')],radio=field.querySelector('input[type=radio]'),min=Number(field.dataset.minSelect||0),max=Number(field.dataset.maxSelect||field.querySelectorAll('input').length);if(inputs.length<min){field.querySelector('input')?.focus();return message('กรุณาเลือก '+(radio?'หนึ่งตัวเลือก':'อย่างน้อย '+min+' รายการ')+' '+(field.querySelector('legend')?.textContent||'ตัวเลือกสินค้า'))}if(inputs.length>max){field.querySelector('input')?.focus();return message('เลือกได้ไม่เกิน '+max+' รายการ')}if(radio){if(inputs.length)selections[key]=inputs[0].value}else selections[key]=inputs.map(input=>input.value)} }
    pendingOptionResolver=null;dialog.remove();resolve(selections);
  };
  window.qgPosScanLookup=()=>{
    const input=document.getElementById('qg-pos-code-input'),code=input?.value?.trim();if(!code)return message('สแกนหรือกรอกรหัสสินค้าก่อน');
    if(!navigator.onLine)return message('ไม่มีการเชื่อมต่อ รหัสสินค้าจะไม่ถูกเพิ่มจนกว่าจะกลับมาออนไลน์');
    if(!can('receive_order'))return message('บัญชีนี้ไม่มีสิทธิ์รับออเดอร์');
    if(state.pendingCreate)return message('มีรายการก่อนหน้ารอการยืนยัน กดตรวจรายการเดิมก่อนสแกนต่อ');
    if(state.mode==='DINE_IN'&&!state.table&&!state.noTable)return message('เลือกโต๊ะหรือไม่ระบุโต๊ะก่อนสแกน');
    if(state.scanBusy&&!scanContextCurrent(state.scanContext))return message('บิลหรือบัญชีเปลี่ยนระหว่างสแกน กรุณาตรวจบิลก่อนสแกนต่อ');
    if(!state.scanBusy)state.scanContext={shop:state.shop,actor:qtSessionRead()?.authUserId,mode:state.mode,table:state.table,noTable:state.noTable,expectedSelected:state.selected};
    state.scanQueue.push(code);if(input)input.value='';scanStatus(`รับรหัสแล้ว · รอเพิ่ม ${state.scanQueue.length} รายการ`);void drainPosScanQueue();
  };
  async function drainPosScanQueue(){
    if(state.scanBusy)return;state.scanBusy=true;const context=state.scanContext;
    try{
      while(state.scanQueue.length){
        if(!scanContextCurrent(context)){state.scanQueue=[];scanStatus('บริบทบิลเปลี่ยนแล้ว รายการสแกนที่เหลือถูกหยุด');break}
        while(state.loading&&scanContextCurrent(context))await new Promise(resolve=>setTimeout(resolve,40));
        if(!scanContextCurrent(context)){state.scanQueue=[];break}
        const code=state.scanQueue.shift();scanStatus(`กำลังค้นหา ${code}…`);
        let match;
        try{match=await rpc('pos_product_code_lookup',{p_code:code})}catch(e){scanStatus(`ค้นหารหัส ${code} ไม่สำเร็จ: ${String(e?.message||e)}`);state.scanQueue=[];break}
        if(!scanContextCurrent(context)){state.scanQueue=[];break}
        if(!match){scanStatus(`ไม่พบรหัส ${code} ในร้านนี้`);continue}
        if(match.available!==true||match.pos_available!==true){scanStatus(`${match.name} ปิดขายหน้าร้านอยู่`);continue}
        if(!state.products.some(p=>p.id===match.product_id))state.products.push({id:match.product_id,name:match.name,price:match.price,pos_price:match.price,available:match.available,pos_available:match.pos_available,image:match.image||null,variants:match.variants||[]});
        state.scanAddInProgress=true;let added;try{added=await window.qgPosAdd(match.product_id)}finally{state.scanAddInProgress=false}
        if(!added){scanStatus(`เพิ่ม ${match.name} ไม่สำเร็จ ตรวจบิลแล้วลองอีกครั้ง`);state.scanQueue=[];break}
        context.expectedSelected=state.selected;scanStatus(`เพิ่ม ${match.name} แล้ว${state.scanQueue.length?` · รออีก ${state.scanQueue.length} รายการ`:''}`);
      }
    }finally{if(state.scanContext===context)state.scanContext=null;state.scanBusy=false}
  }
  window.qgPosCodeFilter=q=>{const el=document.getElementById('qg-pos-code-products');if(!el)return;const term=String(q||'').trim().toLowerCase();if(!term){el.innerHTML='<p class="qg-pos-code-empty">พิมพ์ชื่อสินค้าเพื่อเลือกรายการ</p>';return}const rows=state.products.filter(p=>String(p.name||'').toLowerCase().includes(term)).slice(0,25);el.innerHTML=rows.length?`<div class="qg-pos-code-products">${rows.map(p=>`<button type="button" onclick="qgPosCodeSelect('${p.id}')"><b>${esc(p.name)}</b><small>${money(p.pos_price??p.price)}</small></button>`).join('')}</div>`:'<p class="qg-pos-code-empty">ไม่พบสินค้าในร้าน</p>'};
  window.qgPosCodeSelect=id=>{if(!can('manage_staff'))return message('ไม่มีสิทธิ์จัดการรหัสสินค้า');if(id&&!state.products.some(p=>p.id===id))return message('ไม่พบสินค้าในร้าน');state.codeProduct=id||null;render()};
  window.qgPosCodesLoad=async()=>{
    if(!can('manage_staff')||state.codesLoading)return;
    if(state.codesLoaded){paintPosCodes();return}
    state.codesLoading=true;const shop=state.shop,actor=qtSessionRead()?.authUserId,epoch=generation;const el=document.getElementById('qg-pos-codes-list');if(el)el.textContent='กำลังโหลดรหัสสินค้า...';
    try{const rows=await rpc('pos_product_codes_for_shop');if(epoch!==generation||shop!==state.shop||actor!==qtSessionRead()?.authUserId)return;state.codes=Array.isArray(rows)?rows:[];state.codesLoaded=true;paintPosCodes()}
    catch(e){if(epoch===generation&&shop===state.shop){const target=document.getElementById('qg-pos-codes-list');if(target)target.innerHTML=`<p role="alert">โหลดรหัสสินค้าไม่สำเร็จ: ${esc(e?.message||e)}</p><button type="button" onclick="qgPosCodesLoad()">ลองอีกครั้ง</button>`}}
    finally{state.codesLoading=false}
  };
  function paintPosCodes(){const el=document.getElementById('qg-pos-codes-list');if(!el)return;const rows=state.codes;if(!rows.length){el.innerHTML='<p class="qg-pos-code-empty">ยังไม่มี SKU หรือบาร์โค้ดที่ผูกไว้</p>';return}el.innerHTML=`<div class="qg-pos-code-list">${rows.map(c=>`<article><div><b>${esc(c.product_name)}</b><small>${c.code_type==='barcode'?'บาร์โค้ด':'SKU'} · ${esc(c.code)}</small></div><button type="button" class="qg-pos-code-remove" onclick="qgPosCodeRemove('${c.id}')" aria-label="ลบรหัส ${esc(c.code)}">ลบรหัส</button></article>`).join('')}</div>`}
  window.qgPosCodeSave=async()=>{if(!can('manage_staff')||state.loading)return message('ไม่มีสิทธิ์จัดการรหัสสินค้า');const code=document.getElementById('qg-pos-code-value')?.value?.trim()||'',type=document.getElementById('qg-pos-code-type')?.value||'',product=state.products.find(p=>p.id===state.codeProduct);if(!product)return message('เลือกสินค้าก่อนบันทึกรหัส');if(!code)return message('กรอกรหัสสินค้าก่อน');if(!navigator.onLine)return message('ไม่มีการเชื่อมต่อ');busy(true);try{await rpc('pos_product_code_save',{p_product:product.id,p_code_type:type,p_code:code});state.codesLoaded=false;await window.qgPosCodesLoad();const input=document.getElementById('qg-pos-code-value');if(input)input.value='';toast('บันทึกรหัสสินค้าแล้ว')}catch(e){message(e)}finally{busy(false)}};
  window.qgPosCodeRemove=async id=>{if(!can('manage_staff')||state.loading)return message('ไม่มีสิทธิ์จัดการรหัสสินค้า');const row=state.codes.find(c=>c.id===id);if(!row)return message('ไม่พบรหัสสินค้า');if(!confirm(`ลบรหัส ${row.code} ออกจาก ${row.product_name}?`))return;busy(true);try{await rpc('pos_product_code_remove',{p_id:id});state.codesLoaded=false;await window.qgPosCodesLoad();toast('ลบรหัสสินค้าแล้ว')}catch(e){message(e)}finally{busy(false)}};
  window.qgPosDraftStart=async()=>{
    if(state.activeDraft)return message('มีร่างตะกร้าเปิดอยู่แล้ว');
    if(state.selected)return message('ปิดหรือออกจากบิลจริงก่อนเริ่มร่างตะกร้า');
    if(!state.shop)return message('ยังไม่ทราบร้าน POS สำหรับผูกร่างนี้');
    if(navigator.onLine&&!can('receive_order'))return message('บัญชีนี้ไม่มีสิทธิ์รับออเดอร์');
    try{const scope=draftScope();state.activeDraft={id:crypto.randomUUID(),requestId:crypto.randomUUID(),shopId:scope.shopId,actorId:scope.actorId,deviceId:scope.deviceId,type:state.mode,tableId:state.mode==='DINE_IN'?(state.noTable?null:state.table):null,items:[]};await window.QGPosOfflineDraftStore.save(state.activeDraft);await refreshOfflineDrafts();render()}catch(e){message(e)}
  };
  window.qgPosDraftResume=id=>{const scope=draftScope(),draft=state.offlineDrafts.find(x=>x.id===id&&x.shopId===scope.shopId&&x.actorId===scope.actorId&&x.deviceId===scope.deviceId);if(!draft)return message('ไม่พบร่างของบัญชีและอุปกรณ์นี้');if(state.selected)return message('ออกจากบิลจริงก่อนเปิดร่าง');state.activeDraft=draft;state.mode=draft.type;state.table=draft.tableId;state.noTable=draft.type==='DINE_IN'&&!draft.tableId;state.view='counter';render()};
  window.qgPosDraftDiscard=async id=>{const scope=draftScope(),draft=state.offlineDrafts.find(x=>x.id===id&&x.shopId===scope.shopId&&x.actorId===scope.actorId&&x.deviceId===scope.deviceId);if(!draft)return message('ไม่พบร่างของบัญชีและอุปกรณ์นี้');if(draft.items.some(i=>i.requestIds?.length))return message('ร่างนี้เคยส่งแล้วและยังไม่ทราบผล กรุณาออนไลน์เพื่อตรวจด้วยรหัสเดิมก่อนลบ');if(!confirm('ลบร่างตะกร้านี้ออกจากอุปกรณ์หรือไม่? ยังไม่มีการสร้างบิลหรือรับชำระเงิน'))return;try{await window.QGPosOfflineDraftStore.remove(id,scope);if(state.activeDraft?.id===id)state.activeDraft=null;await refreshOfflineDrafts();render()}catch(e){message(e)}};
  window.qgPosDraftSubmit=async id=>{
    const scope=draftScope(),draft=state.activeDraft;
    if(!navigator.onLine)return message('ต้องเชื่อมต่ออินเทอร์เน็ตก่อนส่งร่าง');
    if(state.loading||state.draftSaving||state.pendingCreate||!draft||draft.id!==id||draft.shopId!==scope.shopId||draft.actorId!==scope.actorId||draft.deviceId!==scope.deviceId)return message('ไม่พบร่างหรือมีรายการ POS ค้างที่ต้องตรวจสอบก่อน');
    if(!can('receive_order'))return message('บัญชีนี้ไม่มีสิทธิ์รับออเดอร์');
    const issues=draftReview(draft),blockers=issues.filter(x=>!x.includes('เปลี่ยนชื่อสินค้า')&&!x.includes('ราคาเปลี่ยน'));
    if(blockers.length)return message(blockers.join(' · '));
    const total=draft.items.reduce((sum,i)=>{const p=state.products.find(x=>x.id===i.productId);if(!p)return sum;let delta=0;for(const [key,value]of Object.entries(i.options||{})){const g=posOptionGroups(p).find(x=>x.key===key),values=Array.isArray(value)?value:[value];for(const v of values)delta+=Number(g?.options?.find(o=>o.key===v)?.price_delta??0)}return sum+(Number(p.pos_price??p.price)+delta)*i.quantity},0);
    if(!confirm(`ส่งร่างขึ้นระบบเป็นบิลจริงหรือไม่? ราคาและสินค้าแต่ละรายการจะตรวจซ้ำบนเซิร์ฟเวอร์\nยอดตามราคาปัจจุบัน: ${money(total)}${issues.length?'\n\n'+issues.join(' · '):''}\n\nการส่งจะยังไม่รับชำระเงินและไม่ส่งรายการเข้าครัว`))return;
    state.draftSaving=true;busy(true);
    try{
      for(const item of draft.items){item.requestIds=Array.isArray(item.requestIds)?item.requestIds.slice(0,item.quantity):[];while(item.requestIds.length<item.quantity)item.requestIds.push(crypto.randomUUID())}
      state.activeDraft=await window.QGPosOfflineDraftStore.save(draft);
      const result=await rpc('pos_submit_offline_draft',{p_request:draft.requestId,p_type:draft.type,p_table:draft.type==='DINE_IN'?draft.tableId:null,p_items:draft.items.map(i=>({product_id:i.productId,quantity:i.quantity,options:i.options||{},request_ids:i.requestIds}))});
      state.selected=result.order_id;state.activeDraft=null;await window.QGPosOfflineDraftStore.remove(draft.id,scope);await refreshOfflineDrafts();toast(result.replayed?'ยืนยันบิลจากร่างเดิมแล้ว':'ส่งร่างและสร้างบิลแล้ว · ยังไม่รับชำระเงิน');await load();
    }catch(e){
      const status=Number(e?.status||e?.statusCode||e?.response?.status);
      if(status>=400&&status<500){for(const item of draft.items)item.requestIds=[];try{state.activeDraft=await window.QGPosOfflineDraftStore.save(draft)}catch(_){} }
      message(e);await refreshOfflineDrafts();render();
    }finally{state.draftSaving=false;busy(false)}
  };
  window.qgPosDraftRemoveLine=async index=>{const draft=state.activeDraft;if(!draft||state.draftSaving)return;if(draft.items.some(i=>i.requestIds?.length))return message('ร่างนี้เคยส่งแล้วและยังไม่ทราบผล กรุณาออนไลน์เพื่อตรวจด้วยรหัสเดิมก่อนแก้ไข');if(!Number.isInteger(index)||!draft.items[index])return;state.draftSaving=true;try{draft.items.splice(index,1);if(!draft.items.length){await window.QGPosOfflineDraftStore.remove(draft.id,draftScope());state.activeDraft=null}else await window.QGPosOfflineDraftStore.save(draft);await refreshOfflineDrafts();render()}catch(e){message(e)}finally{state.draftSaving=false}};
  async function addToLocalDraft(product,options){
    if(state.selected){message('บิลจริงที่เปิดอยู่จะไม่ถูกแก้เมื่อออฟไลน์');return false}
    if(!state.activeDraft){await window.qgPosDraftStart();if(!state.activeDraft)return false}
    const scope=draftScope(),draft=state.activeDraft;if(draft.shopId!==scope.shopId||draft.actorId!==scope.actorId||draft.deviceId!==scope.deviceId){state.activeDraft=null;message('ร่างนี้เป็นของบัญชี ร้าน หรืออุปกรณ์อื่น');return false}
    if(draft.items.some(i=>i.requestIds?.length)){message('ร่างนี้เคยส่งแล้วและยังไม่ทราบผล กรุณาออนไลน์เพื่อตรวจด้วยรหัสเดิมก่อนแก้ไข');return false}
    if(product.available!==true||product.pos_available!==true){message('สินค้านี้ไม่ได้เปิดขายหน้าร้านตามข้อมูลที่บันทึกล่าสุด');return false}
    if(draft.type==='DINE_IN'&&!draft.tableId&&!state.noTable){message('เลือกโต๊ะหรือไม่ระบุโต๊ะก่อน');return false}
    const groups=posOptionGroups(product),chosenLabels=[];let optionDelta=0;
    for(const g of groups){const picked=options?.[g.key],selected=Array.isArray(picked)?picked:(picked==null?[]:[picked]);for(const key of selected){const opt=g.options.find(x=>x.key===key);if(!opt){message('ตัวเลือกสินค้าเปลี่ยน กรุณาออนไลน์เพื่อตรวจสอบ');return false}optionDelta+=Number(opt.price_delta??opt.price??0);chosenLabels.push(`${g.name}: ${opt.name||key}`)}}
    const basePrice=Number(product.pos_price??product.price);if(!Number.isFinite(basePrice)||basePrice<0){message('ราคาสินค้าที่บันทึกไว้ไม่พร้อมใช้งาน');return false}
    const name=String(product.name||'').slice(0,200),signature=JSON.stringify(options||{}),found=draft.items.find(i=>i.productId===product.id&&JSON.stringify(i.options||{})===signature);
    if(!found&&draft.items.length>=100){message('ร่างนี้มีสินค้าเกิน 100 รายการ');return false}if(found&&found.quantity>=99){message('จำนวนสินค้าในร่างนี้ถึงขีดจำกัดแล้ว');return false}
    state.draftSaving=true;try{if(found)found.quantity++;else draft.items.push({productId:product.id,quantity:1,nameSnapshot:name,basePriceSnapshot:basePrice,priceSnapshot:Number((basePrice+optionDelta).toFixed(2)),options:options||{},optionLabel:chosenLabels.join(' · ')});draft.type=state.mode;draft.tableId=draft.type==='DINE_IN'?(state.noTable?null:state.table):null;await window.QGPosOfflineDraftStore.save(draft);await refreshOfflineDrafts();state.activeDraft=state.offlineDrafts.find(x=>x.id===draft.id)||draft;render();return true}catch(e){message(e);return false}finally{state.draftSaving=false}
  }
  window.qgPosAdd=async(id,encodedNote)=>{
    if(state.loading)return false;
    if(!navigator.onLine||state.activeDraft){const product=state.products.find(p=>p.id===id);if(!product){message('ไม่พบสินค้าในแคตตาล็อกที่บันทึกไว้');return false}const groups=posOptionGroups(product);let options={};if(groups.length){options=await choosePosOptions(product,groups);if(!options)return false}return addToLocalDraft(product,options)}
    if(!can('receive_order')){message('บัญชีนี้ไม่มีสิทธิ์รับออเดอร์');return false}
    if(state.mode==='DINE_IN'&&!state.table&&!state.noTable){message('เลือกโต๊ะหรือไม่ระบุโต๊ะก่อน');return false}
    const product=state.products.find(p=>p.id===id);if(!product){message('ไม่พบสินค้าในร้าน');return false}
    const groups=posOptionGroups(product);let options=null;
    if(groups.length){options=await choosePosOptions(product,groups);if(!options)return false}
    const note=encodedNote===undefined?(document.getElementById('qg-pos-note')?.value.trim()||''):decodeURIComponent(encodedNote);
    if(state.pendingCreate){
      const same=state.pendingCreate.kind==='options'&&state.pendingCreate.product===id&&state.pendingCreate.note===note&&state.pendingCreate.table===state.table&&state.pendingCreate.type===state.mode&&JSON.stringify(state.pendingCreate.options)===JSON.stringify(options);
      if(!same){message('มีรายการก่อนหน้าที่ยังไม่ทราบผล กดตรวจรายการเดิมก่อนเพิ่มสินค้า');render();return false}
    }
    if(!state.selected&&state.pendingCreate&&(state.pendingCreate.product!==id||state.pendingCreate.note!==note||state.pendingCreate.table!==state.table||state.pendingCreate.type!==state.mode))
      {message('มีบิลก่อนหน้าที่ยังไม่ทราบผล กดสินค้าเดิมอีกครั้งเพื่อตรวจสอบก่อน');render();return false}
    busy(true);
    try{
      if(groups.length){
        state.pendingCreate ||= {kind:'options',request:crypto.randomUUID(),product:id,note,options,order:state.selected||null,table:state.table,type:state.mode,shop:state.shop,actor:qtSessionRead()?.authUserId};
        sessionStorage.setItem(requestStore,JSON.stringify(state.pendingCreate));
        const pending=state.pendingCreate;
        const result=await rpc('pos_add_product_with_options',{p_order:pending.order,p_type:pending.type,p_table:pending.type==='DINE_IN'?pending.table:null,p_product:pending.product,p_note:pending.note,p_options:pending.options,p_request:pending.request});
        state.selected=result.order_id;state.mode=pending.type;state.table=pending.table;state.noTable=pending.type==='DINE_IN'&&!pending.table;state.pendingCreate=null;sessionStorage.removeItem(requestStore);
      }else if(!state.selected){
        state.pendingCreate ||= {request:crypto.randomUUID(),product:id,note,table:state.table,type:state.mode,shop:state.shop,actor:qtSessionRead()?.authUserId};
        sessionStorage.setItem(requestStore,JSON.stringify(state.pendingCreate));
        state.selected=await rpc('pos_create_bill_once',{p_request:state.pendingCreate.request,p_type:state.mode,p_table:state.mode==='DINE_IN'?state.table:null,p_product:id,p_note:note});
        state.pendingCreate=null;sessionStorage.removeItem(requestStore);
      }else state.selected=await rpc('pos_edit_bill',{p_order:state.selected,p_type:state.mode,p_table:state.mode==='DINE_IN'?state.table:null,p_product:id,p_quantity:1,p_note:note});
      await load();return true;
    }catch(e){message(e);if(state.pendingCreate)render();return false}finally{busy(false)}
  };
  window.qgPosReduce=async(id,encoded)=>{if(state.loading)return;busy(true);try{await rpc('pos_edit_bill',{p_order:state.selected,p_type:state.mode,p_table:state.table,p_product:id,p_quantity:-1,p_note:decodeURIComponent(encoded)});await load()}catch(e){message(e)}finally{busy(false)}};
  window.qgPosAction=async(action,id)=>{if(state.loading)return;if(['send','cook','ready','serve'].includes(action)&&!kitchenEnabled())return message('ร้านนี้ไม่มีระบบครัว');if(!navigator.onLine)return message('ไม่มีการเชื่อมต่อ');const order=id||state.selected;if(!order)return;let reason=null;if(action==='cancel'){reason=prompt('เหตุผลที่ยกเลิกบิล (อย่างน้อย 3 ตัวอักษร)');if(reason===null)return;if(reason.trim().length<3)return message('กรุณาระบุเหตุผลที่ยกเลิก')}busy(true);try{await (action==='cancel'?rpc('pos_cancel_bill',{p_order:order,p_reason:reason.trim()}):rpc('pos_bill_action',{p_order:order,p_action:action,p_method:null}));if(action==='cancel')state.selected=null;await load()}catch(e){await load().catch(()=>{});message(e)}finally{busy(false)}};
  window.qgPosPay=()=>{const o=selected();if(!o)return;document.querySelector('.qg-pos-pay-overlay')?.remove();const dialog=document.createElement('section');dialog.className='qg-pos-pay-overlay';dialog.innerHTML=`<div class="qg-pos-pay-dialog"><h2>คิดเงิน · ${esc(o.order_number)}</h2><p>ยอดที่ต้องรับ <strong>${money(o.total_amount)}</strong></p><label>วิธีชำระ<select id="qg-pos-method"><option value="cash">เงินสด</option><option value="bank_transfer">โอนเงิน</option><option value="promptpay">พร้อมเพย์</option><option value="card">บัตร</option><option value="other">อื่น ๆ</option></select></label><label id="qg-pos-cash-label">รับเงินสด<input id="qg-pos-cash" type="number" min="0" step="0.01" inputmode="decimal" oninput="qgPosChangePreview()"></label><p id="qg-pos-change">เงินทอน <strong>—</strong></p><p id="qg-pos-external-payment-note" role="status" hidden>ระบบนี้บันทึกวิธีชำระเงินเท่านั้น ไม่ตรวจสอบยอดโอน พร้อมเพย์ หรือบัตรอัตโนมัติ กรุณาตรวจหลักฐานการรับเงินจริงของร้านก่อนปิดบิล</p><label id="qg-pos-external-payment-check" hidden><input id="qg-pos-external-payment-confirmed" type="checkbox"> ฉันตรวจสอบแล้วว่าร้านได้รับเงินจริง</label><div><button onclick="this.closest('.qg-pos-pay-overlay').remove()">กลับ</button><button class="confirm" data-write onclick="qgPosConfirmPay()">ยืนยันรับเงินและปิดบิล</button></div></div>`;document.body.append(dialog);document.getElementById('qg-pos-method').onchange=()=>{const external=document.getElementById('qg-pos-method').value!=='cash';document.getElementById('qg-pos-external-payment-note').hidden=!external;document.getElementById('qg-pos-external-payment-check').hidden=!external;document.getElementById('qg-pos-external-payment-confirmed').checked=false;window.qgPosChangePreview()};document.getElementById('qg-pos-method').onchange()};
  window.qgPosConfirmPay=async()=>{const o=selected(),method=document.getElementById('qg-pos-method')?.value;if(!o||!method||state.loading)return;if(!navigator.onLine)return message('ไม่มีการเชื่อมต่อ');busy(true);const btn=document.querySelector('.qg-pos-pay-dialog button.confirm');if(btn)btn.disabled=true;try{const total=Number(o.total_amount);if(o.total_amount==null||(typeof o.total_amount==='string'&&!o.total_amount.trim())||!Number.isFinite(total)||total<0)throw Error('ยอดบิลไม่ถูกต้อง กรุณาโหลดบิลใหม่');if(method!=='cash'&&!document.getElementById('qg-pos-external-payment-confirmed')?.checked)throw Error('กรุณาตรวจหลักฐานรับเงินจริงและยืนยันก่อนปิดบิล');const rawCash=method==='cash'?String(document.getElementById('qg-pos-cash')?.value??'').trim():null;const cash=method==='cash'?Number(rawCash):null;if(method==='cash'&&(!rawCash||!Number.isFinite(cash)||cash<total))throw Error('ระบุเงินสดที่รับอย่างน้อยเท่ายอดบิล');const paid=await rpc('pos_take_payment',{p_order:o.id,p_method:method,p_cash_received:cash});document.querySelector('.qg-pos-pay-overlay')?.remove();await load();window.qgPosReceipt(paid.id)}catch(e){try{await load();if(state.orders.find(x=>x.id===o.id)?.payment_status==='PAID'){document.querySelector('.qg-pos-pay-overlay')?.remove();window.qgPosReceipt(o.id);return}}catch(_){}message(e);if(btn)btn.disabled=false}finally{busy(false)}};
  window.qgPosDiscount=async()=>{const o=selected();if(!o)return;const input=prompt('ยอดส่วนลด (บาท)',String(o.discount_amount||0));if(input===null)return;const amount=Number(input),total=Number(o.total_amount),priorDiscount=Number(o.discount_amount??0),maxDiscount=total+priorDiscount;if(!input.trim()||!Number.isFinite(amount)||amount<0||!/^\d+(?:\.\d{1,2})?$/.test(input.trim())||o.total_amount==null||(typeof o.total_amount==='string'&&!o.total_amount.trim())||!Number.isFinite(total)||total<0||!Number.isFinite(priorDiscount)||priorDiscount<0||!Number.isFinite(maxDiscount)||amount>maxDiscount)return message('ยอดส่วนลดไม่ถูกต้อง กรุณาระบุจำนวนเงินไม่เกินยอดก่อนส่วนลด');busy(true);try{await rpc('pos_apply_discount',{p_order:o.id,p_amount:amount});await load()}catch(e){message(e)}finally{busy(false)}};
  window.qgPosRefund=async id=>{const reason=prompt('เหตุผลการคืนเงินอย่างน้อย 5 ตัวอักษร','');if(!reason||reason.trim().length<5)return message('กรุณาระบุเหตุผลการคืนเงินอย่างน้อย 5 ตัวอักษร');const verifiedReason=reason.trim();if(!confirm('ยืนยันว่าได้คืนเงินจริงให้ลูกค้าแล้ว? ระบบจะบันทึกการคืนเงินนี้'))return;busy(true);try{await rpc('pos_refund_bill',{p_order:id,p_reason:verifiedReason});await load()}catch(e){message(e)}finally{busy(false)}};
  window.qgPosChangePrice=async id=>{const p=state.products.find(x=>x.id===id);if(!p)return;const input=prompt('ราคาหน้าร้านของ '+p.name,String(p.pos_price??p.price));if(input===null)return;const price=Number(input);if(!input.trim()||!Number.isFinite(price)||price<0||!/^\d+(?:\.\d{1,2})?$/.test(input.trim()))return message('ราคาสินค้าไม่ถูกต้อง กรุณาระบุจำนวนเงินตั้งแต่ศูนย์บาท');busy(true);try{await rpc('pos_change_price',{p_product:id,p_price:price});await load()}catch(e){message(e)}finally{busy(false)}};
  window.qgPosReceipt=id=>{const o=state.orders.find(x=>x.id===id);if(!o)return;const is=linesFor(id);const staffName=state.staffRows.find(s=>s.user_id===o.staff_id)?.display_name||'เจ้าของร้าน';const html=`<div class="qg-pos-receipt"><h2>QueueGo · ใบสรุปบิล</h2><p>${esc(o.order_number)} · ${esc(o.order_type==='DINE_IN'?tableName(o.table_id):'รับกลับ')}</p><p>${new Date(o.paid_at||o.created_at).toLocaleString('th-TH')}</p>${is.map(i=>`<p>${esc(i.item_name)} × ${i.quantity}<span>${money(i.total_price)}</span></p>`).join('')}<hr><p><b>รวม</b><strong>${money(o.total_amount)}</strong></p><p>ส่วนลด: ${money(o.discount_amount)}</p><p>ชำระ: ${esc(o.payment_method||'-')}</p>${o.payment_method==='cash'?`<p>รับเงินสด: ${money(o.cash_tendered)}</p><p>เงินทอน: ${money(o.cash_change)}</p>`:''}<p>ผู้รับออเดอร์: ${esc(staffName)}</p><button onclick="this.closest('.qg-pos-receipt-overlay').remove()">ปิด</button><button onclick="window.print()">พิมพ์</button></div>`;document.querySelector('.qg-pos-receipt-overlay')?.remove();const div=document.createElement('div');div.className='qg-pos-receipt-overlay';div.innerHTML=html;document.body.append(div)};
  let reportRequestId=0;
  window.qgPosReport=async days=>{if(!can('view_sales'))return;const el=document.getElementById('qg-pos-report');if(!el)return;const period=[1,7,30].includes(Number(days))?Number(days):1;
    const requestId=++reportRequestId;
    state.reportDays=period;
    document.querySelectorAll('.qg-pos-report-periods button').forEach(button=>{
      const active=Number(button.dataset.reportDays)===period;
      button.classList.toggle('on',active);
      button.setAttribute('aria-pressed',String(active));
    });
    el.innerHTML='<p role="status">กำลังโหลดรายงาน...</p>';try{const [r,items]=await Promise.all([rpc('pos_owner_dashboard',{p_days:period}),rpc('pos_owner_item_sales',{p_days:period})]);if(!el.isConnected||requestId!==reportRequestId)return;state.reportDashboard=r||{};state.reportRows=Array.isArray(items?.items)?items.items:[];const change=r.change_percent==null?'ไม่มีข้อมูลช่วงก่อน':`${Number(r.change_percent)>0?'+':''}${Number(r.change_percent)}%`;const hourly=Array.isArray(r.hourly_sales)?r.hourly_sales:[];el.innerHTML=`<div class="qg-pos-report-totals"><div>ทานที่ร้าน <b>${money(r.DINE_IN)}</b></div><div>รับกลับ <b>${money(r.TAKEAWAY)}</b></div><div>ยอดขายรวม <b>${money(Number(r.DINE_IN)+Number(r.TAKEAWAY))}</b></div><div>จำนวนบิล <b>${Number(r.orders)||0}</b></div><div>เฉลี่ยต่อบิล <b>${money(r.average_ticket)}</b></div><div>รับเงินสด <b>${money(r.cash_sales)}</b></div><div>ส่วนลด <b>${money(r.discounts)}</b></div><div>คืนเงิน <b>${money(r.refunds)}</b></div><div>ยกเลิกบิล <b>${Number(r.voids)||0}</b></div><div>เทียบช่วงก่อน <b>${esc(change)}</b></div></div><div class="qg-pos-report-heading"><h3>ยอดขายรายชั่วโมง</h3></div>${hourly.length?`<div class="qg-pos-report-table-wrap"><table class="qg-pos-report-table"><thead><tr><th>เวลา</th><th>บิล</th><th>ยอดขาย</th></tr></thead><tbody>${hourly.map(x=>`<tr><td>${String(Number(x.hour)).padStart(2,'0')}:00</td><td>${Number(x.bills)||0}</td><td>${money(x.sales)}</td></tr>`).join('')}</tbody></table></div>`:'<p class="qg-pos-report-empty">ยังไม่มีรายการขายในช่วงนี้</p>'}<div class="qg-pos-report-heading"><h3>สินค้าขายดี · ${state.reportDays===1?'วันนี้':state.reportDays+' วันล่าสุด'}</h3><button type="button" onclick="qgPosReportCsv()" ${state.reportRows.length?'':'disabled'}>ส่งออก CSV</button></div>${state.reportRows.length?`<div class="qg-pos-report-table-wrap"><table class="qg-pos-report-table"><thead><tr><th>สินค้า</th><th>จำนวน</th><th>บิล</th><th>ยอดขาย</th></tr></thead><tbody>${state.reportRows.map(x=>`<tr><td>${esc(x.item_name)}</td><td>${Number(x.quantity)}</td><td>${Number(x.bills)}</td><td>${money(x.sales)}</td></tr>`).join('')}</tbody></table></div><p class="qg-pos-report-footnote">แสดง ${state.reportRows.length} จาก ${Number(items.item_count)||0} รายการสินค้า · เฉพาะยอดขายหน้าร้าน POS</p>`:'<p class="qg-pos-report-empty">ยังไม่มีบิล POS ที่ชำระแล้วในช่วงนี้</p>'}`}catch(e){if(!el.isConnected||requestId!==reportRequestId)return;el.innerHTML=`<div class="qg-pos-report-error" role="alert">โหลดรายงานไม่สำเร็จ: ${esc(e?.message||e)}<button type="button" onclick="qgPosReport(${state.reportDays})">ลองอีกครั้ง</button></div>`}};
  window.qgPosReportCsv=()=>{if(!can('view_sales')||!state.reportRows.length)return;const cell=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};const d=state.reportDashboard||{},rows=[['รายงาน POS','ค่า'],['ทานที่ร้าน',d.DINE_IN],['รับกลับ',d.TAKEAWAY],['ยอดขายรวม',Number(d.DINE_IN||0)+Number(d.TAKEAWAY||0)],['จำนวนบิล',d.orders],['เฉลี่ยต่อบิล',d.average_ticket],['รับเงินสด',d.cash_sales],['ส่วนลด',d.discounts],['คืนเงิน',d.refunds],['ยกเลิกบิล',d.voids],['เทียบช่วงก่อน (%)',d.change_percent??''],[],['ยอดขายรายชั่วโมง'],['ชั่วโมง','จำนวนบิล','ยอดขาย'],...(Array.isArray(d.hourly_sales)?d.hourly_sales.map(x=>[`${String(Number(x.hour)).padStart(2,'0')}:00`,x.bills,x.sales]):[]),[],['สินค้า','จำนวน','จำนวนบิล','ยอดขาย (บาท)'],...state.reportRows.map(x=>[x.item_name,x.quantity,x.bills,x.sales])];const csv='\ufeff'+rows.map(row=>row.map(cell).join(',')).join('\r\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`queuego-pos-sales-${state.reportDays}d.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
  window.qgPosShiftLoad=async()=>{const el=document.getElementById('qg-pos-shift-content');if(!el||state.shiftLoading||!can('close_bill'))return;state.shiftLoading=true;state.shiftError='';el.textContent='กำลังโหลดข้อมูลกะ...';try{const [shift,history]=await Promise.all([rpc('pos_current_shift',{}),rpc('pos_register_shift_history',{p_limit:20})]);const events=shift?.open?await request('pos_register_cash_events?select=id,event_type,amount,reason,created_at,actor_id&shop_id=eq.'+encodeURIComponent(state.shop)+'&shift_id=eq.'+encodeURIComponent(shift.id)+'&order=created_at.desc&limit=50'):[];if(!el.isConnected)return;state.shift=shift?.open?shift:null;state.shiftHistory=Array.isArray(history)?history:[];state.cashEvents=Array.isArray(events)?events:[];el.innerHTML=`${state.shift?`<div class="qg-pos-shift-status"><span class="qg-pos-shift-dot"></span><div><b>เปิดกะแล้ว</b><small>${esc(state.shift.cashier_name)} · เริ่ม ${new Date(state.shift.opened_at).toLocaleString('th-TH')}</small></div></div><div class="qg-pos-shift-kpis"><div><small>เงินตั้งต้น</small><b>${money(state.shift.opening_float)}</b></div><div><small>เงินสดคาดหมายตอนนี้</small><b>${money(state.shift.expected_cash)}</b></div><div><small>เงินเข้า</small><b>${money(state.shift.cash_in_total)}</b></div><div><small>เงินออก</small><b>${money(state.shift.cash_out_total)}</b></div></div><section class="qg-pos-cash-movement"><h3>บันทึกเงินสดระหว่างกะ</h3><label class="qg-pos-shift-field">จำนวนเงิน<input id="qg-pos-movement-amount" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0.00"></label><label class="qg-pos-shift-field">เหตุผล<input id="qg-pos-movement-reason" maxlength="500" placeholder="เช่น เติมเงินทอน / ซื้อของใช้ร้าน"></label><div class="qg-pos-actions"><button type="button" data-write onclick="qgPosShiftMovement('cash_in')">เงินเข้า</button><button type="button" class="quiet" data-write onclick="qgPosShiftMovement('cash_out')">เงินออก</button></div><div id="qg-pos-cash-movement-status" role="status">${state.pendingMovement?`รายการก่อนหน้า ${state.pendingMovement.type==='cash_in'?'เงินเข้า':'เงินออก'} รอผลยืนยัน <button type="button" data-write onclick="qgPosShiftRetryMovement()">ตรวจรายการเดิม</button>`:''}</div></section>${state.cashEvents.length?`<h3 class="qg-pos-shift-history-title">รายการเงินสดในกะ</h3><div class="qg-pos-shift-history">${state.cashEvents.map(e=>`<article><div><b>${e.event_type==='cash_in'?'เงินเข้า':e.event_type==='cash_out'?'เงินออก':'คืนเงินลูกค้า'}</b><small>${new Date(e.created_at).toLocaleString('th-TH')} · ${esc(e.reason)}</small></div><strong>${money(Math.abs(Number(e.amount)))}</strong></article>`).join('')}</div>`:''}<label class="qg-pos-shift-field">เงินสดที่นับได้<input id="qg-pos-shift-count" type="number" min="0" step="0.01" inputmode="decimal" placeholder="ยอดเงินสดในลิ้นชัก"></label><label class="qg-pos-shift-field">หมายเหตุปิดกะ<input id="qg-pos-shift-close-note" maxlength="500" placeholder="เช่น เงินขาด/เกินหรือเหตุผล"></label><button class="qg-pos-add" data-write onclick="qgPosShiftClose()">ปิดกะและบันทึกยอดนับ</button>`:`<div class="qg-pos-shift-status"><span class="qg-pos-shift-dot closed"></span><div><b>ยังไม่เปิดกะ</b><small>เปิดกะก่อนรับชำระ เพื่อผูกยอดกับพนักงานผู้รับเงิน</small></div></div><label class="qg-pos-shift-field">เงินสดตั้งต้น<input id="qg-pos-shift-float" type="number" min="0" step="0.01" inputmode="decimal" value="0"></label><label class="qg-pos-shift-field">หมายเหตุเปิดกะ<input id="qg-pos-shift-open-note" maxlength="500" placeholder="ไม่บังคับ"></label><button class="qg-pos-add" data-write onclick="qgPosShiftOpen()">เปิดกะรับเงิน</button>`}<h3 class="qg-pos-shift-history-title">ประวัติกะล่าสุด</h3>${state.shiftHistory.length?`<div class="qg-pos-shift-history">${state.shiftHistory.map(s=>`<article><div><b>${esc(s.cashier_name)}</b><small>${new Date(s.opened_at).toLocaleString('th-TH')} · ${s.closed_at?'ปิด '+new Date(s.closed_at).toLocaleString('th-TH'):'กำลังเปิด'}</small></div><div class="qg-pos-shift-history-values"><span>ตั้งต้น ${money(s.opening_float)}</span>${s.counted_cash!==null?`<span>คาดหมาย ${money(s.expected_cash)}</span><span>นับได้ ${money(s.counted_cash)}</span><strong class="${Number(s.variance)===0?'even':'variance'}">${Number(s.variance)>0?'เกิน ':'ขาด/ต่าง '}${money(Math.abs(Number(s.variance)))}</strong>`:'<span>ยังไม่ปิดกะ</span>'}</div></article>`).join('')}</div>`:'<p class="qg-pos-shift-empty">ยังไม่มีประวัติกะ</p>'}`;}catch(e){state.shiftError=String(e?.message||e);if(el.isConnected)el.innerHTML=`<p role="alert">โหลดกะไม่สำเร็จ: ${esc(state.shiftError)}</p><button class="qg-pos-add" onclick="qgPosShiftLoad()">ลองอีกครั้ง</button>`}finally{state.shiftLoading=false}};
  window.qgPosShiftOpen=async()=>{const amount=Number(document.getElementById('qg-pos-shift-float')?.value),note=document.getElementById('qg-pos-shift-open-note')?.value||'';if(!Number.isFinite(amount)||amount<0)return message('ตรวจสอบเงินสดตั้งต้น');busy(true);try{await rpc('pos_open_shift',{p_opening_float:amount,p_note:note});await window.qgPosShiftLoad()}catch(e){message(e)}finally{busy(false)}};
  window.qgPosShiftClose=async()=>{const raw=document.getElementById('qg-pos-shift-count')?.value,note=document.getElementById('qg-pos-shift-close-note')?.value||'';if(raw===''||raw===undefined)return message('กรอกยอดเงินสดที่นับได้ก่อนปิดกะ');const amount=Number(raw);if(!Number.isFinite(amount)||amount<0)return message('ตรวจสอบยอดเงินสดที่นับได้');if(!confirm('ยืนยันปิดกะและบันทึกยอดเงินสดที่นับได้?'))return;busy(true);try{const closed=await rpc('pos_close_shift',{p_counted_cash:amount,p_note:note});toast(`ปิดกะแล้ว · ${Number(closed.variance)===0?'ยอดตรง':Number(closed.variance)>0?'เงินเกิน':'เงินขาด'} ${money(Math.abs(Number(closed.variance)))}`);await window.qgPosShiftLoad()}catch(e){message(e)}finally{busy(false)}};
  const newRequestId=()=>{if(window.crypto?.randomUUID)return window.crypto.randomUUID();return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.random()*16|0;return (c==='x'?r:(r&3|8)).toString(16)})};
  window.qgPosShiftMovement=async type=>{if(!['cash_in','cash_out'].includes(type)||state.loading)return;if(!navigator.onLine)return message('ไม่มีการเชื่อมต่อ กรุณารอแล้วตรวจรายการเดิมก่อนบันทึกซ้ำ');if(state.pendingMovement)return window.qgPosShiftRetryMovement();const raw=document.getElementById('qg-pos-movement-amount')?.value,amount=Number(raw),reason=document.getElementById('qg-pos-movement-reason')?.value?.trim()||'';if(!raw||!Number.isFinite(amount)||amount<=0)return message('กรอกจำนวนเงินให้ถูกต้อง');if(reason.length<5)return message('ระบุเหตุผลอย่างน้อย 5 ตัวอักษร');state.pendingMovement={shop:state.shop,actor:qtSessionRead()?.authUserId,type,amount,reason,request:newRequestId()};sessionStorage.setItem(movementStore,JSON.stringify(state.pendingMovement));return window.qgPosShiftRetryMovement()};
  window.qgPosShiftRetryMovement=async()=>{const p=state.pendingMovement;if(!p||state.loading)return;if(p.shop!==state.shop||p.actor!==qtSessionRead()?.authUserId){state.pendingMovement=null;sessionStorage.removeItem(movementStore);return message('รายการค้างเป็นของบัญชีหรือร้านอื่น ระบบยกเลิกรายการในอุปกรณ์นี้แล้ว')}if(!navigator.onLine)return message('ไม่มีการเชื่อมต่อ');busy(true);try{await rpc('pos_record_cash_movement',{p_type:p.type,p_amount:p.amount,p_reason:p.reason,p_request:p.request});state.pendingMovement=null;sessionStorage.removeItem(movementStore);await window.qgPosShiftLoad();toast(p.type==='cash_in'?'บันทึกเงินเข้าแล้ว':'บันทึกเงินออกแล้ว')}catch(e){const el=document.getElementById('qg-pos-cash-movement-status');if(el)el.innerHTML=`บันทึกไม่สำเร็จหรือยังไม่ได้รับคำตอบ <button type="button" data-write onclick="qgPosShiftRetryMovement()">ตรวจรายการเดิม</button>`;message(e)}finally{busy(false)}};
  window.qgPosQR=async id=>{
    if(!can('manage_staff'))return message('บัญชีนี้ไม่มีสิทธิ์ดูหรือจัดการ QR Code ของโต๊ะ');
    let t=state.tables.find(x=>x.id===id);if(!t)return message('ไม่พบโต๊ะของร้าน');if(!t.qr_token){try{await rpc('qg_table_rotate_qr',{p_table:id});await load();t=state.tables.find(x=>x.id===id)}catch(e){return message(e)}if(!t?.qr_token)return message('สร้าง QR Code ไม่สำเร็จ')};
    document.querySelector('.qg-pos-qr-overlay')?.remove();
    const url=window.Capacitor?.isNativePlatform?.()?new URL('https://chatchairins-source.github.io/QueuGo/table-order.html'):new URL('../table-order.html',location.href);url.hash='scan/'+t.qr_token;
    const div=document.createElement('section');div.className='qg-pos-qr-overlay qg-pos-table-overlay';div.dataset.tableId=t.id;
    div.innerHTML=`<div class="qg-pos-qr-card"><div style="font-size:13px;font-weight:900;color:#ed0a31;letter-spacing:.06em">QueueGo</div><h2 style="margin:7px 0 2px">${esc(state.shopName)}</h2><h3 style="margin:0 0 8px;font-size:18px">${esc(t.label)}</h3><p>สแกนเพื่อดูเมนูและสั่งอาหาร</p><div class="qg-pos-qr-image" id="qg-pos-qr-image"></div><p class="qg-pos-qr-link">${esc(url.href)}</p><div class="qg-pos-qr-buttons"><button onclick="qgPosQRCopy()">คัดลอกลิงก์</button><button onclick="qgPosQRDownload()">บันทึก QR</button><button onclick="qgPosQRPrint()">พิมพ์</button><button onclick="this.closest('.qg-pos-qr-overlay').remove()">ปิด</button></div><small>QR นี้ผูกกับ ${esc(state.shopName)} · ${esc(t.label)} โดยตรง</small></div>`;
    document.body.append(div);
    try{
      if(!window.QRCode)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';script.onload=resolve;script.onerror=()=>reject(Error('โหลดตัวสร้าง QR ไม่สำเร็จ'));document.head.append(script)});
      new QRCode(div.querySelector('#qg-pos-qr-image'),{text:url.href,width:240,height:240,colorDark:'#161b25',colorLight:'#ffffff',correctLevel:QRCode.CorrectLevel.M});
    }catch(e){div.querySelector('#qg-pos-qr-image').textContent=e.message}
  };
  window.qgPosQRPrint=()=>window.print();
  window.qgPosQRCopy=async()=>{const link=document.querySelector('.qg-pos-qr-link')?.textContent?.trim();if(!link)return message('ไม่พบลิงก์ QR Code');try{await navigator.clipboard.writeText(link);toast('คัดลอกลิงก์ QR Code แล้ว')}catch(_){const ta=document.createElement('textarea');ta.value=link;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();toast('คัดลอกลิงก์ QR Code แล้ว')}};
  window.qgPosQRDownload=()=>{const img=document.querySelector('.qg-pos-qr-image img'),canvas=document.querySelector('.qg-pos-qr-image canvas');const src=img?.src||canvas?.toDataURL('image/png');if(!src)return message('ยังสร้าง QR ไม่สำเร็จ');const t=state.tables.find(x=>x.id===document.querySelector('.qg-pos-qr-overlay')?.dataset?.tableId)||null;const safe=(state.shopName+'-'+(t?.label||'โต๊ะ')+'-QR').replace(/[\\/:*?\"<>|]/g,'-');const a=document.createElement('a');a.href=src;a.download=safe+'.png';a.click()};
  window.qgPosQRRotate=async id=>{if(!confirm('สร้าง QR ใหม่? QR เดิมและสิทธิ์สั่งอาหารที่ยังไม่หมดอายุจะใช้ไม่ได้'))return;try{await rpc('qg_table_rotate_qr',{p_table:id});document.querySelector('.qg-pos-qr-overlay')?.remove();await load();window.qgPosQR(id)}catch(e){message(e)}};
  window.qgPosEditTable=id=>{
    if(!can('manage_staff')||state.loading)return message('บัญชีนี้ไม่มีสิทธิ์จัดการโต๊ะ');
    const t=state.tables.find(x=>x.id===id);if(id&&!t)return message('ไม่พบโต๊ะของร้านนี้');
    document.querySelector('.qg-pos-table-overlay')?.remove();
    const dialog=document.createElement('section');dialog.className='qg-pos-table-overlay';
    dialog.innerHTML=`<form class="qg-pos-table-dialog"><h2>${t?'แก้ไขโต๊ะ':'เพิ่มโต๊ะ'}</h2><label>ชื่อ/หมายเลขโต๊ะ<input name="label" required maxlength="40" value="${esc(t?.label||'')}" placeholder="เช่น โต๊ะ 1 หรือ VIP 1"></label>${t?`<label class="qg-pos-table-active"><input name="active" type="checkbox" ${t.active?'checked':''}> เปิดใช้งานโต๊ะ</label>`:''}<p id="qg-pos-table-error" role="alert"></p><div class="qg-pos-table-controls"><button type="button" onclick="this.closest('.qg-pos-table-overlay').remove()">กลับ</button><button type="submit" data-write>บันทึกโต๊ะ</button></div></form>`;
    document.body.append(dialog);
    dialog.querySelector('form').onsubmit=async e=>{e.preventDefault();if(state.loading)return;const form=e.currentTarget,label=form.elements.namedItem('label').value.trim();if(!label)return;const active=t?form.elements.namedItem('active').checked:true;busy(true);const submit=form.querySelector('[type=submit]');submit.disabled=true;try{const savedId=await rpc('pos_save_table',{p_id:id||null,p_label:label,p_active:active});dialog.remove();await load();if(!id&&savedId){const createdId=typeof savedId==='string'?savedId:(Array.isArray(savedId)?savedId[0]:savedId);if(createdId){toast('สร้างโต๊ะแล้ว กำลังแสดง QR Code');setTimeout(()=>window.qgPosQR(createdId),150)}}}catch(err){const el=form.querySelector('#qg-pos-table-error');if(el)el.textContent=String(err?.message||err);submit.disabled=false}finally{busy(false)}};
    dialog.querySelector('input[name=label]').focus();
  };
  window.qgPosDeleteTable=async id=>{if(!can('manage_staff')||state.loading)return message('บัญชีนี้ไม่มีสิทธิ์ลบโต๊ะ');const t=state.tables.find(x=>x.id===id);if(!t)return message('ไม่พบโต๊ะของร้าน');if(state.orders.some(o=>o.table_id===id))return message('โต๊ะนี้มีประวัติออเดอร์แล้ว ลบไม่ได้ กรุณาแก้ไขโต๊ะแล้วปิดใช้งานแทน');if(!confirm('ยืนยันลบ '+t.label+'? การลบโต๊ะที่ยังไม่มีประวัติออเดอร์จะย้อนกลับไม่ได้'))return;busy(true);try{await rpc('pos_delete_table',{p_id:id});if(state.table===id){state.table=null;state.selected=null}await load();toast('ลบ '+t.label+' แล้ว')}catch(e){message(e)}finally{busy(false)}};
  window.qgPosInvite=async()=>{if(!can('manage_staff'))return;const role=document.getElementById('qg-pos-invite-role')?.value||'WAITER';if(!allowedStaffRoles().includes(role))return message('ประเภทร้านนี้ไม่มีตำแหน่งพนักงานครัว');const bytes=crypto.getRandomValues(new Uint8Array(32));const secret=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');try{await rpc('pos_create_role_invite',{p_secret:secret,p_staff_role:role});document.getElementById('qg-pos-invite').textContent='รหัสเชิญ: '+secret+' (คัดลอกส่งให้พนักงาน เก็บไว้ตอนนี้เท่านั้น)'}catch(e){message(e)}};
  window.qgPosStaffEdit=async id=>{if(!can('manage_staff'))return;try{const s=state.staffRows.find(row=>row.user_id===id);if(!s)return message('ไม่พบพนักงานในร้านนี้ กรุณาโหลดข้อมูลใหม่');const roles=allowedStaffRoles(),role=prompt('หน้าที่ '+roles.join(' / '),s.staff_role);if(!role)return;const normalizedRole=role.trim().toUpperCase();if(!roles.includes(normalizedRole))return message('ประเภทร้านนี้ไม่มีตำแหน่งพนักงานครัว');const active=confirm('เปิดใช้งานบัญชี '+s.display_name+'?');await rpc('pos_set_staff_role',{p_user:id,p_role:normalizedRole,p_active:active});await load()}catch(e){message(e)}};
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&root()==='pos')window.qgPosReload()});
  window.addEventListener('online',()=>{if(root()==='pos')window.qgPosReload()});
  window.addEventListener('offline',()=>{if(root()==='pos')render()});
})();
