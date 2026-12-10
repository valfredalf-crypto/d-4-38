import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';

const content = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
function section(start, end) {
  const offset = content.indexOf(start), endpoint = content.indexOf(end, offset);
  assert.ok(offset >= 0 && endpoint > offset, start);
  return content.slice(offset, endpoint);
}
const feed = section('  const recentFeedBase =', '  function pruneObserved');
const boardScope = section('  const ALG_LEGACY_BOARD_PATHS=', '  let algLastBoardPath;');
const choose = section('  function observedIntraday(row, minutes', '  function observedIntradayNative');
const streams = section('  async function algReadLimited(', '  async function algReadAsset(');
const board = '/boards/cdbb92c0-93ba-41cc-bb23-518c7a279cab';
const captured = '2026-12-09T18:36:34.689Z', now = Date.parse(captured);
const day = 86400000;

// SAP on Xetra, via Yahoo Finance's five-minute candles (2026-12-09).
const stockIsin = 'DE0007164600';
const sap = {
  source:'Yahoo Finance', exchange:'XETR', currency:'EUR', kind:'stock', latestBarAt:1796833800000, resolutionMs:300000,
  observed:{15:{fromAt:1796832900000,fromPrice:192.84,toAt:1796833800000,toPrice:193.08,changePct:0.12445551}}
};
// LS Exchange instrument 44039, chart series intraday, quotetype=mid, SHA-256
// 665963f93ab9a85d19c439232e96db1f306e9651101edf93f39cd213e4c34d65.
const etfIsin = 'IE00B4L5Y983';
const msci = {
  source:'LS Exchange',exchange:'LSX',currency:'EUR',kind:'etf',basis:'mid',latestBarAt:1796841360000,resolutionMs:60000,
  observed:{720:{fromAt:1796798160000,fromPrice:127.73,toAt:1796841360000,toPrice:128.255,changePct:0.41102325}}
};
function data(rows = {[stockIsin]:sap,[etfIsin]:msci}) { return {schema:1,asOf:captured,basis:'completed_bar_close',rows}; }
function packet(obj=data()) {
  const bytes=new TextEncoder().encode(JSON.stringify(obj)), sha256=createHash('sha256').update(bytes).digest('hex');
  return {bytes:bytes.buffer,index:{schema:1,asOf:obj.asOf,size:bytes.byteLength,count:Object.keys(obj.rows).length,sha256,file:'recent-'+sha256.slice(0,12)+'.json'}};
}
function engine({index, response, cache, path=board, hidden=false}={}) {
  const calls={http:[],index:[],store:[],adoptions:0}, time={now};
  const context = {
    Date:class extends Date {static now(){return time.now;}},Object,ArrayBuffer,Uint8Array,TextDecoder,crypto:webcrypto,Response,Blob,DecompressionStream,atob,
    document:{hidden,querySelectorAll:()=>[],querySelector:selector=>selector==='.widgetScreener'&&path===board?{}:null},location:{pathname:path},observedColumnsChanged(){calls.adoptions++;},
    async algReadAsset(url){calls.index.push(url);return typeof index==='function'?index(url):index;},
    async fetch(url,options){calls.http.push({url,options});return response(url);},
    async algStore(key,...values){if(values.length)calls.store.push({key,value:values[0]});else return cache;}
  };
  const api=runInNewContext(boardScope+streams+feed+
    '({recentFileDescriptor,recentReadBuffer,recentExchangeSample,recentFeedRefresh,recentReadVersion,recentAdopt})',context);
  return {api,calls,time,load(rows) { api.recentAdopt(packet(data(rows)).index,rows); }};
}

test('replays authentic Xetra stock closes and LSX ETF midpoints from exact pairs in euros',()=>{
  const {api,load}=engine();load(data().rows);
  for(const [isin,minutes,ref] of [[stockIsin,15,sap],[etfIsin,720,msci]]){
    const sample=api.recentExchangeSample({isin},minutes,now), pair=ref.observed[minutes];
    assert.ok(sample);assert.equal(sample.pNow,pair.toPrice);assert.equal(sample.pThen,pair.fromPrice);
    assert.equal(sample.tNow-sample.tThen,60000*minutes);assert.equal(sample.tNow,pair.toAt);assert.equal(sample.sourceStepMs,ref.resolutionMs);
    assert.equal(sample.ex,ref.exchange);assert.equal(sample.currency,'EUR');assert.equal(sample.status,'last_verified');
    assert.match(sample.source,isin===stockIsin?/Yahoo Finance.*5 min/:/LS Exchange.*medio denaro\/lettera/);
    const exact=100*(pair.toPrice/pair.fromPrice-1);assert.equal(sample.v,exact);
    assert.ok(Math.abs(sample.v-pair.changePct)<1e-8);
  }
  assert.equal(api.recentExchangeSample({isin:stockIsin},720,now),null);
  assert.equal(api.recentExchangeSample({isin:etfIsin},15,now),null);
});

