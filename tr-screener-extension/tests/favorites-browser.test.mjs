import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../content.js',import.meta.url),'utf8');
const iosSource=readFileSync(new URL('../ios/tr-screener.user.js',import.meta.url),'utf8');
const start=source.indexOf('  /* ---------- PREFERITI OSSERVATI');
const code=source.slice(start,source.indexOf('  let stLast =',start));
const at=Date.UTC(2026,11,9,15,0), a='IE00BP3QZB59',b='LU1681037518',c='LU1829219390';
const base='https://api.traderepublic.com/api-gateway/watchlists/api/v2/watchlists';
const daily=(last=102,pre=100)=>({status:'fresh',lastPrice:last,previousClose:pre,valuePct:(last/pre-1)*100,tradeAt:at-1000,receivedAt:at,exchange:'LSX',currency:'EUR',source:'Trade Republic ticker.last / ticker.pre'});
function fixture(extra={}) {
 const storage=new Map(), posts=[], requests=[];
 const ctx=vm.createContext({Date:class extends Date {static now(){return at;}},URL,Headers,Response,BigInt,
   location:{pathname:'/boards/example',origin:'https://app.traderepublic.com'},ws:{readyState:1},
   navigator:{userAgent:'desktop',locks:{request:async(_,__,fn)=>fn({})}},
   window:{postMessage:x=>posts.push(x)},localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
   nativeFetch:async(url,init)=>{requests.push([url,init]);return new Response(JSON.stringify({items:[],total:0}));},
   wlHdr:null,ultimiHdr:null,isLeader:true,observedTicks:new Map(),dailyTickerEvidence:r=>r.daily||{status:'missing'},
   setInterval(){},regCerca:(a,v)=>a.findLastIndex(t=>t<=v),sleep:async()=>{},berGiorno:t=>Math.floor((t+3600e3)/86400e3),qClient:()=>null,...extra});
 vm.runInContext(code,ctx);
 return {ctx,storage,posts,requests,eval:s=>vm.runInContext(s,ctx)};
}
const list=(items=[a])=>({id:'favorites-id',nome:'Preferiti',items:items.map(isin=>({isin,name:isin})),checkedAt:at,completa:true,total:items.length});
const pure=x=>JSON.parse(JSON.stringify(x));
test('strict 1% uses decimal comparison, not rounded floating percentage',()=>{
 const {ctx}=fixture();assert.equal(ctx.prefAboveOne(daily(101,100)),false);
 assert.equal(ctx.prefAboveOne(daily(.101,.1)),false);
 assert.equal(ctx.prefAboveOne(daily(101.0000001,100)),true);
 assert.equal(ctx.prefAboveOne(daily(100.99999,100)),false);
});
test('raw decimal conflict is rejected, exponents are compared without losing the exact threshold',()=>{
 const {ctx}=fixture();assert.equal(ctx.prefAboveOne({...daily(),lastPriceDecimal:'103'}),null);
 assert.equal(ctx.prefAboveOne(daily(1.01e-7,1e-7)),false);assert.equal(ctx.prefAboveOne(daily(1.02e-7,1e-7)),true);
 assert.equal(ctx.prefAboveOne({...daily(),lastPriceDecimal:'9'.repeat(100)}),null);
});
test('stale, future, previous-session, wrong-source and unidentified-unit quotes cannot mutate',()=>{
 const {ctx}=fixture();for(const delta of [{status:'stale'},{tradeAt:at-120001},{tradeAt:at+1},{receivedAt:at+1},{currency:null},{exchange:null},{source:'cache'},{tradeAt:at-86400000}])
   assert.equal(ctx.prefAboveOne({...daily(),...delta}),null);
});
test('native continuation URLs are followed fully; array list root is accepted',async()=>{
 let i=0;const {ctx,requests}=fixture({nativeFetch:async()=>new Response(JSON.stringify(i++?{items:[{isin:b}],total:2}:{items:[{isin:a}],total:2,links:{next:base+'/favorites-id/items?pageSize=1&cursor=two'}}))});
 const result=await ctx.prefPages('/favorites-id/items?pageSize=1');assert.equal(result.rows.length,2);assert.equal(result.complete,true);assert.equal(result.pages,2);
});
test('opaque cursor without server continuation, repeated page and total mismatch fail closed',async()=>{
 for(const body of [{items:[{isin:a}],total:2,cursor:'opaque'},{items:[{isin:a}],total:2},{items:[{isin:a}]}]){
  const {ctx}=fixture({nativeFetch:async()=>new Response(JSON.stringify(body))});await assert.rejects(ctx.prefPages('/x/items?pageSize=1000'));
 }
 const {ctx}=fixture({nativeFetch:async()=>new Response(JSON.stringify({items:[{isin:a}],total:2,next:base+'/x/items?pageSize=1000'}))});
 await assert.rejects(ctx.prefPages('/x/items?pageSize=1000'),/ripetuta/);
});
test('pagination never sends authenticated headers to another host or another watchlist',()=>{
 const {ctx}=fixture();for(const next of ['https://evil.invalid/x','https://api.traderepublic.com/api-gateway/watchlists/api/v2/watchlists/other/items','https://evil@api.traderepublic.com/api-gateway/watchlists/api/v2/watchlists/x/items'])
   assert.throws(()=>ctx.prefNextPath({next},'/x/items'),/non corrispondente/);
});
test('exact Preferiti or session-attested ID only, never first arbitrary list',async()=>{
 const calls=[];const {ctx,eval:run}=fixture();
 ctx.prefPages=async p=>{calls.push(p);return p===''?{rows:[{id:'one',name:'My portfolio',type:'MANUAL'}]}:{rows:[],complete:true,checkedAt:at,total:0};};
 await assert.rejects(ctx.prefLista(),/non identificato/);
 ctx.prefPages=async p=>p===''?{rows:[{id:'one',name:'Preferiti',type:'MANUAL'},{id:'two',name:'Favorites',type:'MANUAL'}]}:{rows:[],complete:true,checkedAt:at,total:0};
 await assert.rejects(ctx.prefLista(),/ambigua/);
 run("prefAttested={id:'one',name:'Preferiti'}");assert.equal((await ctx.prefLista()).id,'one');
});
test('first migration protects every initial member and ignores old prospective ledgers',()=>{
 const {ctx,storage}=fixture();storage.set('trsort.pref.forti',JSON.stringify([a]));
 const {ledger}=ctx.prefLedger(list([a,b]));assert.equal(ledger.entries[a].state,'protected');assert.equal(ledger.entries[b].state,'protected');
});
test('ownership requires previous absence, acknowledged POST and subsequent official confirmation',()=>{
 for(const proof of [{state:'automated'},{state:'automated',beforeAbsent:false,acknowledgedAt:at-2,confirmedAt:at-1},{state:'automated',beforeAbsent:true,acknowledgedAt:at,confirmedAt:at-1}]){
  const {ctx,storage}=fixture();storage.set('trsort.pref.observed.v1.favorites-id',JSON.stringify({schema:1,listId:'favorites-id',entries:{[a]:proof}}));
  assert.equal(ctx.prefLedger(list()).ledger.entries[a].state,'protected');
 }
});
test('interrupted writes remain uncertain; a manual removal is never automatically re-added',()=>{
 const {ctx,storage}=fixture();storage.set('trsort.pref.observed.v1.favorites-id',JSON.stringify({schema:1,listId:'favorites-id',entries:{[a]:{state:'pending'},[b]:{state:'automated',beforeAbsent:true,acknowledgedAt:at-2,confirmedAt:at-1}}}));
 const {ledger}=ctx.prefLedger(list([a]));assert.equal(ledger.entries[a].state,'uncertain');assert.equal(ledger.entries[b].state,'user_removed');
 assert.equal(ctx.prefLedger(list([a,b])).ledger.entries[b].state,'protected');
});
test('legal ETC/ETN classification is not relabelled ETF and leveraged ETF is not filtered out',()=>{
 const {ctx}=fixture();assert.equal(ctx.prefAssetClass({productType:'ETC'},'ETF'),'ETC');assert.equal(ctx.prefAssetClass({etfType:'ETN'},'ETF'),'ETN');assert.equal(ctx.prefAssetClass({leverage:3},'ETF'),'ETF');
});
test('observations retain actual acquisition time; missing receipt cannot be backfilled by snapshot time',()=>{
 const observedTicks=new Map([[a,{times:[at-1800000,at-1000],prices:[100,102],receivedTimes:[at-1799900,null],ex:'LSX',currency:'EUR'}]]);
 const {ctx}=fixture({observedTicks});const points=ctx.prefObservations(a,at);assert.equal(points.length,1);assert.equal(points[0].receivedAt,at-1799900);assert.equal(points[0].price,100);
});
test('blocked snapshot contains no cached membership and preserves blocked reason',()=>{
 const {ctx,posts}=fixture();const snapshot=ctx.prefPublish(null,'Accesso richiesto');assert.equal(snapshot.status,'blocked');assert.equal(snapshot.favoritesSource,null);assert.equal(snapshot.instruments.length,0);assert.equal(posts[0].__trsortFavorites.reason,'Accesso richiesto');
});
test('GET failure/login never sends mutations, and login clears session list binding',async()=>{
 const f=fixture();f.eval("prefAttested={id:'x'};location.pathname='/login';");await assert.rejects(f.ctx.wlReq('/x/items','POST',{instrument_id:a}),/accesso/);assert.equal(f.requests.length,0);assert.equal(f.eval('prefAttested'),null);
});
function importFixture({failPost=false,confirm=true,manualRace=false}={}) {
 const items=new Set([a]), writes=[];const f=fixture();
 f.ctx.prefLista=async()=>{f.eval("prefAttested={id:'favorites-id'}");return list([...items]);};
 f.ctx.prefInventory=async()=>({rows:new Map([[a,{isin:a,assetClass:'ETF',row:{isin:a,daily:daily(99)}}],[b,{isin:b,assetClass:'stock',row:{isin:b,daily:daily(103)}}]]),coverage:{completeGlobalBrokerCatalog:false}});
 f.ctx.prefRefreshTicker=async item=>{if(manualRace&&item.isin===b)items.add(b);};
 f.ctx.wlReq=async(path,method)=>{writes.push([path,method]);if(failPost)throw Error('Network failed after write');if(confirm){if(method==='POST')items.add(b);else items.delete(b);}};
 return {...f,items,writes};
}
test('real mutation imports >1% only and protects existing manual item below threshold',async()=>{
 const f=importFixture();await f.ctx.prefUnGiro();assert.deepEqual(f.writes,[[`/favorites-id/items`,'POST']]);
 const ledger=JSON.parse(f.storage.get('trsort.pref.observed.v1.favorites-id'));assert.equal(ledger.entries[a].state,'protected');assert.equal(ledger.entries[b].state,'automated');assert.equal(ledger.entries[b].beforeAbsent,true);assert.equal(ledger.entries[b].confirmedAt,at);
});
test('successful POST without GET membership confirmation never owns the item',async()=>{
 const f=importFixture({confirm:false});await f.ctx.prefUnGiro();const ledger=JSON.parse(f.storage.get('trsort.pref.observed.v1.favorites-id'));assert.equal(ledger.entries[b].state,'uncertain');assert.equal(f.eval('prefRap').complete,false);
});
test('uncertain network mutation never grants deletion rights',async()=>{
 const f=importFixture({failPost:true});await f.ctx.prefUnGiro();const ledger=JSON.parse(f.storage.get('trsort.pref.observed.v1.favorites-id'));assert.equal(ledger.entries[b].state,'uncertain');assert.equal(f.writes.filter(x=>x[1]==='DELETE').length,0);
});
test('a manual insertion between initial membership and mutation is protected without POST',async()=>{
 const f=importFixture({manualRace:true});await f.ctx.prefUnGiro();assert.equal(f.writes.length,0);const ledger=JSON.parse(f.storage.get('trsort.pref.observed.v1.favorites-id'));assert.equal(ledger.entries[b].state,'protected');
});
test('a verified automated favorite falling below1% is deleted, manual remains untouched',async()=>{
 const f=importFixture();f.items.add(b);f.storage.set('trsort.pref.observed.v1.favorites-id',JSON.stringify({schema:1,listId:'favorites-id',entries:{[b]:{state:'automated',beforeAbsent:true,acknowledgedAt:at-2,confirmedAt:at-1}}}));
 f.ctx.prefInventory=async()=>({rows:new Map([[a,{isin:a,row:{isin:a,daily:daily(99)}}],[b,{isin:b,row:{isin:b,daily:daily(100)}}]]),coverage:{}});
 await f.ctx.prefUnGiro();assert.deepEqual(f.writes,[[`/favorites-id/items/${b}`,'DELETE']]);assert.equal(f.items.has(a),true);
});
test('new hourly importer contains no prospective scoring, arbitrary membership caps or extra list creation',()=>{
 assert.doesNotMatch(code,/raVal\(|m2Val\(|prefLista2|mie\[0\]|500\s*-|\.slice\(0,\s*(?:300|500|1000)\)/);
 assert.match(code,/fullStockResponse\(id,API\+'\/'\+id\+'\/items\/query',\[\]/);
 assert.match(code,/60 \* 60e3/);assert.match(code,/navigator\.locks\.request\('trsort-pref'/);
});

test('30 minute baseline uses trade timestamp, keeps actual receipt and respects90 second tolerance',()=>{
 const tick=at-60000,target=tick-1800000;
 const points=new Map([[a,{times:[target-90001,target-90000,at-60000],prices:[90,100,103],receivedTimes:[target-89000,target-89000,at-59900],ex:'LSX',currency:'EUR'}]]);
 const {ctx}=fixture({observedTicks:points,dailyTickerEvidence:()=>({...daily(103),tradeAt:tick})});
 const result=ctx.prefObservations(a,at);assert.equal(result.length,2);assert.equal(result[0].time,target-90000);assert.equal(result[0].price,100);assert.equal(result[0].receivedAt,target-89000);
});
test('merged observed trades preserve original receipts and never invent a receipt for legacy points',()=>{
 const observedTicks=new Map([[a,{times:[at],prices:[101],receivedTimes:[at+1],ex:'LSX',currency:'EUR'}]]);
 const ctx=vm.createContext({observedTicks,observedBucket:t=>Math.floor(t/30000)});
 vm.runInContext(source.slice(source.indexOf('  function mergeObservedSeries('),source.indexOf('  function restoreObservedTrades(')),ctx);
 ctx.mergeObservedSeries(a,{times:[at-60000,at-30000],prices:[99,100],receivedTimes:[at-59990,null],ex:'LSX',currency:'EUR'});
 assert.deepEqual([...observedTicks.get(a).receivedTimes],[at-59990,null,at+1]);
});
test('slow quote collection never blocks subsequent official membership checks',async()=>{
 const f=fixture();let reads=0;
 f.ctx.prefLista=async()=>{reads++;return list();};
 f.ctx.prefRefreshMembers=()=>new Promise(()=>{});
 await f.ctx.prefSnapshot();await f.ctx.prefSnapshot();assert.equal(reads,2);assert.equal(f.eval('prefSnapshotBusy'),false);
});
test('same-millisecond emissions are coalesced without fabricating a later capturedAt',()=>{
 const f=fixture();const first=f.ctx.prefPublish(list());const second=f.ctx.prefPublish(list());assert.equal(first,second);assert.equal(f.posts.length,1);assert.equal(second.capturedAt,at);
});
test('health distinguishes observed login from connection unavailable without inferring auth from text',()=>{
 const login=fixture();login.ctx.location.pathname='/login';assert.equal(login.ctx.prefPublish(null,'network').sourceStatus,'blocked_auth');
 const down=fixture();down.ctx.ws.readyState=3;assert.equal(down.ctx.prefPublish(null,'Accesso richiesto').sourceStatus,'source_unavailable');
 assert.equal(fixture().ctx.prefPublish(list()).sourceStatus,'available');
});
test('HTTP401/403 attests blocked authentication until a successful native response',async()=>{
 for(const status of [401,403]){
  let fail=true;const f=fixture({nativeFetch:async()=>new Response(JSON.stringify({items:[],total:0}),{status:fail?status:200})});
  await assert.rejects(f.ctx.wlReq(''));assert.equal(f.ctx.prefPublish(null,'server').sourceStatus,'blocked_auth');
  fail=false;await f.ctx.wlReq('');f.ctx.prefClearSession();assert.equal(f.ctx.prefPublish(null,'other failure').sourceStatus,'source_unavailable');
 }
 const f=fixture({nativeFetch:async()=>new Response('error',{status:500})});await assert.rejects(f.ctx.wlReq(''));assert.equal(f.ctx.prefPublish(null,'auth word in error').sourceStatus,'source_unavailable');
});

test('a successful native read with unattested pagination enables only the observation fallback',async()=>{
 const f=fixture({nativeFetch:async()=>new Response(JSON.stringify({data:[{id:'000',name:'',type:'MANUAL'}]}))});
 const sample={...list(),completa:false,visibleSample:true};
 f.ctx.prefVisiblePanel=()=>sample;
 assert.equal(await f.ctx.prefListForObservation(),sample);
 await assert.rejects(f.ctx.prefUnGiro(),/fine paginazione/);
 f.ctx.prefLista=async()=>{throw Object.assign(Error('authentication required'),{stato:401});};
 f.ctx.prefVisiblePanel=()=>{throw Error('must not inspect DOM on auth failure');};
 await assert.rejects(f.ctx.prefListForObservation(),/authentication required/);
});
function nativePanelFixture(script){
 const begin=script.indexOf('  let prefPanelEpoch = 0, prefCatalogLoad = null;');
 const end=script.indexOf('  async function wlReq(',begin);
 assert.ok(begin>0 && end>begin);
 const rect=(top,bottom)=>({left:1300,right:1815,top,bottom,width:515,height:bottom-top});
 const element=(top,bottom)=>({nodeType:1,isConnected:true,parentElement:null,hidden:false,
  getClientRects:()=>[{}],getBoundingClientRect:()=>rect(top,bottom),
  closest(selector){return selector.startsWith('[hidden]') && this.hidden?this:null;},
  contains(other){return other===this;},getAttribute:()=>null});
 const items=Array.from({length:20},(_,i)=>Object.assign(element(60+i*30,80+i*30),{
  isin:'IE'+String(i).padStart(9,'0')+'0',innerText:'Instrument '+i,
  getAttribute(name){return name==='data-isin'?this.isin:null;}
 }));
 const heading=Object.assign(element(10,40),{innerText:'Preferiti'});
 const card=Object.assign(element(0,900),{forbidden:false,
  contains(other){return other===this||other===heading||items.includes(other);},
  querySelector(){return this.forbidden?{}:null;},querySelectorAll(selector){
   if(selector==='h1.typography.widgetTitle'||selector.startsWith('h1,h2,'))return [heading];
   if(selector==='[data-isin],a[href]')return items;
   return [];
  }});
 const cards=[card];
 const document={hidden:false,querySelectorAll(selector){
  if(selector==='.widget-container.widget-container--has-flush.widgetWatchlist')return cards;
  return []; // The observed page has no legacy .widgetContainer region.
 },getElementById:()=>null,elementFromPoint:()=>null}; // offscreen/pointer hit-test unavailable
 const ctx=vm.createContext({document,location:{origin:'https://app.traderepublic.com',pathname:'/boards/example'},window:{},
  prefSessionOK:()=>true,prefAuthBlocked:false,prefEmitterId:'test',prefAttested:null,prefLastSnapshot:null,
  prefLista:async()=>{},getComputedStyle:e=>e.style || {visibility:'visible',display:'block',opacity:1},
  innerWidth:1000,innerHeight:1000,URL,Date});
 vm.runInContext(script.slice(begin,end),ctx);
 return {ctx,card,cards,heading,items};
}
test('offscreen native widgetWatchlist yields an incomplete sample in both builds',()=>{
 for(const script of [source,iosSource]){
  const {ctx}=nativePanelFixture(script),sample=ctx.prefVisiblePanel();
  assert.ok(sample);assert.equal(sample.items.length,20);
  assert.equal(sample.visibleSample,true);assert.equal(sample.completa,false);
  assert.equal(sample.total,null);assert.equal(sample.pages,null);
  const diag=ctx.window.__trsortPrefPanelStatus();
  assert.equal(diag.version,'5.4.13');assert.equal(diag.stage,'visible_sample');
  assert.equal(diag.cardNodes,1);assert.equal(diag.members,20);
  assert.equal(JSON.stringify(diag).includes('IE000'),false); // diagnostics contain no identity
  ctx.document.hidden=true;
  assert.equal(ctx.prefVisiblePanel().items.length,20);
  assert.equal(ctx.window.__trsortPrefPanelStatus().pageHidden,true);
 }
});
test('native panel rejects hidden, detached, ambiguous and forbidden cards',()=>{
 for(const script of [source,iosSource]){
  const f=nativePanelFixture(script);
  f.card.hidden=true;assert.equal(f.ctx.prefVisiblePanel(),null);
  assert.equal(f.ctx.window.__trsortPrefPanelStatus().stage,'native_card_not_rendered');
  f.card.hidden=false;f.card.isConnected=false;assert.equal(f.ctx.prefVisiblePanel(),null);
  f.card.isConnected=true;f.card.style={visibility:'visible',display:'none',opacity:1};assert.equal(f.ctx.prefVisiblePanel(),null);
  delete f.card.style;f.card.parentElement={nodeType:1,parentElement:null,style:{visibility:'visible',display:'none',opacity:1}};
  assert.equal(f.ctx.prefVisiblePanel(),null);
  f.card.parentElement=null;
  f.cards.push(f.card);
  assert.equal(f.ctx.prefVisiblePanel(),null);
  assert.equal(f.ctx.window.__trsortPrefPanelStatus().stage,'ambiguous_native_cards');
  f.cards.pop();f.card.forbidden=true;assert.equal(f.ctx.prefVisiblePanel(),null);
  assert.equal(f.ctx.window.__trsortPrefPanelStatus().stage,'forbidden_widget');
  f.card.forbidden=false;f.heading.innerText='Screener';assert.equal(f.ctx.prefVisiblePanel(),null);
  assert.equal(f.ctx.window.__trsortPrefPanelStatus().stage,'native_title_not_exact');
  f.cards.pop();f.ctx.document.hidden=true;
  assert.equal(f.ctx.prefVisiblePanel(),null);
  assert.equal(f.ctx.window.__trsortPrefPanelStatus().stage,'generic_panel_hidden');
  f.ctx.location.pathname='/login';
  assert.equal(f.ctx.window.__trsortPrefPanelStatus().stage,'board_inactive');
  f.ctx.prefSessionOK=()=>false;
  assert.equal(f.ctx.window.__trsortPrefPanelStatus().stage,'session_unavailable');
 }
});
