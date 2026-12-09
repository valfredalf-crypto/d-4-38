import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root=(process.env.TRSORT_TEST_ROOT || process.cwd()).replace(/\/$/,'')+'/';
const content=fs.readFileSync(root+'content.js','utf8');
const bridge=fs.readFileSync(root+'bridge.js','utf8');
const bg=fs.readFileSync(root+'bg.js','utf8');
const host=fs.readFileSync(root+'autorun/tr-push-host.mjs','utf8');
const section=(s,a,b)=>s.slice(s.indexOf(a),s.indexOf(b,s.indexOf(a)));
const context=(extra={})=>vm.createContext({console,Date,Map,Set,Headers,Response,URL,window:{},...extra});

const paginationHelpers=section(content,'  function incompleteStockData','  const fullC =');
const fullCode=section(content,'  const fullC =','  const isSelEtf');
const selCode=section(content,'  const selUniM =','  async function selStockResponse');
for(const name of ['fullStockResponse','selUniverse']) {
  let calls=0;
  const c=context({marketOpen:()=>false,SEL_COLS:[],API:'https://example.test',secPeUpdate:()=>{},raUniverse:()=>{},selBaseOps:async()=>[],nativeFetch:async()=>{
    calls++;
    return {ok:true,json:async()=>({items:[{isin:'ID'+calls}],cursor:calls<15?'cursor'+calls:null})};
  }});
  vm.runInContext(paginationHelpers+fullCode+selCode,c);
  const run=()=>name==='fullStockResponse'?c[name]('id','https://example.test/items',[],{}):c[name]('id',[],[],{},2);
  const answer=await run(); const rows=name==='fullStockResponse'?(await answer.json()).items:answer;
  assert.equal(rows.length,15,name+' must exceed previous8/12page caps');
  assert.equal(calls,15);
  const bad=context({marketOpen:()=>false,SEL_COLS:[],API:'https://example.test',secPeUpdate:()=>{},raUniverse:()=>{},selBaseOps:async()=>[],nativeFetch:async()=>({ok:true,json:async()=>({items:[{isin:'ID'}],cursor:'repeated'})})});
  vm.runInContext(paginationHelpers+fullCode+selCode,bad);
  await assert.rejects(()=>name==='fullStockResponse'?bad[name]('id','https://example.test/items',[],{}):bad[name]('id',[],[],{},2),e=>e.trsortIncomplete===true);
  bad.nativeFetch=async()=>{throw new Error('offline');};
  await assert.rejects(()=>name==='fullStockResponse'?bad[name]('id','https://example.test/items',[],{}):bad[name]('id',[],[],{},2),e=>e.trsortIncomplete===true);
}
console.log('PASS cursor exhaustion and repeated-cursor failure for both stock loaders');

let now=10000;
const rows=Array.from({length:50},(_,i)=>({isin:'i'+i,peRatio:20,replication:'Physical'}));
const valc=context({Date:{now:()=>now},VAL_ETA:1000,etfC:{rows},VALX:{c:Object.fromEntries(rows.map(r=>[r.isin,{etf:1,pe:10,td:9500}])),ver:0},SN0:(r,k)=>r[k],medi:a=>a.sort((x,y)=>x-y)[a.length>>1]});
vm.runInContext(section(content,'  function valK(campo)','  const valKpe'),valc);
assert.equal(valc.valK('pe').v,2);
now=10500;
assert.equal(valc.valK('pe').v,1,'median cache must expire without ver or rows changing');
console.log('PASS stale external calibration inputs and median memo expiry');

