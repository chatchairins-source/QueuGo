const fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
let checks=0;const ok=(v,m)=>{assert.ok(v,m);checks++};

const workflow=read('.github/workflows/backup-restore-drill.yml');
const release=read('.github/workflows/build-native-release.yml');
const certification=read('.github/workflows/native-release-certification.yml');
const nativeGate=read('native-android/qa/verify-native-release-gate.py');
const exporter=read('ops/backup-storage.mjs');
const restorer=read('ops/restore-storage.mjs');
const inventory=read('ops/backup-inventory.sql');
const verify=read('ops/restore-verify.sql');
assert(!verify.includes('qg_complete_with_proof'),'restore must not require the retired PIN RPC');
assert(verify.includes('qg_complete_with_photo')&&verify.includes('qg_complete_market_with_photo'),
  'restore must require both current photo-backed completion RPCs');

ok(/workflow_dispatch/.test(workflow),'backup drill must be manually runnable');
ok(/supabase@2\.120\.0 db dump/.test(workflow),'backup drill must use pinned Supabase-aware database dump');
ok(!/supabase@latest/.test(workflow),'backup workflow must pin Supabase CLI and never use @latest');
ok(/--role-only/.test(workflow)&&/--data-only/.test(workflow)&&/--use-copy/.test(workflow),'backup must export roles, schema and data');
ok(/supabase@3\.8\.0 start/.test(workflow),'restore drill must start a clean local Supabase with the pinned CLI');
ok(/--single-transaction/.test(workflow)&&/ON_ERROR_STOP/.test(workflow),'database restore must be atomic and stop on errors');
ok(!workflow.includes('sed -i')&&['roles','schema','data'].every(name=>workflow.includes('--file restore-lab/'+name+'.sql')),
  'compatibility rewrite must use temporary restore copies and preserve the archived dumps');
ok(workflow.indexOf('Require a private backup destination')<workflow.indexOf('Validate backup secrets'),
  'do not export Production backup data to a public repository');
ok(workflow.includes('cmp -s restore-input/source-migration-manifest.json restore-lab/restored-migration-manifest.json')&&
  workflow.includes('--file restore-lab/history-data.sql'), 'isolated restore must preserve migration history');
const encryptStep=workflow.indexOf('- name: Create encrypted off-site artifact');
const unpackStep=workflow.indexOf('- name: Verify and unpack the encrypted artifact for restore');
const restoreStep=workflow.indexOf('- name: Restore database');
const uploadStep=workflow.indexOf('- name: Upload encrypted backup');
ok(encryptStep>=0&&unpackStep>encryptStep&&restoreStep>unpackStep&&uploadStep>restoreStep,
  'restore must read the encrypted artifact before upload');
ok(workflow.includes('python3 ops/unpack-backup-drill.py verify-backup.tar.gz restore-input')&&
  workflow.includes('"restore-input/${dump}.sql"')&&workflow.includes('QG_STORAGE_BACKUP_DIR=restore-input/storage'),
  'database and Storage restore must use the decrypted and verified paths');
ok(workflow.includes('(cd backup && sha256sum --check --strict core.sha256)'),
  'verify relative manifest paths in the source backup directory before encryption');
ok(workflow.includes('rm -rf -- backup "${NAME}.tar.gz"'),'remove original inputs before decrypting');
ok(workflow.includes('source-inventory.json storage-manifest.json history-schema.sql history-data.sql source-migration-manifest.json > core.sha256'),
  'core checksums must include source inventory and Storage metadata');
ok(/restore-storage\.mjs/.test(workflow)&&workflow.includes('QG_RESTORE_SUPABASE_URL="http://127.0.0.1:54321"'),
  'Storage objects must be restored to local Supabase');
