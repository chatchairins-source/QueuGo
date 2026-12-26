const assert=require('node:assert/strict'),fs=require('node:fs'),{PGlite}=require('@electric-sql/pglite');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const migration=fs.readFileSync('supabase/migrations/20261226155246_queuego_rider_600s_cash_timeout.sql','utf8');
const sources=[
 ['qg_grocery_item_stock','20261012170449_grocery_master_catalog.sql','grocery_item_stock'],
 ['qg_grocery_cancel_stock','20261022141101_pos_generic_inventory_reservations.sql','grocery_cancel_stock','20261012170449_grocery_master_catalog.sql'],
 ['qg_pos_generic_item_stock','20261022145405_pos_market_inventory_owner_guard.sql','qg_pos_generic_item_stock','20261022141101_pos_generic_inventory_reservations.sql'],
 ['qg_pos_generic_cancel_stock','20261022141117_pos_inventory_adjustments.sql','qg_pos_generic_cancel_stock','20261022141101_pos_generic_inventory_reservations.sql'],
 ['qg_inventory_tracking_guard','20261022145405_pos_market_inventory_owner_guard.sql','qg_inventory_tracking_guard'],
 ['qg_pos_inventory_stock_guard','20261022141117_pos_inventory_adjustments.sql','qg_pos_inventory_stock_guard'],
 ['qg_pos_inventory_stock_audit','20261022141117_pos_inventory_adjustments.sql','qg_pos_inventory_stock_audit'],
 ['qg_pos_inventory_tracking_audit','20261022141117_pos_inventory_adjustments.sql','qg_pos_inventory_tracking_audit'],
 ['qg_market_inventory_owner_guard','20261022145405_pos_market_inventory_owner_guard.sql','qg_market_inventory_owner_guard']];
