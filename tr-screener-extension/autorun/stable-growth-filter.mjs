// Observed-price eligibility only. This module does not predict returns or place orders.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
export const STABLE_POLICY_VERSION='stable-observed-12h24h-v1';
export const DEFAULT_STABLE_POLICY=Object.freeze({maxDrawdownPct:1,maxBarDropPct:.5,maxDrawdownEpisodes:2,episodeThresholdPct:.3,minSessionCoverage:.9,maxGapMs:900000,maxAgeMs:120000,cadenceMs:600000});
const HOUR=3600000,finite=Number.isFinite,stamp=x=>Number.isSafeInteger(x)&&x>=1e12,hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const idOK=x=>typeof x==='string'&&/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(x);
export function stablePolicy(raw={}){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Configurazione stabilità non valida');
 const p={...DEFAULT_STABLE_POLICY};
 for(const k of Object.keys(p))if(raw[k]!==undefined){if(!finite(raw[k])||raw[k]<0)throw Error('Parametro stabilità non valido: '+k);p[k]=raw[k];}
 if(![300000,600000].includes(p.cadenceMs)||p.maxDrawdownPct>1||p.maxBarDropPct>.5||p.episodeThresholdPct<=0||p.episodeThresholdPct>.3||!Number.isInteger(p.maxDrawdownEpisodes)||p.maxDrawdownEpisodes>2||p.minSessionCoverage<.9||p.minSessionCoverage>1||p.maxGapMs>900000||p.maxAgeMs>120000)throw Error('Soglie di qualità intraday non valide');
 return p;
}
export function evaluateStableGrowth(e,{isin,exchange,currency='EUR',asOf,policy={}}={}){
 let p;try{p=stablePolicy(policy);}catch{return {eligible:false,status:'excluded',reason:'invalid_policy',policy:null,windows:[]};}
 const BAR=e?.cadenceMs;
 const base={eligible:false,status:'excluded',policy:p,version:STABLE_POLICY_VERSION,windows:[]};
 const no=reason=>({...base,reason});
 if(!stamp(asOf)||!idOK(isin)||!exchange||currency!=='EUR')return no('invalid_identity');
 if(e?.schema!=='tr-stable-intraday-v1'||e.isin!==isin||e.exchange!==exchange||e.currency!==currency||!['trade_republic','ls_exchange','yahoo_verified_listing'].includes(e.source)||!['trade_ohlc','midpoint_ohlc'].includes(e.priceBasis)||![300000,600000].includes(BAR)||BAR>p.cadenceMs)return no('missing_verified_intraday');
 if(!stamp(e.collectedAt)||e.collectedAt>asOf||asOf-e.collectedAt>p.maxAgeMs)return no('stale_collection');
 const c=e.calendar;
 if(c?.source!=='exchange_calendar'||c.exchange!==exchange||!stamp(c.fromAt)||!stamp(c.toAt)||c.toAt<asOf||c.fromAt>asOf-24*HOUR||!Array.isArray(c.sessions)||!c.sessions.length||c.sessions.length>128||c.sessions.some(s=>!s||typeof s!=='object')||asOf-c.fromAt>7*24*HOUR||c.toAt-asOf>7*24*HOUR)return no('unverified_calendar');
 const sessions=c.sessions.slice().sort((a,b)=>a.openAt-b.openAt);
 if(sessions.some((s,i)=>!stamp(s.openAt)||!stamp(s.closeAt)||s.closeAt<=s.openAt||s.openAt<c.fromAt||s.closeAt>c.toAt||(i&&sessions[i-1].closeAt>s.openAt)))return no('invalid_calendar');
 if(!sessions.some(s=>s.openAt<=asOf&&asOf<s.closeAt))return no('market_closed');
 if(!Array.isArray(e.bars)||e.bars.length<3||e.bars.length>3000||e.bars.some(b=>!b||typeof b!=='object'))return no('missing_path');
 const bars=e.bars.slice().sort((a,b)=>a.startAt-b.startAt);
 if(bars.some((b,i)=>!stamp(b.startAt)||!stamp(b.endAt)||b.endAt-b.startAt!==BAR||b.endAt>asOf||(i&&bars[i-1].endAt>b.startAt)||![b.open,b.high,b.low,b.close].every(v=>finite(v)&&v>0)||b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close)||b.low>b.high||b.forwardFilled===true||!sessions.some(s=>s.openAt<=b.startAt&&s.closeAt>=b.endAt)))return no('invalid_bars');
 const end=bars.at(-1).endAt;
 if(asOf-end>p.maxAgeMs)return no('stale_last_bar');
 const map=new Map(bars.map(b=>[b.endAt,b]));
 const expected=(start,finish)=>{
  const out=[];for(const s of sessions){for(let t=s.openAt+BAR;t<=Math.min(s.closeAt,finish);t+=BAR)if(t>start)out.push(t);}return out;
 };
 const baseline=start=>{
  const old=bars.findLast(b=>b.endAt<=start);
  if(!old||c.fromAt>old.startAt||expected(old.endAt,start).length)return null;
  return old;
 };
 const windows=[];
 for(const hours of [12,24]){
  const start=end-hours*HOUR,old=baseline(start),want=expected(start,end),rows=bars.filter(b=>b.endAt>start&&b.endAt<=end);
  if(!old||rows.length<12||want.length<12)return no('insufficient_'+hours+'h_history');
  let missing=0,longest=0,run=0;
  for(const t of want){if(!map.has(t)){missing++;run+=BAR;longest=Math.max(longest,run);}else run=0;}
  const coverage=(want.length-missing)/want.length;
  if(coverage<p.minSessionCoverage||longest>p.maxGapMs)return no('incomplete_'+hours+'h_path');
  let peak=old.close,maxDD=0,maxBar=0,episodes=0,inEpisode=false,previous=old.close;
  for(const b of rows){
   maxBar=Math.max(maxBar,100*(1-b.low/Math.max(previous,b.open,b.high)));
   // Conservatively place a bar's high before its low: no unseen intrabar recovery is assumed.
   for(const v of [b.open,b.high,b.low,b.close]){peak=Math.max(peak,v);maxDD=Math.max(maxDD,100*(1-v/peak));}
   // A bar's low counts even when the close has recovered. Consecutive lows
   // below the threshold belong to one episode until an observed recovery.
   const lowDD=100*(1-b.low/peak);
   if(!inEpisode&&lowDD>=p.episodeThresholdPct-1e-10){episodes++;inEpisode=true;}
   if(100*(1-b.close/peak)<p.episodeThresholdPct-1e-10)inEpisode=false;
   previous=b.close;
  }
  const returnPct=100*(rows.at(-1).close/old.close-1);
  const result={hours,startAt:start,endAt:end,baselineAt:old.endAt,returnPct,maxDrawdownPct:maxDD,maxBarDropPct:maxBar,drawdownEpisodes:episodes,observations:rows.length,expectedObservations:want.length,coverage,maxMissingOpenMs:longest};windows.push(result);
  if(!(returnPct>0))return {...no('nonpositive_'+hours+'h'),windows};
  if(maxDD>p.maxDrawdownPct+1e-10||maxBar>p.maxBarDropPct+1e-10||episodes>p.maxDrawdownEpisodes)return {...no('unstable_'+hours+'h'),windows};
 }
 const hourBase=baseline(end-HOUR);
 if(!hourBase||expected(end-HOUR,end).length<1)return {...no('insufficient_last_hour'),windows};
 const lastHourPct=100*(bars.at(-1).close/hourBase.close-1);
 if(lastHourPct< -1e-10)return {...no('last_hour_negative'),windows,lastHourPct};
 return {...base,eligible:true,status:'eligible',reason:'observed_stable_growth',windows,lastHourPct,receipt:{isin,source:e.source,exchange,currency,priceBasis:e.priceBasis,collectedAt:e.collectedAt,evaluatedAt:asOf,endAt:end,barsSha256:hash(bars),calendarSha256:hash(c),policySha256:hash(p),definition:'OHLC drawdown conservatively; episodes include intrabar lows, recovery below threshold; 12/24 elapsed hours; no forecast guarantee'}};
}
export function emptyStableContext(asOf,reason='complete_intraday_unavailable'){return {asOf,policy:{...DEFAULT_STABLE_POLICY},rows:{},reason,decisions:new Map()};}
export async function loadStableGrowthContext(directory,asOf){
 const context=emptyStableContext(asOf),root=path.join(directory,'mobile','private');
 try{context.policy=stablePolicy(JSON.parse(await fs.readFile(path.join(root,'stable-growth-policy.json'),'utf8')));}catch(e){if(e.code!=='ENOENT'){context.reason='invalid_policy';context.invalidPolicy=true;}}
 try{
  const f=path.join(root,'stable-growth-evidence.json'),st=await fs.stat(f);if(st.size>32*1024*1024)throw Error('oversize');
  const v=JSON.parse(await fs.readFile(f,'utf8'));
  if(v.schema!==1||!v.rows||typeof v.rows!=='object'||Array.isArray(v.rows))throw Error('schema');
  context.rows=v.rows;if(!context.invalidPolicy)context.reason='evidence_loaded';
 }catch{}
 return context;
}
export function stableDecision(context,isin,exchange='TIB'){
 const ctx=context||emptyStableContext(Date.now());const key=isin+'|'+exchange;
 if(!ctx.decisions)ctx.decisions=new Map();
 if(!ctx.decisions.has(key))ctx.decisions.set(key,ctx.invalidPolicy?{eligible:false,status:'excluded',reason:'invalid_policy'}:evaluateStableGrowth(ctx.rows?.[isin],{isin,exchange,currency:'EUR',asOf:ctx.asOf,policy:ctx.policy}));
 return ctx.decisions.get(key);
}
export function filterStableMarket(market,context){return {...market,rows:(market?.rows||[]).filter(r=>stableDecision(context,r.isin,r.exchange||'TIB').eligible),reason:'Sono ammesse solo alternative con percorso intraday stabile verificato a 12 e 24 ore.'};}
export function filterStableSnapshot(snapshot,context){
 if(!snapshot||typeof snapshot!=='object')return snapshot;
 const copy=structuredClone(snapshot),quoteFresh=row=>stamp(row?.quoteAt)&&row.quoteAt<=context?.asOf&&context.asOf-row.quoteAt<=120000,accept=row=>quoteFresh(row)&&stableDecision(context,row.toId,'TIB').eligible;
 copy.rankings=(Array.isArray(copy.rankings)?copy.rankings:[]).filter(r=>quoteFresh(r)&&stableDecision(context,r.id,r.exchange||'TIB').eligible);
 if(Array.isArray(copy.coverage?.rankGroups))copy.coverage.rankGroups=copy.coverage.rankGroups.map(g=>{const count=copy.rankings.filter(r=>r.assetType===g.assetType&&r.horizonDays===g.horizonDays).length;return {...g,sourceEligible:g.sourceEligible??g.eligible,eligible:count,included:count,status:count===g.eligible?g.status:count?'stable_filtered':'no_stable_eligible'};});
 if(copy.coverage){copy.coverage.sourceRankingsBeforeStability=copy.coverage.sourceRankingsBeforeStability??copy.coverage.rankingsBeforePayloadLimit;copy.coverage.rankingsIncluded=copy.rankings.length;copy.coverage.rankingsBeforePayloadLimit=copy.rankings.length;}
 const a=copy.reallocation;
 if(a){
  a.scenarios=(Array.isArray(a.scenarios)?a.scenarios:[]).filter(r=>r&&accept(r));
  a.proposals=(Array.isArray(a.proposals)?a.proposals:[]).filter(r=>r&&accept(r));
  for(const p of a.byPosition||[])for(const group of p.horizons||[]){
   group.scenarios=(group.scenarios||[]).filter(accept);
   if(group.lastComparison)group.lastComparison={...group.lastComparison,scenarios:[]};
   if(!group.scenarios.length){group.reason='Nessuna alternativa con rialzo stabile verificato a 12 e 24 ore. Dati intraday completi mancanti oppure soglie non superate.';}
  }
  if(!a.scenarios.length&&!a.proposals.length&&!(a.byPosition||[]).some(p=>(p.horizons||[]).some(h=>h.scenarios?.length))){a.status='blocked';a.reason='Nessuna alternativa con percorso stabile verificato a 12 e 24 ore e prezzi attuali. Le posizioni e i controlli di rischio restano visibili.';}
  a.scenarioCoverage={...a.scenarioCoverage,qualifiedPairs:(a.byPosition||[]).reduce((n,p)=>n+(p.horizons||[]).reduce((s,h)=>s+(h.scenarios?.length||0),0),0),reason:'Filtro osservato 12/24 ore applicato; le stime di guadagno restano scenari.'};
 }
 const receipt=stableFilterReceipt(context);
 copy.stableGrowthFilter={version:receipt.version,asOf:receipt.asOf,policySha256:receipt.policySha256,sourceStatus:receipt.sourceStatus,examined:receipt.examined,eligible:receipt.eligible,evidenceSha256:hash(receipt.decisions.map(d=>({...d,receipt:d.receipt?{...d.receipt,evaluatedAt:null}:undefined})))};return copy;
}
export function stableFilterReceipt(context){
 const ctx=context||emptyStableContext(Date.now());const decisions=[...(ctx.decisions?.entries()||[])].map(([key,v])=>({isin:key.split('|')[0],exchange:key.split('|')[1],eligible:v.eligible,reason:v.reason,windows:v.windows,receipt:v.receipt}));
 return {version:STABLE_POLICY_VERSION,asOf:ctx.asOf,policy:ctx.policy,policySha256:hash(ctx.policy),sourceStatus:ctx.reason,examined:decisions.length,eligible:decisions.filter(x=>x.eligible).length,decisions};
}
export function stableFilterText(context){const p=context?.policy||DEFAULT_STABLE_POLICY;return 'Filtro notifiche: rialzo osservato positivo a 12 e 24 ore; arretramento massimo '+p.maxDrawdownPct+'%, calo per barra fino a '+p.cadenceMs/60000+' minuti massimo '+p.maxBarDropPct+'%, massimo '+p.maxDrawdownEpisodes+' episodi dal picco di almeno '+p.episodeThresholdPct+'%, ultima ora non negativa. Copertura delle sedute almeno '+Math.round(p.minSessionCoverage*100)+'%; nessun buco aperto oltre '+p.maxGapMs/60000+' minuti; ultimo dato entro '+p.maxAgeMs/60000+' minuti. Dati insufficienti: strumento escluso. Stabilità osservata, non garanzia futura.';}
export function filterStableReview(review,context){
 const result=structuredClone(review);
 result.opportunities=(result.opportunities||[]).filter(r=>r.status==='unavailable'||stableDecision(context,r.isin,r.exchange||'TIB').eligible);
 result.switches=(result.switches||[]).filter(r=>r.toId&&stableDecision(context,r.toId,'TIB').eligible);
 result.positions=(result.positions||[]).map(p=>{
  const verified=Array.isArray(p.stableTargetIds)&&p.stableTargetIds.every(id=>stableDecision(context,id,'TIB').eligible);
  if(p.alternative&&!stableDecision(context,p.alternative.toIsin,'TIB').eligible)p.alternative=null;
  if(!verified){p.alternative=null;p.detail='Proposte di acquisto sospese: percorso stabile a 12 e 24 ore non verificato.'+(finite(p.marketValueEUR)?' Valore posizione '+p.marketValueEUR.toFixed(2)+' EUR.':'')+(finite(p.weightPct)?' Peso '+p.weightPct.toFixed(2)+'%.':'');if(/cambio|riallocaz/i.test(p.action||''))p.action='Riallocazione sospesa; controlla i rischi della posizione';}
  return p;
 });
 result.stableGrowthFilter=stableFilterReceipt(context);
 result.coverage=[result.coverage,'Filtro rialzo stabile 12/24 ore: '+result.stableGrowthFilter.eligible+' idonei su '+result.stableGrowthFilter.examined+' verificati; dati mancanti esclusi.'].filter(Boolean).join(' ');
 return result;
}