ok(/aes-256-cbc/.test(workflow)&&/pbkdf2/.test(workflow),'off-site artifact must be encrypted before upload');
ok(workflow.includes('sha256sum --check "${QG_BACKUP_ARTIFACT}.tar.gz.enc.sha256"')&&workflow.indexOf('Verify encrypted artifact checksum before upload')<workflow.indexOf('Upload encrypted backup'),'encrypted archive checksum must be validated immediately before artifact upload');
ok(/- name: Remove plaintext drill files on failure or cancellation\n\s+if: always\(\)/.test(workflow)&&/rm -rf -- backup restore-input restore-lab local-supabase\.env verify-backup\.tar\.gz/.test(workflow)&&/find \. -maxdepth 1 -type f -name 'queuego-backup-\*\.tar\.gz' -delete/.test(workflow),'plaintext backup and restore drill files must be removed on failure and cancellation');
ok(/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/.test(workflow)&&/\.tar\.gz\.enc/.test(workflow),'only encrypted backup artifact should be uploaded');
ok(!/upload-artifact@[\s\S]{0,400}backup\/data\.sql/.test(workflow),'plaintext database dump must never be uploaded');
ok(/QG_BACKUP_PASSPHRASE/.test(workflow)&&/QG_SUPABASE_DB_URL/.test(workflow)&&/QG_SUPABASE_SERVICE_ROLE_KEY/.test(workflow),'backup secrets must be externalized');
ok(/missing=0[\s\S]*Missing required secret: \$name[\s\S]*missing=1[\s\S]*if \[ "\$missing" -ne 0 \]/.test(workflow),'backup secret preflight must report all missing secrets before failing');
ok(exporter.includes('storage-manifest.json')&&exporter.includes('sha256'),'Storage exporter must hash every object');
ok(restorer.includes('upsert:true')&&restorer.includes('Restored object verification failed'),'Storage restore must re-upload and checksum verify objects');
ok(workflow.includes('node ops/inventory-from-copy-dump.mjs backup/data.sql > backup/source-inventory.json'),
  'expected restore counts must come from the actual COPY dump snapshot');
ok(workflow.includes('backup/observed-live-inventory.json')&&workflow.includes('source-inventory.json storage-manifest.json history-schema.sql history-data.sql source-migration-manifest.json > core.sha256'),
  'moving live observations must be separate and authoritative dump inventory checksummed');
ok(inventory.includes('auth.users')&&inventory.includes('storage.objects'),'backup inventory must cover Auth and Storage metadata');
ok(inventory.includes('public.qg_ugc_terms_acceptances')&&inventory.includes('public.qg_user_blocks')&&inventory.includes('public.qg_ugc_reports'),'backup inventory must cover UGC safety state');
ok(verify.includes("queuego_private.qg_chat_moderation_post_allowed"),'restore must verify private UGC moderation helper');
ok(verify.includes("public.qg_chat_moderation_post_allowed(uuid,uuid)")&&verify.includes("Restore exposed deprecated public chat moderation helper"),'restore must reject deprecated public UGC helper');
ok(verify.includes("content_snapshot")&&verify.includes("qg_ugc_reports"),'restore must verify UGC moderation evidence snapshot');
ok(verify.includes('queuego_restore_verification_ok'),'restore SQL must emit a success sentinel');
ok(verify.includes('qg_notifications_queuego_push'),'restore must verify unified notification trigger');
ok(release.includes('QG_CERTIFIED_BACKUP_RESTORE_RUN_ID')&&release.includes('Certification references an invalid Backup Restore Drill run'),
  'Native certified release must bind the exact successful backup/restore run');
ok(certification.includes('Require successful exact-HEAD Backup Restore Drill')&&certification.includes('queuego-backup-'),
  'Native certification must require a live encrypted backup artifact on the exact release HEAD');
ok(nativeGate.includes('QG_CERTIFIED_BACKUP_RESTORE_RUN_ID')&&nativeGate.includes('backup_restore evidence does not match the attested Backup Restore Drill'),
  'Native release gate must verify restore evidence against the attested backup run');
ok(!fs.existsSync(path.join(root,'.github/workflows/build-queuego-apks.yml')),
  'Legacy Capacitor release workflow must remain retired');

ok(workflow.split('\n').filter(line=>line.includes('supabase@2.120.0 db dump')).every(line=>line.includes('>/dev/null 2>&1 ||')), 'database dump failures must not expose private details');
ok(['node ops/backup-storage.mjs','node ops/restore-storage.mjs','node ops/inventory-from-copy-dump.mjs backup/data.sql > backup/source-inventory.json'].every(command=>workflow.includes(command+' 2>/dev/null ||')), 'private Storage and inventory error output must be suppressed and fail closed');
ok(workflow.includes('--single-transaction --variable ON_ERROR_STOP=1 --file ops/restore-verify.sql'),
  'restore verifier must use the private local-only diagnostic wrapper');

require('node:child_process').execFileSync('python3',['tests/backup-private-storage.py'],{cwd:root,stdio:'inherit'});
require('./restore-storage-target.cjs');
require('./backup-storage-paths.cjs');
require('./backup-inventory-counts.cjs');
require('./backup-copy-inventory.cjs');
require('node:child_process').execFileSync('python3',['tests/backup-archive-restore.py'],{cwd:root,stdio:'inherit'});
console.log(JSON.stringify({checks,failures:0,scope:'Encrypted external database + Storage backup and local restore drill'}));
