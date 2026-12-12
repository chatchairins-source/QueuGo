const fs=require('fs'),path=require('path'),assert=require('assert'),crypto=require('crypto');
const root=path.join(__dirname,'..','native-android'),brand=path.join(root,'branding');let checks=0;function check(c,m){checks++;assert.ok(c,m)}
const roles={customer:'QueueGo',merchant:'QueueMarket',rider:'Queue Rider'};
const metrics=JSON.parse(fs.readFileSync(path.join(brand,'geometry-check.json'),'utf8'));
const hashes=JSON.parse(fs.readFileSync(path.join(brand,'approved-2026-12-12','manifest.json'),'utf8'));
function read(p){return fs.readFileSync(p,'utf8')}
function hash(p){return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}
function png(p,n){const b=fs.readFileSync(p);check(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),p+' PNG');check(b.readUInt32BE(16)===n&&b.readUInt32BE(20)===n,p+' dimensions')}
for(const [rel,sha] of Object.entries(hashes)) check(hash(path.join(root,rel))===sha,rel+' approved asset digest');
for(const [role,name] of Object.entries(roles)){
const res=path.join(root,role,'src/main/res'), manifest=read(path.join(root,role,'src/main/AndroidManifest.xml'));
check(manifest.includes('android:icon="@mipmap/ic_queuego_launcher"'),role+' launcher manifest');check(manifest.includes('android:roundIcon="@mipmap/ic_queuego_launcher"'),role+' round manifest');check(manifest.includes('android:label="'+name+'"'),role+' name');check(!fs.existsSync(path.join(res,'drawable/ic_queuego_launcher.xml')),role+' obsolete launcher absent');
for(const v of [26,33]){const a=read(path.join(res,`mipmap-anydpi-v${v}/ic_queuego_launcher.xml`));check(a.includes('<adaptive-icon')&&a.includes('@drawable/ic_queuego_foreground')&&a.includes('@drawable/ic_queuego_background'),role+' adaptive');if(v===33)check(a.includes('@drawable/ic_queuego_monochrome'),role+' themed icon')}
for(const l of ['foreground','background','monochrome']){check(read(path.join(res,`drawable/ic_queuego_${l}.xml`)).includes(`@drawable/ic_queuego_approved_${l}`),role+' '+l+' bitmap binding');png(path.join(res,`drawable-nodpi/ic_queuego_approved_${l}.png`),540)}
for(const [d,n] of Object.entries({mdpi:48,hdpi:72,xhdpi:96,xxhdpi:144,xxxhdpi:192}))png(path.join(res,`mipmap-${d}/ic_queuego_launcher.png`),n);
png(path.join(brand,`${role}-play-store-512.png`),512);png(path.join(brand,'approved-2026-12-12',`${role}.png`),1024);check(metrics.metrics[role].maxRadiusDp<=33,role+' recorded safe circle');}
console.log(JSON.stringify({checks,failures:0,scope:'approved bitmap integrity, launcher manifest, dimensions, resource bindings, recorded adaptive safe radius; device rendering not certified'}));
