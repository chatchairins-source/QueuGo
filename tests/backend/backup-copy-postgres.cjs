'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash,randomBytes}=require('node:crypto');
const repo=path.resolve(__dirname,'../..');
const container=process.env.QG_BACKUP_TEST_CONTAINER;
// No network URL is accepted. Only the workflow's pinned disposable PG service.
assert(/^[a-f0-9]{64}$/.test(container||''),'Only an isolated PostgreSQL service container id is allowed');
const image='postgres:17.6@sha256:00bc86618629af00d2937fdc5a5d63db3ff8450acf52f0636ec813c7f4902929';
const sourceDb='qg_backup_source_ci',restoredDb='qg_backup_restore_ci';
function command(binary,args,input,env){
 const r=spawnSync(binary,args,{input,env,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024});
 if(r.error)throw r.error;assert.equal(r.status,0,r.stderr);return r.stdout;
}
const config=JSON.parse(command('docker',['inspect',container]))[0];
assert.equal(config.Config.Image,image,'Refuse an unpinned or different database container');
assert(config.Config.Env.includes('POSTGRES_DB='+sourceDb),'Refuse a different database service');
function sql(db,text){return command('docker',['exec','-i',container,'psql','-U','postgres','-d',db,'-X','-At','-v','ON_ERROR_STOP=1'],text);}
function dump(option,scope=[]){return command('docker',['exec',container,'pg_dump','-U','postgres','-d',sourceDb,'--no-owner','--no-privileges',option,...scope,...(option==='--schema-only'?['--clean','--if-exists']:[])]);}
const tables=['auth.users','public.users','public.shop_profiles','public.rider_profiles',
 'public.orders','public.order_items','public.deliveries','public.notifications',
 'public.products','public.markets','public.market_orders','public.laundry_orders',
 'public.qg_pickup_proofs','public.qg_delivery_proofs','public.qg_ugc_terms_acceptances',
 'public.qg_user_blocks','public.qg_ugc_reports','storage.buckets','storage.objects',
 'public.payments','public.pos_register_cash_events','public.pos_register_shifts','public.merchant_cash_receipts','public.qg_rider_cash_return_refunds','public.queuego_cash_order_locks','public.rider_cash_advances','public.grocery_stock_reservations','public.market_stock_movements','public.qg_rider_offer_history','public.qg_rider_order_offers','qg_private.credit_accounts','qg_private.credit_entries','qg_private.credit_holds','qg_private.credit_topups'];
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'queuego-pg-copy-'));
let checks=0;
try{
 sql(sourceDb,'CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE SCHEMA qg_private;');
 for(const table of tables)sql(sourceDb,`CREATE TABLE ${table}(id integer PRIMARY KEY,body text,amount numeric); INSERT INTO ${table} VALUES(1,E'line\\nwith\\ttab-บุรีรัมย์',12.34);`);
 sql(sourceDb,"INSERT INTO public.orders VALUES(2,E'backslash\\\\and-null',NULL)");
 sql(sourceDb,`CREATE SCHEMA supabase_migrations;
   CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY, statements text[]);
   INSERT INTO supabase_migrations.schema_migrations VALUES('20260101000000',ARRAY['synthetic migration']);`);
 const migrationSql=fs.readFileSync(path.join(repo,'ops/backup-migration-manifest.sql'),'utf8');
 const source=path.join(directory,'backup');
 fs.mkdirSync(path.join(source,'storage','synthetic-restored','orders'),{recursive:true});
 const dataPath=path.join(source,'data.sql');
 fs.writeFileSync(dataPath,dump('--data-only',['--exclude-schema=supabase_migrations']),{mode:0o600});
 fs.writeFileSync(path.join(source,'schema.sql'),dump('--schema-only',['--exclude-schema=supabase_migrations']),{mode:0o600});
 fs.writeFileSync(path.join(source,'roles.sql'),'-- No custom roles in this synthetic fixture.');
 fs.writeFileSync(path.join(source,'history-schema.sql'),dump('--schema-only',['--schema=supabase_migrations']));
 fs.writeFileSync(path.join(source,'history-data.sql'),dump('--data-only',['--schema=supabase_migrations']));
 fs.writeFileSync(path.join(source,'source-migration-manifest.json'),sql(sourceDb,migrationSql));
 const expected=JSON.parse(command(process.execPath,[path.join(repo,'ops/inventory-from-copy-dump.mjs'),dataPath]));
 assert.equal(expected['public.orders'],2);assert.equal(expected.inventory_basis,'pg_dump_text_copy_v1');checks+=2;
 fs.writeFileSync(path.join(source,'source-inventory.json'),JSON.stringify(expected));

 const fixture=Buffer.from('synthetic Buriram receipt ✓');
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 const bucket='synthetic-restored',object='orders/receipt.txt';
 fs.writeFileSync(path.join(source,'storage',bucket,object),fixture);
 fs.writeFileSync(path.join(source,'storage-manifest.json'),JSON.stringify({
  buckets:[{id:bucket,public:false}],
  objects:[{bucket,path:object,bytes:fixture.length,sha256:hash(fixture),contentType:'text/plain'}]
 }));
 const core=['roles.sql','schema.sql','data.sql','source-inventory.json','storage-manifest.json','history-schema.sql','history-data.sql','source-migration-manifest.json'];
 fs.writeFileSync(path.join(source,'core.sha256'),
  core.map(name=>hash(fs.readFileSync(path.join(source,name)))+'  '+name).join('\n')+'\n');

 const archive=path.join(directory,'backup.tar.gz'),encrypted=archive+'.enc';
 command('tar',['-C',source,'-czf',archive,'.']);
 const encryption=['enc','-aes-256-cbc','-pbkdf2','-iter','250000','-md','sha256','-pass','env:QG_FIXTURE_PASSPHRASE'];
 const env={...process.env,QG_FIXTURE_PASSPHRASE:randomBytes(24).toString('hex')};
 command('openssl',[...encryption,'-salt','-in',archive,'-out',encrypted],undefined,env);
 const archiveDigest=hash(fs.readFileSync(encrypted));
 fs.rmSync(source,{recursive:true});
 fs.unlinkSync(archive);
 assert.equal(hash(fs.readFileSync(encrypted)),archiveDigest);checks++;
 command('openssl',[...encryption,'-d','-in',encrypted,'-out',archive],undefined,env);
 const restored=path.join(directory,'restore-input');
 command('python3',[path.join(repo,'ops/unpack-backup-drill.py'),archive,restored]);
 fs.unlinkSync(archive);
 assert.ok(!fs.existsSync(source));checks++;
 const sourcePath=path.join(restored,'source-inventory.json'),targetPath=path.join(directory,'restored.json');

 sql(sourceDb,'CREATE DATABASE '+restoredDb);
 for(const dumpName of ['roles.sql','schema.sql','data.sql','history-schema.sql','history-data.sql']){
  sql(restoredDb,fs.readFileSync(path.join(restored,dumpName),'utf8'));
 }
 const sourceMigrationManifest=JSON.parse(fs.readFileSync(path.join(restored,'source-migration-manifest.json'),'utf8'));
 assert.equal(sourceMigrationManifest.version_count,1);
 assert.deepEqual(JSON.parse(sql(restoredDb,migrationSql)),sourceMigrationManifest);checks+=2;
 sql(restoredDb,"UPDATE supabase_migrations.schema_migrations SET statements=ARRAY['changed body']");
 const changedMigrationManifest=JSON.parse(sql(restoredDb,migrationSql));
 assert.equal(changedMigrationManifest.version_count,sourceMigrationManifest.version_count);
 assert.notEqual(changedMigrationManifest.manifest_sha256,sourceMigrationManifest.manifest_sha256);checks+=2;
 const storage=JSON.parse(command(process.execPath,[path.join(repo,'ops/restore-storage.mjs')],undefined,{
  PATH:process.env.PATH,QG_RESTORE_SUPABASE_URL:'http://127.0.0.1:54321',
  QG_RESTORE_SERVICE_ROLE_KEY:process.env.QG_BACKUP_FIXTURE_LOCAL_STORAGE_KEY,
  QG_STORAGE_BACKUP_DIR:path.join(restored,'storage'),
 }));
 assert.deepEqual(storage,{verifiedObjects:1,verifiedBuckets:1});checks++;
 assert.equal(JSON.parse(sql(restoredDb,'SELECT to_json(body) FROM public.orders WHERE id=1')),'line\nwith\ttab-บุรีรัมย์');checks++;
 const inventory=fs.readFileSync(path.join(repo,'ops/backup-inventory.sql'),'utf8');
 fs.writeFileSync(targetPath,sql(restoredDb,inventory));
 const args=[path.join(repo,'ops/compare-inventory.mjs'),sourcePath,targetPath];
 command(process.execPath,args);checks++;
 // Simulate concurrent live growth after dump without changing the dump snapshot.
 sql(sourceDb,"INSERT INTO public.orders VALUES(3,'after-snapshot',99)");
 assert.equal(JSON.parse(sql(sourceDb,inventory))['public.orders'],3);checks++;
 command(process.execPath,args);checks++;
 // Removing just one restored order must fail. The former tolerance accepted it.
 sql(restoredDb,'DELETE FROM public.orders WHERE id=2');
 fs.writeFileSync(targetPath,sql(restoredDb,inventory));
 const loss=spawnSync(process.execPath,args,{encoding:'utf8',timeout:5000});
 assert.notEqual(loss.status,0);assert.match(loss.stderr,/public.orders:restored count differs/);checks+=2;
 console.log(JSON.stringify({checks,failures:0,source_commit:command('git',['rev-parse','HEAD']).trim(),engine:'PostgreSQL17.6 and local Supabase Storage',scope:'encrypted synthetic archive to independent database and Storage; COPY inventory, object checksum and restored-order loss checks'}));
}finally{fs.rmSync(directory,{recursive:true,force:true});}
