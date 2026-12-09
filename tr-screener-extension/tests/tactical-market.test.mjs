import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {collect,quoteRow,historyRow,readProducts} from '../autorun/collect-market.mjs';

const day=86400000, asOf=Date.parse('2026-12-09T19:21:48Z'), isin='LU0411075020';
const home={exchangeId:'LSX',currency:{id:'EUR'},exchange:{id:'LSX'},open:true};
const prod={isin,name:'Xtrackers ShortDAX x2 Daily Swap UCITS ETF',currency:'EUR',direction:'short',leverage:2,
  productType:'ETF',sourceUrl:'https://example.test/issuer',sourceAsOf:'2026-12-09'};
const args=()=>({qualityId:'realtime',bid:{price:'0.461',size:48857,time:asOf-5000},ask:{price:'0.462',size:48857,time:asOf-4000}});
function chart(at=asOf){
  const current=Math.floor(at/day)*day;
  const aggregates=Array.from({length:190},(_,i)=>({time:current-(189-i)*day,open:'2.0',high:'2.5',low:'1.5',close:'2.10',adjValue:'2.10',volume:0})).filter(q=>![0,6].includes(new Date(q.time).getUTCDay()));
  return {resolution:day,aggregates};
}
test('verified EUR home-priced two-sided book retains actual native sizes, timestamps and venue',()=>{
  const q=quoteRow(isin,home,args(),asOf);assert.equal(q.bid,0.461);assert.equal(q.ask,0.462);assert.equal(q.askSize,48857);assert.equal(q.bidDepthEUR,0.461*48857);
  assert.equal(q.bidAt,asOf-5000);assert.equal(q.askAt,asOf-4000);assert.equal(q.exchange,'LSX');assert.equal(q.qualityId,'realtime');assert.equal(q.open,true);
});
test('closed, delayed, crossed, unpriced and stale sides cannot be used to signal',()=>{
  for(const [h,changes] of [
    [{...home,open:false},()=>{}], [{...home,currency:'USD'},()=>{}], [home,t=>t.qualityId='delayed'],
    [home,t=>t.ask.time=asOf+1], [home,t=>t.bid.time=asOf-120001], [home,t=>t.ask.time=asOf-60000], [home,t=>t.ask.size=0],
    [home,t=>t.ask.price='0.460'],[home,t=>t.exchangeId='TIB'],[home,t=>t.currencyId='JPY'],[home,t=>t.bid.price=null]
  ]){const q=args();changes(q);assert.throws(()=>quoteRow(isin,h,q,asOf));}
});
test('daily series stores native actual closes only after the daily bucket finishes',()=>{
  const c=chart();c.aggregates.at(-1).close='2.20';const r=historyRow(isin,home,c,asOf);
  assert.equal(r.lastDay,'2026-12-08');assert.deepEqual(r.bars.at(-1),['2026-12-08',2.10]);assert.equal(r.bars.length,c.aggregates.length-1);
  assert.equal(r.exchange,'LSX');assert.equal(r.currency,'EUR');assert.match(r.rawSha256,/^[a-f0-9]{64}$/);assert.equal(r.corporateActionsVerified,false);
});
test('future bars, wrong cadence, venue/currency mismatch and malformed OHLC are refused',()=>{
  for(const mutate of [c=>c.resolution=7*day,c=>c.currencyId='GBX',c=>c.exchangeId='MICX',c=>c.aggregates[0].high='0.1',c=>c.aggregates[1].time=c.aggregates[0].time,c=>c.aggregates.at(-1).time+=day]){
    const c=chart();mutate(c);assert.throws(()=>historyRow(isin,home,c,asOf));
  }
});
test('cohort requires actual leveraged funds, ISIN, direction, EUR and source',()=>{
  assert.equal(readProducts([prod])[0].signedLeverage,-2);for(const x of [{productType:'ETN'},{direction:'other'},{leverage:1},{currency:'USD'},{sourceUrl:''}])assert.throws(()=>readProducts([{...prod,...x}]));
  assert.throws(()=>readProducts([prod,prod]));
});
test('refresh keeps closed history cached, replaces the quote, and removes all live quotes on a transport failure',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-market-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let calls=[],now=asOf;
  const wire={ready:async()=>{},close(){},get:async req=>{calls.push(req.type);if(req.type==='homeInstrumentExchange')return home;if(req.type==='ticker'){const b=args();b.bid.time=now-3000;b.ask.time=now-2000;return b;}return chart(now);}};
  const run=()=>collect([prod],dir,{wireFactory:()=>wire,wall:()=>now});await run();assert.equal(calls.filter(s=>s==='aggregateHistoryLight').length,1);
  calls=[];now+=60000;await run();assert.deepEqual(calls,['homeInstrumentExchange','ticker']);
  calls=[];now+=day;await run();assert.equal(calls.filter(s=>s==='aggregateHistoryLight').length,1);
  await collect([prod],dir,{wireFactory(){throw new Error('test outage');},wall:()=>now+5000});
  const read=async n=>JSON.parse(await fs.readFile(path.join(dir,n),'utf8'));
  const [book,hist,status]=await Promise.all(['live.json','history.json','market-status.json'].map(read));
  assert.deepEqual(book.rows,{});assert.equal(hist.rows[isin].isin,isin);assert.equal(hist.rows[isin].receivedAt,now);
  assert.equal(book.generation,hist.generation);assert.equal(book.generation,status.generation);
  assert.ok(status.errors.global);
});

