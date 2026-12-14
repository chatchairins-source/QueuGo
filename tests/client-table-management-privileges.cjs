'use strict';
// Exercise the migration against a disposable PostgreSQL instance.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const migration = fs.readFileSync('supabase/migrations/20261214225539_restrict_client_table_management_privileges.sql', 'utf8');
const management = ['TRUNCATE', 'TRIGGER', 'REFERENCES', 'MAINTAIN'];
const application = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
(async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      CREATE TABLE public.existing_table (id integer);`);
    async function privileges(table, role, names) {
      const result = await db.query('SELECT p, has_table_privilege($1, $2, p) AS allowed FROM unnest($3::text[]) AS p ORDER BY p', [role, table, names]);
      return result.rows;
    }
    for (const role of ['anon', 'authenticated']) {
      assert((await privileges('public.existing_table', role, management)).every(x => x.allowed));
    }
    await db.exec(migration);
    await db.exec(migration);
    await db.exec('CREATE TABLE public.future_table (id integer)');
    for (const table of ['public.existing_table', 'public.future_table']) {
      for (const role of ['anon', 'authenticated']) {
        assert((await privileges(table, role, management)).every(x => !x.allowed), table + ' ' + role);
        assert((await privileges(table, role, application)).every(x => x.allowed), table + ' ' + role);
      }
      assert((await privileges(table, 'service_role', management)).every(x => x.allowed), table + ' service_role');
    }
    console.log('Client table management privileges restricted; application and service privileges preserved.');
  } finally {
    await db.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
