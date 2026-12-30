const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const src=fs.readFileSync('customer-express.js','utf8'),start=src.indexOf(' async function reconcilePending('),end=src.indexOf(' async function refresh(',start);assert(start>=0&&end>start);
const text=src.slice(start,end);const p={p_request_id:'req-1',p_quote_id:'quote-1'};
function setup(state,opts={}){let entry={...p},cleared=0,visible=opts.visible||[],readCount=0;const ctx=vm.createContext({rows:[],selected:null,error:'',quote:'original',actor:()=> 'u',same:()=>!opts.switched,pending:()=>entry,key:()=> 'journal',sessionStorage:{removeItem(){if(opts.storageError)throw Error('storage');entry=null}},read:async()=>{readCount++;return visible},rpc:async()=>{if(opts.fail)throw Error('network');if(opts.replace)entry={p_request_id:'new',p_quote_id:'new'};return {state}},clearExpressQuote(){cleared++}});vm.runInContext(text,ctx);return {ctx,get entry(){return entry},get cleared(){return cleared},get reads(){return readCount}}}
(async()=>{let h=setup('expired');assert.equal(await h.ctx.reconcilePending(p,'u'),true);assert.equal(h.entry,null);assert.match(h.ctx.error,/หมดอายุ/);assert.equal(h.cleared,1);
h=setup('pending');assert.equal(await h.ctx.reconcilePending(p,'u'),false);assert(h.entry);
h=setup('unknown');assert.equal(await h.ctx.reconcilePending(p,'u'),false);assert(h.entry);
h=setup('conflict');assert.equal(await h.ctx.reconcilePending(p,'u'),false);assert(h.entry);
h=setup('expired',{replace:true});assert.equal(await h.ctx.reconcilePending(p,'u'),false);assert.equal(h.entry.p_request_id,'new');
h=setup('expired',{switched:true});assert.equal(await h.ctx.reconcilePending(p,'u'),false);assert(h.entry);
h=setup('expired',{fail:true});await assert.rejects(()=>h.ctx.reconcilePending(p,'u'));assert(h.entry);
h=setup('expired',{storageError:true});await assert.rejects(()=>h.ctx.reconcilePending(p,'u'));assert(h.entry);
h=setup('committed',{visible:[{id:'req-1'}]});assert.equal(await h.ctx.reconcilePending(p,'u'),true);assert.equal(h.ctx.selected,'req-1');assert.equal(h.entry,null);
let count=0;h=setup('committed');h.ctx.read=async()=>++count===1?[]:[{id:'req-1'}];assert.equal(await h.ctx.reconcilePending(p,'u'),true);assert.equal(h.ctx.selected,'req-1');assert.equal(h.entry,null);
h=setup('committed');assert.equal(await h.ctx.reconcilePending(p,'u'),false);assert(h.entry);
assert.match(src,/const recovered=await refresh\(\)/);assert.match(src,/state==='expired'/);console.log('Express pending recovery: expired, unknown, errors, concurrent changes and committed order PASS')})().catch(e=>{console.error(e);process.exitCode=1});
