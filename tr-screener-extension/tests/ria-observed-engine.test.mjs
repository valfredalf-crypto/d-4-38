import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const source = fs.readFileSync(process.argv[2] || new URL('../content.js', import.meta.url), 'utf8');
const read = (a,b) => source.slice(source.indexOf(a), source.indexOf(b,source.indexOf(a)));
const now = Date.parse('2026-12-09T15:00:00Z'), minute = 60000, id = 'DE000A0H08L5';
function fixture() {
  const box = { rowByIsin: new Map(), pgQuoteMetadata: new Map(), intraG: new Map(), changed: 0 };
  box.observedColumnsChanged = () => box.changed++;
  const api = vm.createContext(box);
  vm.runInContext(read('  const regCerca =', '\n') + '\n' +
    read('  function cryptoCurrencyEvidence(', '  async function cryptoFetchRow(') +
    read('  const observedTicks =', '  // Prezzo attuale e prezzo di N minuti prima vengono') +
    "const berGiorno=t=>Math.floor((t+3600000)/86400000); const regAperto=t=>(t+3600000)%86400000>=450*60000 && (t+3600000)%86400000<1380*60000;globalThis.result=(m,t)=>observedIntraday({isin:'"+id+"'},m,t);",api);
  return api;
}
function tick(api,t,p,ex='TIB',currency='EUR',received=t) {
  api.recordObservedTick(id,{currency,last:{time:t,price:p}},ex,received);
}
function graph(api,bars,step=minute,unit='EUR',ex='TIB') {
  const s=api.observedBarSeries(bars,step,now,ex,{currency:unit,conflict:false});
  api.intraG.set(id,{observed:s});
}

