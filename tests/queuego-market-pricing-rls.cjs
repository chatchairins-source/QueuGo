'use strict';
const fs=require('fs'),assert=require('node:assert/strict'),{PGlite}=require('@electric-sql/pglite');

(async()=>{
  const db=new PGlite();
  const capture=fs.readFileSync('native-android/qa/capture-rider-launch.py','utf8');
  assert(capture.includes('startswith(("Failed to connect to ", "permission denied for table "))'));
  const migration=fs.readFileSync('supabase/migrations/20261213143000_queuego_market_pricing_public_read.sql','utf8');
  const hardening=fs.readFileSync('supabase/migrations/20261213142214_queuego_market_rules_admin_scope.sql','utf8');
  const migrationNames=fs.readdirSync('supabase/migrations').filter(name => /^\\d{14}_.+\\.sql$/.test(name));
  const migrationVersions=migrationNames.map(name => name.slice(0,14));
  assert.equal(new Set(migrationVersions).size,migrationVersions.length,'Supabase migration versions must be unique');
  let checks=2;
  const eq=(a,b)=>{assert.deepEqual(a,b);checks++};
  const reject=async(sql)=>{await assert.rejects(()=>db.query(sql),/permission denied/);checks++};
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE FUNCTION public.is_active_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
      AS $$SELECT coalesce(current_setting('test.is_admin',true),'false')='true'$$;
    GRANT EXECUTE ON FUNCTION public.is_active_admin() TO authenticated;
    CREATE TABLE public.queuego_platform_rules(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rule_key text NOT NULL,
      value jsonb NOT NULL, effective_from timestamptz NOT NULL,
      note text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.queuego_platform_rules ENABLE ROW LEVEL SECURITY;
    CREATE POLICY queuego_platform_rules_read ON public.queuego_platform_rules FOR SELECT TO anon,authenticated USING (true);
    INSERT INTO public.queuego_platform_rules(rule_key,value,effective_from) VALUES
      ('pricing.market_base_fee','20',now()),
      ('pricing.market_distance_step_fee','5',now()),
      ('pricing.market_second_shop_fee','10',now()),
      ('pricing.market_additional_shop_fee','5',now()),
      ('feature.market_multi_shop','true',now()),
      ('feature.route_bundle','true',now()),
      ('ride.platform_fee_percent','0',now());
  `);
  await db.exec(migration);
  await db.exec(hardening);
  await db.exec(hardening);
  checks+=3;
  for(const role of ['anon','authenticated']){
    await db.query(`SET ROLE ${role}`);
    const visible=(await db.query('SELECT rule_key FROM public.queuego_platform_rules ORDER BY rule_key')).rows.map(x=>x.rule_key);
    eq(visible,[
      'feature.market_multi_shop',
      'pricing.market_additional_shop_fee',
      'pricing.market_base_fee',
      'pricing.market_distance_step_fee',
      'pricing.market_second_shop_fee',
    ]);
    await reject("INSERT INTO public.queuego_platform_rules(rule_key,value,effective_from) VALUES('feature.ride','true',now())");
    await reject("UPDATE public.queuego_platform_rules SET value='false' WHERE rule_key='pricing.market_base_fee'");
    await db.query('RESET ROLE');
  }
  await db.query("SET test.is_admin='true'");
  await db.query('SET ROLE authenticated');
  const adminVisible=(await db.query('SELECT rule_key FROM public.queuego_platform_rules ORDER BY rule_key')).rows.map(x=>x.rule_key);
  eq(adminVisible,[
    'feature.market_multi_shop','feature.route_bundle','pricing.market_additional_shop_fee',
    'pricing.market_base_fee','pricing.market_distance_step_fee','pricing.market_second_shop_fee','ride.platform_fee_percent',
  ]);
  await db.query('RESET ROLE');
  const acl=(await db.query(`
    SELECT has_table_privilege('anon','public.queuego_platform_rules','select') AS anon_select,
           has_table_privilege('authenticated','public.queuego_platform_rules','select') AS authenticated_select,
           has_table_privilege('anon','public.queuego_platform_rules','insert') AS anon_insert
  `)).rows[0];
  eq(acl,{anon_select:true,authenticated_select:true,anon_insert:false});
  await db.close();
  console.log(JSON.stringify({checks,failures:0,scope:'anon and authenticated customers may read only five public Market rules; active Admin retains full read; direct client writes remain denied; isolated PGlite only'}));
})().catch(error=>{console.error(error);process.exit(1)});
