const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const migration = fs.readFileSync('supabase/migrations/20261226154452_queuego_express_owner_pricing.sql','utf8');
const baseline = fs.readFileSync('tests/fixtures/platform-rule-guard-prod-20261226.sql','utf8');
async function setup() {
 const db = new PGlite();
 await db.exec(`create role anon; create role authenticated;
 create table queuego_platform_rules(id uuid primary key default gen_random_uuid(),
 rule_key text not null,value jsonb not null,effective_from timestamptz not null,
 note text,created_by uuid,created_at timestamptz not null default now(),unique(rule_key,effective_from));
 alter table queuego_platform_rules enable row level security;
 ${baseline};
 revoke all on function queuego_platform_rule_guard() from public,anon,authenticated;
 create trigger queuego_platform_rule_guard_trg before insert or update on queuego_platform_rules
 for each row execute function queuego_platform_rule_guard();
 insert into queuego_platform_rules(rule_key,value,effective_from) values('ride.base_fare','20','2020-01-01');`);
 return db;
}
(async()=>{
 const db=await setup();
 const q=(s,p=[])=>db.query(s,p);
 assert.equal((await q("select md5(pg_get_functiondef('queuego_platform_rule_guard()'::regprocedure)) v")).rows[0].v,'56acd870dc1b8298edcc0f6b940204f0');
 const old=JSON.stringify((await q('select * from queuego_platform_rules')).rows);
 await db.exec(migration);
 assert.equal(JSON.stringify((await q("select * from queuego_platform_rules where rule_key='ride.base_fare'")).rows),old);
 const rules=Object.fromEntries((await q("select rule_key,value from queuego_platform_rules where rule_key like 'express.%'")).rows.map(r=>[r.rule_key,r.value]));
 assert.deepEqual(rules,{'express.base_fare':25,'express.included_km':2,'express.per_km':5,'express.minimum_fare':25,'express.platform_fee_percent':10});
 // Execute the same numeric fare/fee calculation used by the actual quote RPC.
 for(const [km,fare,fee,payout] of [[0.1,25,2.5,22.5],[2,25,2.5,22.5],[2.1,25.5,2.55,22.95],[3,30,3,27],[10,65,6.5,58.5]]) {
  const row=(await q(`with f as(select round(greatest($1::numeric,$2::numeric+greatest($3::numeric-$4::numeric,0)*$5::numeric),2) fare),
   p as(select fare,round(fare*$6::numeric/100,2) fee from f) select fare::float8,fee::float8,(fare-fee)::float8 payout from p`,
   [rules['express.minimum_fare'],rules['express.base_fare'],km,rules['express.included_km'],rules['express.per_km'],rules['express.platform_fee_percent']])).rows[0];
  assert.deepEqual(row,{fare,fee,payout});
 }
 for(const [key,value] of [['feature.express','1'],['express.base_fare','"25"'],['express.per_km','-1'],['express.platform_fee_percent','100'],['ride.platform_fee_percent','100'],['pricing.gp_default_rate','101'],['route_bundle.max_orders','6'],['unsupported','1']])
  await assert.rejects(q('insert into queuego_platform_rules(rule_key,value,effective_from) values($1,$2,now())',[key,value]));
 // Rule validation accepts availability, but migration never adds/enables that flag.
 assert.equal((await q("select count(*)::int n from queuego_platform_rules where rule_key='feature.express'")).rows[0].n,0);
 assert.equal((await q("select relrowsecurity from pg_class where oid='queuego_platform_rules'::regclass")).rows[0].relrowsecurity,true);
 for(const role of ['anon','authenticated']) assert.equal((await q("select has_function_privilege($1,'queuego_platform_rule_guard()','execute') v",[role])).rows[0].v,false);
 await db.close();
 // Drift must abort before rules change.
 const drift=await setup();
 await drift.exec(`create or replace function queuego_platform_rule_guard() returns trigger language plpgsql as $$begin return new; end$$;`);
 await assert.rejects(drift.exec(migration),/differs from reviewed Production source/);
 await drift.exec('rollback');
 assert.equal((await drift.query("select count(*)::int n from queuego_platform_rules where rule_key like 'express.%'")).rows[0].n,0);
 await drift.close();
 const scheduled=await setup();
 // A hypothetical prior scheduled rule tests rollback without bypassing Production.
 await scheduled.exec('alter table queuego_platform_rules disable trigger queuego_platform_rule_guard_trg');
 await scheduled.exec("insert into queuego_platform_rules(rule_key,value,effective_from) values('express.base_fare','99',now()+interval '1 day')");
 await scheduled.exec('alter table queuego_platform_rules enable trigger queuego_platform_rule_guard_trg');
 await assert.rejects(scheduled.exec(migration),/review scheduled Express pricing/);
 await scheduled.exec('rollback');
 assert.equal((await scheduled.query("select count(*)::int n from queuego_platform_rules where rule_key like 'express.%'")).rows[0].n,1);
 assert.equal((await scheduled.query("select md5(pg_get_functiondef('queuego_platform_rule_guard()'::regprocedure)) v")).rows[0].v,'56acd870dc1b8298edcc0f6b940204f0');
 await scheduled.close();
 console.log('Express owner pricing PASS: 25/2km +5/km, Rider 10%, history/ACL/RLS retained; drift/scheduled-rule rollback');
})().catch(e=>{console.error(e);process.exitCode=1});
