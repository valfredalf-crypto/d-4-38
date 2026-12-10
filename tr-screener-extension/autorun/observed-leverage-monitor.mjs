/** Observed broker-book movements for the 13 classified leveraged ETFs.
 * This is independent of the historical tactical model and never places orders.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const ISIN=/^[A-Z]{2}[A-Z0-9]{9}\d$/;
export const OBSERVED_LIMITS=Object.freeze({
  quoteAgeMs:45000,portfolioAgeMs:300000,windowMs:900000,minSpanMs:300000,maxGapMs:180000,confirmGapMs:60000,
  spreadBps:25,minDepthEUR:10000,entryEUR:5000,maxDepthShare:0.10,
  entryNetPct:0.8,entryFeeEUR:2,maxEntryDipPct:0.4,
  exitPeakDropPct:0.6,exitWindowDropPct:0.8,maxStepPct:5,cooldownMs:1800000
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const time=x=>Number.isSafeInteger(x)&&x>1e12;
const age=(stamp,now,max)=>time(stamp)&&stamp<=now&&now-stamp<max;
const pct=(a,b)=>100*(a/b-1);
const key=(id,side,action)=>id+'|'+side+'|'+(action==='price_only'?'price':'action');

async function readJson(file,fallback){
  try{return JSON.parse(await fs.readFile(file,'utf8'));}
  catch(e){if(e.code==='ENOENT'&&fallback!==undefined)return fallback;throw e;}
}
async function saveJson(file,value){
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(tmp,JSON.stringify(value),{mode:0o600});await fs.rename(tmp,file);}
  finally{await fs.rm(tmp,{force:true}).catch(()=>{});}
}
function validIsin(id){
  if(!ISIN.test(id||''))return false;
  const digits=Array.from(id,c=>c>='A'?String(c.charCodeAt(0)-55):c).join('');
  let sum=0;
  for(let i=digits.length-1,factor=1;i>=0;i--,factor=3-factor){const n=Number(digits[i])*factor;sum+=n>9?n-9:n;}
  return sum%10===0;
}
function validProduct(p){
  return validIsin(p?.isin)&&p.productType==='ETF'&&['long','short'].includes(p.direction)&&
    positive(p.leverage)&&p.leverage>1&&p.currency==='EUR'&&p.reset==='daily'&&
    /^https:\/\//.test(p.sourceUrl||'')&&/^\d{4}-\d{2}-\d{2}$/.test(p.sourceAsOf||'');
}
function authenticatedVenue(receipt,id,exchange,now){
  const row=receipt?.rows?.[id];
  if(receipt?.schema!==1||!row||!exchange||!time(row.asOf)||row.asOf>now||now-row.asOf>=86400000||
    row.exchange!==exchange||row.currency!=='EUR'||row.isin!==undefined&&row.isin!==id)return false;
  if(row.source==='authenticated_native_ticker_export')return row.requestId===id+'.'+exchange;
  return row.isin===id&&['authenticated_home_instrument_exchange','authenticated_executable_quote'].includes(row.source);
}

/** A missing or stale portfolio is never evidence that an instrument is unheld. */
export function portfolioPosition(snapshot,id,now){
  const source=snapshot?.source;
  if(source?.kind!=='trade-republic-session'||source.method!=='passive_visible_dom'||
    source.scope!=='brokerage_visible_panel'||source.portfolioWidgetComplete!==true||
    !age(source.collectedAt,now,OBSERVED_LIMITS.portfolioAgeMs)||
    !Array.isArray(snapshot.positions)||snapshot.captureErrors?.length)return {status:'unverified'};
  const seen=new Set();
  for(const row of snapshot.positions){
    const identity=row?.isin??row?.id;
    if(!validIsin(identity)||row.isin&&row.id&&row.isin!==row.id||seen.has(identity))return {status:'unverified'};
    seen.add(identity);
  }
  const row=snapshot.positions.find(p=>(p.isin??p.id)===id);
  if(!row){
    const funded=typeof source.accountContext==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(source.accountContext)&&
      snapshot.cashAccountContext===source.accountContext&&
      finite(snapshot.cashEUR)&&snapshot.cashEUR>=OBSERVED_LIMITS.entryEUR+1&&
      age(snapshot.cashObservedAt,now,OBSERVED_LIMITS.portfolioAgeMs);
    return {status:'absent',portfolioAt:source.collectedAt,entryFunded:funded,
      cashObservedAt:funded?snapshot.cashObservedAt:null};
  }
  if(!positive(row.marketValueEUR)||!positive(row.quantity)||
    !age(row.quantityObservedAt,now,OBSERVED_LIMITS.portfolioAgeMs))
    return {status:'unverified'};
  return {status:'held',portfolioAt:source.collectedAt,quantity:row.quantity,quantityObservedAt:row.quantityObservedAt};
}

