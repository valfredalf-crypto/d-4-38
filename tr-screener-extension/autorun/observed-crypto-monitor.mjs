/** Observed crypto movements only. Price-only when book depth or portfolio is unverified. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {portfolioPosition} from './observed-leverage-monitor.mjs';
import {validCryptoId} from './crypto-collect-market.mjs';

export const CRYPTO_LIMITS=Object.freeze({quoteAgeMs:45000,windowMs:900000,minSpanMs:300000,
  maxGapMs:180000,confirmGapMs:60000,maxStepPct:8,spreadBps:100,
  risePct:1.5,fallWindowPct:1.2,fallPeakPct:.8,maxRiseDipPct:.75,
  capitalEUR:5000,maxDepthShare:.1,minDepthEUR:10000,cooldownMs:1800000});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const stamp=x=>Number.isSafeInteger(x)&&x>1e12;
const age=(x,now,max)=>stamp(x)&&x<=now&&now-x<max;
const pct=(a,b)=>100*(a/b-1);
const cryptoId=validCryptoId;
const key=(id,side,action)=>id+'|'+side+'|'+(action==='price_only'?'price':'action');

/** Absence from the securities panel does not prove absence from a separate crypto wallet. */
export function cryptoPortfolioPosition(snapshot,id,now=Date.now()){
  const position=portfolioPosition(snapshot,id,now);
  if(position.status!=='absent')return position;
  const source=snapshot?.source;
  if(source?.cryptoPortfolioComplete!==true||source.cryptoPortfolioScope!=='account_crypto_all'||
    !age(source.cryptoPortfolioObservedAt,now,300000))return {status:'unverified'};
  return {...position,cryptoPortfolioComplete:true,cryptoPortfolioAt:source.cryptoPortfolioObservedAt};
}

async function readJson(file,fallback){try{return JSON.parse(await fs.readFile(file,'utf8'));}
  catch(e){if(e.code==='ENOENT'&&fallback!==undefined)return fallback;throw e;}}
async function saveJson(file,value){const tmp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(tmp,JSON.stringify(value),{mode:0o600});await fs.rename(tmp,file);}
  finally{await fs.rm(tmp,{force:true}).catch(()=>{});}}

/** An authenticated export binds this ISIN to this EUR Trade Republic venue for at most a day. */
export function cryptoBook(product,quote,receipt,now=Date.now()){
  const id=product?.isin,route=receipt?.rows?.[id];
  if(!cryptoId(id)||product?.assetType!=='crypto')return {reason:'product_unverified'};
  if(receipt?.schema!==1||!route)return {reason:'route_unavailable'};
  if(!age(route.asOf,now,86400000))return {reason:'route_expired'};
  if(route.source!=='authenticated_native_ticker_export'||route.isin!==undefined&&route.isin!==id||
     route.currency!=='EUR'||route.requestId!==id+'.'+route.exchange)return {reason:'route_unverified'};
  if(!quote)return {reason:'book_missing'};
  if(quote.isin!==id||quote.assetType!=='crypto'||quote.exchange!==route.exchange||quote.currency!=='EUR'||
    quote.requestId!==route.requestId||quote.source!=='Trade Republic ticker'||
    quote.quality!=='realtime'||quote.qualityId!=='realtime'||
    quote.marketOpen!==true||quote.open!==true||
    quote.openBasis!=='native_intraday_session_and_realtime_book'||
    !stamp(quote.sessionClose)||quote.sessionClose<=now+60000||
    !/^[a-f0-9]{64}$/.test(quote.rawSha256||''))return {reason:'book_unverified'};
  if(!positive(quote.bid)||!positive(quote.ask)||quote.ask<quote.bid||
    !age(quote.receivedAt,now,CRYPTO_LIMITS.quoteAgeMs)||
    !age(quote.bidAt,now,CRYPTO_LIMITS.quoteAgeMs)||!age(quote.askAt,now,CRYPTO_LIMITS.quoteAgeMs)||
    quote.bidAt>quote.receivedAt||quote.askAt>quote.receivedAt||
    Math.abs(quote.bidAt-quote.askAt)>30000)return {reason:'quote_stale_or_invalid'};
  const spreadBps=10000*(quote.ask-quote.bid)/quote.ask;
  if(spreadBps>CRYPTO_LIMITS.spreadBps)return {reason:'spread_wide'};
  const provided=[quote.bidSize,quote.askSize,quote.bidDepthEUR,quote.askDepthEUR];
  const depth=provided.every(positive);
  if(provided.some(x=>x!==null&&x!==undefined)&&!depth)return {reason:'depth_inconsistent'};
  if(depth&&quote.depthBasis!=='native_eur_depth'||!depth&&quote.depthBasis!==null)
    return {reason:'depth_unverified'};
  if(depth&&(Math.abs(quote.bid*quote.bidSize-quote.bidDepthEUR)>Math.max(.01,quote.bidDepthEUR*1e-6)||
     Math.abs(quote.ask*quote.askSize-quote.askDepthEUR)>Math.max(.01,quote.askDepthEUR*1e-6)))
    return {reason:'depth_inconsistent'};
  return {sample:{at:Math.min(quote.bidAt,quote.askAt),bid:quote.bid,ask:quote.ask,
    bidSize:depth?quote.bidSize:null,askSize:depth?quote.askSize:null,
    bidDepthEUR:depth?quote.bidDepthEUR:null,askDepthEUR:depth?quote.askDepthEUR:null,
    depthBasis:quote.depthBasis,exchange:quote.exchange,rawSha256:quote.rawSha256,
    sessionClose:quote.sessionClose,spreadBps}};
}

