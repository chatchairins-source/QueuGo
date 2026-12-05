'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const patch=fs.readFileSync('ops/testing/pilot-merchant-direct-read-review-only.sql','utf8');
async function main(){
 const db=new PGlite();
 try{
  await db.exec(`
    create role authenticated; create role anon; create schema qg_private;
    create table public.orders(id uuid primary key, shop_id uuid, rider_id uuid, status text, pilot_rider_search_deadline_at timestamptz);
    create table public.order_items(order_id uuid);
    create table public.deliveries(order_id uuid);
    create table public.payments(order_id uuid);
    create function public.get_my_user_id() returns uuid language sql stable as $$select current_setting('test.shop_id')::uuid$$;
    create function qg_private.shop_can_view_unassigned_delivery(p_order_id uuid) returns boolean
    language sql stable security definer set search_path to '' as $function$
      select exists(select 1 from public.orders o where o.id=p_order_id
      and o.shop_id=public.get_my_user_id()
      and o.status='searching_rider'
      and o.rider_id is null);
    $function$;
    revoke all on function qg_private.shop_can_view_unassigned_delivery(uuid) from public,anon;
    grant usage on schema qg_private to authenticated;
    grant execute on function qg_private.shop_can_view_unassigned_delivery(uuid) to authenticated;
    grant select on public.orders,public.order_items,public.deliveries,public.payments to authenticated;
    alter table public.orders enable row level security;
    create policy merchant_unassigned on public.orders for select to authenticated using(qg_private.shop_can_view_unassigned_delivery(id));
    create policy merchant_assigned on public.orders for select to authenticated using(shop_id=public.get_my_user_id() and rider_id is not null and status='rider_assigned');
    insert into public.orders values
      ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000011',null,'searching_rider',now()+interval '10 minutes'),
      ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000011',null,'searching_rider',null),
      ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000012',null,'searching_rider',null),
      ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000011',null,'cancelled',now()-interval '1 minute');
  `);
  const tables=['orders','order_items','deliveries','payments'];
  for(const table of tables.slice(1)){
   await db.exec(`insert into public.${table} select id from public.orders;
     alter table public.${table} enable row level security;
     create policy merchant_unassigned on public.${table} for select to authenticated using(qg_private.shop_can_view_unassigned_delivery(order_id));
     create policy merchant_assigned on public.${table} for select to authenticated using(exists(select 1 from public.orders o where o.id=order_id and o.shop_id=public.get_my_user_id() and o.rider_id is not null and o.status='rider_assigned'));`);
  }
  const meta=async()=> (await db.query("select proowner,proacl::text,proconfig,prosecdef,md5(prosrc) digest from pg_proc where oid='qg_private.shop_can_view_unassigned_delivery(uuid)'::regprocedure")).rows[0];
  const baseline=await meta();
  await assert.rejects(db.exec(patch),/does not match reviewed baseline/);
  await db.exec('rollback');
  const fixturePatch=patch.replace('5c81246fbdcb674cc91dd608891ea721',baseline.digest);
  const visible=async()=>{
   const result={};
   for(const t of tables) result[t]=(await db.query(`select right(${t==='orders'?'id':'order_id'}::text,1) as n from public.${t} order by n`)).rows.map(r=>r.n);
   return result;
  };
  const check=async(expected)=>{for(const ids of Object.values(await visible()))assert.deepEqual(ids,expected)};
  await db.exec("select set_config('test.shop_id','00000000-0000-4000-8000-000000000011',false); set role authenticated");
  await check(['1','2']); // reproduces leak on all four policies
  await db.exec('reset role');
  await db.exec(fixturePatch);
  const {digest:beforeDigest,...beforeMeta}=baseline;
  const {digest:afterDigest,...afterMeta}=await meta();
  assert.notEqual(afterDigest,beforeDigest);
  assert.deepEqual(afterMeta,beforeMeta);
  await db.exec('set role authenticated');
  await check(['2']);
  await db.exec('reset role');
  await db.exec("update public.orders set rider_id='00000000-0000-4000-8000-000000000099',status='rider_assigned' where id='00000000-0000-4000-8000-000000000001'; set role authenticated");
  await check(['1','2']);
  await db.exec("select set_config('test.shop_id','00000000-0000-4000-8000-000000000012',false)");
  await check(['3']);
  await db.exec('reset role');
  await assert.rejects(db.exec(fixturePatch),/does not match reviewed baseline/);
  await db.exec('rollback');
  console.log('PASS: four-table RLS fixture, before/after claim, legacy, expired, cross-shop and metadata; not hosted acceptance');
 }finally{await db.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
