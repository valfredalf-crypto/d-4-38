import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {brokerSample,observedMove,portfolioPosition,runObservedLeverage,
  validObservedEvidence,OBSERVED_LIMITS} from '../autorun/observed-leverage-monitor.mjs';
import {observedLeverageNotice,sendSignal,fingerprint} from '../autorun/tr-push.mjs';

const productFile=fileURLToPath(new URL('../autorun/tactical-products.json',import.meta.url));
const products=JSON.parse(await fs.readFile(productFile,'utf8'));
const product=products[0],id=product.isin;
const minute=60000;
const at=Date.now();
const quote=(bid,stamp,patch={})=>{
  const ask=bid*1.0005;
  return {isin:id,exchange:'TIB',currency:'EUR',requestId:id+'.TIB',source:'Trade Republic ticker',
    quality:'realtime',qualityId:'realtime',marketOpen:true,open:true,openBasis:'native_intraday_session_and_realtime_book',
    sessionClose:stamp+3600000,rawSha256:Math.round(stamp).toString(16).padStart(64,'a').slice(-64),
    bid,ask,bidSize:1000,askSize:1000,bidDepthEUR:bid*1000,askDepthEUR:ask*1000,
    bidAt:stamp-200,askAt:stamp-100,receivedAt:stamp,...patch};
};
const venue=(now)=>({schema:1,rows:{[id]:{isin:id,exchange:'TIB',currency:'EUR',source:'authenticated_native_ticker_export',requestId:id+'.TIB',asOf:now-60000}}});
const accountContext='fixture-account-context-1234';
const portfolio=(now,rows=[])=>({source:{kind:'trade-republic-session',method:'passive_visible_dom',scope:'brokerage_visible_panel',
  portfolioWidgetComplete:true,collectedAt:now-1000,accountContext},positions:rows,captureErrors:[],
  cashEUR:6000,cashObservedAt:now-1000,cashAccountContext:accountContext});
const sample=(bid,stamp)=>brokerSample(product,quote(bid,stamp),venue(stamp),stamp+1000).sample;

test('real EUR book, account venue, freshness, spread and depth must all pass',()=>{
  const q=quote(100,at-1000);
  assert.ok(brokerSample(product,q,venue(at),at).sample);
  for(const changed of [
    {...q,exchange:'LSX',requestId:id+'.LSX'},
    {...q,currency:'USD'},
    {...q,source:'external'},
    {...q,ask:q.bid*1.003,askDepthEUR:q.bid*1.003*q.askSize},
    {...q,bidDepthEUR:9000,bidSize:90},
    {...q,bidAt:at-OBSERVED_LIMITS.quoteAgeMs},
    {...q,openBasis:'public_home_exchange_status'},
    {...q,sessionClose:at+60000},
  ])assert.equal(brokerSample(product,changed,venue(at),at).sample,undefined);
  assert.equal(brokerSample(product,q,venue(at-86400000),at).reason,'route_expired');
  assert.equal(brokerSample({...product,productType:'ETN'},q,venue(at),at).reason,'product_unverified');
});

test('three distinct observations over five minutes detect only executable rise, with no intermediate dip',()=>{
  const rows=[sample(100,at-6*minute),sample(101,at-3*minute),sample(101.1,at-1000)];
  const result=observedMove(product,rows,portfolioPosition(portfolio(at),id,at),at);
  assert.equal(result.signal?.side,'rise');assert.equal(result.signal?.action,'consider_entry');
  assert.ok(result.signal.changePct>=.8);assert.ok(validObservedEvidence(result.signal,at));
  assert.match(observedLeverageNotice(result.signal,at).title,/valuta ingresso/);
  assert.equal(observedMove(product,rows.slice(1),{status:'absent'},at).signal,undefined);
  const dip=[rows[0],sample(99.5,at-3*minute),rows[2]];
  assert.equal(observedMove(product,dip,{status:'absent'},at).signal,undefined);
  const spike=[rows[0],sample(100.4,at-3*minute),rows[2]];
  assert.equal(observedMove(product,spike,{status:'absent',entryFunded:true,portfolioAt:at-1000,cashObservedAt:at-1000},at).signal,undefined);
  const tooClose=[rows[0],sample(101,at-3*minute),sample(101.05,at-50000),rows[2]];
  assert.equal(observedMove(product,tooClose,{status:'absent',entryFunded:true,portfolioAt:at-1000,cashObservedAt:at-1000},at).signal,undefined);
  assert.equal(observedMove(product,rows,{status:'unverified'},at).signal?.action,'price_only');
  const noCash=portfolio(at);noCash.cashObservedAt=at-6*minute;
  assert.equal(observedMove(product,rows,portfolioPosition(noCash,id,at),at).signal.action,'price_only');
  const littleCash=portfolio(at);littleCash.cashEUR=5000;
  assert.equal(observedMove(product,rows,portfolioPosition(littleCash,id,at),at).signal.action,'price_only');
  const wrongAccount=portfolio(at);wrongAccount.cashAccountContext='other-account-context-1234';
  assert.equal(observedMove(product,rows,portfolioPosition(wrongAccount,id,at),at).signal.action,'price_only');
  const shallowFirst={...rows[0],askSize:200,askDepthEUR:rows[0].ask*200};
  assert.equal(observedMove(product,[shallowFirst,...rows.slice(1)],portfolioPosition(portfolio(at),id,at),at).signal,undefined);
  assert.equal(validObservedEvidence({...result.signal,changePct:Infinity},at),false);
  assert.equal(observedMove(product,[sample(100,at-6*minute),sample(200,at-3*minute),sample(200,at-1000)],
    portfolioPosition(portfolio(at),id,at),at).reason,'jump_unverified');
});

