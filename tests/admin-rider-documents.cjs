const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
class Element{
 constructor(tag){this.tagName=tag;this.children=[];this.attrs={};this.style={};this.isConnected=true;this.parent=null;this.listeners={};this._text=''}
 set textContent(v){this._text=v;this.children=[]}get textContent(){return this._text+this.children.map(x=>x.textContent).join('')}
 append(...nodes){for(const n of nodes){this.children.push(n);n.parent=this}}
 replaceChildren(...nodes){this._text='';this.children=[];this.append(...nodes)}
 setAttribute(k,v){this.attrs[k]=v}removeAttribute(k){delete this[k];delete this.attrs[k]}
 addEventListener(k,fn){this.listeners[k]=fn}removeEventListener(k){delete this.listeners[k]}
 closest(tag){return this.tagName===tag?this:this.parent?.closest(tag)||null}
 showModal(){this.open=true}close(){this.open=false;this.listeners.close?.()}remove(){this.isConnected=false;this.parent.children=this.parent.children.filter(x=>x!==this)}
}
const flatten=n=>[n,...n.children.flatMap(flatten)];
function setup(read){let session={role:'admin',authUserId:'owner'},calls=[];const document={createElement:t=>new Element(t),body:new Element('body')};const box=new Element('dialog'),container=new Element('section');box.append(container);document.body.append(box);
 const ctx={window:{},document,URL,qtSessionRead:()=>session,qtUuidLike:()=>true,qtGetAccessToken:async()=> 'private-token',qtSupabaseTable:async(path,options)=>{calls.push({path,options});return read()}};
 vm.runInNewContext(fs.readFileSync('admin/rider-documents.js','utf8'),ctx);return {document,container,box,calls,load:()=>ctx.window.qgAdminLoadRiderDocuments(container,{id:'00000000-0000-4000-8000-000000000001',type:'rider'}),switch:()=>session={role:'customer',authUserId:'different'}};
}
(async()=>{
const names=['profileImage','idCardFrontImage','idCardBackImage','driverLicenseImage','compulsoryInsuranceImage','vehiclePhoto'];const metadata=Object.fromEntries(names.map(k=>[k,'data:image/jpeg;base64,YQ==']));let s=setup(()=>({metadata}));await s.load();assert.equal(flatten(s.container).filter(n=>n.tagName==='img').length,6);assert.equal(s.calls[0].path,'rpc/qg_admin_rider_application_documents');assert.equal(s.calls[0].options.method,'POST');assert.equal(s.calls[0].options.body.p_user_id,'00000000-0000-4000-8000-000000000001');assert.equal(s.calls[0].options.accessToken,'private-token');
flatten(s.container).find(n=>n.tagName==='button').onclick();assert.equal(s.document.body.children.length,2);const modal=s.document.body.children[1];assert.equal(modal.open,true);s.box.close();assert.equal(s.document.body.children.length,1);
s=setup(()=>({metadata:{profileImage:'javascript:alert(1)',idCardFrontImage:'data:image/svg+xml;base64,YQ==',idCardBackImage:'https://user:secret@external.invalid/picture'}}));await s.load();assert.equal(flatten(s.container).filter(n=>n.tagName==='img').length,0);assert.match(s.container.textContent,/ยังไม่มีภาพ/);
s=setup(()=>{throw Error('private backend error')});await s.load();assert.match(s.container.textContent,/โหลดเอกสารไม่สำเร็จ/);assert(!s.container.textContent.includes('private backend'));
let resolve;s=setup(()=>new Promise(r=>resolve=r));const pending=s.load();await new Promise(r=>setImmediate(r));s.switch();resolve({metadata});await pending;assert.equal(flatten(s.container).filter(n=>n.tagName==='img').length,0);
s=setup(()=>({metadata}));s.switch();await s.load();assert.equal(s.calls.length,0);
const html=fs.readFileSync('admin/index.html','utf8');assert(html.includes('qgAdminLoadRiderDocuments(documents,u)'));assert(/src="rider-documents\.js\?v=[^"]+"/.test(html));
console.log('PASS: Rider documents, expansion/cleanup, unsafe sources, failures, account switch and Admin-only loading');
})().catch(e=>{console.error(e);process.exitCode=1});