/** Only the executable bid and ask of the authenticated EUR listing are sampled. */
export function brokerSample(product,quote,venueReceipt,now){
  if(!validProduct(product))return {reason:'product_unverified'};
  const route=venueReceipt?.rows?.[product.isin];
  if(route&&(!time(route.asOf)||route.asOf>now||now-route.asOf>=86400000))return {reason:'route_expired'};
  if(!route)return {reason:'route_unavailable'};
  if(!quote)return {reason:'book_missing'};
  if(!authenticatedVenue(venueReceipt,product.isin,quote.exchange,now))return {reason:'venue_unverified'};
  const id=product.isin,venue=quote.exchange;
  if(quote.isin!==id||quote.exchange!==venue||quote.currency!=='EUR'||quote.requestId!==id+'.'+venue||
    quote.source!=='Trade Republic ticker'||quote.quality!=='realtime'||quote.qualityId!=='realtime'||
    quote.marketOpen!==true||quote.open!==true||quote.openBasis!=='native_intraday_session_and_realtime_book'||
    !time(quote.sessionClose)||quote.sessionClose<=now+60000||
    !/^[a-f0-9]{64}$/.test(quote.rawSha256||''))return {reason:'book_unverified'};
  if(![quote.bid,quote.ask,quote.bidSize,quote.askSize,quote.bidDepthEUR,quote.askDepthEUR].every(positive)||
    quote.ask<quote.bid||quote.bidDepthEUR<OBSERVED_LIMITS.minDepthEUR||quote.askDepthEUR<OBSERVED_LIMITS.minDepthEUR||
    Math.abs(quote.bid*quote.bidSize-quote.bidDepthEUR)>Math.max(.01,quote.bidDepthEUR*1e-6)||
    Math.abs(quote.ask*quote.askSize-quote.askDepthEUR)>Math.max(.01,quote.askDepthEUR*1e-6))return {reason:'depth_unverified'};
  if(10000*(quote.ask-quote.bid)/quote.ask>OBSERVED_LIMITS.spreadBps)return {reason:'spread_wide'};
  if(!age(quote.receivedAt,now,OBSERVED_LIMITS.quoteAgeMs)||
    !age(quote.bidAt,now,OBSERVED_LIMITS.quoteAgeMs)||!age(quote.askAt,now,OBSERVED_LIMITS.quoteAgeMs)||
    quote.bidAt>quote.receivedAt||quote.askAt>quote.receivedAt||
    Math.abs(quote.askAt-quote.bidAt)>30000)return {reason:'quote_stale'};
  return {sample:{at:Math.min(quote.bidAt,quote.askAt),bid:quote.bid,ask:quote.ask,
    bidSize:quote.bidSize,askSize:quote.askSize,bidDepthEUR:quote.bidDepthEUR,askDepthEUR:quote.askDepthEUR,
    exchange:venue,rawSha256:quote.rawSha256,sessionClose:quote.sessionClose}};
}

export function updateSamples(prior,sample,now){
  let rows=Array.isArray(prior)?prior.filter(x=>x?.at>now-OBSERVED_LIMITS.windowMs&&x.at<=now&&x.exchange===sample.exchange):[];
  rows.sort((a,b)=>a.at-b.at);
  if(rows.length&&sample.at<rows.at(-1).at)return {rows,added:false};
  if(rows.length&&sample.at===rows.at(-1).at)return {rows,added:false};
  if(rows.length&&sample.at-rows.at(-1).at>OBSERVED_LIMITS.maxGapMs)rows=[];
  rows.push(sample);
  return {rows:rows.slice(-32),added:true};
}