test('decline needs two confirmed readings; exit needs fresh exact holding and executable depth',()=>{
  const rows=[sample(100,at-6*minute),sample(99.1,at-3*minute),sample(99,at-1000)];
  const held=portfolioPosition(portfolio(at,[{id,marketValueEUR:1000,quantity:10,quantityObservedAt:at-1000}]),id,at);
  const move=observedMove(product,rows,held,at).signal;
  assert.equal(move?.side,'fall');assert.equal(move?.action,'consider_exit');
  assert.match(observedLeverageNotice(move,at).title,/valuta uscita/);
  assert.ok(validObservedEvidence(move,at));
  assert.equal(observedMove(product,[rows[0],sample(99.8,at-3*minute),rows[2]],held,at).signal,undefined);
  assert.equal(observedMove(product,rows,{status:'unverified'},at).signal.action,'price_only');
  assert.equal(observedMove(product,rows,{...held,quantity:500},at).signal.action,'price_only');
  assert.equal(portfolioPosition(portfolio(at-6*minute,[{id,marketValueEUR:1000,quantity:10,quantityObservedAt:at-6*minute}]),id,at).status,'unverified');
  assert.equal(portfolioPosition(portfolio(at,[{id,marketValueEUR:1000,quantity:10}]),id,at).status,'unverified');
  assert.equal(portfolioPosition(portfolio(at,[{id:'LU0252634308',marketValueEUR:1000,quantity:10}]),id,at).status,'unverified');
  const retracement=[sample(100,at-6*minute),sample(101.2,at-4*minute),sample(100.5,at-2*minute),sample(100.5,at-1000)];
  const watch=observedMove(product,retracement,held,at).signal;
  assert.equal(watch.action,'price_only');assert.equal(watch.movementBasis,'peak_retracement');
  assert.match(observedLeverageNotice(watch,at).title,/Arretramento dal massimo/);
  const tooClose=[sample(100,at-6*minute),sample(99.1,at-3*minute),sample(99.1,at-50000),rows[2]];
  assert.equal(observedMove(product,tooClose,held,at).signal,undefined);
});

test('monitor stores samples, upgrades price-only after fresh funding, and suppresses duplicates',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'observed-leverage-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'push'),data=path.join(root,'data','cache','tactical');await fs.mkdir(data,{recursive:true});
  const portfolioPath=path.join(dir,'portfolio.json');const deliveries=[];
  const send=async({observedLeverage})=>{deliveries.push(observedLeverage.action);return {status:'accepted_by_push_service',sent:1};};
  const points=[[100,at-6*minute],[101,at-3*minute],[101.1,at-1000],[101.2,at+minute],[101.3,at+2*minute]];
  for(const [index,[bid,stamp]] of points.entries()){
    const asOf=stamp+1000,q=quote(bid,stamp);
    const snapshot=portfolio(asOf);if(index<3)snapshot.cashObservedAt=asOf-6*minute;
    await Promise.all([
      fs.writeFile(path.join(data,'account-venues.json'),JSON.stringify(venue(asOf))),
      fs.writeFile(path.join(data,'live.json'),JSON.stringify({schema:1,generation:stamp,asOfMs:asOf,rows:{[id]:q}})),
      fs.writeFile(path.join(data,'market-status.json'),JSON.stringify({schema:1,generation:stamp,asOfMs:asOf,requested:13})),
      fs.writeFile(portfolioPath,JSON.stringify(snapshot))
    ]);
    const status=await runObservedLeverage({notify:true,asOf,root,data,products:productFile,portfolioPath,send,now:()=>asOf});
    if(index<2)assert.equal(status.eligible,0);
    if(index===2){assert.equal(status.sent,1);assert.equal(status.priceOnly,1);}
    if(index===3){assert.equal(status.sent,1);assert.equal(status.actionable,1);}
    if(index===4)assert.equal(status.suppressed,1);
  }
  assert.deepEqual(deliveries,['price_only','consider_entry']);
  const persisted=JSON.parse(await fs.readFile(path.join(data,'observed-leverage-state.json'),'utf8'));
  assert.equal(persisted.rows[id].length,5);assert.equal(Object.keys(persisted.receipts).length,2);
  assert.equal(JSON.parse(await fs.readFile(path.join(data,'observed-leverage-status.json'),'utf8')).sent,0);
  const expiredAt=at+86400000+3*minute,expiredQuote=quote(101,expiredAt-1000);
  await Promise.all([
    fs.writeFile(path.join(data,'account-venues.json'),JSON.stringify({schema:1,rows:{}})),
    fs.writeFile(path.join(data,'live.json'),JSON.stringify({schema:1,generation:expiredAt,asOfMs:expiredAt,rows:{[id]:expiredQuote}})),
    fs.writeFile(path.join(data,'market-status.json'),JSON.stringify({schema:1,generation:expiredAt,asOfMs:expiredAt,requested:13}))
  ]);
  const diagnostic=await runObservedLeverage({asOf:expiredAt,root,data,products:productFile,portfolioPath,send,now:()=>expiredAt});
  assert.equal(diagnostic.reasons.route_expired,1);assert.equal(diagnostic.eligible,0);
});

