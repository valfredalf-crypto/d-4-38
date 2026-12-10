/** Observed Trade Republic five-day curve. This is a screening rule, not a forecast. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

const DAY=86400000,HOUR=3600000,MAX_AGE=120000,MAX_CHART_AGE=15*60000;
const idOK=id=>typeof id==='string'&&/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(id);
const time=t=>Number.isSafeInteger(t)&&t>=1e12;
const positive=n=>Number.isFinite(n)&&n>0;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit'});
export const WEEKLY_TREND_VERSION='tr-native-5d-trend-v1';
export const WEEKLY_TREND_POLICY=Object.freeze({minBars:36,minDates:4,minBarsPerDate:6,maxWithinDateGapSteps:2,
 maxDrawdownPct:3,maxUlcerPct:1.5,minTrendScorePct:0,maxLastDateDropPct:.5,maxChartBarAgeMs:2*HOUR,maxCaptureAgeMs:MAX_CHART_AGE,maxBookAgeMs:MAX_AGE});

function listingFor(identity,isin){
 if(identity?.isin!==isin||!Array.isArray(identity.listings))return null;
 const matches=identity.listings.filter(x=>x?.slug==='TIB'&&x.active===true&&x.currencyId==='EUR');
 return matches.length===1?matches[0]:null;
}
/** Bind a chart without payload identity fields to its authenticated request and exact EUR listing. */
export function weeklyEvidenceFromNative({isin,requestId,identity,routeVerified,chart,receivedAt,quoteAt}={}){
 if(!idOK(isin)||requestId!==isin+'.TIB'||routeVerified!==true||!listingFor(identity,isin)||!time(receivedAt)||!time(quoteAt)||quoteAt>receivedAt+120000)
  throw Error('weekly_identity_or_route');
 if((chart?.isin&&chart.isin!==isin)||(chart?.exchangeId&&chart.exchangeId!=='TIB')||(chart?.currencyId&&chart.currencyId!=='EUR'))
  throw Error('weekly_payload_identity');
 const cadenceMs=Number(chart?.resolution),watermark=Number(chart?.lastAggregateEndTime);
 if(![300000,600000,900000,1800000,3600000].includes(cadenceMs)||!time(watermark)||watermark>receivedAt+120000||
    !Array.isArray(chart?.aggregates)||chart.aggregates.length>1000)throw Error('weekly_chart_shape');
 const bars=[];let prior=0;
 for(const raw of chart.aggregates){
  const startAt=Number(raw?.time);
  if(!time(startAt)||startAt<=prior||startAt>receivedAt)throw Error('weekly_bar_order');
  prior=startAt;
  if(startAt+cadenceMs>watermark||startAt+cadenceMs>receivedAt)continue; // unfinished native bar
  if(startAt<receivedAt-10*DAY)continue;
  if(raw.isSynthetic===true||raw.isCarryForward===true)throw Error('weekly_synthetic_bar');
  const [open,high,low,close]=[raw.open,raw.high,raw.low,raw.close].map(Number);
  if(![open,high,low,close].every(positive)||low>Math.min(open,close)||high<Math.max(open,close)||low>high)
   throw Error('weekly_bad_ohlc');
  bars.push({startAt,endAt:startAt+cadenceMs,open,high,low,close});
 }
 return {schema:WEEKLY_TREND_VERSION,isin,requestId,exchange:'TIB',currency:'EUR',source:'Trade Republic aggregateHistoryLight 5d',
  cadenceMs,receivedAt,quoteAt,priceBasis:'native_ohlc_unreconciled',rawSha256:digest(chart),listingSha256:digest(listingFor(identity,isin)),
  barsSha256:digest(bars),bars};
}

