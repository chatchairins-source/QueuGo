const assert=require('node:assert/strict'),fs=require('node:fs'),{PGlite}=require('@electric-sql/pglite');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const migration=fs.readFileSync('supabase/migrations/20261226154928_queuego_rider_600s_offer_fence.sql','utf8');
(async()=>{
 const db=new PGlite(),q=(s,p=[])=>db.query(s,p);
 await db.exec(require('./fixtures/rider-dispatch-schema.cjs')());
 await db.exec(`alter table orders add column rider_search_started_at timestamptz;
 create function qg_private.rider_work_allows(uuid,uuid) returns boolean language sql as $$select true$$;
 create function qg_private.ride_owner_authorized(uuid) returns boolean language sql as $$select false$$;`);
 const dispatcher=fs.readFileSync('tests/fixtures/rider-dispatch-prod-snapshot-20261226.sql','utf8').split('CREATE OR REPLACE FUNCTION public.qg_rider_action_once')[0];
 await db.exec(dispatcher);
 const seed=async(n,age)=>q(`insert into orders(id,order_number,customer_id,shop_id,status,pickup_latitude,pickup_longitude,delivery_latitude,delivery_longitude,created_at,rider_search_started_at)
 values($1,$2,$3,$4,'searching_rider',15,103,15.01,103,clock_timestamp()-($5::text)::interval-interval '1 minute',clock_timestamp()-($5::text)::interval)`,[id(n),'isolated-'+n,id(60),id(50),age]);
 const run=async()=>Number((await q('select qg_dispatch_rider_offers() n')).rows[0].n);
 const count=async(table,n)=>(await q(`select count(*)::int n from ${table} where ${table==='notifications'?'reference_id':'order_id'}=$1`,[id(n)])).rows[0].n;
 // Negative control: the captured real dispatcher reoffers a 55-hour-old order.
 await seed(801,'55 hours');assert.equal(await run(),1);
 await db.exec("delete from qg_rider_order_offers; delete from notifications;");
 await db.exec(migration);
 assert.equal(await run(),0);assert.equal(await count('notifications',801),0);
 await seed(802,'590 seconds');assert.equal(await run(),1);
 const offer=(await q('select expires_at-offered_at <= interval \'10 seconds\' bounded,expires_at>clock_timestamp() live from qg_rider_order_offers where order_id=$1',[id(802)])).rows[0];
 assert.deepEqual(offer,{bounded:true,live:true});assert.equal(await run(),0);assert.equal(await count('notifications',802),1);
 await q("update orders set status='cancelled' where id=$1",[id(802)]);
 await seed(803,'601 seconds');assert.equal(await run(),0);assert.equal(await count('notifications',803),0);
 await assert.rejects(q("update orders set rider_id=$1,status='rider_assigned' where id=$2",[id(11),id(803)]),/deadline elapsed/);
 await seed(804,'10 seconds');assert.equal(await run(),1);
 await q("update orders set rider_id=$1,status='rider_assigned' where id=$2",[id(11),id(804)]);
 assert.equal((await q('select rider_id from orders where id=$1',[id(804)])).rows[0].rider_id,id(11));
 // Invalid server clocks fail closed, without inventing a start timestamp.
 await seed(805,'1 minute');await q('update orders set rider_search_started_at=null where id=$1',[id(805)]);
 await seed(806,'1 minute');await q("update orders set rider_search_started_at=clock_timestamp()+interval '1 day' where id=$1",[id(806)]);
 await seed(807,'1 minute');await q("update orders set rider_search_started_at='infinity' where id=$1",[id(807)]);
 await seed(808,'1 minute');await q('update orders set rider_search_started_at=created_at-interval \'1 second\' where id=$1',[id(808)]);
 for(const n of [805,806,807,808]) {
  await q('insert into qg_rider_order_offers(order_id,rider_id,offered_at,expires_at,attempt) values($1,$2,clock_timestamp(),clock_timestamp()+interval \'30 seconds\',1)',[id(n),id(12)]);
  assert.equal(await count('qg_rider_order_offers',n),0);
  await assert.rejects(q("update orders set rider_id=$1,status='rider_assigned' where id=$2",[id(12),id(n)]),/clock invalid/);
 }
 await seed(809,'1 minute');
 for(const [offered,expires,attempt] of [[null,'30 seconds',1],['1 day','30 seconds',1],['0 seconds',null,1],['0 seconds','30 seconds',121]]) {
  await q(`insert into qg_rider_order_offers(order_id,rider_id,offered_at,expires_at,attempt)
  values($1,$2,clock_timestamp()+($3::text)::interval,clock_timestamp()+($4::text)::interval,$5)`,[id(809),id(12),offered,expires,attempt]);
  assert.equal(await count('qg_rider_order_offers',809),0);
 }
 for(const role of ['anon','authenticated','service_role']) for(const fn of ['guard_rider_offer_deadline','guard_rider_assignment_600s'])
  assert.equal((await q('select has_function_privilege($1,$2,\'execute\') v',[role,`qg_private.${fn}()`])).rows[0].v,false);
 // Freeze transaction time while the real 600-second deadline elapses.
 await seed(810,'1 minute');
 await db.exec('begin');
 await q("update orders set rider_search_started_at=clock_timestamp()-interval '599.8 seconds',created_at=clock_timestamp()-interval '700 seconds' where id=$1",[id(810)]);
 await new Promise(resolve=>setTimeout(resolve,400));
 await assert.rejects(q("update orders set rider_id=$1,status='rider_assigned' where id=$2",[id(12),id(810)]),/deadline elapsed/);
 await db.exec('rollback');
 assert.equal((await q("select md5(pg_get_functiondef('qg_dispatch_rider_offers()'::regprocedure)) v")).rows[0].v,'1c43901aae55e1b74711665af97f8c2a');
 await db.close();console.log('Rider 600s fence PASS: actual captured dispatcher negative control; deadline/TTL/assignment/clock/ACL; dispatcher unchanged');
})().catch(e=>{console.error(e.message);process.exitCode=1});
