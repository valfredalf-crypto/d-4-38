/** Read-only, instrument-bound TR quotes and completed daily candles for verified leveraged UCITS ETFs. */
import * as fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const DAY = 86400000;
const SOCKET = 'wss://api.traderepublic.com/';
const clock = () => Date.now();
const sleep = n => new Promise(resolve => setTimeout(resolve, n));
const positive = value => (typeof value === 'string' || typeof value === 'number') && Number.isFinite(Number(value)) && Number(value) > 0;
const day = t => new Date(t).toISOString().slice(0, 10);
const evidence = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function insist(condition, reason) { if (!condition) throw new Error(reason); }

export function readProducts(input) {
  const items = Array.isArray(input) ? input : input.items;
  insist(Array.isArray(items) && items.length > 0 && items.length <= 100, 'empty or unexpected product list');
  const ids = new Set();
  return items.map(x => {
    insist(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(x.isin) && !ids.has(x.isin), 'duplicate/invalid ISIN');
    const direction = x.direction;
    insist(x.productType === 'ETF' && (direction === 'long' || direction === 'short') && typeof x.leverage === 'number' && x.leverage > 1, 'product is not a classified leveraged ETF');
    const source = x.issuerKidUrl || x.issuerUrl || x.sourceUrl;
    insist(x.currency === 'EUR' && typeof x.name === 'string' && /^https:\/\//.test(source) && /^\d{4}-\d{2}-\d{2}/.test(x.sourceAsOf), 'missing classification provenance');
    ids.add(x.isin);
    return {...x,kind:'etf',signedLeverage:x.leverage*(direction==='short'?-1:1),issuerEvidenceUrl:source};
  });
}

export function homeVenue(home) {
  const exchange = home?.exchangeId;
  insist(typeof exchange==='string' && /^[A-Z0-9]{2,8}$/.test(exchange) && (!home.exchange?.id || home.exchange.id===exchange), 'inconsistent home venue');
  insist((home.currency?.id || home.currency)==='EUR', 'home currency not EUR');
  return exchange;
}

export function accountRoute(isin, proof, now) {
  insist(proof && (!proof.isin || proof.isin===isin) && proof.source==='authenticated_native_ticker_export', 'account route evidence unavailable');
  insist(typeof proof.exchange==='string' && /^[A-Z0-9]{2,8}$/.test(proof.exchange) && proof.currency==='EUR' && proof.requestId===isin+'.'+proof.exchange, 'account route identity or currency conflict');
  insist(Number.isSafeInteger(proof.asOf) && now>=proof.asOf && now-proof.asOf<=DAY, 'account route expired or future');
  return proof;
}

export function listedVenue(isin, proof, instrument) {
  insist(instrument?.isin===isin && instrument.jurisdictions?.IT?.active===true && instrument.tradable===true && instrument.sanctioned!==true && Array.isArray(instrument.listings), 'instrument identity or Italian trading eligibility unverified');
  const listings=instrument.listings.filter(x=>x.slug===proof.exchange && x.active===true);
  insist(listings.length===1 && listings[0].currencyId===proof.currency, 'account listing or listing currency unverified');
  return {exchangeId:proof.exchange, currency:{id:proof.currency}, routeEvidence:proof};
}

export function sessionForQuote(venue, intraday, ticker, now) {
  const resolution=intraday?.resolution,close=intraday?.expectedClosingTime,latest=intraday?.lastAggregateEndTime;
  insist(Number.isSafeInteger(resolution) && resolution>0 && resolution<=600000 && Array.isArray(intraday.aggregates), 'instrument session not evidenced');
  insist(Number.isSafeInteger(close) && close>now && close-now<=DAY, 'outside instrument session');
  insist(Number.isSafeInteger(latest) && latest<=now && now-latest<=resolution+300000, 'intraday stream stalled');
  const last=intraday.aggregates.at(-1),first=intraday.aggregates[0];
  insist(Number.isSafeInteger(first?.time) && Number.isSafeInteger(last?.time) && last.time>=first.time && last.time<=now && now-last.time<=resolution+300000 && positive(last.close), 'no recent instrument session bar');
  insist([ticker.bid?.time,ticker.ask?.time].every(t=>Number.isSafeInteger(t) && t>=first.time && t<close), 'book outside its instrument session');
  // These are current session observations of this exact listing, not the public customer's default venue's open flag.
  return {...venue,open:true,openBasis:'native_intraday_session_and_realtime_book',sessionClose:close,sessionLastBar:last.time};
}

export function quoteRow(isin, home, ticker, receivedAt) {
  const exchange = homeVenue(home);
  insist(home.open === true, 'market closed or unavailable');
  if (ticker.exchangeId||ticker.exchange) insist((ticker.exchangeId||ticker.exchange?.id||ticker.exchange)===exchange,'ticker venue mismatch');
  if (ticker.currencyId||ticker.currency) insist((ticker.currencyId||ticker.currency?.id||ticker.currency)==='EUR','ticker currency mismatch');
  insist(ticker.qualityId === 'realtime', 'broker did not label book real-time');
  const b=ticker.bid, a=ticker.ask;
  insist(positive(b?.price) && positive(a?.price) && positive(b?.size) && positive(a?.size), 'missing quoted price or size');
  const bid=Number(b.price),ask=Number(a.price),bidAt=b.time,askAt=a.time;
  insist(bid<=ask,'crossed book');
  insist([bidAt,askAt].every(t=>Number.isSafeInteger(t) && t<=receivedAt && receivedAt-t<=120000), 'expired or future book');
  insist(Math.abs(bidAt-askAt)<=30000, 'bid and ask timestamps unsynchronised');
  return {isin,currency:'EUR',exchange,bid,ask,bidAt,askAt,bidSize:Number(b.size),askSize:Number(a.size),
    bidDepthEUR:bid*Number(b.size),askDepthEUR:ask*Number(a.size),receivedAt,marketOpen:true,open:true,quality:'realtime',qualityId:'realtime',
    source:'Trade Republic ticker',sourceUrl:SOCKET,requestId:isin+'.'+exchange,rawSha256:evidence(ticker),
    openBasis:home.openBasis||'public_home_exchange_status',sessionClose:home.sessionClose,sessionLastBar:home.sessionLastBar,routeEvidence:home.routeEvidence};
}

export function historyRow(isin,home,chart,receivedAt) {
  const exchange=homeVenue(home);
  if (chart.exchangeId||chart.exchange) insist((chart.exchangeId||chart.exchange?.id||chart.exchange)===exchange,'history venue mismatch');
  if (chart.currencyId||chart.currency) insist((chart.currencyId||chart.currency?.id||chart.currency)==='EUR','history currency mismatch');
  insist(chart.resolution===DAY && Array.isArray(chart.aggregates),'daily cadence not confirmed');
  const bars=[], flatZeroVolume=[], largeChanges=[], adjustedMarks=[];
  let previousTime=0;
  for (const q of chart.aggregates) {
    const t=q.time;
    insist(Number.isSafeInteger(t) && t>previousTime && t%DAY===0,'duplicate, conflicting or unaligned daily timestamp');
    previousTime=t;
    insist(t<=receivedAt,'daily bucket starts in the future');
    if (t+DAY>receivedAt) continue;  // never use an unfinished UTC daily bucket
    const [o,h,l,c]=[q.open,q.high,q.low,q.close].map(Number);
    insist([o,h,l,c].every(positive) && h>=Math.max(o,c,l) && l<=Math.min(o,c,h), 'inconsistent daily OHLC');
    const label=day(t);
    if (Number(q.volume)===0 && o===h && h===l && l===c) flatZeroVolume.push(label);
    if (positive(q.adjValue) && Math.abs(Number(q.adjValue)/c-1)>1e-8) adjustedMarks.push(label);
    if (bars.length && Math.abs(c/bars.at(-1)[1]-1) > .35) largeChanges.push(label);
    bars.push([label,c]);
  }
  insist(bars.length>=100,'short daily series');
  const firstDay=bars[0][0],lastDay=bars.at(-1)[0],lastTime=Date.parse(lastDay);
  insist(lastTime+DAY<=receivedAt && receivedAt-lastTime<7*DAY,'history is stale');
  return {isin,currency:'EUR',exchange,basis:'daily_close',source:'Trade Republic aggregateHistoryLight 1y',
    sourceUrl:SOCKET,requestId:isin+'.'+exchange,resolutionMs:DAY,receivedAt,cacheDay:day(receivedAt),
    firstDay,lastDay,completeAfterMs:DAY,observations:bars.length,flatZeroVolume,largeChanges,adjustedMarks,
    corporateActionsVerified:false,rawSha256:evidence(chart),bars};
}

async function atomicJson(file, obj) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  await fs.writeFile(tmp,JSON.stringify(obj),'utf8');
  try {
    for(let i=0;;i++) {
      try { await fs.rename(tmp,file);return; }
      catch(e) { if (i>=3 || !['EPERM','EBUSY'].includes(e.code)) throw e; await sleep(60*(i+1)); }
    }
  } finally { await fs.rm(tmp,{force:true}); }
}
async function load(file) {
  try { return JSON.parse(await fs.readFile(file,'utf8')); }
  catch(e) { if (e.code==='ENOENT') return null; throw e; }
}

