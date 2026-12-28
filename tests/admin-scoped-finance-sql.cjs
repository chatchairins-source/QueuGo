const fs=require('fs'),assert=require('assert/strict'),{PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite();let checks=0;const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');const eq=(a,b)=>{assert.deepEqual(a,b);checks++};const rejects=async(fn,re)=>{await assert.rejects(fn,re);checks++};
try{
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create schema qg_private;
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create function qg_private.assert_live_session() returns void language plpgsql as $$begin if current_setting('qa.live_session',true) is distinct from 'true' then raise exception 'live session required';end if;end$$;
 create table users(id uuid primary key,auth_user_id uuid,role text,status text,name text,phone text);
 create table audit_logs(id uuid default gen_random_uuid(),user_id uuid,action text,entity_type text,entity_id uuid,description text,metadata jsonb,created_at timestamptz default now());
 create table guard_business_calls(name text);
 grant usage on schema public,auth,qg_private to authenticated,anon,service_role;
 insert into users values('${id(1)}','${id(101)}','admin','active','Legacy',null),('${id(2)}','${id(102)}','admin','active','Scoped fixture',null),('${id(3)}','${id(103)}','customer','active','Customer fixture',null);
 `);
 await db.exec(fs.readFileSync('supabase/migrations/20261228102332_admin_access_foundation.sql','utf8'));
 // Local function fixtures prove guard injection/ACL/dispatch without touching real funds.
 const names=['queuego_admin_configure_ride','queuego_admin_configure_express','queuego_admin_set_saver_enabled','queuego_admin_grant_merchant_credit','queuego_admin_grant_rider_credit','queuego_admin_reverse_credit','queuego_admin_credit_accounts','queuego_admin_merchant_credit_targets','queuego_admin_rider_credit_targets','admin_cash_report'];
 for(const name of names)await db.exec(`create function public.${name}() returns jsonb language plpgsql security definer set search_path=public as $$begin\n insert into guard_business_calls values('${name}');return '{"saved":true}'::jsonb;end$$;revoke all on function public.${name}() from public,anon;grant execute on function public.${name}() to authenticated;`);
 await db.exec(fs.readFileSync('supabase/migrations/20261228120236_admin_scoped_finance_guards.sql','utf8'));
 const q=(s,p)=>db.query(s,p),actor=async n=>db.exec(`reset role;set role authenticated;set request.jwt.claim.sub='${id(n)}';set qa.live_session='true'`),call=name=>q('select '+name+'() v');
 eq((await q('select count(*)::int n from qg_private.admin_access_function_backups')).rows[0].n,10);
 await actor(103);for(const name of names)await rejects(()=>call(name),/admin permission required/);
 await db.exec('reset role');eq((await q('select count(*)::int n from guard_business_calls')).rows[0].n,0);
 // Force a scoped membership only in this isolated database; actual enrollment is blocked.
 await q("insert into qg_private.admin_memberships(user_id,admin_role,status,permissions,original_role) values($1,'limited','active',array['credit.view'],'customer')",[id(2)]);
 await actor(102);for(const name of names.filter(x=>!['queuego_admin_credit_accounts','queuego_admin_merchant_credit_targets','queuego_admin_rider_credit_targets'].includes(x)))await rejects(()=>call(name),/admin permission required/);
 for(const name of ['queuego_admin_credit_accounts','queuego_admin_merchant_credit_targets','queuego_admin_rider_credit_targets'])eq((await call(name)).rows[0].v.saved,true);
 await rejects(()=>q("select qg_private.admin_require_permission('pricing.edit')"),/permission denied/);
 await rejects(()=>q('select * from qg_private.admin_access_function_backups'),/permission denied/);
 await db.exec('reset role');eq((await q('select count(*)::int n from guard_business_calls')).rows[0].n,3);
 await rejects(()=>db.exec(fs.readFileSync('ops/admin-access/rollback-finance-guards.sql','utf8')),/active limited/);
 await q("update qg_private.admin_memberships set permissions=array['pricing.edit','dispatch.edit','credit.grant','reports.view'] where user_id=$1",[id(2)]);
 await actor(102);for(const name of ['queuego_admin_configure_ride','queuego_admin_configure_express','queuego_admin_set_saver_enabled','queuego_admin_grant_merchant_credit','queuego_admin_grant_rider_credit','queuego_admin_reverse_credit','admin_cash_report'])eq((await call(name)).rows[0].v.saved,true);
 await db.exec("set qa.live_session='false'");await rejects(()=>call(names[0]),/live session/);
 await actor(101);for(const name of names)eq((await call(name)).rows[0].v.saved,true);
 await db.exec('reset role');await q("update qg_private.admin_memberships set status='suspended' where user_id=$1",[id(2)]);
 await actor(102);await rejects(()=>call('queuego_admin_configure_ride'),/admin permission required/);
 await db.exec('reset role;set role anon');await rejects(()=>call('queuego_admin_credit_accounts'),/permission denied/);
 await db.exec("reset role;set request.jwt.claim.sub=''");await q("update users set role='customer' where id=$1",[id(2)]);await q('update qg_private.admin_access_state set scoped_enforcement_ready=true');await db.exec(fs.readFileSync('ops/admin-access/rollback-finance-guards.sql','utf8'));
 eq((await q('select scoped_enforcement_ready v from qg_private.admin_access_state')).rows[0].v,false);
 eq((await q("select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=any($1) and p.prosrc like '%admin_require_permission%';",[names])).rows[0].n,0);
}finally{await db.close()}
console.log(JSON.stringify({checks,failures:0,scope:'isolated real SQL injector: ten exact RPC guards, legacy compatibility, credit-view cannot mutate, separate pricing/dispatch/grant/report rights, live session, private backup ACL and guarded definition restore; real financial payloads unchanged and not executed'}));
})().catch(e=>{console.error(e);process.exit(1)});
