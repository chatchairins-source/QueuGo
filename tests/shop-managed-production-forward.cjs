'use strict';
// Run the established behavioral suite against the exact new rollout guards.
const fs=require('fs'),Module=require('module'),path=require('path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const forward=fs.readFileSync(path.join(root,'supabase/migrations/20261229012042_shop_managed_production_forward.sql'),'utf8');
const historical=fs.readFileSync(path.join(root,'supabase/migrations/20261130112200_shop_managed_delivery_memberships.sql'),'utf8');
function fn(s,name){const match=s.match(new RegExp('create or replace function public\\.'+name+'\\(\\)[\\s\\S]*?\\$function\\$[\\s\\S]*?\\$function\\$;','i'));assert(match,name);return match[0]}
const baselines=['order','payment','delivery'].map(kind=>{
 const name='queuego_guard_cash_'+kind;let value=fn(forward,name);
 if(kind!=='payment'){
  const old=fn(historical,name),start=old.indexOf("if current_setting('queuego.shop_managed_delivery'");
  const end=old.indexOf(kind==='order'?"if v_role='admin'":"if new.order_id is distinct",start);
  const branch=old.slice(start,end);assert(value.includes(branch));value=value.replace(branch,'');
 }
 assert(value.includes('600s-v1'),'rollout must retain current timeout path');
 if(kind==='order')assert(value.includes('qg_pickup_proofs'),'Express pickup gate retained');
 return value;
}).join('\n');
const base=forward.split('-- Composed from ')[0]+'\ncommit;';
let suite=fs.readFileSync(path.join(__dirname,'shop-managed-delivery.cjs'),'utf8');
suite=suite.replace("const migrationSource=read('supabase/migrations/20261130112200_shop_managed_delivery_memberships.sql');",'const migrationSource='+JSON.stringify(base)+';');
for(const [a,b] of [['faec72ee314f12ef37a2c72005c44bc0','508ecc452964a37e3404d1f3ee0d1691'],['cd73f6eec0a50bb8fd02fa2684ed685d','bed1963f5bcad80964100f1424376250'],['034a0abb8a4743ae46325d1923022126','79cb1e100b088c1fef1f0b3c83f1eb0e']])suite=suite.replaceAll(a,b);
suite=suite.replace('await db.exec(migrationForPglite);','await db.exec('+JSON.stringify(baselines)+'); await db.exec("alter table public.orders add column cancelled_at timestamptz, add column paid_at timestamptz; create table if not exists public.qg_pickup_proofs(order_id uuid,rider_id uuid,photo_path text);"); await db.exec(migrationForPglite);');
const runner=new Module(path.join(__dirname,'.forward-runner.cjs'),module);runner.filename=path.join(__dirname,'.forward-runner.cjs');runner.paths=module.paths;runner._compile(suite,runner.filename);
