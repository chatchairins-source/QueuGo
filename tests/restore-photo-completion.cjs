const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

(async () => {
  const db = new PGlite();
  const tables = ['users','shop_profiles','rider_profiles','orders','order_items',
    'deliveries','notifications','products','markets','qg_push_subscriptions',
    'qg_native_push_tokens','qg_ugc_terms_acceptances','qg_user_blocks','qg_ugc_reports'];
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE SCHEMA queuego_private;`);
  for (const table of tables) {
    await db.exec(`CREATE TABLE public.${table}(id uuid, customer_id uuid, content_snapshot text);
      ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
  }
  const photos = ['qg_complete_with_photo','qg_complete_market_with_photo'];
  for (const fn of photos) {
    await db.exec(`CREATE FUNCTION public.${fn}(uuid,text,double precision,double precision)
      RETURNS text LANGUAGE sql AS $$ SELECT 'completed'::text $$;
      REVOKE ALL ON FUNCTION public.${fn}(uuid,text,double precision,double precision) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.${fn}(uuid,text,double precision,double precision) TO authenticated;`);
  }
  await db.exec(`
    CREATE FUNCTION public.queuego_place_cash_order(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)
      RETURNS text LANGUAGE sql AS $$ SELECT 'order'::text $$;
    CREATE FUNCTION public.qg_report_chat(uuid,uuid,text,text) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION queuego_private.qg_chat_moderation_post_allowed(uuid,uuid)
      RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE FUNCTION public.qg_enqueue_push() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER qg_notifications_queuego_push AFTER INSERT ON public.notifications
      FOR EACH ROW EXECUTE FUNCTION public.qg_enqueue_push();
  `);
  const sql = fs.readFileSync('ops/restore-verify.sql','utf8').replace(/^\\set[^\n]*\n/gm,'');
  assert(!sql.includes('qg_complete_with_proof'), 'retired PIN endpoint cannot be required');
  await db.exec(sql); // Real verifier accepts the current photo-only schema.
  for (const fn of photos) {
    const signature = `public.${fn}(uuid,text,double precision,double precision)`;
    await db.exec(`REVOKE EXECUTE ON FUNCTION ${signature} FROM authenticated;`);
    await assert.rejects(db.exec(sql), /invalid photo completion RPC permissions/);
    await db.exec(`GRANT EXECUTE ON FUNCTION ${signature} TO authenticated;
      GRANT EXECUTE ON FUNCTION ${signature} TO anon;`);
    await assert.rejects(db.exec(sql), /invalid photo completion RPC permissions/);
    await db.exec(`REVOKE EXECUTE ON FUNCTION ${signature} FROM anon;`);
  }
  await db.exec('ALTER TABLE public.orders DISABLE ROW LEVEL SECURITY;');
  await assert.rejects(db.exec(sql), /lost RLS/);
  await db.exec('ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;');
  for (const fn of photos) {
    await db.exec(`ALTER FUNCTION public.${fn}(uuid,text,double precision,double precision) RENAME TO absent_photo_endpoint;`);
    await assert.rejects(db.exec(sql), /missing photo completion RPC/);
    await db.exec(`ALTER FUNCTION public.absent_photo_endpoint(uuid,text,double precision,double precision) RENAME TO ${fn};`);
  }
  await db.exec(sql);
  await db.close();
  console.log('Restore photo-only completion: PASS (real verifier SQL; missing endpoint, ACL and RLS negative controls)');
})().catch(error => { console.error(error); process.exitCode = 1; });