export function evaluateWeeklyTrend(e,{isin,exchange='TIB',asOf,bookAt=null,policy=WEEKLY_TREND_POLICY}={}){
 const base={eligible:false,status:'excluded',reason:'series_absent',version:WEEKLY_TREND_VERSION,
  source:e?.source??null,exchange:e?.exchange??null,currency:e?.currency??null,observations:e?.bars?.length??0,
  collectedAt:e?.receivedAt??null,asOf,policy};
 const fail=reason=>({...base,reason});
 if(!idOK(isin)||exchange!=='TIB'||!time(asOf))return fail('invalid_identity');
 if(!e)return base;
 if(e.schema!==WEEKLY_TREND_VERSION||e.isin!==isin||e.requestId!==isin+'.TIB'||e.exchange!==exchange||e.currency!=='EUR'||
   e.source!=='Trade Republic aggregateHistoryLight 5d'||e.priceBasis!=='native_ohlc_unreconciled'||
   !/^[a-f0-9]{64}$/.test(e.rawSha256||'')||!/^[a-f0-9]{64}$/.test(e.listingSha256||''))return fail('weekly_identity_unverified');
 if(!time(e.receivedAt)||e.receivedAt>asOf||asOf-e.receivedAt>policy.maxCaptureAgeMs)return fail('stale_collection');
 const effectiveBook=bookAt??e.quoteAt;
 if(!time(effectiveBook)||effectiveBook>asOf||asOf-effectiveBook>policy.maxBookAgeMs)return fail('stale_book');
 if(!Array.isArray(e.bars)||e.bars.length<policy.minBars||e.bars.length>1000||digest(e.bars)!==e.barsSha256)
  return fail('short_or_altered_weekly_path');
 const step=e.cadenceMs;
 if(![300000,600000,900000,1800000,3600000].includes(step))return fail('weekly_cadence');
 const bars=e.bars;
 if(bars.some((b,i)=>!time(b?.startAt)||b.endAt!==b.startAt+step||b.endAt>e.receivedAt||
    (i>0&&b.startAt<=bars[i-1].startAt)||![b.open,b.high,b.low,b.close].every(positive)||
    b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close)||b.low>b.high))return fail('invalid_weekly_bars');
 const last=bars.at(-1),first=bars[0];
 if(asOf-last.endAt>policy.maxChartBarAgeMs||last.endAt-first.startAt<3*DAY||last.endAt-first.startAt>10*DAY)
  return fail('weekly_span_or_last_bar');
 const groups=new Map();let longestWithinDateGapMs=0;
 for(let i=0;i<bars.length;i++){
  const key=date.format(bars[i].endAt),list=groups.get(key)||[];list.push(bars[i]);groups.set(key,list);
  if(i&&date.format(bars[i-1].endAt)===key)longestWithinDateGapMs=Math.max(longestWithinDateGapMs,bars[i].startAt-bars[i-1].endAt);
 }
 const substantial=[...groups.values()].filter(x=>x.length>=policy.minBarsPerDate);
 if(substantial.length<policy.minDates||longestWithinDateGapMs>(policy.maxWithinDateGapSteps-1)*step)
  return {...fail('weekly_coverage'),dates:groups.size,substantialDates:substantial.length,longestWithinDateGapMs};
 let peak=first.open,maxDD=0,squared=0,previous=first.open;
 for(const b of bars){
  for(const price of [b.open,b.high,b.low,b.close]){peak=Math.max(peak,price);const dd=100*(1-price/peak);maxDD=Math.max(maxDD,dd);squared+=dd*dd;}
  if(Math.abs(Math.log(b.open/previous))>.25||Math.abs(Math.log(b.close/b.open))>.25)return fail('price_scale_jump');
  previous=b.close;
 }
 const ulcerPct=Math.sqrt(squared/(bars.length*4));
 const n=bars.length,ys=bars.map(b=>Math.log(b.close)),sx=(n-1)/2,sy=ys.reduce((a,b)=>a+b,0)/n;
 let numer=0,denom=0;for(let i=0;i<n;i++){numer+=(i-sx)*(ys[i]-sy);denom+=(i-sx)**2;}
 const fittedGrowthPct=100*(Math.exp((numer/denom)*(n-1))-1);
 const returnPct=100*(last.close/first.open-1),trendScorePct=fittedGrowthPct-ulcerPct-maxDD/2;
 const lastDate=[...groups.values()].at(-1),lastDatePct=100*(lastDate.at(-1).close/lastDate[0].open-1);
 const metrics={returnPct,fittedGrowthPct,ulcerPct,maxDrawdownPct:maxDD,trendScorePct,lastDatePct,dates:groups.size,
  substantialDates:substantial.length,longestWithinDateGapMs,firstAt:first.startAt,lastBarAt:last.endAt,observations:bars.length};
 if(!(returnPct>0&&fittedGrowthPct>0&&trendScorePct>policy.minTrendScorePct&&maxDD<=policy.maxDrawdownPct&&
   ulcerPct<=policy.maxUlcerPct&&lastDatePct>=-policy.maxLastDateDropPct))return {...fail('weekly_trend_not_stable'),metrics};
 return {...base,eligible:true,status:'eligible',reason:'observed_weekly_growth',metrics,
  receipt:{isin,source:e.source,exchange,currency:'EUR',requestId:e.requestId,receivedAt:e.receivedAt,bookAt:effectiveBook,
   rawSha256:e.rawSha256,listingSha256:e.listingSha256,barsSha256:e.barsSha256,policySha256:digest(policy),definition:'Trade Republic native 5d OHLC; multi-point log slope, ulcer and drawdown; observed screening only'}};
}

export async function saveWeeklyCaptures(file,captures,now=Date.now()){
 let prior;try{prior=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 const rows={};for(const [isin,row] of Object.entries(prior?.schema===1?prior.rows||{}:{}))
  if(idOK(isin)&&time(row?.receivedAt)&&now-row.receivedAt<=MAX_CHART_AGE&&row.receivedAt<=now)rows[isin]=row;
 const errors={};for(const c of captures){try{const row=weeklyEvidenceFromNative(c);if(row.receivedAt>now)throw Error('future_capture');rows[row.isin]=row;}
  catch(e){errors[c?.isin||'unknown']=String(e.message).slice(0,100);}}
 const result={schema:1,version:WEEKLY_TREND_VERSION,asOf:now,rows,errors};
 await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
 const temp=file+'.'+randomUUID()+'.tmp';try{await fs.writeFile(temp,JSON.stringify(result),{mode:0o600});await fs.rename(temp,file);}
 finally{await fs.rm(temp,{force:true}).catch(()=>{});}
 return {stored:Object.keys(rows).length,rejected:Object.keys(errors).length,status:'weekly_observations_only'};
}