export function updateCryptoSamples(prior,sample,now){
  let rows=Array.isArray(prior)?prior.filter(r=>r?.at>now-CRYPTO_LIMITS.windowMs&&r.at<=now&&r.exchange===sample.exchange):[];
  rows.sort((a,b)=>a.at-b.at);
  if(rows.length&&sample.at<=rows.at(-1).at)return {rows,added:false};
  if(rows.length&&sample.at-rows.at(-1).at>CRYPTO_LIMITS.maxGapMs)rows=[];
  rows.push(sample);return {rows:rows.slice(-32),added:true};
}

/** No forecast: the rise is initial ask to current bid, before fees and taxes. */
export function observedCryptoMove(product,rows,position,now=Date.now()){
  if(!cryptoId(product?.isin)||product?.assetType!=='crypto'||!Array.isArray(rows)||rows.length<3)
    return {reason:'samples_insufficient'};
  const first=rows[0],last=rows.at(-1),previous=rows.at(-2);
  if(rows.some((r,i)=>!stamp(r.at)||r.at>now||!positive(r.bid)||!positive(r.ask)||r.ask<r.bid||
      r.exchange!==last.exchange||i>0&&(r.at<=rows[i-1].at||r.at-rows[i-1].at>CRYPTO_LIMITS.maxGapMs||
        Math.abs(pct(r.bid,rows[i-1].bid))>CRYPTO_LIMITS.maxStepPct||
        Math.abs(pct(r.ask,rows[i-1].ask))>CRYPTO_LIMITS.maxStepPct))||
    last.at-first.at<CRYPTO_LIMITS.minSpanMs||last.at-first.at>CRYPTO_LIMITS.windowMs||
    last.at-previous.at<CRYPTO_LIMITS.confirmGapMs)return {reason:'series_unverified'};
  const rise=r=>pct(r.bid,first.ask);
  let peak=0,maxDip=0;for(const row of rows){peak=Math.max(peak,row.bid);maxDip=Math.max(maxDip,100*(peak-row.bid)/peak);}
  const rising=rise(last)>=CRYPTO_LIMITS.risePct&&rise(previous)>=CRYPTO_LIMITS.risePct&&
    maxDip<=CRYPTO_LIMITS.maxRiseDipPct;
  const precedingPeak=Math.max(...rows.slice(0,-2).map(r=>r.bid));
  const dropFirst=r=>100*(first.bid-r.bid)/first.bid;
  const dropPeak=r=>100*(precedingPeak-r.bid)/precedingPeak;
  const windowDecline=[previous,last].every(r=>dropFirst(r)>=CRYPTO_LIMITS.fallWindowPct);
  const falling=[previous,last].every(r=>dropFirst(r)>=CRYPTO_LIMITS.fallWindowPct||
    dropPeak(r)>=CRYPTO_LIMITS.fallPeakPct);
  const side=falling?'fall':rising?'rise':null;
  if(!side)return {reason:'movement_below_threshold',risePct:rise(last),dropPct:Math.max(dropFirst(last),dropPeak(last))};
  // The current brokerage capture does not prove crypto wallet units/category.
  // Depth and holdings are diagnostic only; release v1 is price-only by design.
  const action='price_only';
  const changePct=side==='rise'?rise(last):-(windowDecline?dropFirst(last):dropPeak(last));
  const signal={schema:'tr-crypto-osservata-v1',side,action,isin:product.isin,name:product.name,
    assetType:'crypto',exchange:last.exchange,currency:'EUR',asOf:now,baselineAt:first.at,
    quoteAt:last.at,samples:rows.length,changePct,
    movementBasis:side==='rise'?'ask_to_bid_rise':windowDecline?'window_decline':'peak_retracement',
    observations:rows.map(r=>({at:r.at,bid:r.bid,ask:r.ask,bidSize:r.bidSize,askSize:r.askSize,
      bidDepthEUR:r.bidDepthEUR,askDepthEUR:r.askDepthEUR,depthBasis:r.depthBasis,
      rawSha256:r.rawSha256})),
    baselineAsk:first.ask,baselineBid:first.bid,peakBid:precedingPeak,
    bid:last.bid,ask:last.ask,bidSize:last.bidSize,askSize:last.askSize,
    bidDepthEUR:last.bidDepthEUR,askDepthEUR:last.askDepthEUR,spreadBps:last.spreadBps,
    depthBasis:last.depthBasis,rawSha256:last.rawSha256,sessionClose:last.sessionClose,
    quantity:null,quantityObservedAt:null,cashObservedAt:null,cryptoPortfolioAt:null,
    cryptoPortfolioComplete:null,portfolioAt:null,
    portfolioReason:'Unità delle quantità e wallet crypto non verificati per un’azione operativa',
    eventKey:'observed-crypto-v1|'+product.isin+'|'+side+'|'+(action==='price_only'?'price':'action')+'|'+Math.floor(now/CRYPTO_LIMITS.cooldownMs)};
  return {signal,risePct:rise(last),dropPct:Math.max(dropFirst(last),dropPeak(last))};
}