test('five trailing price returns with source, unrounded signs, both endpoints and expiry',()=>{
  const api=fixture(), windows=[15,20,60,90,120], prices=[80,125,99.99,100,50];
  graph(api,windows.map((w,i)=>({x:now-(w+1)*minute,c:prices[i]})).reverse().concat({x:now-minute,c:100}));
  for (const [i,w] of windows.entries()) {
    const z=api.result(w,now);
    assert.ok(Math.abs(z.v-(100/prices[i]-1)*100)<1e-10);
    assert.equal(z.pThen,prices[i]);assert.equal(z.tThen,now-w*minute);
    assert.equal(z.pNow,100);assert.equal(z.tNow,now);assert.equal(z.expiresAt,now+120001);
    assert.equal(z.ex,'TIB');assert.equal(z.currency,'EUR');
  }
});
test('only completed bars use their actual close time, including on old downloads',()=>{
  const api=fixture();
  graph(api,[{x:now-16*minute,c:50},{x:now-minute,c:100},{x:now-1000,c:900},{x:now+minute,c:2000}]);
  assert.equal(api.result(15,now).pNow,100);
  assert.equal(api.result(15,now+120000).v,100);
  assert.equal(api.result(15,now+120001).v,null);
  assert.equal(api.result(15,now-1).v,null);
});
test('reference is at or before target; lack of observations and out-of-tolerance anchors stay missing',()=>{
  const api=fixture();
  graph(api,[{x:now-18*minute-1,c:1},{x:now-16*minute+1,c:50},{x:now-minute,c:100}]);
  assert.equal(api.result(15,now).v,null);
  graph(api,[{x:now-18*minute,c:25},{x:now-16*minute+1,c:50},{x:now-minute,c:100}]);
  assert.equal(api.result(15,now).pThen,25);assert.equal(api.result(20,now).v,null);
});
test('tick-only returns never use bid, ask, receipt time or nonexistent trades',()=>{
  const api=fixture();tick(api,now-20*minute,90);tick(api,now,99);
  assert.ok(Math.abs(api.result(20,now).v-10)<1e-10);
  const old=api.changed;
  api.recordObservedTick(id,{currency:'EUR',bid:{price:1,time:now},ask:{price:2,time:now}},'TIB',now);
  tick(api,now-10*minute,500,'TIB','EUR',now);tick(api,now+1,500,'TIB','EUR',now);
  api.recordObservedTick(id,{currency:'EUR',last:{price:500}},'TIB',now);
  assert.equal(api.changed,old);assert.equal(api.result(20,now).pNow,99);
});
test('never mix last trades with chart closes even on the same quoted venue; a chart ratio needs one series only',()=>{
  for (const [venue,unit] of [['TIB','EUR'],['LSX','EUR'],['TIB','USD'],['TIB',null]]) {
    const api=fixture();graph(api,[{x:now-16*minute,c:100}],minute,unit,venue);tick(api,now,110);
    assert.equal(api.result(15,now).v,null);
  }
  const api=fixture();graph(api,[{x:now-16*minute,c:50},{x:now-minute,c:100}],minute,null);
  assert.equal(api.result(15,now).v,null);
  assert.equal(api.observedBarSeries([{x:now-minute,c:100}],minute,now,'TIB',{conflict:true}),null);
});
test('metadata must match venue; explicit quote currency conflict blocks a tick',()=>{
  const api=fixture();api.pgQuoteMetadata.set(id,{t:now-16*minute,payload:{exchangeId:'TIB',currency:{id:'EUR'}}});
  api.recordObservedTick(id,{last:{price:100,time:now-15*minute}},'TIB',now-15*minute);
  api.recordObservedTick(id,{last:{price:110,time:now}},'TIB',now);
  assert.equal(api.result(15,now).pNow,110);
  api.recordObservedTick(id,{currency:'USD',last:{price:9,time:now}},'TIB',now);
  api.recordObservedTick(id,{exchangeId:'LSX',currency:'EUR',last:{price:9,time:now}},'TIB',now);
  assert.equal(api.result(15,now).pNow,110);
});
test('target and current price must share session date even at rollover',()=>{
  const api=fixture(),midnight=Date.parse('2026-12-09T23:05:00Z');
  tick(api,midnight-15*minute,100);tick(api,midnight,115);
  assert.equal(api.result(15,midnight).v,null);
});
test('RIA collection discovers new candidates with zero ranked rows and rotates a bounded quota per view',()=>{
  const make=(prefix,n)=>Array.from({length:n},(_,i)=>({isin:prefix+String(i).padStart(10,'0')}));
  const views=[{rows:make('DE',180),view:[]},{rows:make('US',160),view:[]}];
  const api=vm.createContext({riaAperte:()=>views,baseRows:ast=>ast.rows,ISIN_RE:/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/,riaOk:()=>true});
  vm.runInContext(read('  const riaGraphCursor =','  async function intraGiro()'),api);
  const a=Array.from(api.riaGraphDiscovery(()=>true)), b=Array.from(api.riaGraphDiscovery(()=>true));
  assert.equal(a.length,8);assert.equal(b.length,8);assert.equal(a.filter(id=>id.startsWith('DE')).length,4);
  assert.equal(new Set([...a,...b]).size,16);
  let seen=0;assert.equal(api.riaGraphDiscovery(()=>{seen++;return false;}).length,0);assert.equal(seen,128);
  assert.match(source,/const probes = riaGraphDiscovery\(i => serve\(i, aperto \? 900000 : 3600000\)\)/);
  assert.match(source,/new Set\(\[\.\.\.probes, \.\.\.voglio, \.\.\.fuori\]\)\]\.slice\(0, 40\)/);
  assert.doesNotMatch(source,/data-column-id\^="obsR"/);
});
test('existing ticker and native 1-day chart intake feed RIA prices and exclude unrelated selector IDs',()=>{
  assert.match(source,/data-column-id\^="rz"/);
  assert.match(source,/recordObservedTick\(sub\.isin, ticker, sub\.exchange, observed\)/);
  assert.match(source,/observedBarSeries\(A, observedStep, fetched, A\.ex, A\.observedUnit\)/);
});


