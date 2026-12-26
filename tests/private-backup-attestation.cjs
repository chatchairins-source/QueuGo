'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const cert=fs.readFileSync('.github/workflows/native-release-certification.yml','utf8');
const release=fs.readFileSync('.github/workflows/build-native-release.yml','utf8');
const a=cert.indexOf('      - name: Require attested Backup Restore Drill');
const b=cert.indexOf('      - name:',a+20);
assert.ok(a>=0&&b>a);
const certShell=cert.slice(a,b).split('        run: |\n')[1].split('\n').map(l=>l.slice(10)).join('\n');
const c=release.indexOf(`          if [ "$(jq -r '.backup_destination // "private-repository"' "$certification_metadata")" = private-storage ]; then`);
const d=release.indexOf('          routing_run_id="$(jq -r',c);
assert.ok(c>=0&&d>c);
// Include the enclosing storage/repository conditional so the extracted shell is syntactically complete.
const buildShell=release.slice(c,d).split('\n').map(l=>l.slice(10)).join('\n');
const sha='a'.repeat(40);
const repo='example/queuego-private-backup';
const run={id:24,head_sha:sha,head_branch:'main',event:'workflow_dispatch',path:'.github/workflows/backup-restore-drill.yml',conclusion:'success',run_number:1,repository:{id:41},head_repository:{id:41}};
const artifact={id:88,expired:false,size_in_bytes:1024,name:'queuego-backup-20261205T120000Z'};
const baseline={repo:{id:41,private:true,full_name:repo},run,artifacts:[artifact]};
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qg-private-backup-test-'));
let checks=0;
try{
  fs.writeFileSync(path.join(tmp,'gh'),"#!/usr/bin/env node\n"+[
    "const f=JSON.parse(process.env.MOCK_BACKUP);",
    "if(process.env.GH_TOKEN!=='fixture-only'||process.argv[2]!=='api')process.exit(9);",
    "const p=process.argv[3],base='repos/'+process.env.QG_BACKUP_REPOSITORY;",
    "let result;",
    "if(p===base)result=f.repo;",
    "else if(p===base+'/actions/runs?branch=main&status=success&per_page=100')result={workflow_runs:[f.run]};",
    "else if(p===base+'/actions/runs/24')result=f.run;",
    "else if(p===base+'/actions/runs/24/artifacts?per_page=100')result={artifacts:f.artifacts};",
    "else process.exit(8);",
    "process.stdout.write(JSON.stringify(result));"
  ].join('\n'),{mode:0o700});
  function invoke(shell,fixture,metadata,expected,overrides={}){
    const envFile=path.join(tmp,'github-env');
    const metadataFile=path.join(tmp,'metadata.json');
    fs.writeFileSync(envFile,'');
    fs.writeFileSync(metadataFile,JSON.stringify(metadata));
    const env={PATH:tmp+':'+process.env.PATH,GITHUB_SHA:sha,GITHUB_REPOSITORY:'example/queuego',
      GITHUB_ENV:envFile,QG_BACKUP_REPOSITORY:repo,QG_BACKUP_METADATA_TOKEN:'fixture-only',
      MOCK_BACKUP:JSON.stringify(fixture),FIXTURE_METADATA:metadataFile,...overrides};
    const result=spawnSync('bash',['-c','certification_metadata="$FIXTURE_METADATA"\n'+shell],{env,encoding:'utf8',timeout:10000});
    assert.ifError(result.error);
    if(expected) {
      assert.equal(result.status,0,result.stderr);
      assert.match(fs.readFileSync(envFile,'utf8'),/QG_CERTIFIED_BACKUP_RESTORE_RUN_ID=24/);
      if(shell===certShell){
        assert.match(fs.readFileSync(envFile,'utf8'),/QG_CERTIFIED_BACKUP_REPOSITORY_ID=41/);
        assert.match(fs.readFileSync(envFile,'utf8'),/QG_CERTIFIED_BACKUP_ARTIFACT_ID=88/);
      }
    } else {
      assert.notEqual(result.status,0);
      assert.equal(fs.readFileSync(envFile,'utf8'),'');
    }
    checks++;
  }
  const metadata={backup_restore_run_id:24,backup_repository_id:41,backup_artifact_id:88};
  for(const shell of [certShell,buildShell]){
    invoke(shell,baseline,metadata,true);
    invoke(shell,{...baseline,repo:{...baseline.repo,private:false}},metadata,false);
    invoke(shell,{...baseline,run:{...run,head_sha:'b'.repeat(40)}},metadata,false);
    invoke(shell,{...baseline,run:{...run,head_repository:{id:42}}},metadata,false);
    invoke(shell,{...baseline,run:{...run,event:'push'}},metadata,false);
    invoke(shell,{...baseline,run:{...run,conclusion:'failure'}},metadata,false);
    invoke(shell,{...baseline,artifacts:[{...artifact,expired:true}]},metadata,false);
    invoke(shell,{...baseline,artifacts:[{...artifact,size_in_bytes:0}]},metadata,false);
    invoke(shell,baseline,metadata,false,{QG_BACKUP_METADATA_TOKEN:''});
  }
  invoke(buildShell,baseline,{...metadata,backup_repository_id:42},false);
  invoke(buildShell,baseline,{...metadata,backup_artifact_id:89},false);
  invoke(certShell,{...baseline,artifacts:[artifact,{...artifact,id:89}]},metadata,false);
  assert.ok(cert.includes('environment: queuego-production-release')&&release.includes('environment: queuego-production-release'));
  console.log(JSON.stringify({checks,failures:0,scope:'Mocked private repository and backup attestation; no network or real backup'}));
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
