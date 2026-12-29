const fs=require('fs'),assert=require('assert/strict'),{PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite();let checks=0;try{
await db.exec(`create role anon;create role authenticated;create schema qg_private;
create function qg_private.admin_require_permission(p text) returns void language plpgsql as $$begin if current_setting('test.active',true) is distinct from 'true' or not coalesce(p=any(string_to_array(current_setting('test.permissions',true),',')),false) then raise exception 'permission denied' using errcode='42501';end if;end$$;
create function public.queuego_feature_enabled(p_feature text,p_at timestamptz) returns boolean language plpgsql as $$begin if p_feature<>'route_bundle' then raise exception 'wrong business flag';end if;return current_setting('test.saver',true)::boolean;end$$;
create table qg_private.admin_rpc_ingress_allowlist(function_oid oid,rpc_name text,signature text,source_sha256 text);grant usage on schema public to authenticated;`);
await db.exec(fs.readFileSync('supabase/migrations/20261229122501_admin_dispatch_state.sql','utf8'));
const get=async()=> (await db.query('select qg_admin_dispatch_state() v')).rows[0].v;
await db.exec("set role authenticated;set test.active='true';set test.permissions='pricing.edit'");await assert.rejects(()=>get(),/permission denied/);checks++;
await db.exec("set test.permissions='dispatch.view';set test.saver='true'");assert.equal((await get()).enabled,true);checks++;
await db.exec("set test.saver='false'");assert.equal((await get()).enabled,false);checks++;
await db.exec("set test.active='false'");await assert.rejects(()=>get(),/permission denied/);checks++;
assert.equal((await db.query("select has_function_privilege('anon','qg_admin_dispatch_state()','execute') ok")).rows[0].ok,false);checks++;
await db.exec('reset role');assert.equal((await db.query("select a.source_sha256=encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') ok from qg_private.admin_rpc_ingress_allowlist a join pg_proc p on p.oid=a.function_oid")).rows[0].ok,true);checks++;
}finally{await db.close()}console.log(JSON.stringify({checks,failures:0,scope:'isolated actual read adapter contract with existing permission/feature stubs: exact route_bundle getter, true/false, required view/active check, anon ACL and ingress pin; no switch mutation or claim of live scoped acceptance'}));})().catch(e=>{console.error(e);process.exit(1)});