(async()=>{
 let db;
 const raw=process.env.QG_600S_TEST_PG_URL;
 if(raw) {
  const url=new URL(raw);
  assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,'55443');assert.equal(url.pathname,'/qg_600s_cash_test');
  const {Client}=require('pg'),client=new Client({connectionString:raw,statement_timeout:8000});await client.connect();
  assert.equal((await client.query("select to_regclass('public.orders') existing")).rows[0].existing,null);
  db={exec:s=>client.query(s),query:(...a)=>client.query(...a),close:()=>client.end()};
 } else db=new PGlite();
 const q=(s,p=[])=>db.query(s,p),read=f=>fs.readFileSync(f,'utf8');
 let fixture=require('./fixtures/rider-dispatch-schema.cjs')();
 if(raw) {
  for(const role of ['anon','authenticated','service_role'])
   if(!(await q('select 1 from pg_roles where rolname=$1',[role])).rows.length)await db.exec('create role '+role);
  fixture=fixture.replace(/create role (anon|authenticated|service_role);/gi,'');
 }
 await db.exec(fixture);
 await db.exec(`alter table orders add column rider_search_started_at timestamptz,add column sales_channel text default 'QUEUEGO_DELIVERY',add column paid_at timestamptz,add column payment_status text;
 alter table payments add column transaction_reference text;
 create table queuego_cash_order_locks(order_id uuid primary key);
 create table grocery_stock_reservations(item_id uuid primary key,order_id uuid references orders(id),product_id uuid,quantity integer,released boolean not null default false,updated_at timestamptz default now());
 create table pos_inventory_reservations(like grocery_stock_reservations including all);
 create table products(id uuid primary key,shop_id uuid,stock int,available boolean default true,grocery_master_id uuid,grocery_stock_tracking boolean default false,inventory_stock_tracking boolean default false);
 create table market_products(product_id uuid primary key,shop_id uuid);
 create table order_items(id uuid primary key,order_id uuid references orders(id),product_id uuid references products(id),quantity numeric);
 create table pos_inventory_adjustments(id uuid primary key default gen_random_uuid(),shop_id uuid,product_id uuid,order_id uuid,actor_user_id uuid,event_type text,delta integer,stock_before integer,stock_after integer,reason text);
 create function pos_allowed(text) returns boolean language sql as $$select true$$;
 create function get_my_role() returns text language sql as $$select nullif(current_setting('test.role',true),'')$$;
 create function get_my_user_id() returns uuid language sql as $$select null::uuid$$;
 create function qg_private.rider_work_allows(uuid,uuid) returns boolean language sql as $$select true$$;
 create function qg_private.ride_owner_authorized(uuid) returns boolean language sql as $$select false$$;`);
 await db.exec('alter table payments add foreign key(order_id) references orders(id); alter table deliveries add foreign key(order_id) references orders(id);');
 const actual=[read('tests/fixtures/cash-order-guard-prod-snapshot-20261121.sql'),read('tests/fixtures/cash-dependent-guards-prod-snapshot-20261121.sql')];
 const type=n=>n.endsWith('_id')||n==='created_by'?'uuid':/_(latitude|longitude)$/.test(n)?'float8':/_(fee|amount|savings|rate|km|minutes)$/.test(n)||n==='subtotal'?'numeric':n.endsWith('_at')?'timestamptz':n==='route_bundle_sequence'?'integer':'text';
 for(const [table,body] of [['orders',actual[0]],...['payments','deliveries'].map((t,i)=>[t,actual[1].split('CREATE OR REPLACE FUNCTION public.'+['queuego_guard_cash_payment','queuego_guard_cash_delivery'][i]+'()')[1].split('$function$;')[0]])]) {
  const known=new Set((await q("select column_name from information_schema.columns where table_schema='public' and table_name=$1",[table])).rows.map(r=>r.column_name));
  const add=[...new Set([...body.matchAll(/\b(?:old|new)\.([a-z_][a-z0-9_]*)/gi)].map(m=>m[1].toLowerCase()))].filter(n=>!known.has(n));
  if(add.length)await db.exec('alter table '+table+' '+add.map(n=>'add column '+n+' '+type(n)).join(','));
 }
 await db.exec(actual.join(';\n')+';\n'+read('tests/fixtures/cash-cancel-prod-snapshot-20261120.sql')+';');
 await db.exec(`create trigger cash_order_guard before update on orders for each row execute function queuego_guard_cash_order();
 create trigger cash_payment_guard before insert or update or delete on payments for each row execute function queuego_guard_cash_payment();
 create trigger cash_delivery_guard before insert or update or delete on deliveries for each row execute function queuego_guard_cash_delivery();
 create trigger cash_cancel after update of status on orders for each row execute function queuego_cancel_cash_dependents();`);
 await db.exec(read('tests/fixtures/order-transition-v22-prod-20261121.sql'));
 await db.exec('create trigger qg_v22_order_transition_guard before update on orders for each row execute function qg_v22_order_transition_guard();');
 for(const [name,file,trigger,triggerFile] of sources) {
  const sql=read('supabase/migrations/'+file),tgsql=read('supabase/migrations/'+(triggerFile||file));
  const def=sql.match(new RegExp('create (?:or replace )?function public\\.'+name+'\\(\\)[\\s\\S]*?\\$\\$;','i'))?.[0];
  const tg=tgsql.match(new RegExp('create trigger '+trigger+'\\b[\\s\\S]*?execute function public\\.'+name+'\\(\\);','i'))?.[0];
  assert(def&&tg);await db.exec(def+' revoke all on function public.'+name+'() from public,anon,authenticated,service_role; '+tg);
 }
 await db.exec(read('tests/fixtures/rider-dispatch-prod-snapshot-20261226.sql').split('CREATE OR REPLACE FUNCTION public.qg_rider_action_once')[0]);
 await db.exec(read('supabase/migrations/20261226154928_queuego_rider_600s_offer_fence.sql'));
 await db.exec(migration);
 assert.equal((await q('select qg_private.pilot_cash_stock_catalog_ready() v')).rows[0].v,true);
 const seed=async(n,age=601,product=null,qty=1)=>{
  await q(`insert into orders(id,order_number,customer_id,shop_id,status,pickup_latitude,pickup_longitude,created_at,rider_search_started_at,payment_status)
  values($1,$2,$3,$4,'searching_rider',15,103,clock_timestamp()-interval '1 day',clock_timestamp()-make_interval(secs=>$5),'unpaid')`,[id(n),'isolated-'+n,id(60),id(50),age]);
  if(product)await q('insert into order_items values($1,$2,$3,$4)',[id(n+10000),id(n),id(product),qty]);
  await q("insert into payments(order_id,status,amount,payment_method) values($1,'pending',125,'cash')",[id(n)]);
  await q("insert into deliveries(order_id,status,delivery_fee) values($1,'pending',25)",[id(n)]);
  await q('insert into queuego_cash_order_locks values($1)',[id(n)]);
 };
 const run=async()=>(await q('select qg_private.cancel_rider_timeout_cash(30) n')).rows[0].n;
 const status=async(n,t='orders')=>(await q('select status from '+t+' where '+(t==='orders'?'id':'order_id')+'=$1',[id(n)])).rows[0].status;
 await seed(801,599);
 await q('insert into qg_rider_order_offers values($1,$2,clock_timestamp(),clock_timestamp()+interval \'30 seconds\',1)',[id(801),id(11)]);
 await new Promise(resolve=>setTimeout(resolve,1100));
 assert.equal(await run(),1);
 for(const t of ['orders','payments','deliveries'])assert.equal(await status(801,t),'cancelled');
 assert.equal((await q('select count(*)::int n from qg_rider_order_offers where order_id=$1',[id(801)])).rows[0].n,0);
 assert.equal((await q('select count(*)::int n from qg_rider_offer_history where order_id=$1',[id(801)])).rows[0].n,1);
 assert.equal((await q('select count(*)::int n from notifications where reference_id=$1 and user_id=$2',[id(801),id(60)])).rows[0].n,1);
 assert.equal((await q('select count(*)::int n from notifications where reference_id=$1',[id(801)])).rows[0].n,1);
 assert.equal(await run(),0);
 await seed(802,550);assert.equal(await run(),0);assert.equal(await status(802),'searching_rider');
 await assert.rejects(q('update orders set rider_search_started_at=clock_timestamp() where id=$1',[id(802)]),/clock is immutable/);
 // Captured cash and inconsistent bills are never converted to fake refunds.
 await seed(803);await q("select set_config('test.role','admin',false)");
 await q("update payments set status='paid',paid_at=now() where order_id=$1",[id(803)]);
 await q("select set_config('test.role','',false)");assert.equal(await run(),0);assert.equal(await status(803),'searching_rider');assert.equal(await status(803,'payments'),'paid');
 for(const [product,grocery,qty] of [[901,true,3],[902,false,4]]) {
  await q("select set_config('test.role','admin',false)");
  await q("select set_config('test.uid',$1,false)",[id(151)]);
  await q('insert into products(id,shop_id,stock,grocery_master_id,grocery_stock_tracking,inventory_stock_tracking) values($1,$2,20,$3,$4,$5)',[id(product),id(50),grocery?id(999):null,grocery,!grocery]);
  await q("select set_config('test.role','',false)");
  await q("select set_config('test.uid','',false)");
  await seed(product,601,product,qty);assert.equal((await q('select stock from products where id=$1',[id(product)])).rows[0].stock,20-qty);
  assert.equal(await run(),1);assert.equal(await status(product),'cancelled');assert.equal((await q('select stock from products where id=$1',[id(product)])).rows[0].stock,20);
 }
 // A corrupt after-trigger must roll back order, cash, delivery and inventory.
 await seed(903,601,901,2);
 await db.exec(`create function test_bad_stock() returns trigger language plpgsql as $$begin if new.id='${id(903)}' and new.status='cancelled' then update public.products set stock=stock-1 where id='${id(901)}'; end if;return new;end$$;
 create trigger zzzz_bad_stock after update of status on orders for each row execute function test_bad_stock();`);
 assert.equal(await run(),0);for(const t of ['orders','payments','deliveries'])assert.equal(await status(903,t),t==='orders'?'searching_rider':'pending');
 assert.equal((await q('select stock from products where id=$1',[id(901)])).rows[0].stock,18);
 await db.exec('drop trigger zzzz_bad_stock on orders');assert.equal(await run(),1);
 assert.equal((await q('select stock from products where id=$1',[id(901)])).rows[0].stock,20);
 // Existing dispatcher invokes cleanup; no extra scheduled job or manual repair.
 await seed(904);await q('select qg_dispatch_rider_offers()');assert.equal(await status(904),'cancelled');
 if(raw) {
  const {Client}=require('pg'),peer=new Client({connectionString:raw,statement_timeout:8000});await peer.connect();
  const mainPid=(await q('select pg_backend_pid() pid')).rows[0].pid;
  const peerPid=(await peer.query('select pg_backend_pid() pid')).rows[0].pid;
  const blocked=async()=>{
   for(let i=0;i<100;i++) {
    if((await peer.query('select pg_blocking_pids($1) pids',[mainPid])).rows[0].pids.includes(peerPid))return;
    await new Promise(resolve=>setTimeout(resolve,10));
   }
   const observed=(await peer.query('select state,wait_event_type,wait_event from pg_stat_activity where pid=$1',[mainPid])).rows[0];
   throw Error('intended actual PostgreSQL row-lock overlap not reached: '+JSON.stringify(observed));
  };
  try {
   await seed(905);await peer.query('begin');
   await peer.query('select 1 from payments where order_id=$1 for update',[id(905)]);
   const flight=run();await blocked();
   await peer.query("select set_config('test.role','admin',true)");
   await peer.query("update payments set status='paid',paid_at=clock_timestamp() where order_id=$1",[id(905)]);
   await peer.query('commit');assert.equal(await flight,0);
   assert.equal(await status(905),'searching_rider');assert.equal(await status(905,'payments'),'paid');
   await seed(906);await peer.query('begin');
   await peer.query("select set_config('test.role','admin',true)");
   await peer.query("insert into payments(order_id,status,amount,payment_method) values($1,'pending',125,'cash')",[id(906)]);
   // The child's immediate FK owns KEY SHARE on the parent. SKIP LOCKED
   // must skip it, then revalidate the now-duplicate bill after commit.
   assert.equal(await run(),0);await peer.query('commit');assert.equal(await run(),0);
   assert.equal(await status(906),'searching_rider');assert.equal((await q('select count(*)::int n from payments where order_id=$1',[id(906)])).rows[0].n,2);
   await seed(907);
   const attempts=await Promise.all([run(),peer.query('select qg_private.cancel_rider_timeout_cash(30) n').then(r=>r.rows[0].n)]);
   assert.equal(attempts.reduce((a,b)=>a+b,0),1);
   assert.equal((await q("select count(*)::int n from audit_logs where entity_id=$1 and action='no_rider_timeout'",[id(907)])).rows[0].n,1);
   assert.equal((await q('select count(*)::int n from notifications where reference_id=$1',[id(907)])).rows[0].n,1);
  } finally {await peer.query('rollback');await peer.end();}
 }
 for(const role of ['anon','authenticated','service_role'])assert.equal((await q("select has_function_privilege($1,'qg_private.cancel_rider_timeout_cash(integer)','execute') v",[role])).rows[0].v,false);
 await db.close();console.log('Rider 600s cash timeout PASS: actual cash guards, dependent cascade, stock return/rollback, captured-payment exclusion, idempotency, existing dispatcher, private ACL');
})().catch(e=>{console.error(e.message,e.position?String(e.query).slice(Math.max(0,Number(e.position)-80),Number(e.position)+80):'');process.exit(1)});
