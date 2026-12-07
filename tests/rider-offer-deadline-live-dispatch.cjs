'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');

async function main(){
 const db=new PGlite();
 let checks=0;
 try{
   await db.exec(require('./fixtures/rider-dispatch-schema.cjs')());
   await db.exec("ALTER TABLE orders ADD COLUMN rider_search_started_at timestamptz;");
   await db.exec("CREATE TABLE system_settings(key text PRIMARY KEY,value jsonb NOT NULL);INSERT INTO system_settings VALUES('app','{\"orderTimeout\":30}');");
   await db.exec("CREATE FUNCTION qg_private.rider_work_allows(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;");
   await db.exec("CREATE FUNCTION qg_private.ride_owner_authorized(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;");
   // Two real codepaths: the owner-configured timeout trigger and the captured
   // 2026-11-19 live PostgreSQL dispatcher body, not a synthetic dispatcher.
   const guard=fs.readFileSync('supabase/migrations/20261120043000_rider_offer_deadline_guard_p0.sql','utf8');
   const source=fs.readFileSync('ops/p0/rider-offer-deadline-guard.sql','utf8');
   assert(guard.endsWith(source), 'migration must preserve reviewed offer guard byte-for-byte');
   checks++;
   const deployed=fs.readFileSync('tests/fixtures/rider-dispatch-prod-snapshot-20261119.sql','utf8');
   assert(deployed.includes('left join qg_private.rider_destination_preferences'), 'preserve live destination ranking');
   assert(deployed.includes('for update of r skip locked'), 'preserve production rider claim serialization');
   assert(deployed.includes('if found then'), 'live notification insertion must require an inserted offer');
   checks+=3;
   await db.exec(guard);
   await db.exec(deployed);
   await db.query("UPDATE rider_profiles SET metadata='{\"online\":false,\"available\":false}'::jsonb WHERE id=$1",[id(12)]);
   const seed=async(n,age,status='searching_rider')=>{
     await db.query(
       "INSERT INTO orders(id,order_number,customer_id,shop_id,order_type,status,fulfillment_vertical,pickup_latitude,pickup_longitude,delivery_latitude,delivery_longitude,created_at,rider_search_started_at) VALUES($1,$2,$3,$4,'shopping',$5,'food',15.001,103.001,15.003,103.005,now()-($6::text)::interval,now()-($6::text)::interval)",
       [id(n),'P0-'+n,id(60),id(50),status,age]
     );
   };
   const run=async()=>Number((await db.query("SELECT public.qg_dispatch_rider_offers() AS offered")).rows[0].offered);
   const count=async(table,order)=>{
     const v=(await db.query('SELECT count(*)::integer AS c FROM '+table+' WHERE '+(table==='notifications'?'reference_id':'order_id')+'=$1',[id(order)])).rows[0].c;
     return Number(v);
   };
   const eq=(value,expected,message)=>{assert.equal(value,expected,message);checks++;};

   await seed(801,'55 hours');
   for(let i=0;i<5;i++)eq(await run(),0,'old real order must never be re-offered');
   eq(await count('qg_rider_order_offers',801),0,'no active offers on stale order');
   eq(await count('notifications',801),0,'no notification spam for stale order');
   eq(await count('qg_rider_offer_history',801),0,'no fake expired attempt when guard suppresses insert');

   await seed(802,'1 minute');
   eq(await run(),1,'live dispatcher offers a valid new order');
   eq(await count('qg_rider_order_offers',802),1,'valid order gets exactly one offer');
   eq(await count('notifications',802),1,'notification appears exactly after successful insert');
   eq(await run(),0,'second cron cannot duplicate live offer');
   eq(await count('notifications',802),1,'duplicate cron must not duplicate notification');

   await db.query("UPDATE qg_rider_order_offers SET expires_at=now()-interval '1 second' WHERE order_id=$1",[id(802)]);
   eq(await run(),0,'expired offer enters thirty-second cooldown');
   eq(await count('qg_rider_offer_history',802),1,'actual deployed dispatcher records expiry once');
   eq(await count('qg_rider_order_offers',802),0,'expired offer removed');
   await db.query("UPDATE qg_rider_offer_history SET resolved_at=now()-interval '31 seconds' WHERE order_id=$1",[id(802)]);
   await db.query("UPDATE orders SET rider_search_started_at=now()-interval '31 minutes' WHERE id=$1",[id(802)]);
   for(let i=0;i<4;i++)eq(await run(),0,'deadline overrides cleared rider cooldown');
   eq(await count('notifications',802),1,'no new notification after deadline, despite available Rider');
   eq(await count('qg_rider_order_offers',802),0,'no new offer after deadline');

   await seed(803,'2 minutes','cancelled');
   eq(await run(),0,'terminal order is never offered');
   eq(await count('qg_rider_order_offers',803),0,'terminal order cannot have new offers');

   await db.exec("UPDATE system_settings SET value='{\"orderTimeout\":1}'::jsonb WHERE key='app'");
   await seed(804,'2 minutes');
   eq(await run(),0,'one-minute owner timeout also works on real dispatcher');
   eq(await count('notifications',804),0,'one-minute timeout sends no Rider notification');
   await db.exec("UPDATE system_settings SET value='{\"orderTimeout\":120}'::jsonb WHERE key='app'");
   eq(await run(),1,'admin increase to 120 minutes permits dispatch for a valid order');
   eq(await count('notifications',804),1,'notification reappears only when offer is legitimate');

   // Reproduce the real dispatcher deriving its next attempt from historical offers.
   // Even with a generous configured deadline, attempt 121 must not create
   // another offer or another notification after 120 prior expirations.
   await db.exec("UPDATE system_settings SET value='{\"orderTimeout\":120}'::jsonb WHERE key='app'");
   await seed(805,'1 minute');
   await db.query("INSERT INTO qg_rider_offer_history(order_id,rider_id,offered_at,resolved_at,outcome,attempt) SELECT $1,$2,now()-interval '2 minutes',now()-interval '2 minutes','expired',generate_series(1,120)",[id(805),id(11)]);
   eq(await run(),0,'real dispatcher must not create attempt 121');
   eq(await count('qg_rider_order_offers',805),0,'hard cap leaves no active offer');
   eq(await count('notifications',805),0,'hard cap cannot amplify notifications');
   eq(await count('qg_rider_offer_history',805),120,'hard cap must not create another history row');

   // Keep existing distance buckets and destination priority outside Pilot.
   // Within Pilot, preserve the local tier but rank outside it by exact distance.
   await db.exec(`DELETE FROM qg_rider_order_offers;
     UPDATE orders SET status='cancelled' WHERE status='searching_rider';
     ALTER TABLE orders ADD COLUMN pilot_rider_search_deadline_at timestamptz;`);
   const pilotRanking=fs.readFileSync('ops/p0/pilot-rider-nearest-fallback-review-only.sql','utf8');
   await db.exec(pilotRanking);

   const assertSelection=async(n,nearKm,farKm,enrolled,farPreferred,expected)=>{
     for(const [rider,km] of [[11,nearKm],[12,farKm]]){
       await db.query(`UPDATE rider_profiles SET latitude=15.001+$1::float8/111,
         longitude=103.001, metadata='{"online":true,"available":true}'::jsonb WHERE id=$2`,
         [km,id(rider)]);
     }
     await db.exec('DELETE FROM qg_private.rider_destination_preferences');
     if(farPreferred){
       await db.query('INSERT INTO qg_private.rider_destination_preferences VALUES($1,true,14.981,103.001)',[id(12)]);
     }
     await seed(n,'1 minute');
     await db.query(`UPDATE orders SET delivery_latitude=14.981,delivery_longitude=103.001,
       pilot_rider_search_deadline_at=CASE WHEN $1::boolean THEN rider_search_started_at+interval '10 minutes' END
       WHERE id=$2`,[enrolled,id(n)]);
     eq(await run(),1,'exactly one Rider selected for ranking fixture');
     const offers=await db.query('SELECT rider_id FROM qg_rider_order_offers WHERE order_id=$1',[id(n)]);
     eq(offers.rows[0]?.rider_id,id(expected),'Rider ranking fixture '+n);
     await db.query('DELETE FROM qg_rider_order_offers WHERE order_id=$1',[id(n)]);
     await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[id(n)]);
   };
   await assertSelection(806,1.95,2.05,true,true,11);
   await assertSelection(807,2.2,2.8,true,true,11);
   await assertSelection(808,2.2,2.8,true,false,11);
   await assertSelection(809,2.2,2.8,false,true,12);
   await assertSelection(810,1.2,1.8,true,true,12);

   // Admin still allows 120 minutes. The dispatcher itself must not select an
   // expired enrolled order, even before the separate stored-deadline INSERT
   // guard is composed. Preserve the existing route for an unenrolled order.
   await seed(811,'11 minutes');
   await db.query("UPDATE orders SET pilot_rider_search_deadline_at=rider_search_started_at+interval '10 minutes' WHERE id=$1",[id(811)]);
   eq(await run(),0,'expired Pilot order excluded from actual dispatcher selection');
   eq(await count('qg_rider_order_offers',811),0,'expired Pilot order has no offer');
   eq(await count('notifications',811),0,'expired Pilot order sends no Rider notification');
   await seed(812,'11 minutes');
   eq(await run(),1,'unenrolled order keeps existing configured timeout');
   eq(await count('qg_rider_order_offers',812),1,'unenrolled order remains eligible');
   eq(await count('notifications',812),1,'unenrolled offer still notifies its Rider');
   eq(await count('notifications',811),0,'eligible legacy dispatch does not revive expired Pilot order');
   eq((await db.query('SELECT status FROM orders WHERE id=$1',[id(811)])).rows[0].status,'searching_rider','dispatcher never impersonates the cash terminalizer');

   assert(!/\b(?:update|delete)\s+public\.orders\b/i.test(guard),'guard cannot modify order state');checks++;
   assert(!/\b(?:update|delete|insert\s+into)\s+public\.(?:payments|settlements)\b/i.test(guard),'guard cannot modify money');checks++;
 }finally{await db.close();}
 console.log(JSON.stringify({checks,failures:0,scope:'isolated PGlite deployed-dispatcher snapshot with bounded production offer trigger; no Production writes'}));
}
main().catch(e=>{console.error(e);process.exitCode=1});