export class Wire {
  #pending=new Map(); #seq=100; #next=0;
  constructor() {
    this.ws=new WebSocket(SOCKET,{headers:{Origin:'https://app.traderepublic.com'}});
    this.ws.addEventListener('message',({data})=>{
      const msg=String(data);
      if (msg==='connected') { this.ack?.(); return; }
      const m=/^(\d+) (A|E|C)(?: (.*))?$/s.exec(msg);
      if(!m) return;
      const pending=this.#pending.get(Number(m[1]));
      if(!pending) return;
      try {
        if(m[2]!=='A') throw new Error('market stream rejected or ended');
        pending.resolve(JSON.parse(m[3]));
      } catch(e) {pending.reject(e);}
    });
    this.ws.addEventListener('close',()=>this.fail(new Error('market socket closed')));
    this.ws.addEventListener('error',()=>this.fail(new Error('market socket connection failed')));
  }
  fail(error) { this.nack?.(error);for(const p of this.#pending.values()) p.reject(error); }
  async ready() {
    let timer;
    try {
      await new Promise((resolve,reject)=>{
        this.ack=resolve;this.nack=reject;
        timer=setTimeout(()=>reject(new Error('market socket acknowledgement timeout')),6500);
        this.ws.addEventListener('open',()=>this.ws.send('connect 31 {"locale":"it"}'),{once:true});
      });
    } finally {clearTimeout(timer);this.ack=this.nack=null;}
  }
  async get(request) {
    const start=Math.max(this.#next,clock()); this.#next=start+140; await sleep(Math.max(0,start-clock()));
    insist(this.ws.readyState===1,'market socket unavailable');
    const id=++this.#seq;let timer;
    try {
      return await new Promise((resolve,reject)=>{
        this.#pending.set(id,{resolve,reject});
        timer=setTimeout(()=>reject(new Error('market request timeout')),5000);
        this.ws.send('sub '+id+' '+JSON.stringify(request));
      });
    } finally {
      clearTimeout(timer);this.#pending.delete(id);
      if(this.ws.readyState===1) this.ws.send('unsub '+id);
    }
  }
  close(){ if(this.ws.readyState<2) this.ws.close(); }
}

export async function collect(products,output,{wireFactory=()=>new Wire(),wall=clock,accountVenues=null}={}) {
  await fs.mkdir(output,{recursive:true});
  const started=wall(), errors={}, rows={},historyRows={};
  const old=await load(path.join(output,'history.json'));
  let wire;
  const note=(id,field,err)=>{(errors[id]??={})[field]=String(err.message||err).slice(0,140);};
  try {
    wire=wireFactory();await wire.ready();
    let cursor=0;
    async function worker() {
      while(cursor<products.length){
        const {isin}=products[cursor++];
        if(wall()-started>34000) { note(isin,'market','acquisition deadline');continue; }
        let home,exchange,proof;
        try {
          if (accountVenues!==null) {
            proof=accountRoute(isin,accountVenues.rows?.[isin],wall());
            home=listedVenue(isin,proof,await wire.get({type:'instrument',id:isin}));
          } else home=await wire.get({type:'homeInstrumentExchange',id:isin}); // diagnostic module invocation only
          exchange=homeVenue(home);
        }
        catch(e){note(isin,'home',e);continue;}
        const cache=old?.rows?.[isin], current=wall();
        const reusable=cache?.currency==='EUR' && cache.exchange===exchange && cache.basis==='daily_close' &&
          cache.cacheDay===day(current) && cache.receivedAt<=current && Array.isArray(cache.bars) && cache.bars.length>=100;
        await Promise.all([
          (async()=>{
            try {
              if(!proof && !home.open) throw new Error('market closed');
              const id=isin+'.'+exchange;
              const [tick,session]=await Promise.all([wire.get({type:'ticker',id}),proof ? wire.get({type:'aggregateHistoryLight',range:'1d',id}) : null]);
              const now=wall();
              rows[isin]=quoteRow(isin,proof ? sessionForQuote(home,session,tick,now) : home,tick,now);
            } catch(e){note(isin,'book',e);}
          })(),
          (async()=>{
            try {
              if(reusable){historyRows[isin]=cache;return;}
              const q=await wire.get({type:'aggregateHistoryLight',range:'1y',id:isin+'.'+exchange});
              historyRows[isin]=historyRow(isin,home,q,wall());
            } catch(e){note(isin,'history',e);}
          })(),
        ]);
      }
    }
    await Promise.all(Array.from({length:Math.min(products.length,4)},worker));
  } catch(e) {note('global','transport',e);}
  finally {wire?.close();}
  const receiptAt=wall();
  // Preserve yesterday's verified history when a retry fails, without making it appear freshly acquired.
  for(const p of products){
    const c=old?.rows?.[p.isin];
    let allowed=true;
    if(accountVenues!==null) {try {allowed=accountRoute(p.isin,accountVenues.rows?.[p.isin],receiptAt).exchange===c?.exchange;} catch {allowed=false;}}
    if(allowed && !historyRows[p.isin] && c?.currency==='EUR' && Array.isArray(c.bars) && c.receivedAt<=receiptAt && receiptAt-Date.parse(c.lastDay)<7*DAY) historyRows[p.isin]=c;
  }
  // Quote freshness is checked again after all instruments have arrived.
  for(const [id,q] of Object.entries(rows)){
    if(Math.max(receiptAt-q.bidAt,receiptAt-q.askAt)>120000){delete rows[id];note(id,'book','expired before publication');}
  }
  const header={schema:1,asOf:new Date(receiptAt).toISOString(),asOfMs:receiptAt,receivedAt:receiptAt,generation:started,requested:products.length};
  const history={...header,source:'Trade Republic aggregateHistoryLight 1y',rows:historyRows}, live={...header,source:'Trade Republic ticker',rows,errors};
  await atomicJson(path.join(output,'history.json'),history);
  await atomicJson(path.join(output,'live.json'),live);
  await atomicJson(path.join(output,'market-status.json'),{...header,withHistory:Object.keys(historyRows).length,withBook:Object.keys(rows).length,errors});
  return {started,asOf:header.asOf,histories:Object.keys(historyRows).length,freshBooks:Object.keys(rows).length,errors};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const {values}=parseArgs({options:{cohort:{type:'string'},output:{type:'string'},'account-venues':{type:'string'}}});
  if(!values.cohort||!values.output)throw new Error('Usage: node collect-market.mjs --cohort FILE --output DIRECTORY [--account-venues FILE]');
  const products=readProducts(JSON.parse(await fs.readFile(values.cohort,'utf8')));
  const accountVenues=await load(values['account-venues'] || path.join(path.resolve(values.output),'account-venues.json')) || {rows:{}};
  const result=await collect(products,path.resolve(values.output),{accountVenues});
  console.log(JSON.stringify(result));
  if(result.errors.global)process.exitCode=2;
}
