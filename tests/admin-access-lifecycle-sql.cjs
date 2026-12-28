const fs=require('fs'),assert=require('assert/strict'),{PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite();let checks=0;const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');const eq=(a,b)=>{assert.deepEqual(a,b);checks++};const rejects=async(fn,re)=>{await assert.rejects(fn,re);checks++};
try{
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create schema qg_private;
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create function qg_private.assert_live_session() returns void language plpgsql as $$begin end$$;
 create table users(id uuid primary key,auth_user_id uuid,role text,status text,name text,phone text);
 create table audit_logs(id uuid default gen_random_uuid(),user_id uuid,action text,entity_type text,entity_id uuid,description text,metadata jsonb,created_at timestamptz default now());
 create table rider_profiles(id uuid primary key,user_id uuid,metadata jsonb default '{}');create table shop_profiles(id uuid primary key,user_id uuid,archived_at timestamptz);create table shop_open_states(shop_id uuid primary key,is_open boolean);create table orders(id uuid primary key,customer_id uuid,rider_id uuid,shop_id uuid,status text);
 grant usage on schema public,auth,qg_private to authenticated,anon;grant select,update,delete on users to authenticated;
 insert into users values('${id(1)}','${id(101)}','admin','active','Primary',null),('${id(2)}','${id(102)}','customer','active','Staff',null),('${id(3)}','${id(103)}','customer','active','Other',null),('${id(4)}',null,'customer','active','Unlinked fixture',null);
 `);
 await db.exec(fs.readFileSync('supabase/migrations/20261228102332_admin_access_foundation.sql','utf8'));
 await db.exec('create table qg_private.admin_access_function_backups(signature text primary key,definition text not null,source text not null)');
 await db.exec(fs.readFileSync('supabase/migrations/20261228132623_admin_access_lifecycle_hardening.sql','utf8'));
 const q=(s,p)=>db.query(s,p),owner=()=>db.exec(`reset role;set role authenticated;set request.jwt.claim.sub='${id(101)}'`);
 await q('select qg_private.admin_bootstrap_owner($1,$2)',[id(1),'Isolated fixture exact owner confirmation']);await owner();
 const save=async(role='administrator',status='active',version=0,target=id(2),request=id(501))=>(await q('select qg_admin_access_save($1,$2,$3,$4,$5,$6,$7) v',[request,target,role,status,[],version,'Owner approved fixture account'])).rows[0].v;
 await rejects(()=>q("update users set role='admin' where id=$1",[id(3)]),/verified Admin enrollment/);
 await rejects(()=>save('administrator','active',0,id(4)),/linked account/);
 await db.exec('reset role');await q("insert into orders values($1,$2,null,null,'pending')",[id(21),id(2)]);await owner();
 await rejects(()=>save(),/finish active orders/);
 await db.exec('reset role');eq((await q('select count(*)::int n from qg_private.admin_memberships where user_id=$1',[id(2)])).rows[0].n,0);await q("update orders set status='completed'");await owner();eq((await save()).version,1);
 await rejects(()=>q("update users set role='customer' where id=$1",[id(2)]),/verified Admin withdrawal/);
 await rejects(()=>q('delete from users where id=$1',[id(2)]),/withdraw Admin rights/);
 await rejects(()=>q("update users set status='suspended' where id=$1",[id(2)]),/withdraw Admin rights/);
 await db.exec("reset role;set request.jwt.claim.sub=''");await q("update qg_private.admin_memberships set admin_role='limited',permissions=array['retired.permission'] where user_id=$1",[id(2)]);
 await q("update users set status='suspended' where id=$1",[id(2)]);await owner();
 // Inactive account, retired rights and enrollment gate=false must not trap withdrawal.
 const withdrawn=await save('limited','revoked',1,id(2),id(502));eq(withdrawn.status,'revoked');eq(withdrawn.version,2);eq(withdrawn.permissions,['retired.permission']);
 await db.exec('reset role');eq((await q('select role,status from users where id=$1',[id(2)])).rows[0],{role:'customer',status:'suspended'});
 await owner();await rejects(()=>save('limited','active',2,id(2),id(503)),/active linked account/);
 await rejects(()=>save('administrator','revoked',0,id(3),id(504)),/existing Admin membership/);
 await rejects(()=>q("update users set status='suspended' where id=$1",[id(1)]),/withdraw Admin rights|owner identity/);
 eq((await q("select qg_admin_access_candidates('Unlinked') v")).rows[0].v.items.length,0);
 await db.exec("reset role;set request.jwt.claim.sub=''");
 await q("insert into users values($1,$2,'rider','active','Rider fixture',null),($3,$4,'shop','active','Shop fixture',null)",[id(5),id(105),id(6),id(106)]);
 await q("insert into rider_profiles values($1,$2,'{\"online\":true}')",[id(15),id(5)]);await q('insert into shop_profiles values($1,$2,null)',[id(16),id(6)]);await q('insert into shop_open_states values($1,true)',[id(16)]);await owner();
 await rejects(()=>save('administrator','active',0,id(5),id(505)),/go offline/);await rejects(()=>save('administrator','active',0,id(6),id(506)),/close new orders/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+id(103)+"'");eq((await q("update users set name='Normal profile edit' where id=$1 returning id",[id(3)])).rows.length,1);
 await rejects(()=>q('update users set auth_user_id=$1 where id=$2',[id(199),id(3)]),/identity links/);await rejects(()=>q('update users set id=$1 where id=$2',[id(299),id(3)]),/identity links/);

}finally{await db.close()}
console.log(JSON.stringify({checks,failures:0,scope:'isolated lifecycle migration: registry-only role conversion, linked account, active-order refusal with atomic rollback, no raw withdrawal, inactive/retired-rights withdrawal while enrollment disabled, consumer-role restore and owner protection'}));
})().catch(e=>{console.error(e);process.exit(1)});