test('account route requires a fresh authenticated ISIN-specific EUR listing, before any public venue lookup',async()=>{
  const {accountRoute,listedVenue,sessionForQuote}=await import('../autorun/collect-market.mjs');
  const evidence={source:'authenticated_native_ticker_export',exchange:'TIB',currency:'EUR',asOf,requestId:isin+'.TIB'};
  const listing={isin,active:false,tradable:true,jurisdictions:{IT:{active:true}},listings:[{slug:'LSX',currencyId:'EUR',active:true},{slug:'TIB',currencyId:'EUR',active:true}]};
  assert.equal(accountRoute(isin,evidence,asOf+day).exchange,'TIB');
  for(const [row,now] of [[{...evidence,source:'public'},asOf],[{...evidence,exchange:'LSX'},asOf],[{...evidence,currency:'USD'},asOf],[evidence,asOf-1],[evidence,asOf+day+1]])assert.throws(()=>accountRoute(isin,row,now));
  const venue=listedVenue(isin,evidence,listing);assert.equal(venue.exchangeId,'TIB');
  for(const l of [{...listing,isin:'FR0010342592'},{...listing,jurisdictions:{IT:{active:false}}},{...listing,tradable:false},{...listing,sanctioned:true},{...listing,listings:listing.listings.slice(0,1)},{...listing,listings:[{slug:'TIB',active:true,currencyId:'USD'}]}])assert.throws(()=>listedVenue(isin,evidence,l));
  const bar={time:asOf-400000,close:'2.0'},chart={resolution:600000,expectedClosingTime:asOf+1000000,lastAggregateEndTime:bar.time,aggregates:[bar]};
  const home=sessionForQuote(venue,chart,args(),asOf);assert.equal(home.openBasis,'native_intraday_session_and_realtime_book');assert.equal(home.sessionLastBar,bar.time);assert.equal(home.routeEvidence,evidence);
  for(const patch of [{expectedClosingTime:asOf},{lastAggregateEndTime:asOf-900001},{aggregates:[]},{resolution:day},{aggregates:[{...bar,time:asOf+10}]}])assert.throws(()=>sessionForQuote(venue,{...chart,...patch},args(),asOf));
});
test('absent account route drops the old venue history and never substitutes the public home exchange',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-market-route-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  await fs.writeFile(path.join(dir,'history.json'),JSON.stringify({rows:{[isin]:historyRow(isin,home,chart(),asOf)}}));
  let calls=[];const wire={ready:async()=>{},close(){},get:async req=>{calls.push(req);throw Error('unexpected');}};
  const result=await collect([prod],dir,{wireFactory:()=>wire,wall:()=>asOf,accountVenues:{rows:{}}});
  assert.equal(result.histories,0);assert.equal(result.freshBooks,0);assert.deepEqual(calls,[]);
});