/** Return candidate movement and its strength, without a trading recommendation. */
export function observedMove(product,rows,position,now){
  if(!validProduct(product)||!Array.isArray(rows)||rows.length<3)return {reason:'samples_insufficient'};
  const first=rows[0],last=rows.at(-1),previous=rows.at(-2);
  if(!rows.every((r,i)=>r.exchange===last.exchange&&positive(r.bid)&&positive(r.ask)&&
    r.ask>=r.bid&&time(r.at)&&r.at<=now&&(i===0||r.at>rows[i-1].at))||
    last.at-first.at<OBSERVED_LIMITS.minSpanMs||last.at-first.at>OBSERVED_LIMITS.windowMs||
    rows.some((r,i)=>i&&r.at-rows[i-1].at>OBSERVED_LIMITS.maxGapMs))return {reason:'samples_insufficient'};
  if(rows.some((r,i)=>i&&(Math.abs(pct(r.bid,rows[i-1].bid))>OBSERVED_LIMITS.maxStepPct||
    Math.abs(pct(r.ask,rows[i-1].ask))>OBSERVED_LIMITS.maxStepPct)))return {reason:'jump_unverified'};
  const count=rows.length;
  const entryQty=OBSERVED_LIMITS.entryEUR/first.ask;
  const entryReturn=r=>100*((r.bid-first.ask)*entryQty-OBSERVED_LIMITS.entryFeeEUR)/OBSERVED_LIMITS.entryEUR;
  const entryNetPct=entryReturn(last);
  let peakBid=0,maxDipPct=0;
  for(const r of rows){peakBid=Math.max(peakBid,r.bid);maxDipPct=Math.max(maxDipPct,100*(peakBid-r.bid)/peakBid);}
  const entryDepth=OBSERVED_LIMITS.entryEUR/OBSERVED_LIMITS.maxDepthShare;
  const rising=entryNetPct>=OBSERVED_LIMITS.entryNetPct&&entryReturn(previous)>=OBSERVED_LIMITS.entryNetPct&&
    last.at-previous.at>=OBSERVED_LIMITS.confirmGapMs&&maxDipPct<=OBSERVED_LIMITS.maxEntryDipPct&&
    first.askDepthEUR>=entryDepth&&previous.bidDepthEUR>=entryDepth&&
    last.bidDepthEUR>=entryDepth&&last.askDepthEUR>=entryDepth;
  const precedingPeak=Math.max(...rows.slice(0,-2).map(r=>r.bid));
  const dropFromPeak=r=>100*(precedingPeak-r.bid)/precedingPeak;
  const dropFromFirst=r=>100*(first.bid-r.bid)/first.bid;
  const falling=last.at-previous.at>=OBSERVED_LIMITS.confirmGapMs&&
    [previous,last].every(r=>dropFromPeak(r)>=OBSERVED_LIMITS.exitPeakDropPct||
    dropFromFirst(r)>=OBSERVED_LIMITS.exitWindowDropPct);
  const windowDecline=[previous,last].every(r=>dropFromFirst(r)>=OBSERVED_LIMITS.exitWindowDropPct);
  const movementBasis=falling?(windowDecline?'window_decline':'peak_retracement'):null;
  const side=falling?'fall':rising?'rise':null;
  if(!side)return {reason:'movement_below_threshold',entryNetPct,dropPct:Math.max(dropFromPeak(last),dropFromFirst(last))};
  let action='price_only';
  if(side==='rise'&&position.status==='absent'&&position.entryFunded===true)action='consider_entry';
  if(side==='fall'&&windowDecline&&position.status==='held'&&positive(position.quantity)&&
    last.bidSize>=position.quantity&&position.quantity*last.bid<=OBSERVED_LIMITS.maxDepthShare*last.bidDepthEUR)
    action='consider_exit';
  const changePct=side==='rise'?entryNetPct:-(windowDecline?dropFromFirst(last):dropFromPeak(last));
  const signal={schema:'tr-leva-osservata-v1',side,action,isin:product.isin,name:product.name,
    productType:'ETF',leverage:product.leverage*(product.direction==='short'?-1:1),
    productSource:product.sourceUrl,exchange:last.exchange,currency:'EUR',asOf:now,
    baselineAt:first.at,quoteAt:last.at,samples:count,changePct,movementBasis:side==='rise'?'executable_rise':movementBasis,
    observations:rows.map(r=>({at:r.at,bid:r.bid,ask:r.ask,bidSize:r.bidSize,askSize:r.askSize,
      bidDepthEUR:r.bidDepthEUR,askDepthEUR:r.askDepthEUR,rawSha256:r.rawSha256})),
    baselineAsk:first.ask,baselineBid:first.bid,peakBid:precedingPeak,
    bid:last.bid,ask:last.ask,bidSize:last.bidSize,askSize:last.askSize,rawSha256:last.rawSha256,sessionClose:last.sessionClose,
    spreadBps:10000*(last.ask-last.bid)/last.ask,
    bidDepthEUR:last.bidDepthEUR,askDepthEUR:last.askDepthEUR,
    quantity:action==='consider_exit'?position.quantity:null,
    quantityObservedAt:action==='consider_exit'?position.quantityObservedAt:null,
    cashObservedAt:action==='consider_entry'?position.cashObservedAt:null,
    portfolioAt:action==='price_only'?null:position.portfolioAt,
    portfolioReason:action==='price_only'?position.status==='unverified'?'Portafoglio non verificato o non recente':
      side==='rise'&&position.status==='absent'&&!position.entryFunded?'Liquidità del conto non verificata o insufficiente':
      side==='fall'&&!windowDecline?'Arretramento dal massimo senza calo sull’intera finestra':'Posizione non idonea a una valutazione operativa':null,
    eventKey:'observed-leverage-v1|'+product.isin+'|'+side+'|'+(action==='price_only'?'price':'action')+'|'+Math.floor(now/OBSERVED_LIMITS.cooldownMs)};
  return {signal,entryNetPct,dropPct:Math.max(dropFromPeak(last),dropFromFirst(last))};
}

