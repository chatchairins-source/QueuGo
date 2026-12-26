const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

(async () => {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE ROLE supabase_admin SUPERUSER;`);
  for (const owner of ['postgres','supabase_admin']) {
    await db.exec(`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
      SET ROLE ${owner};
      CREATE FUNCTION public.before_${owner}() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
      REVOKE ALL ON FUNCTION public.before_${owner}() FROM PUBLIC;
      RESET ROLE;`);
    const before = await db.query(`SELECT has_function_privilege('anon','public.before_${owner}()','EXECUTE') AS allowed`);
    assert.equal(before.rows[0].allowed, true, 'destination defaults reproduce excess access');
  }
  await db.exec(fs.readFileSync('ops/restore-local-default-privileges.sql','utf8'));
  for (const owner of ['postgres','supabase_admin']) {
    await db.exec(`SET ROLE ${owner};
      CREATE FUNCTION public.after_${owner}() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
      REVOKE ALL ON FUNCTION public.after_${owner}() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.after_${owner}() TO authenticated;
      RESET ROLE;`);
    const after = await db.query(`SELECT
      has_function_privilege('anon','public.after_${owner}()','EXECUTE') AS anon_access,
      has_function_privilege('authenticated','public.after_${owner}()','EXECUTE') AS authenticated_access`);
    assert.equal(after.rows[0].anon_access, false);
    assert.equal(after.rows[0].authenticated_access, true);
  }
  await db.close();
  console.log('Local restore defaults: PASS (excess-ACL reproduction; source grants preserved for both restore owners)');
})().catch(error => { console.error(error); process.exitCode = 1; });