/** Validate every claimed observation again at the push boundary. */
export function validObservedCrypto(e,now=Date.now()){
  if(e?.schema!=='tr-crypto-osservata-v1'||!['rise','fall'].includes(e.side)||
    e.action!=='price_only'||!cryptoId(e.isin)||
    e.assetType!=='crypto'||e.currency!=='EUR'||!/^[A-Z0-9]{2,12}$/.test(e.exchange||'')||
    !age(e.asOf,now,CRYPTO_LIMITS.quoteAgeMs)||!age(e.quoteAt,now,CRYPTO_LIMITS.quoteAgeMs)||
    e.quoteAt>e.asOf||!stamp(e.baselineAt)||e.quoteAt-e.baselineAt<CRYPTO_LIMITS.minSpanMs||
    e.quoteAt-e.baselineAt>CRYPTO_LIMITS.windowMs||!Number.isInteger(e.samples)||e.samples<3||
    !positive(e.bid)||!positive(e.ask)||e.ask<e.bid||!positive(e.baselineAsk)||
    !positive(e.baselineBid)||!positive(e.peakBid)||!finite(e.changePct)||
    !finite(e.spreadBps)||Math.abs(e.spreadBps-10000*(e.ask-e.bid)/e.ask)>1e-6||
    e.spreadBps>CRYPTO_LIMITS.spreadBps||!/^[a-f0-9]{64}$/.test(e.rawSha256||'')||
    !stamp(e.sessionClose)||e.sessionClose<=now+60000||
    e.eventKey!=='observed-crypto-v1|'+e.isin+'|'+e.side+'|'+(e.action==='price_only'?'price':'action')+'|'+Math.floor(e.asOf/CRYPTO_LIMITS.cooldownMs))return false;
  const rows=e.observations;
  if(!Array.isArray(rows)||rows.length!==e.samples||rows[0]?.at!==e.baselineAt||
    rows.at(-1)?.at!==e.quoteAt||rows[0]?.ask!==e.baselineAsk||rows[0]?.bid!==e.baselineBid||
    rows.at(-1)?.ask!==e.ask||rows.at(-1)?.bid!==e.bid||rows.at(-1)?.rawSha256!==e.rawSha256||
    rows.at(-1)?.depthBasis!==e.depthBasis||
    rows.some((r,i)=>!stamp(r.at)||!positive(r.bid)||!positive(r.ask)||r.ask<r.bid||
      !/^[a-f0-9]{64}$/.test(r.rawSha256||'')||
      (r.depthBasis==='native_eur_depth'?![r.bidSize,r.askSize,r.bidDepthEUR,r.askDepthEUR].every(positive)||
        Math.abs(r.bid*r.bidSize-r.bidDepthEUR)>Math.max(.01,r.bidDepthEUR*1e-6)||
        Math.abs(r.ask*r.askSize-r.askDepthEUR)>Math.max(.01,r.askDepthEUR*1e-6):
        r.depthBasis!==null||[r.bidSize,r.askSize,r.bidDepthEUR,r.askDepthEUR].some(x=>x!==null))||
      i>0&&(r.at<=rows[i-1].at||r.at-rows[i-1].at>CRYPTO_LIMITS.maxGapMs||
        Math.abs(pct(r.bid,rows[i-1].bid))>CRYPTO_LIMITS.maxStepPct||
        Math.abs(pct(r.ask,rows[i-1].ask))>CRYPTO_LIMITS.maxStepPct)))return false;
  const position={status:e.action==='consider_exit'?'held':e.action==='consider_entry'?'absent':'unverified',
    quantity:e.quantity,quantityObservedAt:e.quantityObservedAt,portfolioAt:e.portfolioAt,
    cashObservedAt:e.cashObservedAt,entryFunded:e.action==='consider_entry',
    cryptoPortfolioComplete:e.cryptoPortfolioComplete,cryptoPortfolioAt:e.cryptoPortfolioAt};
  const rebuilt=observedCryptoMove({isin:e.isin,name:e.name,assetType:'crypto'},rows,position,now).signal;
  if(!rebuilt||rebuilt.side!==e.side||rebuilt.action!==e.action||rebuilt.movementBasis!==e.movementBasis||
    Math.abs(rebuilt.changePct-e.changePct)>1e-6||rebuilt.peakBid!==e.peakBid||
    rebuilt.bid!==e.bid||rebuilt.ask!==e.ask)return false;
  if(e.action!=='price_only'&&!age(e.portfolioAt,now,300000))return false;
  if(e.action==='consider_entry'&&(!age(e.cashObservedAt,now,300000)||
    e.cryptoPortfolioComplete!==true||!age(e.cryptoPortfolioAt,now,300000)))return false;
  if(e.action==='consider_exit'&&(!positive(e.quantity)||!age(e.quantityObservedAt,now,300000)))return false;
  return true;
}

