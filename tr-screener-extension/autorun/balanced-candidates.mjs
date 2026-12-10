import {commitMarketGeneration} from './mobile/segnali/market-generation.mjs';
import {saveNativeIntradayCaptures} from './stable-intraday-retention.mjs';
import {saveWeeklyCaptures} from './weekly-trend-evidence.mjs';
import {loadStableGrowthContext,filterStableMarket} from './stable-growth-filter.mjs';
// Comparable, price-only one-year scenarios for the two authenticated desktop screens.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createHash, randomUUID} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {Wire, accountRoute, listedVenue, sessionForQuote, quoteRow} from './collect-market.mjs';
import {refreshHeldScenarios} from './balanced-holdings.mjs';
import {candidateTermFits, targetTerms, targetLeg} from './target-term-fits.mjs';
import {privatePathScenario} from './balanced-paths.mjs';
import {rankedSourceGroups, latestObservations} from './rank-observations.mjs';
import confirmedNonFunds from './confirmed-non-funds.json' with {type:'json'};

const dir=path.dirname(fileURLToPath(import.meta.url)), req=createRequire(import.meta.url);
const clock=Date.now, DAY=86400000, BOOK=120000, CAPITAL=5000;
const cacheDir=root=>path.join(root,'data','cache','balanced-candidates');
const nativeRoot=()=>process.env.TR_LIVE||path.join(dir,'push');
const validId=id=>typeof id==='string' && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(id);
const validTime=(t,now,max)=>Number.isSafeInteger(t)&&t>0&&t<=now&&now-t<=max;
const number=Number.isFinite;
const horizons=[[7,'1w'],[91,'3m'],[365,'1y']];
const labels={etf:'ETF SELEZIONE 2',stock:'AZIONI SELEZIONE 2'};
const screenKey={etf:'etf2',stock:'stock2'};
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
async function write(file,record){
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(tmp,JSON.stringify(record),{mode:0o600});await fs.rename(tmp,file);}
  finally{await fs.rm(tmp,{force:true}).catch(()=>{});}
}
async function modelApi(){
  for(const f of [path.join(dir,'algsto-model.cjs'),path.join(dir,'../algsto/algsto-model.cjs')]){
    let bytes;try{bytes=await fs.readFile(f);}catch(e){if(e.code==='ENOENT')continue;throw e;}
    if(createHash('sha256').update(bytes).digest('hex')!=='78f86963e1a4a973d8e49289b17545c7d676e07d2102cbc454604197fca1eaa9')throw Error('invalid_model');
    return req(f);
  }
  throw Error('missing_model');
}
function signedRoute(row,isin,now){
  const proof=row.routeEvidence || (row.quoteRouteVerified===true && row.quoteVenue==='TIB'?{
    isin,source:'authenticated_native_ticker_export',requestId:isin+'.TIB',exchange:'TIB',currency:'EUR',
    asOf:Number.isSafeInteger(row.quoteAt)?row.quoteAt:row.verifiedRouteAt}:null);
  try{return accountRoute(isin,proof,now).exchange==='TIB'?proof:null;}catch{return null;}
}
// Check every verified membership, then reprice the highest screen ranks and a rotating
// sample on each side. Counts disclose the live subset and the older ordering used to seed it.
export function selectCandidates(ref,now) {
  const picks=[],routes={},scopeCounts={etf2:null,stock2:null},routedCounts={etf2:0,stock2:0},screenCoverage=[],sourceGroups=[],members=new Map();
  for(const type of ['etf','stock']){
    const label=labels[type],key=screenKey[type];
    const screens=(ref?.screens||[]).filter(s=>String(s?.kind).toLowerCase()===type && String(s.name).trim().toUpperCase()===label && s.verified===true && (typeof s.id==='string'||(s.source==='authenticated_rendered_screen' && s.uiEvidence?.at===s.membershipAsOf)) && validTime(s.membershipAsOf,now,DAY));
    if(screens.length!==1)continue;
    const screen=screens[0],unique=new Map();
    const observed=screen.id==null?new Set((screen.uiEvidence?.rows||[]).map(r=>r.isin)):null;
    for(const row of screen.rows||[]){
      if(!validId(row.isin) || unique.has(row.isin) || (observed && !observed.has(row.isin)))continue;
      if (type==='etf' && Object.hasOwn(confirmedNonFunds,row.isin))continue;
      unique.set(row.isin,row);
    }
    scopeCounts[key]=unique.size;const eligible=[];
    sourceGroups.push(...rankedSourceGroups(unique,type,label,screen.membershipAsOf,now));
    for (const id of unique.keys()) members.set(type+'|'+id,screen.membershipAsOf);
    for(const [isin,row] of unique){
      const proof=signedRoute(row,isin,now);if(!proof)continue;
      routes[isin]=proof;
      const item={isin,name:row.name||isin,assetType:type,sourceScreen:label,screenId:screen.id??null,membershipAsOf:screen.membershipAsOf};
      const forecasts=row.forecasts||{'1y':row};
      eligible.push({item,forecasts});
    }
    routedCounts[key]=eligible.length;
    const selected=new Map();
    const add=(entry)=>selected.set(entry.item.isin,entry.item);
    const ordered=(h,metric)=>eligible.filter(x=>x.forecasts?.[h]?.capitalEUR===CAPITAL && number(x.forecasts[h][metric]))
      .sort((a,b)=>b.forecasts[h][metric]-a.forecasts[h][metric]||a.item.isin.localeCompare(b.item.isin));
    const priorities=['netEUR','priceGrowthPct'].flatMap(metric=>['1w','3m','1y'].map(h=>ordered(h,metric))).filter(list=>list.length);
    for(let rank=0;rank<5 && selected.size<15;rank++)for(const list of priorities){if(list[rank] && selected.size<15)add(list[rank]);}
    const rest=eligible.filter(x=>!selected.has(x.item.isin)).sort((a,b)=>a.item.isin.localeCompare(b.item.isin));
    if(rest.length){const count=Math.min(28-selected.size,rest.length),start=(Math.floor(now/60000)*count)%rest.length;for(let n=0;n<count;n++)add(rest[(start+n)%rest.length]);}
    picks.push(...selected.values());screenCoverage.push({name:label,id:screen.id,membershipAsOf:screen.membershipAsOf,expected:screen.expected??null,received:unique.size,
      withAccountRoute:eligible.length,selectedLive:selected.size});
  }
  // Interleave the two queues so a deadline also permits stock requests.
  const pools=['etf','stock'].map(type=>picks.filter(p=>p.assetType===type));
  const queue=[];for(let i=0;i<Math.max(...pools.map(p=>p.length));i++)for(const pool of pools)if(pool[i])queue.push(pool[i]);
  return {picks:queue,routes,scopeCounts,routedCounts,screenCoverage,sourceGroups,members};
}
export function riskForWeekly(chart){
  const closes=chart?.aggregates?.slice(0,-1).slice(-53).map(x=>Number(x.close));
  if(!closes || closes.length<50 || closes.some(c=>!(c>0)||!number(c)))return null;
  let peak=0,drawdown=0;
  for(const value of closes){peak=Math.max(peak,value);drawdown=Math.max(drawdown,1-value/peak);}
  return drawdown;
}
function checkInstrument(identity,item){
  if(identity?.isin!==item.isin)return false;
  if(item.assetType==='stock')return identity.typeId==='stock' && !identity.derivativeInfo;
  const info=identity.fundInfo;
  return identity.typeId==='fund' && identity.legalTypeId==='FUND' && info?.ucits===true && info.category==='etf'
    && info.complex!==true && !/\b(short|daily leveraged|leveraged|inverse|invers[oa]|a leva|[2-9]\s*x|x\s*[2-9])\b/i.test([identity.name,info.index].join(' '))
    && (!number(identity.riskIndicator)||identity.riskIndicator<=5);
}
async function readReference(root,now){
  const file=path.join(root,'data','cache','screener-reference.json');
  let ref=await read(file).catch(()=>null);
  if(!ref || ref.rankFields!==2 || !validTime(ref.asOf,now,30*60000)){
    try{const source=await import('./screener-reference.mjs');const next=await source.readScreenReferences({nativeRoot:path.dirname(root),now});if(Array.isArray(next?.screens))ref=next;}catch{}
  }
  return ref;
}
async function one(item,{wire,model,routes,stored,today,privateRows,targetRows,intradayCaptures,weeklyCaptures}){
  const {isin,assetType}=item, id=isin+'.TIB',old=stored[isin]?.assetType===assetType&&stored[isin]?.date===today&&stored[isin]?.curveVersion===2&&stored[isin]?.fits?stored[isin]:null;
  const [identity,intraday,tick,chart,weekChart]=await Promise.all([old?old.identity:wire.get({type:'instrument',id:isin,jurisdiction:'IT'}),
    wire.get({type:'aggregateHistoryLight',id,range:'1d'}),wire.get({type:'ticker',id}),old?null:wire.get({type:'aggregateHistoryLight',id,range:'5y'}),
    wire.get({type:'aggregateHistoryLight',id,range:'5d'}).catch(()=>null)]);
  if(identity?.isin!==isin || (assetType==='stock' ? identity.typeId!=='stock' || identity.derivativeInfo :
      identity.typeId!=='fund' || identity.legalTypeId!=='FUND' || identity.fundInfo?.category!=='etf'))return null;
  intradayCaptures?.push({isin,exchange:'TIB',currency:'EUR',requestId:id,identity,chart:intraday,receivedAt:clock()});
  const balancedInstrument=checkInstrument(identity,item);
  const now=clock(),proof=accountRoute(isin,routes[isin],now),listing=listedVenue(isin,proof,identity);
  const fits=old?.fits||candidateTermFits(model,isin,chart,now,assetType);
  const risk=old?.risk??riskForWeekly(chart);
  if(!Object.values(fits).some(f=>f?.status==='available'))return [];
  if(!old){
    const {typeId,legalTypeId,jurisdictions,tradable,sanctioned,listings,fundInfo,riskIndicator,shortName,name}=identity;
    stored[isin]={date:today,assetType,curveVersion:2,fits,risk,identity:{isin,typeId,legalTypeId,jurisdictions,tradable,sanctioned,listings,fundInfo,riskIndicator,shortName,name}};
  }
  const quote=quoteRow(isin,sessionForQuote(listing,intraday,tick,now),tick,now);
  if(weekChart)weeklyCaptures?.push({isin,requestId:id,identity,routeVerified:true,chart:weekChart,receivedAt:clock(),quoteAt:Math.max(quote.bidAt,quote.askAt)});
  const depthOK=(CAPITAL-1)/quote.ask<=quote.askSize && (CAPITAL-1)/quote.ask<=quote.bidSize;
  const spreadBps=10000*(quote.ask-quote.bid)/((quote.ask+quote.bid)/2);
  const values=[], availablePrices=new Map();
  targetRows[isin]={};
  for(const [days] of targetTerms){
    const fit=fits[days];
    let result=null;
    if(fit?.status==='available'){
      const relative=(quote.bid+quote.ask)/(2*fit.referenceCloseEUR);
      result=Math.abs(relative-1)<=.15 ? model.price(fit,{asOf:now,assetType,capital:CAPITAL,marketOpen:true,quote}) :
        {status:'unavailable',code:'price_scale',reason:'Scarto tra book e chiusura storica superiore al 15%.'};
      availablePrices.set(days,result);
    }
    targetRows[isin][days]=targetLeg(fit,quote,result);
  }
  for(const [days] of horizons){
    const fit=fits[days];if(fit?.status!=='available'||Math.abs((quote.bid+quote.ask)/2/fit.referenceCloseEUR-1)>.15)continue;
    const z=availablePrices.get(days)??model.price(fit,{asOf:now,assetType,capital:CAPITAL,marketOpen:true,quote});
    if(z.status!=='available'||!number(z.meanNetEUR)||!number(z.p10NetEUR)||z.p10NetEUR< -CAPITAL||!number(z.probabilityProfitPct)||z.probabilityProfitPct<0||z.probabilityProfitPct>100)continue;
    const paths=privatePathScenario(fit,quote,z,true);
    if(paths){privateRows[isin]??={};privateRows[isin][days]=paths;}
    const balancedEligible=balancedInstrument && depthOK && spreadBps<=75 && number(risk) && risk<=.25 && z.meanNetEUR>0 && z.p10NetEUR>=-.15*CAPITAL && z.probabilityProfitPct>50;
    const eligibleForPurchase=balancedEligible && z.priceReturnPct>0 && z.meanNetEUR>Math.max(2,CAPITAL*(quote.ask-quote.bid)/quote.ask);
    values.push({...item,name:identity.shortName||item.name,capitalEUR:CAPITAL,horizonDays:days,exchange:'TIB',currency:'EUR',bid:quote.bid,ask:quote.ask,bidSize:quote.bidSize,askSize:quote.askSize,quoteAt:z.quoteAt,fitAt:fit.fitAt,
      netEUR:z.meanNetEUR,p10EUR:z.p10NetEUR,probability:z.probabilityProfitPct/100,probabilityPct:z.probabilityProfitPct,priceGrowthPct:z.priceReturnPct,validation:'scenario_only',incomeBasis:'price_only',
      spreadBps,maxDrawdownPct:number(risk)?risk*100:null,historyCount:fit.historyCount,venueVerified:true,balancedEligible,eligibleForPurchase});
  }
  return values;

}
export async function refreshBalancedCandidates({root=nativeRoot()}={}){
  const at=clock(),d=cacheDir(root),today=new Date(at).toISOString().slice(0,10),file=path.join(d,'screen-fits.json');
  await fs.mkdir(d,{recursive:true,mode:0o700});
  const [ref,model,previous,priorObservations]=await Promise.all([readReference(root,at),modelApi(),read(file).catch(()=>null),read(path.join(d,'rank-observations.json')).catch(()=>null)]);
  const {picks,routes,scopeCounts,routedCounts,screenCoverage,sourceGroups,members}=selectCandidates(ref,at), stored=previous?.date===today?previous.rows:{};
  const wire=new Wire(),observed=[],errors={},privateRows={},targetRows={},intradayCaptures=[],weeklyCaptures=[],context={wire,model,routes,stored,today,privateRows,targetRows,intradayCaptures,weeklyCaptures};let index=0,examined=0,held=null,heldCapture=null;
  const examinedByType={stock:0,etf:0};
  try{
    await wire.ready();
    const worker=async()=>{while(index<picks.length && clock()-at<35000){const item=picks[index++];examined++;examinedByType[item.assetType]++;try{const row=await one(item,context);if(row)observed.push(...row);}catch(e){errors[item.isin]=String(e.message).slice(0,100);}}};
    const result=await Promise.allSettled([refreshHeldScenarios({root,wire,model,accountVenues:{rows:routes},onCaptured:data=>{heldCapture=data;}}),...Array.from({length:4},worker)]);
    if(result[0].status==='fulfilled')held=result[0].value;
  }catch(e){errors.market=String(e.message).slice(0,100);}
  finally{wire.close();}
  let intradayRetention;
  try { intradayRetention=await saveNativeIntradayCaptures(path.join(path.dirname(root),'mobile','private','stable-intraday-observations.json'),intradayCaptures,clock()); }
  catch(e) { intradayRetention={status:'archive_unavailable',reason:String(e.message).slice(0,120)}; }
  let weeklyTrend;
  try {weeklyTrend=await saveWeeklyCaptures(path.join(path.dirname(root),'mobile','private','stable-weekly-trend.json'),weeklyCaptures,clock());}
  catch(e){weeklyTrend={status:'weekly_archive_unavailable',reason:String(e.message).slice(0,120)};}
  const asOf=clock(),rows=observed.filter(r=>r.balancedEligible).sort((a,b)=>b.netEUR-a.netEUR||a.isin.localeCompare(b.isin));
  const rankingRows=latestObservations(priorObservations,observed,members,asOf);
  const report={schema:1,rankSchema:2,asOf,scopeCounts,routedCounts,screenCoverage,examined,examinedByType,rows,rankingRows,sourceGroups,eligible:rows.length,errors,held,intradayRetention,weeklyTrend,
    reason:rows.length?'live_price_scenarios':!ref?'balanced_cache_unavailable':'no_eligible_alternative'};
  await write(file,{date:today,rows:stored});await write(path.join(d,'rank-observations.json'),{schema:1,asOf,rows:rankingRows});
  const targetData={schema:1,asOf,rows:targetRows},candidateData={schema:1,asOf,rows:privateRows};
  await write(path.join(d,'screen-target-horizons.json'),targetData);
  await write(path.join(d,'screen-gross.json'),candidateData);
  await write(path.join(d,'screen-live.json'),report);
  let mobile;
  try {
    const {updateScreenSnapshot,acquireCaptureLock}=await import('./mobile/segnali/mobile-host.mjs');
    const committed=await commitMarketGeneration(d,{schema:1,asOf,screenReport:report,...heldCapture,candidateData,targetData},acquireCaptureLock);
    const result=committed?await updateScreenSnapshot(path.dirname(root),report):{pushStatus:'market_generation_not_committed'};
    mobile={status:result.pushStatus,rankingsPrepared:result.rankingsPrepared??null,rankingsSent:result.rankingsSent??null};
  } catch(e) { mobile={status:'snapshot_unavailable',reason:String(e.message).slice(0,120)}; }
  return {asOf,scopeCounts,routedCounts,examined,eligible:rows.length,held,errors:Object.keys(errors).length,mobile};
}
export async function getBalancedCandidates({root=nativeRoot(),asOf=clock(),excludeIsins=[],capitalEUR=CAPITAL,horizonDays=365}={}){
  const no={scopeCounts:{etf2:null,stock2:null},rows:[],examined:0,eligible:0,reason:'balanced_cache_unavailable'};
  const r=await read(path.join(cacheDir(root),'screen-live.json')).catch(()=>null);if(r?.schema!==1)return no;
  if(capitalEUR!==CAPITAL||!validTime(r.asOf,asOf,BOOK))return {...no,scopeCounts:r.scopeCounts,screenCoverage:r.screenCoverage,reason:'stale_or_incomplete_inputs'};
  const excluded=new Set(excludeIsins);
  const days=horizonDays===90?91:horizonDays;
  const rows=r.rows.filter(x=>x.horizonDays===days&&!excluded.has(x.isin)&&validTime(x.quoteAt,asOf,BOOK)&&validTime(x.membershipAsOf,asOf,DAY)).map(x=>x.horizonDays===horizonDays?x:{...x,horizonDays});
  const context=await loadStableGrowthContext(path.dirname(root),asOf);
  const filtered=filterStableMarket({...r,rows,eligible:rows.length},context);
  return {...filtered,eligible:filtered.rows.length};
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  if(process.argv.length!==3||process.argv[2]!=='--refresh')throw Error('Uso: node balanced-candidates.mjs --refresh');
  console.log(JSON.stringify(await refreshBalancedCandidates()));
}
