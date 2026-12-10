// Observed-price eligibility only. This module does not predict returns or place orders.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
export const STABLE_POLICY_VERSION='stable-observed-12h24h-v1';
export const DEFAULT_STABLE_POLICY=Object.freeze({maxDrawdownPct:1,maxBarDropPct:.5,maxDrawdownEpisodes:2,episodeThresholdPct:.3,minSessionCoverage:.9,maxGapMs:900000,maxAgeMs:120000,cadenceMs:600000});
const HOUR=3600000,finite=Number.isFinite,stamp=x=>Number.isSafeInteger(x)&&x>=1e12,hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const idOK=x=>typeof x==='string'&&/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(x);
// Archive bars are genuine observations, not proof of their calendar or price
// basis. Keep that distinction when wiring the archive into the normal reader.
export function nativeObservationEvidence(row,isin){
 if(!row||row.schema!=='tr-native-intraday-retention-v1'||row.isin!==isin||!idOK(isin)||row.exchange!=='TIB'||row.currency!=='EUR'||row.requestId!==isin+'.TIB'||row.source!=='Trade Republic aggregateHistoryLight 1d'||!stamp(row.receivedAt)||![60000,300000,600000].includes(row.cadenceMs)||!Array.isArray(row.bars))return null;
 const receipts=Array.isArray(row.receipts)?row.receipts:[];
 const receipt=receipts.findLast(r=>r?.requestId===row.requestId&&r.receivedAt===row.receivedAt&&/^[a-f0-9]{64}$/i.test(r.rawSha256||'')&&/^[a-f0-9]{64}$/i.test(r.identitySha256||''));
 if(!receipt)return null;
 return {schema:'tr-stable-intraday-v1',isin,exchange:row.exchange,currency:row.currency,source:'trade_republic',cadenceMs:row.cadenceMs,collectedAt:row.receivedAt,bars:row.bars,
   // Never infer these from the first bar, expectedClosingTime, or another venue.
   priceBasis:null,calendar:null,metadataStatus:'unverified_native_observations',
   observationProvenance:{schema:row.schema,requestId:row.requestId,receivedAt:row.receivedAt,rawSha256:receipt.rawSha256,identitySha256:receipt.identitySha256}};
}
function observedDiagnostics(e,asOf,observationAt=asOf){
 const inputCount=Array.isArray(e?.bars)?e.bars.length:0;
 const bars=inputCount<=3000&&Array.isArray(e?.bars)?e.bars.filter(b=>b&&stamp(b.startAt)&&stamp(b.endAt)&&b.endAt<=asOf):[];
 const end=bars.length?Math.max(...bars.map(b=>b.endAt)):null;
 return {source:e?.source??null,exchange:e?.exchange??null,currency:e?.currency??null,inputKind:e?.observationProvenance?'native_observations':'verified_evidence',
  observations:bars.length,inputObservations:inputCount,collectedAt:e?.collectedAt??null,collectionAgeMs:stamp(e?.collectedAt)?observationAt-e.collectedAt:null,lastBarAt:end,lastBarAgeMs:end===null?null:asOf-end,
  calendarStatus:e?.calendar?'present_not_yet_validated':'missing',priceBasisStatus:['trade_ohlc','midpoint_ohlc'].includes(e?.priceBasis)?'present_not_yet_validated':'missing',
  windows:[12,24].map(hours=>({hours,startAt:end===null?null:end-hours*HOUR,endAt:end,observations:end===null?0:bars.filter(b=>b.endAt>end-hours*HOUR).length,expectedObservations:null,coverage:null,maxMissingOpenMs:null,calendarVerified:false}))};
}
export function stablePolicy(raw={}){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Configurazione stabilità non valida');
 const p={...DEFAULT_STABLE_POLICY};
 for(const k of Object.keys(p))if(raw[k]!==undefined){if(!finite(raw[k])||raw[k]<0)throw Error('Parametro stabilità non valido: '+k);p[k]=raw[k];}
 if(![300000,600000].includes(p.cadenceMs)||p.maxDrawdownPct>1||p.maxBarDropPct>.5||p.episodeThresholdPct<=0||p.episodeThresholdPct>.3||!Number.isInteger(p.maxDrawdownEpisodes)||p.maxDrawdownEpisodes>2||p.minSessionCoverage<.9||p.minSessionCoverage>1||p.maxGapMs>900000||p.maxAgeMs>120000)throw Error('Soglie di qualità intraday non valide');
 return p;
}
function evaluateStableGrowthAt(e,{isin,exchange,currency='EUR',asOf,policy={}}={},observationAt=asOf,maxCollectionAgeMs=null){
 let p;try{p=stablePolicy(policy);}catch{return {eligible:false,status:'excluded',reason:'invalid_policy',policy:null,windows:[]};}
 const BAR=e?.cadenceMs;
 const base={eligible:false,status:'excluded',policy:p,version:STABLE_POLICY_VERSION,windows:[],diagnostics:observedDiagnostics(e,asOf,observationAt)};
 const no=reason=>({...base,reason});
 if(!stamp(asOf)||!idOK(isin)||!exchange||currency!=='EUR')return no('invalid_identity');
 if(!e)return no('series_absent');
 if(e.schema!=='tr-stable-intraday-v1')return no('invalid_intraday_schema');
 if(e.isin!==isin||e.exchange!==exchange||e.currency!==currency)return no('intraday_identity_mismatch');
 if(!['trade_republic','ls_exchange','yahoo_verified_listing'].includes(e.source))return no('unverified_source');
 if(!Array.isArray(e.bars)||!e.bars.length)return no('series_absent');
 const missingMetadata=[];
 if(!['trade_ohlc','midpoint_ohlc'].includes(e.priceBasis))missingMetadata.push('price_basis');
 if(!e.calendar)missingMetadata.push('calendar');
 if(missingMetadata.length)return {...no('missing_verified_metadata'),diagnostics:{...base.diagnostics,missingMetadata}};
 if(![300000,600000].includes(BAR)||BAR>p.cadenceMs)return no('unsupported_native_cadence');
 if(!stamp(e.collectedAt)||!stamp(observationAt)||e.collectedAt>observationAt||observationAt-e.collectedAt>(maxCollectionAgeMs??p.maxAgeMs))return no('stale_collection');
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
 let firstFailure=null;
 for(const hours of [12,24]){
  const start=end-hours*HOUR,old=baseline(start),want=expected(start,end),rows=bars.filter(b=>b.endAt>start&&b.endAt<=end);
  let missing=0,longest=0,run=0;
  for(const t of want){if(!map.has(t)){missing++;run+=BAR;longest=Math.max(longest,run);}else run=0;}
  const coverage=want.length?(want.length-missing)/want.length:0;
  const coverageResult={hours,startAt:start,endAt:end,baselineAt:old?.endAt??null,observations:rows.length,expectedObservations:want.length,coverage,maxMissingOpenMs:longest};
  if(!old||rows.length<12||want.length<12){windows.push({...coverageResult,status:'insufficient_history'});firstFailure??='insufficient_'+hours+'h_history';continue;}
  if(coverage<p.minSessionCoverage||longest>p.maxGapMs){windows.push({...coverageResult,status:'incomplete_path'});firstFailure??='incomplete_'+hours+'h_path';continue;}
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
  if(!(returnPct>0))firstFailure??='nonpositive_'+hours+'h';
  if(maxDD>p.maxDrawdownPct+1e-10||maxBar>p.maxBarDropPct+1e-10||episodes>p.maxDrawdownEpisodes)firstFailure??='unstable_'+hours+'h';
 }
 base.diagnostics={...base.diagnostics,calendarStatus:'verified',priceBasisStatus:'verified',windows:windows.map(w=>({...w,calendarVerified:true}))};
 if(firstFailure)return {...no(firstFailure),windows};
 const hourBase=baseline(end-HOUR);
 if(!hourBase||expected(end-HOUR,end).length<1)return {...no('insufficient_last_hour'),windows};
 const lastHourPct=100*(bars.at(-1).close/hourBase.close-1);
 if(lastHourPct< -1e-10)return {...no('last_hour_negative'),windows,lastHourPct};
 return {...base,eligible:true,status:'eligible',reason:'observed_stable_growth',windows,lastHourPct,receipt:{isin,source:e.source,exchange,currency,priceBasis:e.priceBasis,collectedAt:e.collectedAt,evaluatedAt:asOf,endAt:end,barsSha256:hash(bars),calendarSha256:hash(c),policySha256:hash(p),definition:'OHLC drawdown conservatively; episodes include intrabar lows, recovery below threshold; 12/24 elapsed hours; no forecast guarantee'}};
}
export function evaluateStableGrowth(e,args={}){return evaluateStableGrowthAt(e,args,args.asOf);}