test('rejects future, stale, unaligned, mismatched and inaccurate observations at source precision',()=>{
  function sample(update=()=>{}, at=now){
    const ref=structuredClone(sap);update(ref,ref.observed[15]);const model=engine();model.load({[stockIsin]:ref});
    return model.api.recentExchangeSample({id:stockIsin},15,at);
  }
  assert.equal(sample(undefined,now-1),null);
  assert.equal(sample(undefined,sap.latestBarAt+4*day+1),null);
  assert.equal(sample(undefined,now+4*day+1),null);
  for(const change of [
    r=>r.kind='crypto',r=>r.currency='USD',r=>r.source='Unverified',r=>r.exchange='NASDAQ',
    (r,p)=>p.currency='USD',(r,p)=>p.source='LS Exchange',(r,p)=>p.resolutionMs=900000,
    (r,p)=>p.basis='mid',(r,p)=>p.latestBarAt=now+1,(r,p)=>p.latestBarAt=p.toAt-1,
    (r,p)=>p.latestBarAt=p.toAt+1800001,(r,p)=>p.fromAt-=60000,(r,p)=>{p.fromAt++;p.toAt++;r.latestBarAt++;},
    (r,p)=>p.fromPrice=0,(r,p)=>p.toPrice=Infinity,(r,p)=>p.changePct=NaN,(r,p)=>p.changePct+=0.00002
  ]) assert.equal(sample(change),null,change.toString());
  assert.ok(sample((r,p)=>p.changePct+=0.000001));
});

test('verifies index constraints, SHA-256, canonical byte length, count, basis and time before adoption',async()=>{
  const {api}=engine(), p=packet();
  assert.equal(api.recentFileDescriptor(p.index,now),true);
  assert.equal(api.recentFileDescriptor(p.index,now+4*day),true);
  for(const [key,value] of Object.entries({schema:2,asOf:'bad',sha256:'f'.repeat(63),file:'other.json',size:16777217,count:40001})){
    assert.equal(api.recentFileDescriptor({...p.index,[key]:value},now),false,key);
  }
  for(const invalid of [{count:0},{size:0},{count:1.2},{sha256:p.index.sha256.toUpperCase()}])assert.equal(api.recentFileDescriptor({...p.index,...invalid},now),false);
  assert.equal(api.recentFileDescriptor(p.index,now-1),false);assert.equal(api.recentFileDescriptor(p.index,now+4*day+1),false);
  const rows=await api.recentReadBuffer(p.bytes,p.index);assert.equal(rows[stockIsin].exchange,'XETR');
  await assert.rejects(api.recentReadBuffer(p.bytes.slice(1),p.index),/dimensione/);
  const bad=p.bytes.slice(0);new Uint8Array(bad)[4]^=1;await assert.rejects(api.recentReadBuffer(bad,p.index),/impronta/);
  await assert.rejects(api.recentReadBuffer(p.bytes,{...p.index,count:3}),/schema/);
  await assert.rejects(api.recentReadBuffer(p.bytes,{...p.index,asOf:'2025-01-01'}),/schema/);
  const wrong=packet({...data(),basis:'live_quote'});await assert.rejects(api.recentReadBuffer(wrong.bytes,wrong.index),/schema/);
});

