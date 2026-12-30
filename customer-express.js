/* QueueGo Express Web: one pickup, one dropoff, trusted road quote, cash and durable request recovery. */
(()=>{
 let owner='',pickup=null,destination=null,quote=null,rows=[],selected=null,busy=false,error='',picker=null,timer=null,trackingMap=null,config={};
 let quoteSource='',backendReady=false,quoteAbort=null,actionGeneration=0;
 let form={senderName:'',senderPhone:'',receiverName:'',receiverPhone:'',itemType:'พัสดุทั่วไป',weight:'1',size:'medium',vehicleType:'motorcycle',instructions:''};
 const terminal=o=>!o||['completed','cancelled','no_rider_available'].includes(o.status);
 const key=()=> 'qg_customer_express_pending_v1:'+S.get()?.userId;
 const actor=()=>S.get()?.userId||'';
 const coordinate=(value,limit)=>['number','string'].includes(typeof value)&&String(value).trim()!==''&&Number.isFinite(Number(value))&&Math.abs(Number(value))<=limit?Number(value):null;
 const point=(lat,lng)=>{const y=coordinate(lat,90),x=coordinate(lng,180);return y===null||x===null?null:[x,y]};
 const onExpress=()=>location.hash.split('/')[0]==='#express';
 const rpc=(name,body={})=>db('rpc/'+name,{method:'POST',body});
 const same=u=>actor()===u&&onExpress();
 const pending=()=>{const raw=sessionStorage.getItem(key());if(!raw)return null;const p=JSON.parse(raw);if(!/^[0-9a-f-]{36}$/i.test(p.p_request_id)||!/^[0-9a-f-]{36}$/i.test(p.p_quote_id))throw Error('คำขอ Express เดิมอ่านไม่ได้ กรุณาติดต่อฝ่ายช่วยเหลือ');return p};
 const status=o=>({searching_rider:'กำลังหาไรเดอร์',rider_assigned:'ไรเดอร์กำลังไปจุดรับ',picked_up:'รับพัสดุแล้ว',in_progress:o.arrived_dropoff_at?'ถึงจุดส่งแล้ว':'กำลังนำส่ง',completed:'ส่งสำเร็จแล้ว',cancelled:'ยกเลิกแล้ว',no_rider_available:'ยังไม่มีไรเดอร์พร้อมรับงาน'})[o.status]||o.status;
 function friendlyError(e){
  const message=String(e?.message||e||'');
  if(/PGRST202|schema cache|Could not find.*function/i.test(message))return 'ระบบส่งด่วนยังเชื่อมต่อไม่ครบ กรุณาลองใหม่ภายหลัง';
  if(/fetch|network|timeout/i.test(message))return 'เชื่อมต่อไม่สำเร็จ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง';
  if(/^(ระบบคำนวณเส้นทางส่งด่วนยังไม่พร้อม กรุณาลองใหม่ภายหลัง|กรุณาตรวจสอบเบอร์โทรผู้ส่ง|กรุณาตรวจสอบเบอร์โทรผู้รับ|เลือกจุดรับและจุดส่งให้ครบ|กรอกข้อมูลผู้ส่ง ผู้รับ และพัสดุให้ครบ|ข้อมูลพัสดุเปลี่ยนแล้ว กรุณาตรวจค่าส่งอีกครั้ง|งานนี้ยกเลิกไม่ได้|ยังยืนยันเลขงาน Express ไม่ได้)$/.test(message))return message;
  return 'ไม่สามารถดำเนินการได้ กรุณาตรวจข้อมูลแล้วลองอีกครั้ง';
 }
 function stop(){clearTimeout(timer);timer=null;picker?.destroy();picker=null;try{trackingMap?.remove()}catch{}trackingMap=null}
 async function read(id){return (await rpc('queuego_express_state',{p_order_id:id||null})).express_orders||[]}
 async function reconcilePending(p,u){
  if(!p||!same(u))return false;
  let committed=rows.find(o=>o.id===p.p_request_id)||(await read(p.p_request_id))[0];
  if(!same(u))return false;
  if(!committed){
   const result=await rpc('queuego_express_recover_request',p);if(!same(u))return false;
   const current=pending();if(!current||current.p_request_id!==p.p_request_id||current.p_quote_id!==p.p_quote_id)return false;
   if(result?.state==='expired'){
    sessionStorage.removeItem(key());if(pending())return false;
    clearExpressQuote();error='ใบราคาเดิมหมดอายุแล้ว กรุณากดดูค่าส่งใหม่';return true;
   }
   if(result?.state==='committed')committed=(await read(p.p_request_id))[0];
  }
  if(!same(u)||!committed)return false;
  const current=pending();if(!current||current.p_request_id!==p.p_request_id||current.p_quote_id!==p.p_quote_id)return false;
  selected=committed.id;rows=[committed,...rows.filter(o=>o.id!==committed.id)];sessionStorage.removeItem(key());error='';clearExpressQuote();return true;
 }
 async function refresh(){
  const u=actor(),recent=await read();if(!same(u))return false;
  if(selected&&!recent.some(r=>r.id===selected)){const old=await read(selected);if(!same(u))return false;rows=[...old,...recent]}else rows=recent;
  const active=rows.find(o=>!terminal(o));if(active)selected=active.id;
  const p=pending();if(!p)return false;
  try{return await reconcilePending(p,u)}catch{return false}
 }
 function schedule(){clearTimeout(timer);if(!backendReady||document.hidden||!onExpress())return;timer=setTimeout(async()=>{if(!busy&&!picker){try{const recovered=await refresh();if(onExpress()&&!picker&&(recovered||pending()||rows.some(o=>!terminal(o))))render()}catch(e){backendReady=false;error=friendlyError(e);if(onExpress()&&!picker)render()}}schedule()},5000)}
 function clearExpressQuote(){
  const invalidated=Boolean(quote||quoteSource);
  quote=null;quoteSource='';
  return invalidated;
 }
 function bindForm(){
  const map={expressSenderName:'senderName',expressSenderPhone:'senderPhone',expressReceiverName:'receiverName',expressReceiverPhone:'receiverPhone',expressItemType:'itemType',expressWeight:'weight',expressSize:'size',expressVehicle:'vehicleType',expressInstructions:'instructions'};
  Object.entries(map).forEach(([id,k])=>{const e=$(id);if(e)e.oninput=()=>{form[k]=e.value;if(!clearExpressQuote()||!onExpress())return;const fieldId=e.id,start=e.selectionStart,end=e.selectionEnd,direction=e.selectionDirection;render();const updated=$(fieldId);if(!updated)return;if(typeof updated.focus==='function')updated.focus({preventScroll:true});if(Number.isInteger(start)&&Number.isInteger(end)&&typeof updated.setSelectionRange==='function')updated.setSelectionRange(start,end,direction||'none')};});
 }
 function mountTracking(o){
  try{trackingMap?.remove()}catch{}trackingMap=null;
  const host=$('express-live-map'),rider=point(o?.rider_latitude,o?.rider_longitude);if(!host||!rider||typeof maplibregl==='undefined')return;
  const [rLng,rLat]=rider;
  trackingMap=new maplibregl.Map({container:host,style:qgQueueGoPickerStyle(),center:[rLng,rLat],zoom:14,minZoom:5,maxZoom:19,attributionControl:false,dragRotate:false,pitchWithRotate:false});
  trackingMap.touchZoomRotate.disableRotation();trackingMap.addControl(new maplibregl.NavigationControl({showCompass:false,visualizePitch:false}),'top-left');
  const pts=[
   [...(point(o.pickup_latitude,o.pickup_longitude)||[]),'#232323'],
   [...(point(o.delivery_latitude,o.delivery_longitude)||[]),'#777777'],
   [rLng,rLat,'#e6002d']
  ].filter(x=>Number.isFinite(x[0])&&Number.isFinite(x[1]));
  trackingMap.on('load',()=>{if(!trackingMap)return;const bounds=new maplibregl.LngLatBounds();pts.forEach(p=>{new maplibregl.Marker({color:p[2],scale:.85}).setLngLat([p[0],p[1]]).addTo(trackingMap);bounds.extend([p[0],p[1]])});if(pts.length>1)trackingMap.fitBounds(bounds,{padding:38,maxZoom:15,duration:0})});
 }
 function mountRoute(){
  const host=$('express-route-map');if(!host)return;
  const hint=$('express-map-status');
  try{
   if(typeof maplibregl==='undefined')throw Error('map unavailable');
   const pts=[{p:pickup,color:'#202735'},{p:destination,color:'#e6002d'}].filter(x=>x.p&&point(x.p.lat,x.p.lng));
   const center=pts.length?[pts[0].p.lng,pts[0].p.lat]:[101,15];
   const map=trackingMap=new maplibregl.Map({container:host,style:qgQueueGoPickerStyle(),center,zoom:pts.length?14:5,minZoom:5,maxZoom:19,attributionControl:true,dragRotate:false,pitchWithRotate:false});
   map.touchZoomRotate.disableRotation();
   map.addControl(new maplibregl.NavigationControl({showCompass:false}),'top-right');
   pts.forEach(x=>new maplibregl.Marker({color:x.color}).setLngLat([x.p.lng,x.p.lat]).addTo(map));
   if(pts.length>1){const bounds=new maplibregl.LngLatBounds();pts.forEach(x=>bounds.extend([x.p.lng,x.p.lat]));map.fitBounds(bounds,{padding:48,maxZoom:15,duration:0})}
   map.on('error',()=>{if(hint)hint.textContent='โหลดแผนที่บางส่วนไม่สำเร็จ กรุณาตรวจการเชื่อมต่อ'});
  }catch{const p=pickup||destination;try{const fallback=fallbackPicker(host,p?.lat,p?.lng,()=>{},true);trackingMap={remove:()=>fallback.destroy()};if(hint)hint.textContent='แตะรายการด้านล่างเพื่อเลือกตำแหน่งบนแผนที่'}catch{if(hint)hint.textContent='เปิดแผนที่ไม่สำเร็จ กรุณาลองใหม่'}}
 }
 function render(){
  if(!onExpress())return;const current=rows.find(o=>o.id===selected),p=pending();stop();
  let html='<div class="express-page"><div class="pt"><button class="back" onclick="go(\'home\')">'+ico('back')+'</button><h1>QueueGo Express</h1></div>';
  html+='<p class="sm">ส่งด่วน 1 จุดรับ · 1 จุดส่ง · ชำระเงินสด</p>';
  if(error)html+='<div class="express-notice" role="alert"><b>ยังไม่สามารถเรียกไรเดอร์ได้</b><p>'+esc(error)+'</p><button class="lk" data-action="retry" '+(busy?'disabled':'')+'>ลองเชื่อมต่ออีกครั้ง</button></div>';
  if(current){
   html+='<section class="card"><h2>'+esc(QueueGoOrderNumber.format(current))+'</h2><b>'+esc(status(current))+'</b>';
   html+='<p>รับพัสดุ: '+esc(current.pickup_address||'จุดรับ')+'</p><p>ส่งพัสดุ: '+esc(current.delivery_address||'จุดส่ง')+'</p>';
   html+='<p>'+esc(current.item_type||'พัสดุ')+' · '+Number(current.weight_kg||0).toLocaleString('th-TH')+' กก. · '+esc(current.item_size||'')+'</p>';
   html+='<p>ผู้ส่ง: '+esc(current.sender_name||'-')+' · ผู้รับ: '+esc(current.receiver_name||'-')+'</p>';
   html+='<p>ค่าส่งเงินสด <b>'+baht(current.fare)+'</b></p><p>เส้นทาง '+Number(current.distance_km||0).toLocaleString('th-TH',{maximumFractionDigits:1})+' กม. · ประมาณ '+Math.ceil(Number(current.duration_minutes||0))+' นาที</p>';
   html+='<p>ไรเดอร์: '+esc(current.rider_name||'กำลังหา')+'</p>';
   if(!terminal(current)&&current.rider_id)html+='<button class="lk" onclick="go(\'order-chat/'+esc(current.id)+'\')">ติดต่อไรเดอร์</button>';
   if(!terminal(current)&&point(current.rider_latitude,current.rider_longitude))html+='<div id="express-live-map" class="mapbox" style="height:220px"></div>';
   if(current.status==='searching_rider'&&!current.rider_id&&!p)html+='<button class="lk" data-action="cancel" '+(busy?'disabled':'')+'>ยกเลิกงาน Express</button>';
   if(terminal(current)&&!p)html+='<button class="prim" data-action="new">ส่งพัสดุรายการใหม่</button>';
   html+='</section>';
  }else{
   if(p)html+='<div class="express-notice" role="status">มีคำขอเดิมรอตรวจผล คุณเปลี่ยนจุดสำหรับรายการถัดไปได้ แต่ปุ่มตรวจคำขอเดิมจะใช้ข้อมูลเดิม</div>';
   if(!error&&(!config.enabled||!config.configured))html+='<div class="express-notice" role="status">บริการส่งด่วนยังไม่เปิดให้เรียกไรเดอร์ คุณเลือกจุดรับ–จุดส่งไว้ก่อนได้</div>';
   html+='<section class="express-route"><div class="express-section-title"><h2>รับที่ไหน ส่งที่ไหน</h2><span>1 จุดรับ · 1 จุดส่ง</span></div><div id="express-route-map" class="express-map" aria-label="แผนที่จุดรับและจุดส่ง"></div><p id="express-map-status" class="express-map-hint">แตะรายการด้านล่างเพื่อเลือกตำแหน่งบนแผนที่</p>';
   html+='<button class="express-stop" data-action="pickup" '+(busy&&!quoteAbort?'disabled':'')+'><span class="express-dot pickup"></span><span><small>จุดรับพัสดุ</small><b>'+esc(pickup?.address||'เลือกจุดรับบนแผนที่')+'</b></span><span aria-hidden="true">›</span></button>';
   html+='<button class="express-stop" data-action="destination" '+(busy&&!quoteAbort?'disabled':'')+'><span class="express-dot destination"></span><span><small>จุดส่งพัสดุ</small><b>'+esc(destination?.address||'เลือกจุดส่งบนแผนที่')+'</b></span><span aria-hidden="true">›</span></button></section><section class="card express-details"><h2>ข้อมูลผู้ติดต่อ</h2><div class="express-grid">';
   html+='<label for="expressSenderName">ชื่อผู้ส่ง<input id="expressSenderName" class="in" maxlength="120" value="'+esc(form.senderName)+'"></label>';
   html+='<label for="expressSenderPhone">เบอร์ผู้ส่ง<input id="expressSenderPhone" type="tel" autocomplete="tel" class="in" maxlength="30" value="'+esc(form.senderPhone)+'"></label>';
   html+='<label for="expressReceiverName">ชื่อผู้รับ<input id="expressReceiverName" class="in" maxlength="120" value="'+esc(form.receiverName)+'"></label>';
   html+='<label for="expressReceiverPhone">เบอร์ผู้รับ<input id="expressReceiverPhone" type="tel" class="in" maxlength="30" value="'+esc(form.receiverPhone)+'"></label>';
   html+='</div></section><section class="card express-details"><h2>รายละเอียดพัสดุ</h2><div class="express-grid">';
   html+='<label for="expressItemType">ประเภทสิ่งของ<input id="expressItemType" class="in" maxlength="80" value="'+esc(form.itemType)+'"></label>';
   html+='<label for="expressWeight">น้ำหนักโดยประมาณ (กก.)<input id="expressWeight" class="in" inputmode="decimal" value="'+esc(form.weight)+'"></label>';
   html+='<label for="expressSize">ขนาดพัสดุ<select id="expressSize" class="in"><option value="small" '+(form.size==='small'?'selected':'')+'>เล็ก</option><option value="medium" '+(form.size==='medium'?'selected':'')+'>กลาง</option><option value="large" '+(form.size==='large'?'selected':'')+'>ใหญ่</option></select></label>';
   html+='<label for="expressVehicle">ประเภทรถ<select id="expressVehicle" class="in"><option value="motorcycle" '+(form.vehicleType==='motorcycle'?'selected':'')+'>มอเตอร์ไซค์</option><option value="car" '+(form.vehicleType==='car'?'selected':'')+'>รถยนต์</option><option value="saleng" '+(form.vehicleType==='saleng'?'selected':'')+'>ซาเล้ง</option></select></label>';
   html+='</div><label for="expressInstructions">หมายเหตุถึงไรเดอร์ <small>(ไม่บังคับ)</small><textarea id="expressInstructions" class="ta" maxlength="500">'+esc(form.instructions)+'</textarea></label>';
   if(quote)html+='<p>ค่าส่งเงินสด <b>'+baht(quote.fare)+'</b></p><p>เส้นทาง '+Number(quote.distance_km).toLocaleString('th-TH',{maximumFractionDigits:1})+' กม. · ประมาณ '+Math.ceil(quote.duration_minutes)+' นาที</p>';
   else if(!p)html+='<button class="prim" data-action="quote" '+(busy||!backendReady||!config.enabled||!config.configured||!pickup||!destination?'disabled':'')+'>ดูค่าส่ง</button>';
   html+='</section>';
  }
  if(p||!current&&quote)html+='<button class="prim" data-action="request" '+(busy||!backendReady?'disabled':'')+'>'+(p?'ตรวจผลคำขอเดิม / ลองอีกครั้ง':'เรียกไรเดอร์ส่งด่วน')+'</button>';
  if(!current&&!p)html+=rows.filter(terminal).slice(0,5).map(o=>'<p><a href="#express/'+esc(o.id)+'">'+esc(QueueGoOrderNumber.format(o))+' · '+baht(o.fare)+'</a></p>').join('');
  html+='</div>';
  layout(html,'orders');bindForm();document.querySelectorAll('[data-action]').forEach(button=>button.onclick=()=>action(button.dataset.action));if(current)mountTracking(current);else mountRoute();
 }
 function saveExpressPoint(which,next){if(which==='pickup')pickup=next;else destination=next;clearExpressQuote()}
 function fallbackPicker(host,lat,lng,onChange,readOnly=false){
  let disposed=false,zoom=lat==null?6:15,center={lat:lat??15,lng:lng??101},marker=readOnly&&lat!=null&&lng!=null?{lat,lng}:null,drag=null;
  host.innerHTML='';host.style.cssText+=';position:relative;overflow:hidden;touch-action:none;background:#e8eee9';
  const layer=document.createElement('div');layer.style.cssText='position:absolute;inset:0;overflow:hidden';host.appendChild(layer);
  const pin=document.createElement('div');pin.style.cssText='position:absolute;width:16px;height:16px;border:3px solid white;border-radius:50%;background:#e6002d;box-shadow:0 1px 5px #555;display:none;pointer-events:none;transform:translate(-50%,-50%)';host.appendChild(pin);
  const controls=document.createElement('div');controls.style.cssText='position:absolute;right:8px;top:8px;display:grid;gap:3px';
  const button=(label,delta)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.setAttribute('aria-label',delta>0?'ขยายแผนที่':'ย่อแผนที่');b.style.cssText='width:40px;height:40px;background:white;border:1px solid #ccc;font-size:24px';b.onclick=e=>{e.stopPropagation();zoom=Math.max(5,Math.min(19,zoom+delta));draw()};controls.appendChild(b)};button('+',1);button('−',-1);host.appendChild(controls);
  const credit=document.createElement('a');credit.href='https://www.openstreetmap.org/copyright';credit.target='_blank';credit.rel='noopener';credit.textContent='© OpenStreetMap contributors';credit.style.cssText='position:absolute;bottom:0;right:0;background:#fffd;font-size:10px;padding:2px';host.appendChild(credit);
  const project=(p,z)=>{const n=256*2**z,s=Math.sin(Math.max(-85,Math.min(85,p.lat))*Math.PI/180);return {x:(p.lng+180)/360*n,y:(.5-Math.log((1+s)/(1-s))/(4*Math.PI))*n}};
  const unproject=(x,y,z)=>{const n=256*2**z;return {lng:x/n*360-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*y/n)))*180/Math.PI}};
  function draw(){if(disposed)return;layer.replaceChildren();const w=host.clientWidth||320,h=host.clientHeight||320,c=project(center,zoom),left=c.x-w/2,top=c.y-h/2,n=2**zoom;for(let x=Math.floor(left/256);x<=Math.floor((left+w)/256);x++)for(let y=Math.floor(top/256);y<=Math.floor((top+h)/256);y++){if(y<0||y>=n)continue;const img=document.createElement('img');img.alt='';img.draggable=false;img.src='https://tile.openstreetmap.org/'+zoom+'/'+((x%n+n)%n)+'/'+y+'.png';img.style.cssText='position:absolute;width:256px;height:256px;max-width:none;left:'+(x*256-left)+'px;top:'+(y*256-top)+'px';layer.appendChild(img)}if(marker){const p=project(marker,zoom);pin.style.display='block';pin.style.left=(p.x-left)+'px';pin.style.top=(p.y-top)+'px'}}
  function select(p){if(disposed)return;marker=p;draw();onChange(p.lat,p.lng)}
  function down(e){if(e.target.closest('button,a'))return;drag={x:e.clientX,y:e.clientY,c:project(center,zoom),moved:false};host.setPointerCapture?.(e.pointerId)}
  function move(e){if(!drag)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(Math.abs(dx)+Math.abs(dy)>5)drag.moved=true;if(drag.moved){center=unproject(drag.c.x-dx,drag.c.y-dy,zoom);draw()}}
  function up(e){if(!drag)return;const d=drag;drag=null;if(readOnly)return;if(d.moved){select(center);return}const r=host.getBoundingClientRect(),c=project(center,zoom);select(unproject(c.x+e.clientX-r.left-r.width/2,c.y+e.clientY-r.top-r.height/2,zoom))}
  host.addEventListener('pointerdown',down);host.addEventListener('pointermove',move);host.addEventListener('pointerup',up);draw();
  return {destroy(){disposed=true;host.removeEventListener('pointerdown',down);host.removeEventListener('pointermove',move);host.removeEventListener('pointerup',up);host.replaceChildren()},locate(){if(!navigator.geolocation)return toast('เบราว์เซอร์ไม่รองรับ GPS');navigator.geolocation.getCurrentPosition(p=>{if(disposed)return;center={lat:p.coords.latitude,lng:p.coords.longitude};zoom=16;select(center)},()=>toast('ไม่สามารถรับตำแหน่ง GPS ได้'),{enableHighAccuracy:true,timeout:12000,maximumAge:30000})}};
 }
 async function pick(which){
  stop();
  const old=which==='pickup'?pickup:destination;let point=old?{lat:old.lat,lng:old.lng}:null,revision=0,addressEdited=false;
  layout('<div class="express-page"><div class="pt"><h1>'+(which==='pickup'?'เลือกจุดรับพัสดุ':'เลือกจุดส่งพัสดุ')+'</h1></div><section class="card"><div id="express-location-map" class="mapbox" style="height:320px"></div><button class="lk" id="express-gps">ใช้ตำแหน่ง GPS ปัจจุบัน</button><textarea id="express-address" class="in" maxlength="500" placeholder="ที่อยู่หรือจุดสังเกต">'+esc(old?.address||'')+'</textarea><button id="express-save-location" class="prim">ใช้จุดนี้</button><button id="express-back" class="lk">กลับ</button><p id="express-location-error" role="status"></p></section></div>','orders');
  const u=actor(),onPoint=async(lat,lng)=>{const previous=point;point={lat,lng};const version=++revision,field=$('express-address');if(!field||addressEdited)return;const moved=!previous||previous.lat!==lat||previous.lng!==lng;if(!moved&&field.value.trim())return;field.value='';const address=await qtReverseGeocodeCustomer(lat,lng);if(same(u)&&version===revision&&field.isConnected&&!addressEdited&&!field.value.trim())field.value=address};
  $('express-address').oninput=()=>{addressEdited=true;revision++};
  try{picker=initLocationPicker('express-location-map',old?.lat,old?.lng,onPoint,{selectCenterOnDrag:true});if(!picker?.map)throw Error('map unavailable')}catch{picker=fallbackPicker($('express-location-map'),old?.lat,old?.lng,onPoint)}
  $('express-gps').onclick=()=>picker?.locate();$('express-back').onclick=()=>{picker?.destroy();picker=null;render();schedule()};
  $('express-save-location').onclick=()=>{const address=$('express-address').value.trim();if(!point){$('express-location-error').textContent='แตะแผนที่หรือเลื่อนแผนที่เพื่อเลือกจุด';return}if(address.length<3){$('express-location-error').textContent='กรุณาระบุที่อยู่หรือจุดสังเกตอย่างน้อย 3 ตัวอักษร';return}const next={...point,address};saveExpressPoint(which,next);picker?.destroy();picker=null;render();schedule()};
 }
 function validExpressContactPhone(input){
  const phone=String(input??'').trim();
  if(phone.length<9||phone.length>30||!/^\+?[0-9(). -]+$/.test(phone))return false;
  const digits=phone.replace(/[^0-9]/g,'');
  return digits.length>=9&&digits.length<=15;
 }
 function formPayload(){
  const weight=Number(form.weight);
  if(!pickup||!destination)throw Error('เลือกจุดรับและจุดส่งให้ครบ');
  if(!validExpressContactPhone(form.senderPhone))throw Error('กรุณาตรวจสอบเบอร์โทรผู้ส่ง');
  if(!validExpressContactPhone(form.receiverPhone))throw Error('กรุณาตรวจสอบเบอร์โทรผู้รับ');
  if(form.senderName.trim().length<1||form.receiverName.trim().length<1||form.itemType.trim().length<1||!Number.isFinite(weight)||weight<=0||weight>1000)throw Error('กรอกข้อมูลผู้ส่ง ผู้รับ และพัสดุให้ครบ');
  return {pickup,destination,sender:{name:form.senderName.trim(),phone:form.senderPhone.trim()},receiver:{name:form.receiverName.trim(),phone:form.receiverPhone.trim()},item:{type:form.itemType.trim(),weightKg:weight,size:form.size,vehicleType:form.vehicleType,instructions:form.instructions.trim()}};
 }
 function expressQuoteMatches(source){return !!source&&JSON.stringify(formPayload())===source}
 function acceptExpressQuote(source,data){if(!expressQuoteMatches(source))throw Error('ข้อมูลพัสดุเปลี่ยนแล้ว กรุณาตรวจค่าส่งอีกครั้ง');quote=data;quoteSource=source}
 async function action(kind){
  if(busy){if((kind==='pickup'||kind==='destination')&&quoteAbort){quoteAbort.abort();quoteAbort=null;actionGeneration++;busy=false}else return}
  if(kind==='retry')return V.express(selected);if(kind==='pickup'||kind==='destination')return pick(kind);if(kind==='new'){selected=null;clearExpressQuote();error='';return render()}
  if(['quote','request'].includes(kind)&&(!backendReady||!config.enabled||!config.configured)){error='ระบบส่งด่วนยังไม่พร้อม กรุณาลองใหม่ภายหลัง';return render()}
  const u=actor(),generation=++actionGeneration;busy=true;quoteAbort=kind==='quote'?new AbortController():null;error='';render();
  try{
   if(kind==='quote'){
    const payload=formPayload(),source=JSON.stringify(payload);
    const accessToken=await token();if(generation!==actionGeneration||!same(u))return;
    const res=await fetch(CFG.URL+'/functions/v1/queuego-express-quote',{method:'POST',headers:hdr(accessToken),body:source,signal:AbortSignal.any([AbortSignal.timeout(110000),quoteAbort.signal])});
    let data;try{data=await res.json()}catch{data={}};if(!res.ok){if(res.status>=500)throw Error('ระบบคำนวณเส้นทางส่งด่วนยังไม่พร้อม กรุณาลองใหม่ภายหลัง');throw Error(data.error||'ยังประเมินราคา Express ไม่ได้')};if(!same(u))return;acceptExpressQuote(source,data);
   }else if(kind==='request'){
    let p=pending();if(!p){if(!quote||!expressQuoteMatches(quoteSource))throw Error('ข้อมูลพัสดุเปลี่ยนแล้ว กรุณาตรวจค่าส่งอีกครั้ง');p={p_request_id:uuid(),p_quote_id:quote.quote_id};sessionStorage.setItem(key(),JSON.stringify(p))}
    const result=await rpc('queuego_request_express',p);if(!same(u))return;if(result?.id!==p.p_request_id)throw Error('ยังยืนยันเลขงาน Express ไม่ได้');selected=result.id;
    try{sessionStorage.removeItem(key())}catch{}clearExpressQuote();await refresh();
   }else if(kind==='cancel'){
    const o=rows.find(r=>r.id===selected);if(!o||o.rider_id||o.status!=='searching_rider')throw Error('งานนี้ยกเลิกไม่ได้');await rpc('qg_customer_cancel_order',{p_order_id:o.id});if(same(u))await refresh();
   }
  }catch(e){
   if(generation===actionGeneration&&same(u)){error=friendlyError(e);if(kind==='request'){try{await reconcilePending(pending(),u)}catch{}}}
  }finally{if(generation===actionGeneration){busy=false;quoteAbort=null;if(same(u))render()}}
 }
 V.express=async(id,ticket=routeVersion)=>{
  const u=actor();if(!u)return go('login');stop();if(owner!==u){owner=u;pickup=currentPos?{lat:currentPos.lat,lng:currentPos.lng,address:currentPos.address}:null;destination=quote=selected=null;clearExpressQuote();rows=[];error='';}
  if(id)selected=id;error='';backendReady=false;
  try{const c=await rpc('queuego_express_config');if(!same(u)||ticket!==routeVersion)return;config=c||{};await refresh();if(!same(u)||ticket!==routeVersion)return;backendReady=true}catch(e){if(!same(u)||ticket!==routeVersion)return;config={enabled:false,configured:false};error=friendlyError(e)}
  render();schedule();
 };
 const ordinary=V.order;
 V.order=async(id,ticket=routeVersion)=>{
  const u=actor(),o=(await db('orders?select=fulfillment_vertical&id=eq.'+encodeURIComponent(id)+'&customer_id=eq.'+encodeURIComponent(u)+'&limit=1'))?.[0];
  if(actor()!==u||ticket!==routeVersion)return;
  if(o?.fulfillment_vertical==='express')return go('express/'+id);
  return ordinary(id,ticket);
 };
 addEventListener('hashchange',stop);addEventListener('pagehide',stop);
 document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();else if(onExpress())route()});
 addEventListener('online',()=>{if(onExpress())route()});
})();