const cacheCtx=context({ETFC_V:4,ETFC_TTL:1000,ETFC_MAX:7000,Date:{now:()=>10000},etfC:{v:3,t:9999,rows:Array(51).fill({})}});
vm.runInContext(section(content,'  const etfCOk =','  const etfDb =')+'\nglobalThis.freshCache=etfCFresh;',cacheCtx);
assert.equal(cacheCtx.freshCache(),false);
cacheCtx.etfC={v:4,t:9999,complete:true,rows:Array(51).fill({})};
assert.equal(cacheCtx.freshCache(),false,'legacy complete flag without raw allRows must not count as fresh');
cacheCtx.etfC={v:4,t:9999,complete:true,rows:Array(51).fill({}),allRows:Array(52).fill({}),sourceReceived:52};
assert.equal(cacheCtx.freshCache(),true);
cacheCtx.etfC.sourceReceived=53;
assert.equal(cacheCtx.freshCache(),false,'allRows count must match observed source count');
let saved;
const saveCtx=context({etfC:null,ETFC_V:4,etfCOk:()=>false,etfStatic:r=>!r.lev,vuoto:v=>v===null||v===undefined||v==='',etfScrivi:c=>{saved=c;}});
vm.runInContext(section(content,'  function saveEtfC','  function etfMerged'),saveCtx);
saveCtx.saveEtfC([{isin:'A'}],2,new Set(['A'])); assert.equal(saved,undefined);
saveCtx.saveEtfC([{isin:'A'},{isin:'B',lev:true}],2,new Set(['A','B']));
assert.equal(saved.complete,true); assert.equal(saved.rows.length,1); assert.equal(saved.sourceReceived,2);
assert.equal(saved.allRows.length,2,'raw cache retains the whole source universe');
assert.equal(saved.allRows.find(r=>r.isin==='B').lev,true,'raw leveraged instrument retained separately from selectable rows');
console.log('PASS ETF100% completeness, legacy raw-cache migration, allRows2 vs selectable1 and unchanged leverage exclusion');
const mergeCtx=context({etfSourceIds:new Set(),etfC:{rows:[{isin:'A'}]},etfCompleta:(r,c)=>Object.assign({},c||{},r)});
vm.runInContext(section(content,'  function etfMerged','  const SEL_Y'),mergeCtx);
let merged=mergeCtx.etfMerged([{isin:'A',price:10},{isin:'B',lev:true}]);
assert.equal(merged.length,2,'legacy filtered cache must not discard newly received leverage rows');
mergeCtx.etfC={rows:[{isin:'A'}],allRows:merged};
merged=mergeCtx.etfMerged([{isin:'A',price:11},{isin:'C',lev:true}]);
assert.equal(merged.length,3,'raw merge must retain prior and newly received leverage rows');
saveCtx.saveEtfC(merged,3,new Set(['A','B','C']));
assert.equal(saved.rows.length,1);assert.equal(saved.allRows.length,3);assert.equal(saved.sourceReceived,3);
assert.equal(JSON.parse(JSON.stringify(saved)).allRows.length,3,'serialized raw cache keeps every observed instrument');
console.log('PASS legacy/raw ETF merge and serialized allRows never drop leveraged instruments');


const now2=Date.now(); const perf={good:{px:10,nh:.8,t:now2},noPx:{px:null,nh:.8,t:now2},noNh:{px:10,nh:null,t:now2},future:{px:10,nh:.8,t:now2+99999}};
const stat=context({TSEP:' · ',location:{pathname:'/'},document:{title:'Trade Republic'},astCache:[{}],baseRows:()=>Object.keys(perf).map(isin=>({isin})),perf,ttlFor:()=>1000});
vm.runInContext(section(content,'  function statusTitle()','  window.__trsortStatus'),stat);stat.statusTitle();
assert.match(stat.document.title,/1\/4$/);
console.log('PASS partial or future ticker responses never counted fresh');