/** Recheck the structured evidence at the push boundary. */
export function validObservedEvidence(e,now=Date.now()){
  if(e?.schema!=='tr-leva-osservata-v1'||!['rise','fall'].includes(e.side)||
    !['price_only','consider_entry','consider_exit'].includes(e.action)||!validIsin(e.isin)||
    e.productType!=='ETF'||!finite(e.leverage)||Math.abs(e.leverage)<=1||
    !/^https:\/\//.test(e.productSource||'')||e.currency!=='EUR'||
    !/^[A-Z0-9]{2,8}$/.test(e.exchange||'')||!age(e.asOf,now,OBSERVED_LIMITS.quoteAgeMs)||
    !age(e.quoteAt,now,OBSERVED_LIMITS.quoteAgeMs)||e.quoteAt>e.asOf||
    !time(e.baselineAt)||e.baselineAt>=e.quoteAt||e.quoteAt-e.baselineAt<OBSERVED_LIMITS.minSpanMs||
    e.quoteAt-e.baselineAt>OBSERVED_LIMITS.windowMs||!Number.isInteger(e.samples)||e.samples<3||
    ![e.baselineAsk,e.baselineBid,e.peakBid,e.bid,e.ask,e.bidSize,e.askSize,e.bidDepthEUR,e.askDepthEUR].every(positive)||
    e.ask<e.bid||e.baselineAsk<e.baselineBid||!finite(e.spreadBps)||
    Math.abs(e.spreadBps-10000*(e.ask-e.bid)/e.ask)>1e-6||e.spreadBps>OBSERVED_LIMITS.spreadBps||
    e.bidDepthEUR<OBSERVED_LIMITS.minDepthEUR||e.askDepthEUR<OBSERVED_LIMITS.minDepthEUR||
    Math.abs(e.bid*e.bidSize-e.bidDepthEUR)>Math.max(.01,e.bidDepthEUR*1e-6)||
    Math.abs(e.ask*e.askSize-e.askDepthEUR)>Math.max(.01,e.askDepthEUR*1e-6)||
    !/^[a-f0-9]{64}$/.test(e.rawSha256||'')||!time(e.sessionClose)||e.sessionClose<=now+60000||
    !finite(e.changePct)||
    e.eventKey!=='observed-leverage-v1|'+e.isin+'|'+e.side+'|'+(e.action==='price_only'?'price':'action')+'|'+Math.floor(e.asOf/OBSERVED_LIMITS.cooldownMs))return false;
  const observations=e.observations;
  if(!Array.isArray(observations)||observations.length!==e.samples||
    observations[0].at!==e.baselineAt||observations.at(-1).at!==e.quoteAt||
    observations[0].ask!==e.baselineAsk||observations[0].bid!==e.baselineBid||
    observations.at(-1).ask!==e.ask||observations.at(-1).bid!==e.bid||
    observations.at(-1).bidSize!==e.bidSize||observations.at(-1).askSize!==e.askSize||
    observations.at(-1).bidDepthEUR!==e.bidDepthEUR||observations.at(-1).askDepthEUR!==e.askDepthEUR||
    observations.at(-1).rawSha256!==e.rawSha256||
    observations.some((r,i)=>!time(r.at)||!positive(r.bid)||!positive(r.ask)||r.ask<r.bid||
      !positive(r.bidSize)||!positive(r.askSize)||!positive(r.bidDepthEUR)||!positive(r.askDepthEUR)||
      r.bidDepthEUR<OBSERVED_LIMITS.minDepthEUR||r.askDepthEUR<OBSERVED_LIMITS.minDepthEUR||
      Math.abs(r.bid*r.bidSize-r.bidDepthEUR)>Math.max(.01,r.bidDepthEUR*1e-6)||
      Math.abs(r.ask*r.askSize-r.askDepthEUR)>Math.max(.01,r.askDepthEUR*1e-6)||
      10000*(r.ask-r.bid)/r.ask>OBSERVED_LIMITS.spreadBps||!/^[a-f0-9]{64}$/.test(r.rawSha256||'')||
      (i>0&&(Math.abs(pct(r.bid,observations[i-1].bid))>OBSERVED_LIMITS.maxStepPct||
        Math.abs(pct(r.ask,observations[i-1].ask))>OBSERVED_LIMITS.maxStepPct))||
      (i>0&&(r.at<=observations[i-1].at||r.at-observations[i-1].at>OBSERVED_LIMITS.maxGapMs))))return false;
  const entryReturn=r=>100*((r.bid-e.baselineAsk)*(OBSERVED_LIMITS.entryEUR/e.baselineAsk)-OBSERVED_LIMITS.entryFeeEUR)/OBSERVED_LIMITS.entryEUR;
  const entryNetPct=entryReturn(observations.at(-1)),priorEntryNetPct=entryReturn(observations.at(-2));
  let runningPeak=0,maxDipPct=0;
  for(const r of observations){runningPeak=Math.max(runningPeak,r.bid);maxDipPct=Math.max(maxDipPct,100*(runningPeak-r.bid)/runningPeak);}
  const entryDepth=OBSERVED_LIMITS.entryEUR/OBSERVED_LIMITS.maxDepthShare;
  if(e.side==='rise'&&(e.movementBasis!=='executable_rise'||e.action==='consider_exit'||
    entryNetPct<OBSERVED_LIMITS.entryNetPct||priorEntryNetPct<OBSERVED_LIMITS.entryNetPct||
    observations.at(-1).at-observations.at(-2).at<OBSERVED_LIMITS.confirmGapMs||
    observations[0].askDepthEUR<entryDepth||observations.at(-2).bidDepthEUR<entryDepth||
    e.bidDepthEUR<entryDepth||e.askDepthEUR<entryDepth||
    maxDipPct>OBSERVED_LIMITS.maxEntryDipPct||Math.abs(e.changePct-entryNetPct)>1e-6))return false;
  const precedingPeak=Math.max(...observations.slice(0,-2).map(r=>r.bid));
  const dropFromPeak=r=>100*(precedingPeak-r.bid)/precedingPeak;
  const dropFromFirst=r=>100*(e.baselineBid-r.bid)/e.baselineBid;
  const windowDecline=observations.slice(-2).every(r=>dropFromFirst(r)>=OBSERVED_LIMITS.exitWindowDropPct);
  const expectedDrop=windowDecline?dropFromFirst(observations.at(-1)):dropFromPeak(observations.at(-1));
  if(e.side==='fall'&&(e.action==='consider_entry'||e.peakBid!==precedingPeak||
    observations.at(-1).at-observations.at(-2).at<OBSERVED_LIMITS.confirmGapMs||
    !observations.slice(-2).every(r=>dropFromPeak(r)>=OBSERVED_LIMITS.exitPeakDropPct||dropFromFirst(r)>=OBSERVED_LIMITS.exitWindowDropPct)||
    e.movementBasis!==(windowDecline?'window_decline':'peak_retracement')||
    e.action==='consider_exit'&&!windowDecline||e.changePct>=0||Math.abs(e.changePct+expectedDrop)>1e-6))return false;
  if(e.action!=='price_only'&&!age(e.portfolioAt,now,OBSERVED_LIMITS.portfolioAgeMs))return false;
  if(e.action==='consider_entry'&&!age(e.cashObservedAt,now,OBSERVED_LIMITS.portfolioAgeMs))return false;
  if(e.action==='price_only'&&!['Portafoglio non verificato o non recente','Posizione non idonea a una valutazione operativa',
    'Arretramento dal massimo senza calo sull’intera finestra','Liquidità del conto non verificata o insufficiente'].includes(e.portfolioReason))return false;
  if(e.action==='consider_exit'&&(!positive(e.quantity)||!age(e.quantityObservedAt,now,OBSERVED_LIMITS.portfolioAgeMs)||
    e.quantity>e.bidSize||e.quantity*e.bid>OBSERVED_LIMITS.maxDepthShare*e.bidDepthEUR))return false;
  return true;
}

