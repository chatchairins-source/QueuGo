const fs=require('fs'),assert=require('assert/strict'),{PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite();let checks=0;try{
await db.exec(`create role anon;create role authenticated;create schema qg_private;
create function qg_private.admin_require_permission(p text) returns void language plpgsql as $$begin if current_setting('test.active',true) is distinct from 'true' or not coalesce(p=any(string_to_array(current_setting('test.permissions',true),',')),false) then raise exception 'permission denied' using errcode='42501';end if;end$$;
create function public.queuego_ride_config() returns jsonb language sql as $$select current_setting('test.ride')::jsonb$$;
create function public.queuego_express_config() returns jsonb language sql as $$select current_setting('test.express')::jsonb$$;
create table qg_private.admin_rpc_ingress_allowlist(function_oid oid,rpc_name text,signature text,source_sha256 text);grant usage on schema public to authenticated;`);
await db.exec(fs.readFileSync('supabase/migrations/20261229123403_admin_pricing_state.sql','utf8'));
const ride={base_fare:40,per_km:7,enabled:false,configured:true,long_distance_threshold_km:10,long_distance_per_km:10},express={base_fare:25,included_km:2,per_km:5,platform_fee_percent:10,enabled:true,configured:true};await db.query("select set_config('test.ride',$1,false),set_config('test.express',$2,false)",[JSON.stringify(ride),JSON.stringify(express)]);
const get=async()=> (await db.query('select qg_admin_pricing_state() v')).rows[0].v;
await db.exec("set role authenticated;set test.active='true';set test.permissions='dispatch.edit'");await assert.rejects(()=>get(),/permission denied/);checks++;
await db.exec("set test.permissions='pricing.view'");let x=await get();assert.deepEqual(x.ride,ride);assert.deepEqual(x.express,express);checks+=2;
await db.exec("set test.active='false'");await assert.rejects(()=>get(),/permission denied/);checks++;
assert.equal((await db.query("select has_function_privilege('anon','qg_admin_pricing_state()','execute') ok")).rows[0].ok,false);checks++;
await db.exec('reset role');assert.equal((await db.query("select a.source_sha256=encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') ok from qg_private.admin_rpc_ingress_allowlist a join pg_proc p on p.oid=a.function_oid")).rows[0].ok,true);checks++;
}finally{await db.close()}console.log(JSON.stringify({checks,failures:0,scope:'isolated actual pricing read adapter with existing guard/getter stubs: view requirement, unchanged separate service payloads, inactive/anon denial and ingress pin; no price/flag mutation or real scoped account'}));})().catch(e=>{console.error(e);process.exit(1)});
