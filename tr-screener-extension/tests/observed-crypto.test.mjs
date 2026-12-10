import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {cryptoCatalog,cryptoQuoteRow,collectCrypto,validCryptoId} from '../autorun/crypto-collect-market.mjs';
import {CRYPTO_LIMITS,cryptoBook,cryptoPortfolioPosition,observedCryptoMove,validObservedCrypto,
  runObservedCrypto} from '../autorun/observed-crypto-monitor.mjs';
import {observedCryptoNotice} from '../autorun/tr-push.mjs';
import {sendSignal,fingerprint} from '../autorun/tr-push.mjs';

const id='XF000BTC0017',hash='a'.repeat(64),now=Date.now();
const product={isin:id,name:'Bitcoin',assetType:'crypto'};
const catalogRow={isin:id,name:'Bitcoin',type:'instrument',instrumentCategory:'crypto',instrumentType:'crypto'};
const route={schema:1,rows:{[id]:{asOf:now-60000,source:'authenticated_native_ticker_export',
  exchange:'TRX',currency:'EUR',requestId:id+'.TRX'}}};
const quote=(at=now-5000,depth=false)=>({isin:id,assetType:'crypto',currency:'EUR',exchange:'TRX',
  bid:100,ask:100.1,bidAt:at,askAt:at,receivedAt:at,marketOpen:true,open:true,
  quality:'realtime',qualityId:'realtime',source:'Trade Republic ticker',requestId:id+'.TRX',
  rawSha256:hash,openBasis:'native_intraday_session_and_realtime_book',sessionClose:now+3600000,
  bidSize:depth?1000:null,askSize:depth?1000:null,bidDepthEUR:depth?100000:null,
  askDepthEUR:depth?100100:null,depthBasis:depth?'native_eur_depth':null});

test('crypto requires matching authenticated route, currency, real-time venue and age',()=>{
  assert.ok(cryptoBook(product,quote(),route,now).sample);
  assert.equal(cryptoBook(product,quote(),{schema:1,rows:{}},now).reason,'route_unavailable');
  assert.equal(cryptoBook(product,{...quote(),currency:'USD'},route,now).reason,'book_unverified');
  assert.equal(cryptoBook(product,{...quote(),qualityId:'delayed'},route,now).reason,'book_unverified');
  assert.equal(cryptoBook(product,quote(now-60000),route,now).reason,'quote_stale_or_invalid');
  assert.equal(cryptoBook(product,{...quote(),bidSize:1000,askSize:null},route,now).reason,'depth_inconsistent');
});

test('native search must be complete, crypto-only and duplicate-free',async()=>{
  const special=['XF0RENDER015','XF00MELANIA2'];
  assert.ok(special.every(validCryptoId));
  assert.equal(validCryptoId('XF0RENDER016'),false);
  const requests=[];const wire={get:async q=>{requests.push(q);return requests.length===1?
    {results:[catalogRow,...special.map(isin=>({...catalogRow,isin}))]}:{results:[]};}};
  assert.deepEqual((await cryptoCatalog(wire)).map(r=>r.isin),[id,...special]);
  assert.ok(requests.every(q=>q.type==='neonSearch'&&q.data.filter[0].value==='crypto'));
  const bad={get:async()=>({results:[{isin:'US0378331005',type:'stock'}]})};
  await assert.rejects(cryptoCatalog(bad),/identity_conflict/);
  for(const changed of [{instrumentCategory:'stock'},{instrumentType:'stock'},{type:'crypto'}]){
    const mixed={get:async()=>({results:[{...catalogRow,...changed}]})};
    await assert.rejects(cryptoCatalog(mixed),/identity_conflict/);
  }
});

test('collector preserves missing depth rather than inventing book size',()=>{
  const listing={exchangeId:'TRX',currency:{id:'EUR'}};
  const session={open:true,openBasis:'native_intraday_session_and_realtime_book',sessionClose:now+3600000,
    sessionLastBar:now-60000};
  const ticker={exchangeId:'TRX',qualityId:'realtime',currencyId:'EUR',bid:{price:100,time:now-1000},
    ask:{price:100.1,time:now-1000}};
  const row=cryptoQuoteRow(product,listing,session,ticker,now);
  assert.equal(row.bidSize,null);assert.equal(row.bidDepthEUR,null);
  assert.equal(cryptoBook(product,row,route,now).sample.bidSize,null);
  const noExchange={...ticker};delete noExchange.exchangeId;
  assert.equal(cryptoQuoteRow(product,listing,session,noExchange,now).exchange,'TRX');
  assert.equal(cryptoQuoteRow(product,listing,session,{...noExchange,exchange:{id:'TRX'}},now).exchange,'TRX');
  assert.throws(()=>cryptoQuoteRow(product,listing,session,{...ticker,exchangeId:'LSX'},now),/identity/);
  assert.throws(()=>cryptoQuoteRow(product,listing,session,{...noExchange,exchange:'LSX'},now),/identity/);
  assert.throws(()=>cryptoQuoteRow(product,listing,session,{...ticker,exchange:{id:'LSX'}},now),/identity/);
});

