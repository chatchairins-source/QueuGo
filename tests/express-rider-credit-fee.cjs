const assert=require('node:assert/strict'),fs=require('node:fs'),{PGlite}=require('@electric-sql/pglite');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
(async()=>{
 const db=new PGlite(),q=(s,p=[])=>db.query(s,p);
 await db.exec(require('./fixtures/credit-schema.cjs')());
 // Exercise the new ledger branch independently of the still-disabled live
 // Express checkout/dispatcher. All fixtures remain inside this disposable DB.
 await db.exec("alter table orders drop constraint orders_fulfillment_vertical_check;");
 await db.exec(fs.readFileSync('supabase/migrations/20261227033706_queuego_express_rider_credit_fee.sql','utf8'));
 await q("insert into queuego_platform_rules(rule_key,value) values('feature.credit_rider','true')");
 await q("insert into qg_private.credit_accounts(user_id,kind,cash_minor) values($1,'rider',10000)",[id(1)]);
 const account=async()=>(await q('select cash_minor,held_cash_minor from qg_private.credit_accounts where user_id=$1',[id(1)])).rows[0];
 const seed=async(n,fee=3,payout=27)=>q(`insert into orders(id,order_number,customer_id,order_type,fulfillment_vertical,status,subtotal,delivery_fee,total_amount,express_platform_fee,rider_delivery_payout)
 values($1,$2,$3,'service','express','searching_rider',0,30,30,$4,$5)`,[id(n),'isolated-'+n,id(60),fee,payout]);
 await seed(800);
 await q("update orders set rider_id=$1,status='rider_assigned' where id=$2",[id(11),id(800)]);
 assert.deepEqual(await account(),{cash_minor:10000,held_cash_minor:300});
 await q("update orders set status='rider_assigned' where id=$1",[id(800)]);
 assert.deepEqual(await account(),{cash_minor:10000,held_cash_minor:300});
 await q("update orders set status='completed' where id=$1",[id(800)]);
 assert.deepEqual(await account(),{cash_minor:9700,held_cash_minor:0});
 await q("update orders set status='completed' where id=$1",[id(800)]);
 assert.deepEqual(await account(),{cash_minor:9700,held_cash_minor:0});
 assert.equal((await q("select count(*)::int n from qg_private.credit_entries where order_id=$1 and event_type='capture'",[id(800)])).rows[0].n,1);
 await seed(801);await q("update orders set rider_id=$1,status='rider_assigned' where id=$2",[id(11),id(801)]);
 await q("update orders set status='cancelled' where id=$1",[id(801)]);
 assert.deepEqual(await account(),{cash_minor:9700,held_cash_minor:0});
 for(const [n,fee,payout] of [[802,null,27],[803,2,28],[804,3,30],[805,-1,31]]) {
  await seed(n,fee,payout);
  await assert.rejects(q("update orders set rider_id=$1,status='rider_assigned' where id=$2",[id(11),id(n)]),/10 percent Rider fee/);
 }
 // Valid but unaffordable Express fee must atomically reject the assignment.
 await seed(806);await q('update qg_private.credit_accounts set cash_minor=200 where user_id=$1',[id(1)]);
 await assert.rejects(q("update orders set rider_id=$1,status='rider_assigned' where id=$2",[id(11),id(806)]),/insufficient/);
 assert.equal((await q('select rider_id from orders where id=$1',[id(806)])).rows[0].rider_id,null);
 assert.deepEqual(await account(),{cash_minor:200,held_cash_minor:0});
 assert.equal((await q("select has_function_privilege('authenticated','qg_private.credit_order_event()','execute') v")).rows[0].v,false);
 await db.close();console.log('Express Rider credit fee PASS: reserve/capture once, cancellation release, 10%/net validation, insufficient-credit atomic rollback, private ACL');
})().catch(e=>{console.error(e.message);process.exit(1)});