test('push boundary uses selected TR Segnali device and rejects stale or altered evidence',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'observed-push-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'push'),cache=path.join(root,'data','cache'),data=path.join(cache,'tactical');
  await fs.mkdir(data,{recursive:true});await fs.mkdir(path.join(root,'lib'));
  const stamp=Date.now()-1000,now=Date.now();
  const rows=[sample(100,now-6*minute),sample(101,now-3*minute),sample(101.1,stamp)];
  const evidence=observedMove(product,rows,{status:'unverified'},now).signal;
  assert.equal(evidence.action,'price_only');
  const q=quote(101.1,stamp);
  await Promise.all([
    fs.writeFile(path.join(data,'account-venues.json'),JSON.stringify(venue(now))),
    fs.writeFile(path.join(data,'live.json'),JSON.stringify({schema:1,generation:stamp,asOfMs:now,rows:{[id]:q}})),
    fs.writeFile(path.join(data,'market-status.json'),JSON.stringify({schema:1,generation:stamp,asOfMs:now,requested:13})),
  ]);
  const endpoint='https://push.invalid/test';await fs.writeFile(path.join(cache,'push-iscritti.json'),JSON.stringify([{endpoint,keys:{auth:'a',p256dh:'b'}}]));
  assert.equal((await sendSignal({observedLeverage:evidence,root})).status,'device_selection_required');
  await fs.writeFile(path.join(cache,'push-segnali-target.json'),JSON.stringify({channel:'segnali',verifiedBy:'user_device_id',endpointHash:fingerprint(endpoint)}));
  await fs.writeFile(path.join(cache,'push-vapid.json'),'{}');await fs.writeFile(path.join(root,'package.json'),'{"type":"module"}');
  await fs.writeFile(path.join(root,'lib','webpush.js'),"import fs from 'node:fs';export async function sendPush(sub,payload,keys,options){fs.writeFileSync(new URL('../captured.json',import.meta.url),JSON.stringify({payload,options}));return {ok:true,status:201};}");
  const result=await sendSignal({observedLeverage:evidence,root});assert.equal(result.status,'accepted_by_push_service');
  const {payload,options}=JSON.parse(await fs.readFile(path.join(root,'captured.json')));
  assert.equal(payload.title,'TR Segnali · Movimento ETF a leva');
  assert.ok(payload.detail.title.includes('Rialzo rapido osservato'));
  assert.ok(!payload.detail.title.includes('ingresso'));assert.ok(options.ttl<=45);
  assert.equal((await sendSignal({observedLeverage:{...evidence,bid:evidence.bid*2},root})).status,'suspended_unvalidated_signal');
  for(const changed of [
    {...q,bidSize:q.bidSize+1,bidDepthEUR:q.bid*(q.bidSize+1)},
    {...q,askSize:q.askSize+1,askDepthEUR:q.ask*(q.askSize+1)},
    {...q,rawSha256:'b'.repeat(64)},
    {...q,sessionClose:q.sessionClose+minute},
    {...q,sessionClose:Date.now()+59000}
  ]){
    await fs.writeFile(path.join(data,'live.json'),JSON.stringify({schema:1,generation:stamp,asOfMs:now,rows:{[id]:changed}}));
    assert.equal((await sendSignal({observedLeverage:evidence,root})).status,'stale_quote');
  }
  await fs.writeFile(path.join(data,'live.json'),JSON.stringify({schema:1,generation:stamp,asOfMs:now,rows:{[id]:q}}));
  const actionEvidence=observedMove(product,rows,portfolioPosition(portfolio(now),id,now),now).signal;
  assert.equal((await sendSignal({observedLeverage:actionEvidence,root})).status,'portfolio_stale');
  await fs.mkdir(path.join(dir,'mobile','private'),{recursive:true});
  const portfolioFile=path.join(dir,'mobile','private','portfolio-source.json');
  const unfunded=portfolio(now);unfunded.cashObservedAt=now-6*minute;
  await fs.writeFile(portfolioFile,JSON.stringify(unfunded));
  assert.equal((await sendSignal({observedLeverage:actionEvidence,root})).status,'portfolio_stale');
  await fs.writeFile(portfolioFile,JSON.stringify(portfolio(now)));
  assert.equal((await sendSignal({observedLeverage:actionEvidence,root})).status,'accepted_by_push_service');
});
