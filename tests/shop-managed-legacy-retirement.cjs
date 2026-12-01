'use strict';
// Verifies non-destructive retirement of the legacy shop-delivery snapshot API.
// Uses isolated PGlite only; no Supabase project or Production data is accessed.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');

const migration=fs.readFileSync(
  path.resolve(__dirname,'../supabase/migrations/20261201101000_shop_managed_legacy_api_retirement.sql'),
  'utf8'
);

async function roles(db){
  await db.exec('create role anon; create role authenticated; create role service_role;');
}

async function seedLegacy(db){
  await db.exec(`
    create table public.shop_delivery_assignments(
      id uuid primary key,
      order_id uuid not null,
      snapshot jsonb not null default '{}'::jsonb
    );
    alter table public.shop_delivery_assignments enable row level security;
    insert into public.shop_delivery_assignments(id,order_id)
    values('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000101');

    create function public.queuego_shop_delivery_assign(uuid,uuid[])
      returns jsonb language sql security definer set search_path=public
      as $$ select '{}'::jsonb $$;
    create function public.queuego_shop_delivery_report()
      returns jsonb language sql security definer set search_path=public
      as $$ select '{}'::jsonb $$;
    create function public.queuego_shop_delivery_state()
      returns jsonb language sql security definer set search_path=public
      as $$ select '{}'::jsonb $$;

    grant all privileges on table public.shop_delivery_assignments to public,anon,authenticated,service_role;
    grant execute on function public.queuego_shop_delivery_assign(uuid,uuid[]) to public,anon,authenticated,service_role;
    grant execute on function public.queuego_shop_delivery_report() to public,anon,authenticated,service_role;
    grant execute on function public.queuego_shop_delivery_state() to public,anon,authenticated,service_role;
  `);
}

async function verifyRetired(db){
  const table=(await db.query(`
    select c.relrowsecurity as rls,
      has_table_privilege('anon','public.shop_delivery_assignments','SELECT') as anon_select,
      has_table_privilege('authenticated','public.shop_delivery_assignments','SELECT') as authenticated_select,
      has_table_privilege('service_role','public.shop_delivery_assignments','SELECT') as service_role_select,
      (select count(*)::int from public.shop_delivery_assignments) as retained_rows
    from pg_class c
    where c.oid='public.shop_delivery_assignments'::regclass
  `)).rows[0];
  assert.equal(table.rls,true,'legacy snapshot table remains RLS-enabled');
  assert.equal(table.anon_select,false,'anon cannot read legacy snapshots');
  assert.equal(table.authenticated_select,false,'authenticated cannot read legacy snapshots');
  assert.equal(table.service_role_select,false,'service_role cannot read legacy snapshots');
  assert.equal(table.retained_rows,1,'legacy row is retained; migration does not delete audit data');

  const functions=(await db.query(`
    select
      has_function_privilege('anon','public.queuego_shop_delivery_assign(uuid,uuid[])','EXECUTE') as anon_assign,
      has_function_privilege('authenticated','public.queuego_shop_delivery_assign(uuid,uuid[])','EXECUTE') as authenticated_assign,
      has_function_privilege('service_role','public.queuego_shop_delivery_assign(uuid,uuid[])','EXECUTE') as service_assign,
      has_function_privilege('anon','public.queuego_shop_delivery_report()','EXECUTE') as anon_report,
      has_function_privilege('authenticated','public.queuego_shop_delivery_report()','EXECUTE') as authenticated_report,
      has_function_privilege('service_role','public.queuego_shop_delivery_report()','EXECUTE') as service_report,
      has_function_privilege('anon','public.queuego_shop_delivery_state()','EXECUTE') as anon_state,
      has_function_privilege('authenticated','public.queuego_shop_delivery_state()','EXECUTE') as authenticated_state,
      has_function_privilege('service_role','public.queuego_shop_delivery_state()','EXECUTE') as service_state
  `)).rows[0];
  for(const [key,value] of Object.entries(functions)){
    assert.equal(value,false,key+' must be revoked');
  }
}

async function main(){
  const withLegacy=new PGlite();
  await roles(withLegacy);
  await seedLegacy(withLegacy);
  await withLegacy.exec(migration);
  await verifyRetired(withLegacy);
  await withLegacy.exec(migration);
  await verifyRetired(withLegacy);
  await withLegacy.close();

  const withoutLegacy=new PGlite();
  await roles(withoutLegacy);
  await withoutLegacy.exec(migration);
  const absent=(await withoutLegacy.query(`
    select to_regclass('public.shop_delivery_assignments') is null as table_absent,
      to_regprocedure('public.queuego_shop_delivery_assign(uuid,uuid[])') is null as assign_absent,
      to_regprocedure('public.queuego_shop_delivery_report()') is null as report_absent,
      to_regprocedure('public.queuego_shop_delivery_state()') is null as state_absent
  `)).rows[0];
  assert.deepEqual(absent,{
    table_absent:true,assign_absent:true,report_absent:true,state_absent:true
  },'migration is a no-op when the legacy objects do not exist');
  await withoutLegacy.close();
  console.log('PASS: legacy API access revoked, RLS retained, audit row preserved, repeat apply safe, absent-object no-op safe');
}

main().catch(error=>{
  console.error(error);
  process.exitCode=1;
});
