'use strict';
// Disposable localhost PostgreSQL only. Never point this test at Supabase/Production.
const fs=require('fs'),assert=require('assert/strict'),{execFileSync,spawn}=require('child_process');
(async()=>{
const url=process.env.ADMIN_ISOLATED_PG_URL;assert(url,'ADMIN_ISOLATED_PG_URL is required');const parsed=new URL(url);
assert(['postgres:','postgresql:'].includes(parsed.protocol)&&['127.0.0.1','localhost'].includes(parsed.hostname)&&parsed.pathname==='/queuego_admin_rbac_fixture','Only the disposable localhost fixture database is allowed');
assert.equal(process.env.QUEUEGO_ISOLATED_POSTGRES,'1','Explicit isolated fixture acknowledgement required');
const psql=process.env.PSQL_BINARY||'psql',args=['-X','-q','-A','-t','--set=ON_ERROR_STOP=1',url],id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');let checks=0;
const sql=text=>execFileSync(psql,args,{input:text,encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:12000}).trim();
assert.equal(sql("select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')"),'0','Refuse a nonempty database');checks++;
sql(`create role anon;create role authenticated;create role service_role;create schema auth;create schema qg_private;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create function qg_private.assert_live_session() returns void language plpgsql as $$begin if current_setting('qa.live_session',true) is distinct from 'true' then raise exception 'live session required';end if;end$$;
create table users(id uuid primary key,auth_user_id uuid,role text,status text,name text,phone text);
create table audit_logs(id uuid default gen_random_uuid(),user_id uuid,action text,entity_type text,entity_id uuid,description text,metadata jsonb,created_at timestamptz default now());
create table rider_profiles(id uuid primary key,user_id uuid,metadata jsonb default '{}');create table shop_profiles(id uuid primary key,user_id uuid,archived_at timestamptz);create table shop_open_states(shop_id uuid primary key,is_open boolean);create table orders(id uuid primary key,customer_id uuid,rider_id uuid,shop_id uuid,status text);
grant usage on schema public,auth,qg_private to authenticated,anon;grant select,update,delete on users to authenticated;
insert into users values('${id(1)}','${id(101)}','admin','active','Owner fixture',null),('${id(2)}','${id(102)}','customer','active','Staff fixture',null),('${id(3)}','${id(103)}','customer','active','Limited fixture',null);
`);
for(const file of ['20261228102332_admin_access_foundation.sql','20261228115700_admin_audit_immutability.sql'])sql(fs.readFileSync('supabase/migrations/'+file,'utf8'));
sql('create table qg_private.admin_access_function_backups(signature text primary key,definition text not null,source text not null)');sql(fs.readFileSync('supabase/migrations/20261228132623_admin_access_lifecycle_hardening.sql','utf8'));
sql(`select qg_private.admin_bootstrap_owner('${id(1)}','Isolated synthetic owner fixture only');`);
const actor=n=>`set role authenticated;set request.jwt.claim.sub='${id(n)}';set qa.live_session='true';set statement_timeout='8s';set lock_timeout='5s';`;
const command=(request,target,status,version,role='administrator',rights='{}')=>`select qg_admin_access_save('${id(request)}','${id(target)}','${role}','${status}','${rights}'::text[],${version},'Isolated concurrency fixture review');`;
function worker(input){const proc=spawn(psql,args,{stdio:['pipe','pipe','pipe']});let out='',err='',resolveMarker;const marker=new Promise(r=>resolveMarker=r);proc.stdout.on('data',chunk=>{out+=chunk;if(out.includes('LOCK_HELD'))resolveMarker();});proc.stderr.on('data',chunk=>err+=chunk);const timer=setTimeout(()=>proc.kill('SIGTERM'),11000);const done=new Promise((resolve,reject)=>{proc.on('error',reject);proc.on('exit',code=>{clearTimeout(timer);resolve({code,out,err});});});proc.stdin.end(input);return{marker,done};}
const json=out=>JSON.parse(out.split('\n').find(line=>line.startsWith('{')));
async function race(a,b){const first=worker('begin;'+actor(101)+a+"select 'LOCK_HELD';select pg_sleep(1.2);commit;");await Promise.race([first.marker,first.done.then(x=>{if(x.code!==0)throw Error('first transaction failed: '+x.err);}),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('missing transaction barrier')),9000);timer.unref();})]);const start=Date.now(),second=worker(actor(101)+b),[one,two]=await Promise.all([first.done,second.done]);assert.equal(one.code,0);assert(Date.now()-start>=800,'second request must actually wait on transaction lock');checks+=2;return{one,two};}
let result=await race(command(501,2,'active',0),command(502,2,'active',0));assert.notEqual(result.two.code,0);assert.match(result.two.err,/reload before saving/);assert.equal(sql("select count(*) from audit_logs where action='admin_access_change'"),'1');checks+=3;
result=await race(command(503,2,'suspended',1),command(503,2,'suspended',1));assert.equal(result.two.code,0);assert.deepEqual(json(result.one.out),json(result.two.out));assert.equal(sql("select count(*) from qg_private.admin_access_requests"),'2');assert.equal(sql("select count(*) from audit_logs where action='admin_access_change'"),'2');checks+=4;
const denied=(input,pattern)=>{try{sql(input);assert.fail('expected rejection');}catch(error){assert.match(String(error.stderr||error.message),pattern);checks++;}};
denied(actor(102)+'select qg_admin_access_context();',/active admin/);
sql(actor(101)+command(504,2,'active',2));denied(actor(102)+command(505,3,'active',0),/owner required/);
const ownerAttempts=await Promise.all([worker(actor(101)+command(506,1,'revoked',1,'owner')).done,worker(actor(101)+command(507,1,'suspended',1,'owner')).done]);assert(ownerAttempts.every(x=>x.code!==0));assert.equal(sql("select count(*) from qg_private.admin_memberships where admin_role='owner' and status='active'"),'1');checks+=2;
sql(actor(101)+command(508,2,'revoked',3));denied(actor(102)+'select qg_admin_access_context();',/active admin/);assert.equal(sql(`select role from users where id='${id(2)}'`),'customer');checks++;
sql('update qg_private.admin_access_state set scoped_enforcement_ready=true');sql(actor(101)+command(509,3,'active',0,'limited','{orders.view}'));
const context=JSON.parse(sql(actor(103)+'select qg_admin_access_context();'));assert.equal(context.role,'limited');checks++;
denied(actor(103)+command(510,2,'active',4),/owner required/);sql(actor(101)+command(511,3,'revoked',1,'limited'));denied(actor(103)+'select qg_admin_access_context();',/active admin/);
denied('set role anon;select qg_admin_access_context();',/permission denied/);
assert.equal(sql("select count(*) from audit_logs where action='admin_access_change'"),'6');checks++;
console.log(JSON.stringify({checks,failures:0,postgres:sql('show server_version'),scope:'actual separate PostgreSQL connections with held transaction barrier: CAS conflict, concurrent replay once, owner attempts, full and limited withdrawal and ordinary/anonymous denial; synthetic local Auth fixture only, not Production Auth/RLS acceptance'}));
})().catch(e=>{console.error(e);process.exitCode=1});
