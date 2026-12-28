const fs=require('fs'),assert=require('assert/strict'),{PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite();let checks=0;try{
 await db.exec(`create schema qg_private;create table public.users(id int,role text);create table qg_private.admin_memberships(user_id int,admin_role text);create table qg_private.admin_access_state(singleton boolean,scoped_enforcement_ready boolean,updated_at timestamptz);insert into qg_private.admin_access_state values(true,true,now());create role anon;create role authenticated;create role service_role;
 create function qg_private.admin_is_limited() returns boolean language sql as $$select current_setting('test.limited',true)='true'$$;
 create function qg_private.admin_has_permission(p text) returns boolean language sql as $$select p=any(string_to_array(current_setting('test.permissions',true),','))$$;
 create function qg_private.admin_require_permission(p text) returns void language plpgsql as $$begin end$$;
 create function public.qg_admin_order_trace(p uuid) returns jsonb language plpgsql as $$declare v_result jsonb:='{}';begin perform qg_private.admin_require_permission('orders.view');return v_result;end$$;
 create table qg_private.admin_rpc_ingress_allowlist(function_oid oid,source_sha256 text);
 insert into qg_private.admin_rpc_ingress_allowlist values('qg_admin_order_trace(uuid)'::regprocedure,'before');`);
 await db.exec(fs.readFileSync('supabase/migrations/20261228132818_admin_order_trace_scope.sql','utf8'));
 const payload={order:{id:'fixture'},settlement:{all_day:123},audit:[{action:'private'}],tickets:[{details:'private'}],deleted_by:'actor',archived:{order:{id:'fixture'},settlement:{all_day:123},audit:[{}],tickets:[{}],unknown_historical_private_blob:{secret:true}}};
 const get=async()=> (await db.query('select qg_private.admin_scope_order_trace($1) v',[payload])).rows[0].v;
 await db.exec("set test.limited='false'");assert.deepEqual(await get(),payload);checks++;
 await db.exec("set test.limited='true';set test.permissions='orders.view'");let x=await get();for(const k of ['settlement','audit','tickets']){assert(!(k in x));assert(!(k in x.archived));checks+=2;}assert(!('deleted_by'in x));assert(!('unknown_historical_private_blob'in x.archived));assert.deepEqual(x.order,payload.order);assert.deepEqual(x.scope_redactions,['settlement','audit','tickets']);checks+=4;
 for(const [permission,key] of [['reports.view','settlement'],['audit.view','audit'],['support.view','tickets']]){await db.query("select set_config('test.permissions',$1,false)",[permission]);x=await get();assert.deepEqual(x[key],payload[key]);assert.deepEqual(x.archived[key],payload.archived[key]);assert(!x.scope_redactions.includes(key));checks+=3;}
 assert.equal((await db.query("select a.source_sha256=encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') ok from qg_private.admin_rpc_ingress_allowlist a join pg_proc p on p.oid=a.function_oid")).rows[0].ok,true);checks++;
 assert.equal((await db.query("select has_function_privilege('authenticated','qg_private.admin_scope_order_trace(jsonb)','execute') ok")).rows[0].ok,false);checks++;
await db.exec("insert into users values(1,'admin');insert into qg_private.admin_memberships values(1,'limited')");
 const rollback=fs.readFileSync('ops/admin-access/rollback-trace-scope.sql','utf8');await assert.rejects(()=>db.exec(rollback),/limited administrator/);checks++;
 await db.exec("update users set role='customer'");await db.exec(rollback);
 assert.equal((await db.query('select scoped_enforcement_ready v from qg_private.admin_access_state')).rows[0].v,false);checks++;
 assert.equal((await db.query("select prosrc not like '%admin_scope_order_trace%' ok from pg_proc where oid='qg_admin_order_trace(uuid)'::regprocedure")).rows[0].ok,true);checks++;
 }finally{await db.close()}console.log(JSON.stringify({checks,failures:0,scope:'isolated actual trace migration: legacy payload parity, per-domain current/archive redaction, unknown archive omission, private helper ACL and ingress hash refresh'}));})().catch(e=>{console.error(e);process.exit(1)});