const ask=Array.from({length:12003},(_,i)=>['ISIN'+i,'name',1]); const read=Array.from({length:605},(_,i)=>'id'+i);const calls=[];
const br=context({chrome:{runtime:{lastError:null,sendMessage:(msg,cb)=>{
  const q=msg.esterni;calls.push(q);
  const picked=q.leggi.slice(0,150);
  queueMicrotask(()=>cb({ok:true,dati:Object.fromEntries(picked.map(i=>[i,{value:i}])),lettura:{mancanti:[],troppoGrandi:[],restanti:q.leggi.slice(150)},stato:{n:605}}));
}}}});
vm.runInContext(section(bridge,'  async function esterniCompleti','  // Dati esterni validati'),br);
const out=await br.esterniCompleti({chiedi:ask,leggi:read});
assert.equal(out.ok,true);assert.equal(calls.reduce((n,q)=>n+q.chiedi.length,0),12003);assert.ok(calls.every(q=>q.chiedi.length<=5000&&q.leggi.length<=600));assert.equal(Object.keys(out.dati).length,605);
br.chrome.runtime.sendMessage=(msg,cb)=>cb({ok:true,dati:{},lettura:{restanti:msg.esterni.leggi},stato:{}});
assert.equal((await br.esterniCompleti({leggi:['same']})).ok,false);
console.log('PASS bridge preserves12003 requests, follows response continuation, rejects no progress');

let listener,active=0,maxActive=0;
const bgctx=context({chrome:{runtime:{lastError:null,onMessage:{addListener:fn=>{listener=fn;}},sendNativeMessage:(_host,msg,cb)=>{
  active++;maxActive=Math.max(maxActive,active);setTimeout(()=>{active--;cb({ok:true});},2);
}}}});
vm.runInContext(bg,bgctx);
await Promise.all(Array.from({length:12},()=>new Promise(resolve=>listener({esterni:{chiedi:[['a']]}},{url:'https://app.traderepublic.com/'},resolve))));
assert.equal(maxActive,1);
bgctx.chrome.runtime.lastError={message:'native offline'};
await new Promise(resolve=>listener({stato:'Trade Republic'},{url:'https://app.traderepublic.com/'},r=>{assert.equal(r.ok,false);resolve();}));
console.log('PASS native writes serialized across pages and status errors propagated');

const i1='US0000000001',i2='US0000000002',i3='US0000000003',missing='US0000000004';
const db={dati:{[i1]:{etf:1,hold:'é'.repeat(220000)},[i2]:{etf:1,hold:'é'.repeat(220000)},[i3]:{etf:1,hold:'€'.repeat(400000)}}};
const h=context({dir:'/tmp/not-written',path:{join:(...x)=>x.join('/')},fs:{readFileSync:p=>p.endsWith('esterni.json')?JSON.stringify(db):JSON.stringify({isin:{}}),statSync:()=>({mtimeMs:Date.now()})},Buffer,ISIN_RE:/^[A-Z]{2}[A-Z0-9]{9}\d$/,spawn:()=>({unref(){}}),process:{execPath:'node'},log:()=>{}});
vm.runInContext(section(host,'function onEsterni(q)','\nlet buf ='),h);
const response=h.onEsterni({leggi:[i1,i2,i3,missing]});
assert.ok(Buffer.byteLength(JSON.stringify(response),'utf8')<1024*1024);
assert.equal(response.lettura.troppoGrandi[0],i3);assert.equal(response.lettura.mancanti[0],missing);
const bigger={...db.dati[i1],hold:'é'.repeat(300000)};db.dati[i1]=bigger;db.dati[i2]=bigger;
const split=h.onEsterni({leggi:[i1,i2]}); assert.equal(Object.keys(split.dati).length,1);assert.equal(split.lettura.restanti[0],i2);
console.log('PASS native UTF8 budget, continuation and explicit missing/oversize reporting');

db.dati[i1]={news:[['title','publisher','2026-12-09','fact','https://issuer.example/news','issuer_primary']],fonti:[{url:'https://issuer.example/news'}],td:1234,tn:1235};
const provenance=h.onEsterni({leggi:[i1]});
assert.equal(provenance.dati[i1].news[0][4],'https://issuer.example/news');
assert.equal(provenance.dati[i1].news[0][5],'issuer_primary');
assert.equal(provenance.dati[i1].td,1234);
console.log('PASS news URL, provenance tag and source timestamps retained');
