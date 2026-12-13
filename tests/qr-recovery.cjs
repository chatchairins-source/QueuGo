const fs=require('fs'),vm=require('vm'),path=require('path'),assert=require('assert'),{JSDOM}=require('jsdom'),{PGlite}=require('@electric-sql/pglite');
const formatter=fs.readFileSync(path.resolve(__dirname,'../queuego-order-number.js'),'utf8'),script=fs.readFileSync(path.resolve(__dirname,'../table-order.js'),'utf8'),tick=()=>new Promise(r=>setImmediate(r));
(async()=>{let checks=0;const eq=(a,b)=>{assert.deepEqual(a,b);checks++};
const qrCanonical=fs.readFileSync(path.resolve(__dirname,'../QueueGo-Table-QR-v1-Migration.sql'),'utf8');
const qrForward=fs.readFileSync(path.resolve(__dirname,'../supabase/migrations/20261213150000_pos_qr_catalog_pos_eligibility.sql'),'utf8');
const qrCatalog=source=>{const start=source.indexOf('create or replace function public.qg_table_catalog(');if(start<0)throw new Error('qg_table_catalog missing');const end=source.indexOf('end '+String.fromCharCode(36).repeat(2)+';',start);if(end<0)throw new Error('qg_table_catalog body missing');return source.slice(start,end+7).replace(/\r\n/g,'\n').trim()};
const qrFunction=qrCatalog(qrForward);
eq(qrCatalog(qrCanonical),qrFunction);
eq(/p\.available\s+and\s+p\.pos_available/.test(qrFunction),true);
eq(/p\.delivery_available/.test(qrFunction),false);
const qrAcl=qrCanonical.slice(qrCanonical.indexOf('revoke all on function public.qg_table_scan'),qrCanonical.indexOf('grant execute on function public.qg_table_scan'));
eq(qrAcl.includes('from public,anon;'),true);
eq(/grant execute on function public\.qg_table_rotate_qr\(uuid\) to authenticated;/.test(qrCanonical),true);
eq(/grant execute on function public\.qg_table_rotate_qr\(uuid\) to anon/.test(qrCanonical),false);
eq(/device_hash/.test(qrFunction)&&/expires_at/.test(qrFunction)&&/pos_tables/.test(qrFunction),true);
const qrCheckoutStart=qrCanonical.indexOf('create or replace function public.qg_table_checkout(');
const qrCheckoutEnd=qrCanonical.indexOf('end '+String.fromCharCode(36).repeat(2)+';',qrCheckoutStart);
if(qrCheckoutStart<0||qrCheckoutEnd<0)throw new Error('qg_table_checkout body missing');
const qrCheckout=qrCanonical.slice(qrCheckoutStart,qrCheckoutEnd+7);
eq(/and available and pos_available/.test(qrCheckout),true);const product={id:'product',name:'Food',price:100},session={session_id:'session',shop_id:'shop',table_id:'table',shop_name:'Shop',table_name:'1',active:true,expires_at:new Date(Date.now()+3600000).toISOString()};
const saved={'queuego-table-session-v1':JSON.stringify({session:'session',device:'device'})};
function boot(data=saved,{active=true,checkout=async()=>({order_id:'order',order_number:'QT-20261007-4321'}),online=true,hash='table-order',gpsFail=false}={}){const d=new JSDOM('<div id="app">กำลังโหลด…</div>',{url:'https://queuego.test/table-order.html#'+hash,runScripts:'outside-only'}),w=d.window,calls=[];for(const [k,v] of Object.entries(data))w.localStorage.setItem(k,v);w.crypto.randomUUID=()=>crypto.randomUUID();w.AbortSignal=AbortSignal;w.scrollTo=()=>{};w.confirm=()=>true;Object.defineProperty(w.navigator,'onLine',{value:online});let gps=0;w.navigator.geolocation={getCurrentPosition:(ok,fail)=>{gps++;gpsFail?fail({message:'denied'}):ok({coords:{latitude:13,longitude:100}})}};w.fetch=async(url,opts)=>{const name=url.split('/').pop(),body=JSON.parse(opts.body);calls.push({name,body,signal:opts.signal});let value;if(name==='qg_table_session_status'||name==='qg_table_scan')value={...session,active};else if(name==='qg_table_catalog')value=[product];else value=await checkout(body);return {ok:!value?.error,status:value?.error?400:200,json:async()=>value?.error?{message:value.error}:value}};vm.runInContext(formatter,d.getInternalVMContext());vm.runInContext(script,d.getInternalVMContext());return {d,w,calls,gps:()=>gps,save:()=>Object.fromEntries(Object.keys(w.localStorage).map(k=>[k,w.localStorage.getItem(k)]))}}
async function settle(){for(let i=0;i<8;i++)await tick()}
let b=boot();await settle();b.w.document.querySelector('[data-add]').click();const note=b.w.document.querySelector('[data-note]');note.value='no sugar';note.dispatchEvent(new b.w.Event('input'));const data=b.save();eq(JSON.parse(data['queuego-table-cart']).items[0].note,'no sugar');b.d.window.close();
b=boot(data);await settle();eq(b.w.document.querySelector('.cart strong').textContent,'1');eq(b.w.document.querySelector('[data-note]').value,'no sugar');eq(b.calls.every(x=>Boolean(x.signal)),true);
let resolve,creates=0;const committed=new Map();b.d.window.close();b=boot(data,{checkout:async body=>{creates++;committed.set(body.p_request,body);await new Promise(r=>resolve=r);throw new DOMException('lost response','TimeoutError')}});await settle();const click=b.w.document.querySelector('#submit').onclick;const first=click();const second=click();await tick();eq(creates,1);eq(b.w.document.querySelector('[data-add]').disabled,true);resolve();await Promise.all([first,second]);eq(b.w.document.querySelector('#submit').disabled,false);const pendingData=b.save(),request=JSON.parse(pendingData['queuego-table-pending-v1']);eq(request.point.lat,13);eq(request.items[0].note,'no sugar');b.d.window.close();
b=boot(pendingData,{checkout:async body=>{eq(body.p_request,request.request);eq(body.p_items[0].note,'no sugar');return {order_id:'order',order_number:'QT-20261007-4321',duplicate:committed.has(body.p_request)}}});await settle();eq(b.w.document.querySelector('#submit').disabled,false);eq(b.w.document.querySelector('#submit').textContent,'ตรวจออเดอร์ที่ส่งไปแล้ว');await b.w.document.querySelector('#submit').onclick();eq(b.gps(),0);eq(b.w.localStorage.getItem('queuego-table-pending-v1'),null);eq(b.w.localStorage.getItem('queuego-table-cart'),null);eq(b.w.document.querySelector('#submit').disabled,true);b.d.window.close();
b=boot(pendingData,{active:false,checkout:async()=>({order_id:'order',order_number:'QT-20261007-4321',duplicate:true})});await settle();eq(b.calls.some(x=>x.name==='qg_table_catalog'),false);eq(b.w.document.querySelector('#submit').disabled,false);await b.w.document.querySelector('#submit').onclick();eq(b.gps(),0);eq(b.w.document.body.textContent.includes('QT-4321'),true);eq(b.w.localStorage.getItem('queuego-table-pending-v1'),null);b.d.window.close();
b=boot(data,{checkout:async()=>null});await settle();await b.w.document.querySelector('#submit').onclick();eq(Boolean(b.w.localStorage.getItem('queuego-table-pending-v1')),true);eq(b.w.document.querySelector('#submit').disabled,false);b.d.window.close();
b=boot(pendingData,{checkout:async()=>({error:'product unavailable'})});await settle();await b.w.document.querySelector('#submit').onclick();eq(b.w.localStorage.getItem('queuego-table-pending-v1'),null);eq(b.w.document.querySelector('.cart strong').textContent,'1');eq(b.w.document.querySelector('[data-add]').disabled,false);b.d.window.close();
b=boot(data,{offline:true,online:false});await settle();await b.w.document.querySelector('#submit').onclick();eq(b.calls.some(x=>x.name==='qg_table_checkout'),false);eq(b.w.localStorage.getItem('queuego-table-pending-v1'),null);b.d.window.close();
b=boot(data,{gpsFail:true});await settle();await b.w.document.querySelector('#submit').onclick();eq(b.w.localStorage.getItem('queuego-table-pending-v1'),null);eq(b.w.document.querySelector('.cart strong').textContent,'1');b.d.window.close();
b=boot(pendingData,{hash:'scan/new-qr'});await settle();eq(b.calls.some(x=>x.name==='qg_table_scan'),false);eq(b.w.document.querySelector('#submit').disabled,false);b.d.window.close();
b=boot(data,{active:false});await settle();eq(Boolean(b.w.localStorage.getItem('queuego-table-cart')),true);const expiredData=b.save();b.d.window.close();b=boot(expiredData,{hash:'scan/same-table'});await settle();eq(b.w.document.querySelector('.cart strong').textContent,'1');eq(b.gps(),1);b.d.window.close();

const db=new PGlite();
try{
await db.exec(`create schema extensions;
create table public.qg_table_sessions(id uuid primary key,device_hash text not null,revoked_at timestamptz,expires_at timestamptz not null,table_id uuid not null,shop_id uuid not null);
create table public.pos_tables(id uuid primary key,active boolean not null);
create table public.products(id uuid primary key,shop_id uuid not null,name text not null,description text,image text,category text,pos_price numeric,price numeric not null,available boolean not null,delivery_available boolean not null,pos_available boolean not null);
create function extensions.digest(p_value text,p_type text) returns bytea language sql immutable as $fn$
select case when p_value='20000000-0000-0000-0000-000000000001' then decode('aabb','hex') else decode('bbcc','hex') end
$fn$;
create function public.qg_table_catalog(p_session uuid,p_device_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $fn$
declare v public.qg_table_sessions%rowtype;
begin
 select * into v from public.qg_table_sessions where id=p_session and device_hash=encode(extensions.digest(p_device_key::text,'sha256'),'hex') and revoked_at is null and expires_at>now();
 if not found or not exists(select 1 from public.pos_tables where id=v.table_id and active) then raise exception 'table session invalid'; end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'description',p.description,'image',p.image,'category',p.category,'price',coalesce(p.pos_price,p.price)) order by p.name),'[]'::jsonb)
 from public.products p where p.shop_id=v.shop_id and p.available and p.delivery_available);
end $fn$;
insert into public.qg_table_sessions values('10000000-0000-0000-0000-000000000001','aabb',null,now()+interval '1 hour','30000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001');
insert into public.pos_tables values('30000000-0000-0000-0000-000000000001',true);
insert into public.products values
('50000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','POS only',null,null,null,null,5,true,false,true),
('50000000-0000-0000-0000-000000000002','40000000-0000-0000-0000-000000000001','Both',null,null,null,7,8,true,true,true),
('50000000-0000-0000-0000-000000000003','40000000-0000-0000-0000-000000000001','Delivery only',null,null,null,9,9,true,true,false),
('50000000-0000-0000-0000-000000000004','40000000-0000-0000-0000-000000000001','Neither',null,null,null,9,9,true,false,false),
('50000000-0000-0000-0000-000000000005','40000000-0000-0000-0000-000000000001','Unavailable',null,null,null,9,9,false,true,true);`);
await db.exec(qrForward);
const query=async(key='20000000-0000-0000-0000-000000000001')=>{
const result=await db.query('select public.qg_table_catalog($1::uuid,$2::uuid) as catalog',['10000000-0000-0000-0000-000000000001',key]);
return typeof result.rows[0].catalog==='string'?JSON.parse(result.rows[0].catalog):result.rows[0].catalog;
};
const live=await query();
eq(live.map(x=>x.name),['Both','POS only']);
eq(live.find(x=>x.name==='Both').price,7);
eq(live.find(x=>x.name==='POS only').price,5);
await assert.rejects(()=>query('20000000-0000-0000-0000-000000000002'),/หมดอายุแล้ว/);checks++;
await db.exec("update public.pos_tables set active=false");
await assert.rejects(()=>query(),/หมดอายุแล้ว/);checks++;
await db.exec("update public.pos_tables set active=true; update public.qg_table_sessions set expires_at=now()-interval '1 second'");
await assert.rejects(()=>query(),/หมดอายุแล้ว/);checks++;
}finally{await db.close()}
console.log(JSON.stringify({checks,failures:0,scope:'isolated QR cart, ambiguous result and expired-session replay plus POS catalog eligibility parity; no physical scan/geofence certification'}));})().catch(e=>{console.error(e);process.exit(1)});