test('30 minutes, 12 elapsed hours across a closure and zero return when two real prices agree',()=>{
  const api=fixture(), at=Date.parse('2026-12-10T07:10:00Z');
  tick(api,at-721*minute,90); tick(api,at-30*minute,100); tick(api,at,100);
  assert.equal(api.result(30,at).v,0);
  const z=api.result(720,at); assert.ok(Math.abs(z.v-(100/90-1)*100)<1e-12);assert.equal(z.tThen,at-721*minute);
  assert.equal(api.result(720,at+120001).v,null);
  const gone=fixture(); tick(gone,at-723*minute,80);tick(gone,at,100);assert.equal(gone.result(720,at).v,null);
  const gap=fixture(); tick(gap,at-550*minute,100);tick(gap,at,110);assert.equal(gap.result(720,at).v,null);
});
test('historical chart backfill needs matching quote units, venue and completed non-empty bars',()=>{
  const api=fixture(), at=Date.parse('2026-12-10T07:10:00Z');
  vm.runInContext(read('  function observedNativeBars(', '  // grafico 1 giorno; la borsa usata'),api);
  function old(ex,ccy,volume,extra={}) {api.storeObservedHistory(id,ex,{exchangeId:ex,currency:ccy,resolution:minute,aggregates:[{time:at-721*minute,close:'50',volume,...extra}]},at);}
  const current=api.observedBarSeries([{x:at-minute,c:100}],minute,at,'TIB',{currency:'EUR'});api.intraG.set(id,{observed:current});
  old('TIB','EUR',0);assert.equal(api.result(720,at).v,null);
  old('TIB','EUR',12,{isCarryForward:true});assert.equal(api.result(720,at).v,null);
  old('LSX','EUR',12);assert.equal(api.result(720,at).v,null);
  old('TIB','USD',12);assert.equal(api.result(720,at).v,null);
  old('TIB','EUR',12);assert.equal(api.result(720,at).v,100);
  assert.match(source,/observedBarSeries\(A, observedStep/);assert.match(source,/storeObservedHistory\(i, ex, a/);
});
test('a chart carry-forward during a closed TIB session is excluded',()=>{
  const api=fixture(),at=Date.parse('2026-12-10T14:00:00Z');
  const bars=[{x:at-721*minute,c:100},{x:at-minute,c:103}];
  const s=api.observedBarSeries(bars,minute,at,'TIB',{currency:'EUR'});api.intraG.set(id,{observed:s});
  assert.equal(api.result(720,at).v,null);
});

test('12 hours is elapsed UTC time across a change of offset, never twelve wall-clock labels',()=>{
  const api=fixture(), at=Date.parse('2026-10-25T10:00:00+01:00');
  const reference=Date.parse('2026-10-24T23:00:00+02:00');
  tick(api,reference,80,'LSX');tick(api,at,100,'LSX');
  const z=api.result(720,at);assert.equal(z.tThen,reference);assert.equal(z.tNow-z.tThen,720*minute);assert.equal(z.v,25);
});
test('full-universe native 1d charts can supply fresh 30/60/120-minute closes, but 10-minute bars cannot manufacture a 15-minute move',()=>{
  const api=fixture(), at=Date.parse('2026-12-09T17:10:30Z');
  vm.runInContext(read('  function observedNativeBars(', '  // grafico 1 giorno; la borsa usata')+
    ';this.feedDay=(r,at)=>storeObservedHistory("'+id+'","TIB",r,at,observedDayHistory);',api);
  const aggregates=Array.from({length:14},(_,i)=>({time:at-30000-(14-i)*10*minute,close:90+i*.2,volume:2}));
  const pack={exchangeId:'TIB',resolution:10*minute,aggregates};
  api.feedDay(pack,at);assert.equal(api.result(30,at).v,null);
  api.feedDay({...pack,currency:'EUR'},at);
  for (const minutes of [30,60,120]){
    const z=api.result(minutes,at);
    assert.equal(z.tNow,at-30000);assert.equal(z.tNow-z.tThen,minutes*minute);
    assert.equal(z.v,100*(aggregates.at(-1).close/aggregates.at(-1-minutes/10).close-1));
  }
  assert.equal(api.result(15,at).v,null);assert.equal(api.result(30,at+90001).v,null);
  tick(api,at+90001,200);assert.equal(api.result(30,at+90001).v,null,'a newer last trade cannot be mixed with native chart closes');
  assert.match(source,/storeObservedHistory\(i, ex, a, Date.now\(\), observedDayHistory\)/);
});
test('an older closing bar has a cadence-limited, time-stamped display-only return for exact horizons, never a live rank or 15-minute proxy',()=>{
 const api=fixture(), at=now+120001;
 const bars=[{x:now-31*minute,c:100},{x:now-16*minute,c:100},{x:now-minute,c:103}];
 graph(api,bars);
 const z=api.result(30,at);assert.equal(z.v,null);assert.ok(Math.abs(z.delayed.v-3)<1e-10);
 assert.equal(z.delayed.tNow,now);assert.equal(z.delayed.tThen,now-30*minute);assert.equal(z.delayed.expiresAt,now+3*minute+1);
 assert.equal(api.result(15,at).delayed.tThen,now-15*minute);assert.equal(api.result(15,at).v,null);assert.equal(api.result(30,now+3*minute+1).delayed,undefined);
 const loose=fixture();graph(loose,[{x:now-32*minute,c:101},{x:now-minute,c:103}]);assert.equal(loose.result(30,at).delayed,undefined);
});
test('a cold native 1d response may use subsequently verified same-venue currency, without moving observation timestamps',()=>{
 const api=fixture();vm.runInContext(read('  function observedNativeBars(', '  // grafico 1 giorno; la borsa usata')+
   ';this.feed=(r,at)=>storeObservedHistory("'+id+'","TIB",r,at,observedDayHistory);',api);
 const r={resolution:minute,aggregates:[{time:now-31*minute,close:'100'},{time:now-minute,close:'104'}]};
 api.feed(r,now);assert.equal(api.result(30,now).v,null);
 api.pgQuoteMetadata.set(id,{t:now+1000,payload:{exchangeId:'LSX',currencyId:'EUR'}});assert.equal(api.result(30,now+1000).v,null);
 api.pgQuoteMetadata.set(id,{t:now+2000,payload:{exchangeId:'TIB',currencyId:'EUR'}});
 const z=api.result(30,now+2000);assert.ok(Math.abs(z.v-4)<1e-10);assert.equal(z.tNow,now);assert.equal(z.expiresAt,now+120001);
});

test('10-minute bars carry a separate exact as-of result for at most 12 minutes, 15-minute bars for at most 17 minutes',()=>{
 for(const barMinutes of [10,15]){
   const api=fixture(), step=barMinutes*minute, limit=step+120000;
   graph(api,[{x:now-step-30*minute,c:100},{x:now-step,c:104}],step);
   assert.equal(api.result(30,now+120000).delayed,undefined);
   const report=api.result(30,now+limit);assert.equal(report.v,null);assert.ok(Math.abs(report.delayed.v-4)<1e-10);
   assert.equal(report.delayed.sourceStepMs,step);assert.equal(report.delayed.maxAgeMs,limit);
   assert.equal(report.delayed.expiresAt,now+limit+1);assert.equal(api.result(30,now+limit+1).delayed,undefined);
 }
});

test('market-only diagnostics separate unknown volume, actual zeros and explicit synthetic flags for each asset class',()=>{
 const api=fixture();vm.runInContext(read('  function observedNativeBars(', '  // grafico 1 giorno; la borsa usata')+
   ';this.getSample=t=>observedMarketSamples.get(t);',api);
 api.rowByIsin.set(id,{isin:id});api.isEtfR=()=>false;
 api.observeChartSample(id,'TIB',{resolution:600000,aggregates:[{volume:'0',open:'10',close:'12'},{volume:null,tradeCount:0},{isCarryForward:true}]},now,{currency:'EUR',conflict:false});
 const x=api.getSample('azione');assert.equal(x.zeroVolume,1);assert.equal(x.zeroVolumeWithPriceRange,1);
 assert.equal(x.zeroTrades,1);assert.equal(x.markedSynthetic,1);assert.equal(x.recentBars[1].volume,null);
});

test('moving native zero-volume OHLC bars survive while synthetic, unconfirmed flat and zero-count bars do not', () => {
  const api=fixture();
  vm.runInContext(read('  function observedNativeBars(', '  // grafico 1 giorno; la borsa usata'),api);
  const a={time:now-600000,open:'322.85',high:'323.05',low:'322.6',close:'322.95',volume:0};
  const b={...a,open:'322.95',high:'322.95',low:'322.95'};
  const bars=api.observedNativeBars({aggregates:[a,b,{...b,tradeCount:1},{...a,isSynthetic:true},{...a,isCarryForward:true},{...a,tradeCount:0}]});
  assert.deepEqual(Array.from(bars,x=>x.empty),[false,true,false,true,true,true]);
});
test('recent native bid/ask midpoints stay separate from trades and expose the two market timestamps', () => {
  const api=fixture(),t=now-15*minute;
  const mid=(at,bid,ask,dt=0,extra={})=>api.recordObservedMid(id,{bid:{},ask:{},...extra},'LSX','EUR',bid,ask,at,at+dt,at+dt);
  mid(t,98,102);
  tick(api,now,200,'LSX'); assert.equal(api.result(15,now).v,null);
  mid(now,108,112,4000); mid(now,114,112);mid(now,108,112,0,{isin:'US0378331005'});
  assert.equal(api.result(15,now+4000).v,null);
  mid(now,108,112);
  const z=api.result(15,now); assert.ok(Math.abs(z.v-10)<1e-8);
  assert.equal(z.source,'punto medio denaro/lettera TR');assert.equal(z.tThen,t);assert.equal(z.tNow,now);
});
test('closed sessions use the latest exact native pair with a different status, cut off after four days',()=>{
  const api=fixture();const latest=now-10*minute;
  graph(api,[{x:latest-60*minute-minute,c:100},{x:latest-minute,c:105},{x:now-minute,c:200}]);
  const z=api.result(60,now+3600000);
  assert.equal(z.v,null);assert.equal(z.delayed,undefined);assert.equal(z.lastVerified.tNow,latest);
  assert.equal(z.lastVerified.tThen,latest-60*minute);assert.equal(z.lastVerified.status,'last_verified');
  assert.equal(api.result(60,latest+4*86400000+1).lastVerified,undefined);
});
test('unverified TIB falls back to the native home venue with matching unit even if TIB returned a full chart',async()=>{
  const api=fixture(), requests=[];
  vm.runInContext(read('  function observedNativeBars(', '  const usaIntra ='),api);
  api.intraEx=new Map();
  const bars=Array.from({length:10},(_,i)=>({time:now-900000*(10-i),open:100,close:102,high:103,low:99,volume:0}));
  api.q=async req=>{
    requests.push(req);
    return req.type==='homeInstrumentExchange'?{exchangeId:'LSX',currency:{id:'EUR'}}:
      {resolution:900000,aggregates:bars};
  };
  const out=await api.intraAggr(id);assert.equal(out.ex,'LSX');assert.equal(out.observedUnit.currency,'EUR');
  assert.deepEqual(requests.slice(0,3).map(x=>x.id),[id+'.TIB',id,id+'.LSX']);assert.equal(api.intraEx.get(id),'LSX');
  requests.length=0;await api.intraAggr(id);assert.equal(requests[0].id,id+'.LSX');
  assert.equal(requests.filter(x=>x.type==='homeInstrumentExchange').length,0);
});
