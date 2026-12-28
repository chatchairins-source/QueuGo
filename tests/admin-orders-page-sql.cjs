const fs=require('fs'),assert=require('assert/strict'),{PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite();let checks=0;const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');try{
await db.exec(`create role anon;create role authenticated;create schema qg_private;
create function qg_private.admin_require_permission(p text) returns void language plpgsql as $$begin if current_setting('test.permissions',true) not like '%'||p||'%' then raise exception 'admin permission required' using errcode='42501';end if;end$$;
create function qg_private.admin_has_permission(p text) returns boolean language sql as $$select p=any(string_to_array(current_setting('test.permissions',true),','))$$;
create table qg_private.admin_rpc_ingress_allowlist(function_oid oid,rpc_name text,signature text,source_sha256 text);
create table public.users(id uuid primary key,name text,phone text);create table public.shop_profiles(id uuid primary key,shop_name text,private_data text);
create table public.orders(id uuid primary key,order_number text,status text,subtotal numeric,delivery_fee numeric,gp_amount numeric,total_amount numeric,customer_id uuid,shop_id uuid,rider_id uuid,created_at timestamptz,order_type text,fulfillment_vertical text,sales_channel text,ride_platform_fee numeric,express_platform_fee numeric,private_data text);
insert into users values('${id(700)}','ชื่อลูกค้า','private phone');insert into shop_profiles values('${id(701)}','ร้าน','private document');
insert into orders select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'QT-'||n,'pending',100,25,10,125,'${id(700)}','${id(701)}',null,'2026-12-28T00:00:00Z','DELIVERY','food','DELIVERY',null,null,'private blob' from generate_series(1,101)n;
grant usage on schema public to authenticated;`);
await db.exec(fs.readFileSync('supabase/migrations/20261228133200_admin_orders_page.sql','utf8'));
const read=async(service='all',status='all',at=null,before=null)=>(await db.query('select qg_admin_orders_page($1,$2,$3,$4) v',[service,status,at,before])).rows[0].v;
await db.exec("set role authenticated;set test.permissions=''");await assert.rejects(()=>read(),/permission required/);checks++;
await db.exec("set test.permissions='orders.view'");let x=await read();assert.equal(x.items.length,100);assert.equal(x.more,true);assert.equal(x.can_delete,false);assert.equal(x.items[0].shop_name,'ร้าน');assert.equal(x.items[0].customer_name,'ชื่อลูกค้า');assert(!JSON.stringify(x).includes('private'));checks+=6;
let last=x.items.at(-1);x=await read('all','all',last.created_at,last.id);assert.equal(x.items.length,1);assert.equal(x.more,false);assert.equal(x.items[0].id,id(1));checks+=3;
await assert.rejects(()=>read('sql'),/invalid order service/);await assert.rejects(()=>read('all','wrong'),/invalid order status/);await assert.rejects(()=>read('all','all',null,id(1)),/complete order cursor/);checks+=3;
await db.exec("reset role;update orders set sales_channel='POS' where id='"+id(1)+"';update orders set fulfillment_vertical='express' where id='"+id(2)+"';update orders set fulfillment_vertical='ride' where id='"+id(3)+"';update orders set order_type='DINE_IN' where id='"+id(4)+"';set role authenticated");
for(const [s,n]of [['pos',2],['delivery',97],['express',1],['ride',1]]){assert.equal((await read(s)).items.length,n);checks++;}
await db.exec("reset role;update orders set status='completed';set role authenticated");assert.equal((await read('all','_active')).items.length,0);assert.equal((await read('all','completed')).more,true);checks+=2;
await db.exec("set test.permissions='orders.view,orders.delete'");assert.equal((await read()).can_delete,true);checks++;
assert.equal((await db.query("select has_function_privilege('anon','qg_admin_orders_page(text,text,timestamptz,uuid)','execute') ok")).rows[0].ok,false);checks++;
await assert.rejects(()=>db.query('select * from users'),/permission denied/);checks++;
}finally{await db.close()}console.log(JSON.stringify({checks,failures:0,scope:'isolated actual order adapter: permission denial, bounded tuple pagination, POS/service separation, exact-page parties, no raw account access, explicit projection, capability flags and malformed filters'}));})().catch(e=>{console.error(e);process.exit(1)});
