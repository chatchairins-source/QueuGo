const fs=require('fs'),assert=require('assert/strict'),{PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite();let checks=0;const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');const eq=(a,b)=>{assert.deepEqual(a,b);checks++};const rejects=async(fn,re)=>{await assert.rejects(fn,re);checks++};
try{
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create schema qg_private;
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create function qg_private.assert_live_session() returns void language plpgsql as $$begin if current_setting('qa.live_session',true) is distinct from 'true' then raise exception 'live session required';end if;end$$;
 create table users(id uuid primary key,auth_user_id uuid,role text,status text,name text,phone text);
 create table audit_logs(id uuid default gen_random_uuid(),user_id uuid,action text,entity_type text,entity_id uuid,description text,metadata jsonb,created_at timestamptz default now());
 create table operation_calls(name text);grant insert on operation_calls to authenticated;
 grant usage on schema public,auth,qg_private to authenticated,anon,service_role;
 insert into users values('${id(1)}','${id(101)}','admin','active','Legacy fixture',null),('${id(2)}','${id(102)}','admin','active','Scoped fixture',null),('${id(3)}','${id(103)}','customer','active','Customer fixture',null);
 `);
 await db.exec(fs.readFileSync('supabase/migrations/20261228102332_admin_access_foundation.sql','utf8'));
 const finance=fs.readFileSync('supabase/migrations/20261228120236_admin_scoped_finance_guards.sql','utf8');
 for(const name of Array.from(finance.matchAll(/\('([a-z0-9_]+)','(?:pricing|dispatch|credit|reports)\./g),x=>x[1]))await db.exec(`create function public.${name}() returns jsonb language plpgsql security definer as $$begin\n return '{}'::jsonb;end$$;`);
 await db.exec(finance);
 const migration=fs.readFileSync('supabase/migrations/20261228120958_admin_scoped_operations_guards.sql','utf8');
 const targets=Array.from(migration.matchAll(/\('(public|qg_private)','([a-z0-9_]+)'/g),x=>({schema:x[1],name:x[2]}));
 const create=async(t,args='')=>db.exec(`create function ${t.schema}.${t.name}(${args}) returns jsonb language plpgsql ${t.name==='qg_admin_update_location'?'security invoker':'security definer'} set search_path=public as $$begin\n insert into operation_calls values('${t.name}');return '{"saved":true}'::jsonb;end$$;revoke all on function ${t.schema}.${t.name}(${args.replace(/\b(p_decision|p_expires_on|p_user_ids) /g,'')}) from public,anon;grant execute on function ${t.schema}.${t.name}(${args.replace(/\b(p_decision|p_expires_on|p_user_ids) /g,'')}) to authenticated;`);
 for(const t of targets)await create(t,t.name==='queuego_admin_review_public_license'?'p_expires_on date':/^admin_review_rider_/.test(t.name)?'p_decision text':'');
 await create({schema:'public',name:'queuego_admin_shop_overview'},'p_user_ids uuid[]');
 await db.exec(migration);
 const q=(s,p)=>db.query(s,p),actor=async n=>db.exec(`reset role;set role authenticated;set request.jwt.claim.sub='${id(n)}';set qa.live_session='true'`);
 const rights=async permissions=>{await db.exec('reset role');await q("update qg_private.admin_memberships set permissions=$1 where user_id=$2",[permissions,id(2)]);await actor(102)};
 await q("insert into qg_private.admin_memberships(user_id,admin_role,status,permissions,original_role) values($1,'limited','active','{}','customer')",[id(2)]);
 eq((await q('select count(*)::int n from qg_private.admin_access_function_backups')).rows[0].n,41);
 await rights(['accounts.view']);eq((await q('select queuego_admin_shop_overview() v')).rows[0].v.saved,true);
 await rejects(()=>q('select queuego_admin_approve_shop()'),/accounts.approve/);await rejects(()=>q('select queuego_admin_reject_shop()'),/accounts.reject/);
 await rejects(()=>q('select queuego_admin_shop_application()'),/documents.view/);
 await rights(['accounts.approve']);eq((await q('select queuego_admin_approve_shop() v')).rows[0].v.saved,true);await rejects(()=>q('select queuego_admin_reject_shop()'),/accounts.reject/);
 await rights(['accounts.edit']);eq((await q('select qg_admin_update_location() v')).rows[0].v.saved,true);await rejects(()=>q('select admin_delete_user()'),/accounts.delete/);
 await rights(['orders.view']);eq((await q("select qg_admin_order_trace() v")).rows[0].v.saved,true);await rejects(()=>q('select admin_delete_order_cash_safe()'),/orders.delete/);await rejects(()=>q('select qg_admin_delivery_return_action()'),/orders.edit/);
 await rights(['support.view']);eq((await q('select qg_private.admin_ugc_reports_page() v')).rows[0].v.saved,true);await rejects(()=>q('select qg_admin_ticket_action()'),/support.edit/);
 await rights(['documents.approve']);
 for(const name of ['admin_review_rider_reverification','admin_review_rider_vehicle','admin_review_rider_vehicle_inspection']){eq((await q(`select qg_private.${name}('APPROVED') v`)).rows[0].v.saved,true);await rejects(()=>q(`select qg_private.${name}('rejected')`),/documents.reject/)}
 eq((await q("select queuego_admin_review_public_license('2030-01-01'::date) v")).rows[0].v.saved,true);await rejects(()=>q('select queuego_admin_review_public_license(null::date)'),/documents.reject/);
 await rights(['documents.reject']);eq((await q('select queuego_admin_review_public_license(null::date) v')).rows[0].v.saved,true);await rejects(()=>q("select queuego_admin_review_public_license('2030-01-01'::date)"),/documents.approve/);
 await rights(['dispatch.view']);eq((await q('select qg_private.admin_dispatch_overview() v')).rows[0].v.saved,true);await rejects(()=>q('select qg_private.admin_notification_health()'),/settings.view/);
 await actor(103);await rejects(()=>q('select qg_admin_order_trace()'),/admin permission required/);
 await actor(101);for(const t of targets){const arg=t.name==='queuego_admin_review_public_license'?"'2030-01-01'::date":/^admin_review_rider_/.test(t.name)?"'approved'":'';eq((await q(`select ${t.schema}.${t.name}(${arg}) v`)).rows[0].v.saved,true)}
 await db.exec('reset role');eq((await q('select scoped_enforcement_ready v from qg_private.admin_access_state')).rows[0].v,false);
}finally{await db.close()}
console.log(JSON.stringify({checks,failures:0,scope:'isolated actual operation guard migration: shop view/approve/reject/edit/delete, order view/delete/action, support view/edit, decision-specific licence/vehicle review, public overloads, invoker compatibility, legacy compatibility; enrollment remains blocked'}));
})().catch(e=>{console.error(e);process.exit(1)});
