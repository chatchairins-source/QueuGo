'use strict';
const fs=require('fs'),assert=require('node:assert/strict'),{PGlite}=require('@electric-sql/pglite');

(async()=>{
  const db=new PGlite();
  const capture=fs.readFileSync('native-android/qa/capture-rider-launch.py','utf8');
  assert(capture.includes('startswith(("Failed to connect to ", "permission denied for table "))'));
  const migration=fs.readFileSync('supabase/migrations/20261213143000_queuego_market_pricing_public_read.sql','utf8');
  let checks=1;
  const eq=(a,b)=>{assert.deepEqual(a,b);checks++};
  const reject=async(sql)=>{await assert.rejects(()=>db.query(sql),/permission denied/);checks++};
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE TABLE public.queuego_platform_rules(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rule_key text NOT NULL,
      value jsonb NOT NULL, effective_from timestamptz NOT NULL,
      note text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.queuego_platform_rules ENABLE ROW LEVEL SECURITY;
    INSERT INTO public.queuego_platform_rules(rule_key,value,effective_from) VALUES
      ('pricing.market_base_fee','20',now()),
      ('pricing.market_distance_step_fee','5',now()),
      ('pricing.market_second_shop_fee','10',now()),
      ('pricing.market_additional_shop_fee','5',now()),
      ('feature.route_bundle','true',now()),
      ('ride.platform_fee_percent','0',now());
  `);
  await db.exec(migration);
  await db.exec(migration);
  checks+=2;
  for(const role of ['anon','authenticated']){
    await db.query(`SET ROLE ${role}`);
    const visible=(await db.query('SELECT rule_key FROM public.queuego_platform_rules ORDER BY rule_key')).rows.map(x=>x.rule_key);
    eq(visible,[
      'pricing.market_additional_shop_fee',
      'pricing.market_base_fee',
      'pricing.market_distance_step_fee',
      'pricing.market_second_shop_fee',
    ]);
    await reject("INSERT INTO public.queuego_platform_rules(rule_key,value,effective_from) VALUES('feature.ride','true',now())");
    await reject("UPDATE public.queuego_platform_rules SET value='false' WHERE rule_key='pricing.market_base_fee'");
    await db.query('RESET ROLE');
  }
  const acl=(await db.query(`
    SELECT has_table_privilege('anon','public.queuego_platform_rules','select') AS anon_select,
           has_table_privilege('authenticated','public.queuego_platform_rules','select') AS authenticated_select,
           has_table_privilege('anon','public.queuego_platform_rules','insert') AS anon_insert
  `)).rows[0];
  eq(acl,{anon_select:true,authenticated_select:true,anon_insert:false});
  await db.close();
  console.log(JSON.stringify({checks,failures:0,scope:'guest Market may read only four public pricing rules; anon/authenticated cannot read other platform rules or write; isolated PGlite only'}));
})().catch(error=>{console.error(error);process.exit(1)});