async function withLock(data,run){
  const file=path.join(data,'observed-leverage.lock'),token=randomUUID();
  async function acquire(){await fs.writeFile(file,JSON.stringify({token,pid:process.pid,at:Date.now()}),{flag:'wx',mode:0o600});}
  try{await acquire();}catch(e){
    if(e.code!=='EEXIST')throw e;
    const owner=await readJson(file,null).catch(()=>null);
    if(!owner||!time(owner.at)||Date.now()-owner.at<180000)return {status:'already_running'};
    let alive=true;try{process.kill(owner.pid,0);}catch(error){alive=error.code!=='ESRCH';}
    if(alive)return {status:'already_running'};
    if((await readJson(file,null).catch(()=>null))?.token!==owner.token)return {status:'already_running'};
    await fs.rm(file,{force:true});try{await acquire();}catch(error){if(error.code==='EEXIST')return {status:'already_running'};throw error;}
  }
  try{return await run();}finally{if((await readJson(file,null).catch(()=>null))?.token===token)await fs.rm(file,{force:true});}
}

export async function runObservedLeverage({notify=false,asOf=Date.now(),
  root=process.env.TR_LIVE||'C:/Users/utente/Documents/TR-Screener-Autorun/push',
  data=process.env.TR_TACTICAL_DATA||path.join(root,'data','cache','tactical'),
  products=path.join(here,'tactical-products.json'),
  portfolioPath=process.env.TR_TACTICAL_PORTFOLIO||path.resolve(root,'..','mobile','private','portfolio-source.json'),
  send,now=()=>Date.now()}={}){
  const run=async()=>{
    const [list,live,market,venues,portfolio,prior]=await Promise.all([
      readJson(products),readJson(path.join(data,'live.json')),readJson(path.join(data,'market-status.json')),
      readJson(path.join(data,'account-venues.json')),readJson(portfolioPath,null).catch(()=>null),
      readJson(path.join(data,'observed-leverage-state.json'),{schema:1,rows:{},armed:{},lastAttempt:{},receipts:{},routeSeen:{}})]);
    if(!Array.isArray(list)||list.length!==13||new Set(list.map(p=>p.isin)).size!==13||!list.every(validProduct)||
      live?.schema!==1||market?.schema!==1||live.generation!==market.generation||
      live.asOfMs!==market.asOfMs||market.requested!==13||!age(market.asOfMs,asOf,OBSERVED_LIMITS.quoteAgeMs)||
      prior?.schema!==1||!prior.rows||!prior.armed||!prior.lastAttempt||!prior.receipts||!prior.routeSeen||
      ![prior.rows,prior.armed,prior.lastAttempt,prior.receipts,prior.routeSeen].every(v=>typeof v==='object'&&v!==null&&!Array.isArray(v)))
      throw Error('observed_market_or_state_unverified');
    const state=structuredClone(prior),status={status:'completed',asOf,mode:notify?'notify':'check',
      requested:13,bookReceived:Object.keys(live.rows||{}).length,validBooks:0,samplesAdded:0,
      eligible:0,actionable:0,priceOnly:0,sent:0,suppressed:0,notificationFailures:0,reasons:{},delivery:{}};
    const reason=r=>{status.reasons[r]=(status.reasons[r]||0)+1;};
    const candidates=[];
    for(const product of list){
      const id=product.isin,route=venues.rows?.[id];
      if(time(route?.asOf))state.routeSeen[id]=route.asOf;
      if(!route&&time(state.routeSeen[id])&&asOf-state.routeSeen[id]>=86400000){reason('route_expired');continue;}
      const book=brokerSample(product,live.rows?.[id],venues,asOf);
      if(!book.sample){reason(book.reason);continue;}
      status.validBooks++;
      const updated=updateSamples(state.rows[id],book.sample,asOf);
      state.rows[id]=updated.rows;
      if(updated.added)status.samplesAdded++;
      const position=portfolioPosition(portfolio,id,asOf);
      const result=observedMove(product,updated.rows,position,asOf);
      for(const side of ['rise','fall']){
        const strength=side==='rise'?result.entryNetPct:result.dropPct;
        if(finite(strength)&&strength<.2)
          for(const action of ['price_only',side==='rise'?'consider_entry':'consider_exit'])state.armed[key(id,side,action)]=true;
      }
      if(!result.signal){reason(result.reason);continue;}
      const signal=result.signal,k=key(id,signal.side,signal.action),last=state.lastAttempt[k];
      const actionKey=key(id,signal.side,signal.side==='rise'?'consider_entry':'consider_exit');
      if(signal.action==='price_only')reason(position.status==='unverified'?'portfolio_unverified':'action_not_eligible');
      if(state.armed[k]===false||time(last)&&asOf-last<OBSERVED_LIMITS.cooldownMs||
        signal.action==='price_only'&&time(state.lastAttempt[actionKey])&&asOf-state.lastAttempt[actionKey]<OBSERVED_LIMITS.cooldownMs){status.suppressed++;continue;}
      status.eligible++;if(signal.action==='price_only')status.priceOnly++;else status.actionable++;
      candidates.push({signal,k});
    }
    for(const id of Object.keys(state.rows))if(!list.some(p=>p.isin===id))delete state.rows[id];
    for(const [k,v] of Object.entries(state.lastAttempt))if(!time(v)||asOf-v>86400000)delete state.lastAttempt[k];
    if(!notify)return status;
    await saveJson(path.join(data,'observed-leverage-state.json'),state);
    for(const {signal,k} of candidates){
      if(now()-signal.quoteAt>=OBSERVED_LIMITS.quoteAgeMs){status.suppressed++;reason('quote_stale_before_send');continue;}
      state.armed[k]=false;state.lastAttempt[k]=now();
      state.receipts[signal.eventKey]={at:now(),status:'delivery_pending',action:signal.action};
      await saveJson(path.join(data,'observed-leverage-state.json'),state);
      let result;
      try{const sender=send||((await import('./tr-push.mjs')).sendSignal);
        result=await sender({observedLeverage:signal,root});}
      catch{result={status:'delivery_uncertain'};}
      const label=String(result?.status||'delivery_uncertain');
      if(label==='accepted_by_push_service'&&result.sent>0)status.sent++;else status.notificationFailures++;
      if(['device_selection_required','selected_device_not_registered','stale_quote','portfolio_stale','suspended_unvalidated_signal'].includes(label)){
        state.armed[k]=true;delete state.lastAttempt[k];
      }
      state.receipts[signal.eventKey]={at:now(),status:label,action:signal.action};
      status.delivery[label]=(status.delivery[label]||0)+1;
      await saveJson(path.join(data,'observed-leverage-state.json'),state);
    }
    for(const [id,r] of Object.entries(state.receipts))if(r.at<asOf-7*86400000)delete state.receipts[id];
    await saveJson(path.join(data,'observed-leverage-state.json'),state);
    await saveJson(path.join(data,'observed-leverage-status.json'),status);
    return status;
  };
  if(!notify)return run();
  await fs.mkdir(data,{recursive:true,mode:0o700});
  return withLock(data,run);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  try{
    if(process.argv.length!==3||!['--check','--notify'].includes(process.argv[2]))throw Error('Uso: node observed-leverage-monitor.mjs --check|--notify');
    const result=await runObservedLeverage({notify:process.argv[2]==='--notify'});
    console.log(JSON.stringify(result));if(result.notificationFailures)process.exitCode=2;
  }catch(e){console.error(e.message);process.exitCode=1;}
}