/** A retrospective observation is never a current purchase approval. */
export function scanHistoricalStableGrowth(e,{isin,exchange,currency='EUR',asOf,policy={}}={}){
 const base={status:'not_evaluated',currentPurchaseEligible:false,lookbackHours:72,scanned:0,
   observedAt:asOf,capturedAt:e?.collectedAt??null,lastHistoricalEndAt:null};
 if(!stamp(asOf)||!e||e.schema!=='tr-stable-intraday-v1'||e.isin!==isin||e.exchange!==exchange||e.currency!==currency)
  return {...base,reason:'evidence_identity_unverified'};
 if(!['trade_ohlc','midpoint_ohlc'].includes(e.priceBasis)||!e.calendar)
  return {...base,reason:'calendar_or_price_basis_unverified'};
 if(!Array.isArray(e.bars)||e.bars.length>3000||!stamp(e.collectedAt)||e.collectedAt>asOf||asOf-e.collectedAt>72*HOUR)
  return {...base,reason:'historical_capture_unavailable'};
 const ends=[...new Set(e.bars.map(b=>b?.endAt).filter(t=>stamp(t)&&t<asOf&&t>=asOf-72*HOUR))].sort((a,b)=>b-a);
 let scanned=0,latestReason=null;
 for(const endAt of ends){
  const clipped={...e,bars:e.bars.filter(b=>stamp(b?.endAt)&&b.endAt<=endAt)};
  const result=evaluateStableGrowthAt(clipped,{isin,exchange,currency,asOf:endAt,policy},asOf,72*HOUR);
  scanned++;latestReason??=result.reason;
  if(result.eligible)return {...base,status:'historical_window_found',reason:'observed_stable_growth_in_past',
    scanned,lastHistoricalEndAt:endAt,windows:result.windows,lastHourPct:result.lastHourPct,
    evidence:{source:e.source,exchange,currency,priceBasis:e.priceBasis,calendarSha256:hash(e.calendar),barsSha256:hash(clipped.bars)}};
 }
 return {...base,status:'no_historical_window',reason:latestReason??'no_completed_bars_in_72h',scanned};
}
export function emptyStableContext(asOf,reason='complete_intraday_unavailable'){return {asOf,policy:{...DEFAULT_STABLE_POLICY},rows:{},reason,inputStatus:{},decisions:new Map()};}
export async function loadStableGrowthContext(directory,asOf){
 const context=emptyStableContext(asOf),root=path.join(directory,'mobile','private');
 try{context.policy=stablePolicy(JSON.parse(await fs.readFile(path.join(root,'stable-growth-policy.json'),'utf8')));}catch(e){if(e.code!=='ENOENT'){context.reason='invalid_policy';context.invalidPolicy=true;}}
 const read=async(name,maxBytes)=>{try{
  const f=path.join(root,name),st=await fs.stat(f);if(st.size>maxBytes)throw Error('oversize');
  const bytes=await fs.readFile(f);if(bytes.length>maxBytes)throw Error('oversize');
  const v=JSON.parse(bytes.toString('utf8'));
  if(v.schema!==1||!v.rows||typeof v.rows!=='object'||Array.isArray(v.rows))throw Error('schema');
  context.inputStatus[name]={status:'loaded',rows:Object.keys(v.rows).length,asOf:stamp(v.asOf)?v.asOf:null};return v.rows;
 }catch(e){context.inputStatus[name]={status:e.code==='ENOENT'?'absent':e.message==='oversize'?'oversize':'invalid'};return {};}};
 const [evidence,native]=await Promise.all([read('stable-growth-evidence.json',32*1024*1024),read('stable-intraday-observations.json',64*1024*1024)]);
 const rows=Object.create(null);let nativeAccepted=0,nativeRejected=0;
 for(const [isin,row] of Object.entries(native)){const converted=nativeObservationEvidence(row,isin);if(converted){rows[isin]=converted;nativeAccepted++;}else nativeRejected++;}
 // Complete, explicitly supplied evidence keeps precedence. Never attach a
 // different venue's metadata to native TIB bars, or silently refresh its dates.
 for(const [isin,row] of Object.entries(evidence))if(idOK(isin))rows[isin]=row;
 context.rows=rows;context.inputStatus.nativeAdapted=nativeAccepted;context.inputStatus.nativeRejected=nativeRejected;
 if(!context.invalidPolicy)context.reason=Object.keys(evidence).length?'evidence_loaded':nativeAccepted?'native_observations_metadata_unverified':'complete_intraday_unavailable';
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
 // When every examined candidate has real intraday bars but lacks verified
 // calendar/price-basis metadata, a generic "thresholds not met" message is
 // misleading. This changes wording only; eligibility is unchanged.
 if(receipt.examined>0&&receipt.exclusions.missing_verified_metadata===receipt.examined&&a){
  const explanation='Serie intraday presenti per '+receipt.examined+' strumenti, incluse le osservazioni di ieri quando disponibili nell’archivio di 72 ore, ma calendario e base del prezzo non verificati. Non è stato possibile misurare la stabilità; sono ammesse piccole oscillazioni entro le soglie dichiarate.';
  for(const p of a.byPosition||[])for(const group of p.horizons||[])if(!group.scenarios?.length)group.reason=explanation;
  if(a.status==='blocked')a.reason=explanation+' Le posizioni e i controlli di rischio restano visibili.';
 }
 copy.stableGrowthFilter={version:receipt.version,asOf:receipt.asOf,policySha256:receipt.policySha256,sourceStatus:receipt.sourceStatus,examined:receipt.examined,eligible:receipt.eligible,inputStatus:receipt.inputStatus,exclusions:receipt.exclusions,diagnostics:receipt.decisions.slice(0,100).map(d=>({isin:d.isin,exchange:d.exchange,eligible:d.eligible,reason:d.reason,windows:d.windows,diagnostics:d.diagnostics,historical:d.historical})),diagnosticsOmitted:Math.max(0,receipt.decisions.length-100),evidenceSha256:hash(receipt.decisions.map(d=>({...d,receipt:d.receipt?{...d.receipt,evaluatedAt:null}:undefined})))};return copy;
}
export function stableFilterReceipt(context){
 const ctx=context||emptyStableContext(Date.now());ctx.historicalCache??=new Map();
 const decisions=[...(ctx.decisions?.entries()||[])].map(([key,v])=>{
  const [isin,exchange]=key.split('|');
  if(!ctx.historicalCache.has(key))ctx.historicalCache.set(key,scanHistoricalStableGrowth(ctx.rows?.[isin],{isin,exchange,asOf:ctx.asOf,policy:ctx.policy}));
  return {isin,exchange,eligible:v.eligible,reason:v.reason,windows:v.windows,diagnostics:v.diagnostics,receipt:v.receipt,historical:ctx.historicalCache.get(key)};
 });
 const exclusions={};for(const d of decisions)if(!d.eligible)exclusions[d.reason]=(exclusions[d.reason]||0)+1;
 return {version:STABLE_POLICY_VERSION,asOf:ctx.asOf,policy:ctx.policy,policySha256:hash(ctx.policy),sourceStatus:ctx.reason,inputStatus:ctx.inputStatus||{},examined:decisions.length,eligible:decisions.filter(x=>x.eligible).length,exclusions,decisions};
}
export function stableDiagnosticText(context){
 const receipt=stableFilterReceipt(context),labels={series_absent:'serie assente',missing_verified_metadata:'metadato calendario/base di prezzo mancante',intraday_identity_mismatch:'sede, valuta o identità non corrispondenti',unverified_calendar:'calendario non verificato',invalid_calendar:'calendario incoerente',stale_collection:'raccolta non aggiornata',stale_last_bar:'ultima barra non aggiornata',unsupported_native_cadence:'cadenza nativa non idonea'};
 const counts=Object.entries(receipt.exclusions).map(([reason,n])=>n+' '+(labels[reason]||reason));
 const lines=receipt.decisions.slice(0,100).map(d=>{
  const windows=d.diagnostics?.windows||d.windows||[];
  const age=d.diagnostics?.lastBarAgeMs;
  const historical=d.historical?.status==='historical_window_found'?'; ultima finestra retrospettiva completa '+new Date(d.historical.lastHistoricalEndAt).toISOString()+' (non idoneità corrente)':
    d.historical?.reason==='calendar_or_price_basis_unverified'?'; retrospettiva 72h non calcolabile senza calendario/base del prezzo verificati':'';
  return d.isin+' '+d.exchange+': '+(labels[d.reason]||d.reason)+'; '+windows.map(w=>w.hours+'h '+(w.expectedObservations===null?w.observations+' barre osservate, attese non determinabili senza calendario':w.observations+'/'+w.expectedObservations+' barre')+(w.coverage===null||w.coverage===undefined?'':', copertura '+(100*w.coverage).toFixed(1)+'%')).join('; ')+(finite(age)?'; ultima barra '+(age/60000).toFixed(1)+' minuti fa':'')+historical;
 });
 if(receipt.decisions.length>100)lines.push((receipt.decisions.length-100)+' ulteriori diagnosi nel JSON completo.');
 return ['Diagnostica serie: '+(counts.join('; ')||(receipt.examined?'nessuna esclusione':'nessun candidato esaminato')),...lines].join('\n');
}
export function stableFilterText(context){const p=context?.policy||DEFAULT_STABLE_POLICY;return 'Filtro notifiche: rialzo osservato positivo a 12 e 24 ore; arretramento massimo '+p.maxDrawdownPct+'%, calo per barra fino a '+p.cadenceMs/60000+' minuti massimo '+p.maxBarDropPct+'%, massimo '+p.maxDrawdownEpisodes+' episodi dal picco di almeno '+p.episodeThresholdPct+'%, ultima ora non negativa. Copertura delle sedute almeno '+Math.round(p.minSessionCoverage*100)+'%; nessun buco aperto oltre '+p.maxGapMs/60000+' minuti; ultimo dato entro '+p.maxAgeMs/60000+' minuti. Dati insufficienti: strumento escluso. Stabilità osservata, non garanzia futura.\n'+stableDiagnosticText(context);}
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