test('observed rise needs five minutes, two confirmations; missing depth permits price-only',()=>{
  const times=[now-365000,now-250000,now-130000,now-65000,now-5000];
  const bids=[100,101,102,102.2,102.5];
  const rows=times.map((at,i)=>({at,bid:bids[i],ask:bids[i]+.1,exchange:'TRX',
    bidSize:null,askSize:null,bidDepthEUR:null,askDepthEUR:null,depthBasis:null,
    spreadBps:10000*.1/(bids[i]+.1),rawSha256:hash,
    sessionClose:now+3600000}));
  assert.equal(observedCryptoMove(product,rows.slice(2),{status:'unverified'},now).reason,'series_unverified');
  const event=observedCryptoMove(product,rows,{status:'unverified'},now).signal;
  assert.equal(event?.side,'rise');assert.equal(event?.action,'price_only');
  assert.equal(validObservedCrypto(event,now),true);
  assert.match(observedCryptoNotice(event,now).body,/prima di imposte e commissioni/);
  assert.equal(validObservedCrypto({...event,changePct:99},now),false);
  assert.equal(validObservedCrypto({...event,action:'consider_entry'},now),false);
  const deep=rows.map(r=>({...r,bidSize:1000,askSize:1000,bidDepthEUR:r.bid*1000,
    askDepthEUR:r.ask*1000,depthBasis:'native_eur_depth'}));
  const funded={status:'absent',entryFunded:true,portfolioAt:now-10000,cashObservedAt:now-10000};
  assert.equal(observedCryptoMove(product,deep,funded,now).signal.action,'price_only');
  const withWalletProof=observedCryptoMove(product,deep,{...funded,cryptoPortfolioComplete:true,
    cryptoPortfolioAt:now-10000},now).signal;
  assert.equal(withWalletProof?.action,'price_only');assert.equal(validObservedCrypto(withWalletProof,now),true);
  assert.equal(validObservedCrypto({...withWalletProof,action:'consider_entry'},now),false);
  const falling=times.map((at,i)=>({at,bid:[105,104,103,102,101][i],
    ask:[105.1,104.1,103.1,102.1,101.1][i],exchange:'TRX',bidSize:1000,askSize:1000,
    bidDepthEUR:[105,104,103,102,101][i]*1000,
    askDepthEUR:[105.1,104.1,103.1,102.1,101.1][i]*1000,
    depthBasis:'native_eur_depth',spreadBps:10000*.1/[105.1,104.1,103.1,102.1,101.1][i],
    rawSha256:hash,sessionClose:now+3600000}));
  const held={status:'held',quantity:1,quantityObservedAt:now-10000,portfolioAt:now-10000};
  const exit=observedCryptoMove(product,falling,held,now).signal;
  assert.equal(exit?.side,'fall');assert.equal(exit?.action,'price_only');
  assert.equal(validObservedCrypto(exit,now),true);
});

test('a complete securities panel does not prove a crypto wallet is empty',()=>{
  const source={kind:'trade-republic-session',method:'passive_visible_dom',scope:'brokerage_visible_panel',
    portfolioWidgetComplete:true,collectedAt:now-10000,accountContext:'accountContext12345'};
  const snapshot={source,positions:[],captureErrors:[],cashAccountContext:source.accountContext,
    cashEUR:10000,cashObservedAt:now-10000};
  assert.equal(cryptoPortfolioPosition(snapshot,id,now).status,'unverified');
  assert.equal(cryptoPortfolioPosition({...snapshot,source:{...source,cryptoPortfolioComplete:true}},id,now).status,'unverified');
  const complete={...snapshot,source:{...source,cryptoPortfolioComplete:true,
    cryptoPortfolioScope:'account_crypto_all',cryptoPortfolioObservedAt:now-10000}};
  const absent=cryptoPortfolioPosition(complete,id,now);
  assert.equal(absent.status,'absent');assert.equal(absent.entryFunded,true);
  assert.equal(absent.cryptoPortfolioComplete,true);
  const held={...snapshot,positions:[{isin:id,quantity:1,marketValueEUR:100,
    quantityObservedAt:now-10000}]};
  assert.equal(cryptoPortfolioPosition(held,id,now).status,'held');
});