async function withLock(data,run){
  const file=path.join(data,'observed-crypto.lock'),token=randomUUID();
  async function acquire(){await fs.writeFile(file,JSON.stringify({token,pid:process.pid,at:Date.now()}),{flag:'wx',mode:0o600});}
  try{await acquire();}catch(e){
    if(e.code!=='EEXIST')throw e;
    const owner=await readJson(file,null).catch(()=>null);
    if(!owner||!stamp(owner.at)||Date.now()-owner.at<180000)return {status:'already_running'};
    let alive=Number.isSafeInteger(owner.pid)&&owner.pid>0;
    if(alive)try{process.kill(owner.pid,0);}catch(error){alive=error.code!=='ESRCH';}
    if(alive)return {status:'already_running'};
    if((await readJson(file,null).catch(()=>null))?.token!==owner.token)return {status:'already_running'};
    await fs.rm(file,{force:true});try{await acquire();}catch(error){if(error.code==='EEXIST')return {status:'already_running'};throw error;}
  }
  try{return await run();}finally{const owner=await readJson(file,null).catch(()=>null);
    if(owner?.token===token)await fs.rm(file,{force:true});}
}

export async function runObservedCrypto({notify=false,asOf=Date.now(),
  root=process.env.TR_LIVE||'C:/Users/utente/Documents/TR-Screener-Autorun/push',
  data=process.env.TR_CRYPTO_DATA||path.join(root,'data','cache','crypto-tactical'),
  portfolioPath=process.env.TR_TACTICAL_PORTFOLIO||path.resolve(root,'..','mobile','private','portfolio-source.json'),
  send,now=()=>Date.now()}={}){
  const run=async()=>{
    const [live,market,catalog,venues,portfolio,prior]=await Promise.all([
      readJson(path.join(data,'live.json'),null),readJson(path.join(data,'market-status.json'),null),
      readJson(path.join(data,'catalog.json'),null),readJson(path.join(data,'account-venues.json'),null),
      readJson(portfolioPath,null),readJson(path.join(data,'observed-crypto-state.json'),
        {schema:1,rows:{},armed:{},lastAttempt:{},receipts:{}})]);
    const status={status:'blocked',reason:null,asOf,mode:notify?'notify':'check',requested:market?.requested||0,
      routes:market?.routeCount||0,validBooks:0,samplesAdded:0,eligible:0,actionable:0,priceOnly:0,
      sent:0,suppressed:0,notificationFailures:0,reasons:{},delivery:{}};
    if(!live||!market||!catalog||!venues||market.blocked||
      live.schema!==1||market.schema!==1||catalog.schema!==1||venues.schema!==1||
      live.generation!==market.generation||live.asOfMs!==market.asOfMs||
      catalog.generation!==market.generation||!age(market.asOfMs,asOf,CRYPTO_LIMITS.quoteAgeMs)||
      !Array.isArray(catalog.rows)||!catalog.rows.length){
      status.reason=market?.blocked||'fresh_verified_crypto_feed_missing';
      if(notify)await saveJson(path.join(data,'observed-crypto-status.json'),status);
      return status;
    }
    if(prior?.schema!==1||!['rows','armed','lastAttempt','receipts'].every(k=>prior[k]&&
      typeof prior[k]==='object'&&!Array.isArray(prior[k])))throw Error('crypto_state_invalid');
    const state=structuredClone(prior),candidates=[];
    const reason=k=>{status.reasons[k]=(status.reasons[k]||0)+1;};
    status.status='completed';
    for(const product of catalog.rows){
      const id=product.isin,book=cryptoBook(product,live.rows?.[id],venues,asOf);
      if(!book.sample){reason(book.reason);continue;}
      status.validBooks++;
      const updated=updateCryptoSamples(state.rows[id],book.sample,asOf);state.rows[id]=updated.rows;
      if(updated.added)status.samplesAdded++;
      const position=cryptoPortfolioPosition(portfolio,id,asOf);
      const result=observedCryptoMove(product,updated.rows,position,asOf);
      for(const side of ['rise','fall']){
        const strength=side==='rise'?result.risePct:result.dropPct;
        if(finite(strength)&&strength<.3)
          for(const action of ['price_only',side==='rise'?'consider_entry':'consider_exit'])state.armed[key(id,side,action)]=true;
      }
      if(!result.signal){reason(result.reason);continue;}
      const signal=result.signal,k=key(id,signal.side,signal.action),last=state.lastAttempt[k];
      if(state.armed[k]===false||stamp(last)&&asOf-last<CRYPTO_LIMITS.cooldownMs){status.suppressed++;continue;}
      status.eligible++;if(signal.action==='price_only')status.priceOnly++;else status.actionable++;
      candidates.push({signal,k});
    }
    for(const id of Object.keys(state.rows))if(!catalog.rows.some(p=>p.isin===id))delete state.rows[id];
    if(!notify)return status;
    await saveJson(path.join(data,'observed-crypto-state.json'),state);
    for(const {signal,k} of candidates){
      if(now()-signal.quoteAt>=CRYPTO_LIMITS.quoteAgeMs){status.suppressed++;reason('quote_stale_before_send');continue;}
      state.armed[k]=false;state.lastAttempt[k]=now();
      state.receipts[signal.eventKey]={at:now(),status:'delivery_pending',action:signal.action};
      await saveJson(path.join(data,'observed-crypto-state.json'),state);
      let result;
      try{const sender=send||((await import('./tr-push.mjs')).sendSignal);
        result=await sender({observedCrypto:signal,root});}
      catch{result={status:'delivery_uncertain'};}
      const label=String(result?.status||'delivery_uncertain');
      if(label==='accepted_by_push_service'&&result.sent>0)status.sent++;else status.notificationFailures++;
      if(['device_selection_required','selected_device_not_registered','stale_quote','portfolio_stale',
        'suspended_unvalidated_signal'].includes(label)){state.armed[k]=true;delete state.lastAttempt[k];}
      state.receipts[signal.eventKey]={at:now(),status:label,action:signal.action};
      status.delivery[label]=(status.delivery[label]||0)+1;
      await saveJson(path.join(data,'observed-crypto-state.json'),state);
    }
    await saveJson(path.join(data,'observed-crypto-state.json'),state);
    await saveJson(path.join(data,'observed-crypto-status.json'),status);
    return status;
  };
  if(!notify)return run();await fs.mkdir(data,{recursive:true,mode:0o700});return withLock(data,run);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const mode=process.argv[2];if(!['--check','--notify'].includes(mode))throw Error('Uso: node observed-crypto-monitor.mjs --check|--notify');
  const result=await runObservedCrypto({notify:mode==='--notify'});
  console.log(JSON.stringify(result));
}
