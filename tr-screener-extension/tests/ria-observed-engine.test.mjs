import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const source = fs.readFileSync(process.argv[2] || new URL('../content.js', import.meta.url), 'utf8');
const read = (a,b) => source.slice(source.indexOf(a), source.indexOf(b,source.indexOf(a)));
const now = Date.parse('2026-12-09T15:00:00Z'), minute = 60000, id = 'DE000A0H08L5';
function fixture() {
  const box = { pgQuoteMetadata: new Map(), intraG: new Map(), changed: 0 };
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
  assert.match(source,/const probes = aperto \? riaGraphDiscovery/);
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