test('limits compressed and uncompressed bytes, refreshes once and keeps the last verified snapshot after failure',async()=>{
  const p=packet(), zipped=JSON.stringify({algstoGzip:gzipSync(new Uint8Array(p.bytes)).toString('base64')});
  const fixture=engine({index:p.index,response:()=>new Response(zipped)}),{api,calls,time}=fixture;
  await Promise.all([api.recentFeedRefresh(),api.recentFeedRefresh()]);
  assert.equal(calls.http.length,1);assert.equal(calls.http[0].options.credentials,'omit');
  assert.equal(calls.store.length,1);assert.equal(calls.adoptions,1);
  assert.equal(api.recentExchangeSample({isin:stockIsin},15,now).pNow,193.08);
  await api.recentFeedRefresh();assert.equal(calls.index.length,1);
  time.now+=5*60000;await api.recentFeedRefresh();assert.equal(calls.index.filter(u=>u.includes('/slots/')).length,2);assert.equal(calls.http.length,1);
  const newer={...p.index,asOf:new Date(now+5*60000).toISOString(),sha256:'a'.repeat(64),file:'recent-aaaaaaaaaaaa.json'};
  const f=engine({index:newer,response:()=>new Response(p.bytes),cache:{index:p.index,bytes:p.bytes}});f.time.now+=5*60000;
  await f.api.recentFeedRefresh();assert.equal(f.calls.adoptions,1);assert.equal(f.calls.store.length,0);
  assert.ok(f.api.recentExchangeSample({isin:etfIsin},720,f.time.now));
  const excessive=engine({index:p.index,response:()=>new Response('x'.repeat(Math.ceil(p.index.size*1.5)+513))});
  await assert.rejects(excessive.api.recentReadVersion('https://example.test/',now),/dimensione/);
  const expanded=JSON.stringify({algstoGzip:gzipSync(Buffer.alloc(p.index.size+1)).toString('base64')});
  const bomb=engine({index:p.index,response:()=>new Response(expanded)});
  await assert.rejects(bomb.api.recentReadVersion('https://example.test/',now),/dimensione/);
  for(const path of [board,'/boards/5d7ffb97-f5c7-410c-a4f3-849f5b789040/']){
    const active=engine({index:p.index,response:()=>new Response(p.bytes),path});await active.api.recentFeedRefresh();assert.equal(active.calls.adoptions,1);
  }
  for(const env of [{path:'/other'},{hidden:true}]){
    const inactive=engine({index:p.index,response:()=>new Response(p.bytes),...env});await inactive.api.recentFeedRefresh();assert.equal(inactive.calls.index.length,0);
  }
});

test('live broker data takes priority, stale broker and external pairs compete by time, verified pairs never become live',()=>{
  const verified=engine();verified.load(data().rows);
  const external=verified.api.recentExchangeSample({isin:etfIsin},720,now);
  let native, count=0;
  const resolve=runInNewContext(choose+'observedIntraday',{
    observedIntradayNative:()=>native,recentExchangeSample(...args){count++;return verified.api.recentExchangeSample(...args);}
  });
  const result=()=>resolve({isin:etfIsin},720,now);
  native={v:2,tNow:external.tNow-1};assert.equal(result(),native);assert.equal(count,0);
  for(const key of ['delayed','lastVerified']){
    for(const delta of [-1000,0,1000]){
      native={v:null,why:'Osservazione non live',[key]:{...external,tNow:external.tNow+delta,source:'TR'}};
      const value=result();assert.equal(value.v,null);
      if(delta<0)assert.match(value.lastVerified.source,/LS Exchange/);else assert.equal(value,native);
    }
  }
  native={v:null,why:'quotazione assente'};
  assert.equal(result().lastVerified.tNow,msci.latestBarAt);
  assert.equal(resolve({isin:stockIsin},720,now),native);
});

test('current slot survives a negatively cached initially missing pointer; past slot and stable remain available',async()=>{
  const past=packet({...data(),asOf:'2026-12-09T18:24:00.000Z'}), latest=packet();
  let published=false;
  const fixture=engine({index:u=>{
    if(u.includes('slots/20261209T1830Z.json')) {
      if(!published || !u.includes('?retry='))throw Error('HTTP 404 cached');
      return latest.index;
    }
    if(u.includes('slots/20261209T1800Z.json')||u.endsWith('index.json'))return past.index;
    throw Error('unexpected URL '+u);
  }, response:u=>new Response(u.endsWith(latest.index.file)?latest.bytes:past.bytes)});
  await fixture.api.recentFeedRefresh();
  assert.equal(fixture.calls.adoptions,1);
  assert.match(fixture.calls.index[0],/1830Z\.json$/);
  assert.match(fixture.calls.index[1],/1800Z\.json$/);
  assert.match(fixture.calls.index[2],/index\.json$/);
  published=true;fixture.time.now+=60000;await fixture.api.recentFeedRefresh();
  assert.equal(fixture.calls.adoptions,2);assert.match(fixture.calls.index.at(-1),/1830Z\.json\?retry=\d+$/);
});
test('does not request an imminent slot before grace or accept an index belonging to another half hour',async()=>{
  const wrong=packet({...data(),asOf:'2026-12-09T18:05:00.000Z'});
  const fixture=engine({index:u=>wrong.index,response:()=>new Response(wrong.bytes)});
  fixture.time.now=Date.parse('2026-12-09T18:30:01Z');
  await fixture.api.recentFeedRefresh();
  assert.ok(fixture.calls.index.every(u=>!u.includes('slots/20261209T1830Z')));
  await assert.rejects(fixture.api.recentReadVersion('https://example.test/',now,Date.parse('2026-12-09T18:30:00Z')),/altra mezz’ora/);
  fixture.time.now=Date.parse('2026-12-09T18:33:01Z');await fixture.api.recentFeedRefresh();
  assert.ok(fixture.calls.index.some(u=>u.includes('slots/20261209T1830Z')));
  assert.equal(fixture.calls.adoptions,1);
});