test('no authenticated crypto route records blocked and never invokes sender',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-crypto-observed-'));
  try{
    const exportsDirectory=path.join(dir,'exports'),data=path.join(dir,'cache');
    await fs.mkdir(exportsDirectory);
    let page=0,queries=[];
    const wire={ready:async()=>{},get:async q=>{queries.push(q);return {results:++page===1?[catalogRow]:[]};},close:()=>{}};
    const result=await collectCrypto({output:data,exportsDirectory,wireFactory:()=>wire,now:()=>now});
    assert.equal(result.routeCount,0);assert.equal(result.withBook,0);
    assert.equal(result.blocked,'no_authenticated_crypto_routes');
    assert.ok(queries.every(q=>q.type==='neonSearch'));
    let sent=0;
    const monitored=await runObservedCrypto({notify:true,asOf:now,data,root:dir,
      portfolioPath:path.join(dir,'none.json'),send:async()=>{sent++;return {sent:1}}});
    assert.equal(monitored.status,'blocked');assert.equal(monitored.reason,'no_authenticated_crypto_routes');
    assert.equal(sent,0);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('complete authenticated crypto route produces a separate observed book without inventing depth',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-crypto-collect-'));
  try{
    const exportsDirectory=path.join(dir,'exports'),data=path.join(dir,'cache');
    const stamp=now-120000,exportId='exp-'+stamp+'-test',receipt=path.join(exportsDirectory,'.partial-'+exportId);
    await fs.mkdir(receipt,{recursive:true});
    const keys=['isin','assetType',...['bid','ask','bidAt','askAt','retrievedAt','exchange',
      'bidCurrency','askCurrency','currencyEvidence.bid.currency','currencyEvidence.ask.currency',
      'source','requestId'].map(k=>'liveExecutableQuote.'+k)];
    const values=[id,'crypto','99','100',String(stamp-2000),String(stamp-1000),String(stamp),
      'TRX','EUR','EUR','EUR','EUR','Trade Republic ticker',id+'.TRX'];
    const csv=keys.join(';')+'\r\n'+values.join(';')+'\r\n';
    await fs.writeFile(path.join(exportsDirectory,'trade-republic-'+exportId+'.csv'),csv);
    await fs.writeFile(path.join(receipt,'receipt.json'),JSON.stringify({ok:true,id:exportId,
      righe:1,csvBytes:Buffer.byteLength(csv)}));
    let search=0;
    const wire={ready:async()=>{},close:()=>{},get:async q=>{
      if(q.type==='neonSearch')return {results:++search===1?[catalogRow]:[]};
      if(q.type==='instrument')return {isin:id,jurisdictions:{IT:{active:true}},tradable:true,
        sanctioned:false,listings:[{slug:'TRX',active:true,currencyId:'EUR'}]};
      if(q.type==='ticker')return {qualityId:'realtime',currencyId:'EUR',
        bid:{price:101,time:now-1000},ask:{price:101.1,time:now-1000}};
      if(q.type==='aggregateHistoryLight')return {resolution:60000,expectedClosingTime:now+3600000,
        lastAggregateEndTime:now-60000,aggregates:[{time:now-60000,close:101}]};
      throw Error('unexpected request');
    }};
    const result=await collectCrypto({output:data,exportsDirectory,wireFactory:()=>wire,now:()=>now});
    assert.equal(result.blocked,null);assert.equal(result.withBook,1);
    assert.equal(result.routeCount,1);assert.equal(result.missingDepth,1);
    const live=JSON.parse(await fs.readFile(path.join(data,'live.json'),'utf8'));
    assert.equal(live.rows[id].exchange,'TRX');assert.equal(live.rows[id].bidSize,null);
    assert.ok(cryptoBook(product,live.rows[id],JSON.parse(await fs.readFile(
      path.join(data,'account-venues.json'),'utf8')),now).sample);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('one qualified price alert per movement; repeated cycle is suppressed',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-crypto-dedup-'));
  try{
    const data=path.join(dir,'cache');await fs.mkdir(data);
    const generation=now-10000,asOfMs=now-1000;
    const rows=[
      [now-365000,100,100.1],[now-250000,101,101.1],
      [now-130000,102,102.1],[now-65000,102.2,102.3]
    ].map(([at,bid,ask])=>({at,bid,ask,exchange:'TRX',bidSize:null,askSize:null,depthBasis:null,
      bidDepthEUR:null,askDepthEUR:null,spreadBps:10000*(ask-bid)/ask,rawSha256:hash,
      sessionClose:now+3600000}));
    const last={...quote(now-5000),bid:102.5,ask:102.6};
    const files={
      'live.json':{schema:1,generation,asOfMs,rows:{[id]:last}},
      'market-status.json':{schema:1,generation,asOfMs,requested:1,routeCount:1,blocked:null},
      'catalog.json':{schema:1,generation,rows:[product]},
      'account-venues.json':route,
      'observed-crypto-state.json':{schema:1,rows:{[id]:rows},armed:{},lastAttempt:{},receipts:{}}
    };
    await Promise.all(Object.entries(files).map(([name,value])=>fs.writeFile(path.join(data,name),JSON.stringify(value))));
    let attempts=0;
    const send=async()=>{attempts++;return {status:'accepted_by_push_service',sent:1}};
    const options={notify:true,asOf:now,root:dir,data,portfolioPath:path.join(dir,'none.json'),send,now:()=>now};
    const first=await runObservedCrypto(options);
    assert.equal(first.status,'completed');assert.equal(first.validBooks,1);
    assert.equal(first.priceOnly,1);assert.equal(first.sent,1);
    const second=await runObservedCrypto(options);
    assert.equal(second.sent,0);assert.equal(second.suppressed,1);assert.equal(attempts,1);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('abandoned monitor lock is recovered, while recent lock prevents duplicate cycle',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-crypto-lock-'));
  try{
    const data=path.join(dir,'cache');await fs.mkdir(data);
    const lock=path.join(data,'observed-crypto.lock');
    await fs.writeFile(lock,JSON.stringify({token:'old',pid:99999999,at:Date.now()-190000}));
    const options={notify:true,asOf:now,root:dir,data,portfolioPath:path.join(dir,'missing.json')};
    const recovered=await runObservedCrypto(options);
    assert.equal(recovered.status,'blocked');
    await assert.rejects(fs.access(lock),{code:'ENOENT'});
    await fs.writeFile(lock,JSON.stringify({token:'active',pid:process.pid,at:Date.now()}));
    const duplicate=await runObservedCrypto(options);
    assert.equal(duplicate.status,'already_running');
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('push boundary compares saved observations and current broker book before delivery',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-crypto-push-'));
  try{
    const root=path.join(dir,'push'),cache=path.join(root,'data','cache'),data=path.join(cache,'crypto-tactical');
    await fs.mkdir(path.join(root,'lib'),{recursive:true});await fs.mkdir(data,{recursive:true});
    const rows=[
      [now-365000,100,100.1],[now-250000,101,101.1],[now-130000,102,102.1],
      [now-65000,102.2,102.3],[now-5000,102.5,102.6]
    ].map(([at,bid,ask])=>({at,bid,ask,exchange:'TRX',bidSize:null,askSize:null,
      bidDepthEUR:null,askDepthEUR:null,depthBasis:null,
      spreadBps:10000*(ask-bid)/ask,rawSha256:hash,sessionClose:now+3600000}));
    const event=observedCryptoMove(product,rows,{status:'unverified'},now).signal;
    assert.ok(event);assert.equal(validObservedCrypto(event),true);
    const current={...quote(now-5000),bid:102.5,ask:102.6,name:'Bitcoin'};
    const generation=now-10000;
    const files={
      'live.json':{schema:1,generation,asOfMs:now,rows:{[id]:current}},
      'market-status.json':{schema:1,generation,asOfMs:now,blocked:null},
      'catalog.json':{schema:1,generation,rows:[product]},
      'account-venues.json':route,
      'observed-crypto-state.json':{schema:1,rows:{[id]:rows},armed:{},lastAttempt:{},receipts:{}}
    };
    await Promise.all(Object.entries(files).map(([name,value])=>fs.writeFile(path.join(data,name),JSON.stringify(value))));
    const endpoint='https://push.invalid/crypto-test';
    await fs.writeFile(path.join(cache,'push-iscritti.json'),JSON.stringify([{endpoint,keys:{auth:'a',p256dh:'b'}}]));
    await fs.writeFile(path.join(cache,'push-segnali-target.json'),JSON.stringify({channel:'segnali',
      verifiedBy:'user_device_id',endpointHash:fingerprint(endpoint)}));
    await fs.writeFile(path.join(cache,'push-vapid.json'),'{}');
    await fs.writeFile(path.join(root,'package.json'),'{"type":"module"}');
    await fs.writeFile(path.join(root,'lib','webpush.js'),
      "import fs from 'node:fs';export async function sendPush(sub,payload){fs.writeFileSync(new URL('../captured.json',import.meta.url),JSON.stringify(payload));return {ok:true,status:201};}");
    const accepted=await sendSignal({observedCrypto:event,root});
    assert.equal(accepted.status,'accepted_by_push_service');
    const payload=JSON.parse(await fs.readFile(path.join(root,'captured.json'),'utf8'));
    assert.equal(payload.title,'TR Segnali · Movimento crypto');
    assert.match(payload.detail.body,/Profondità del book non disponibile/);
    const tampered={...files['observed-crypto-state.json'],rows:{[id]:rows.map((r,i)=>i===1?{...r,bid:110}:r)}};
    await fs.writeFile(path.join(data,'observed-crypto-state.json'),JSON.stringify(tampered));
    assert.equal((await sendSignal({observedCrypto:event,root})).status,'suspended_unvalidated_signal');
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
