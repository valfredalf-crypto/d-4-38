import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {accountRoute,listedVenue,sessionForQuote,quoteRow} from './collect-market.mjs';
import {deriveAccountVenues} from './tactical-account-venues.mjs';
import {candidateTermFits,prepareWeekly,targetLeg,targetTerms} from './target-term-fits.mjs';
export {prepareWeekly} from './target-term-fits.mjs';
import {privatePathScenario} from './balanced-paths.mjs';

const DAY=86400000,CAPITAL=5000,VENUE='TIB';
const periods=[[7,'1w'],[91,'3m'],[365,'1y']];
const cacheDir=root=>path.join(root,'data','cache','balanced-candidates');
const isid=s=>typeof s==='string' && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(s);
const today=n=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'}).format(n);
async function read(p){try{return JSON.parse(await fs.readFile(p,'utf8'));}catch{return null;}}
async function save(p,x){
 const temp=p+'.'+randomUUID()+'.tmp';
 try{await fs.writeFile(temp,JSON.stringify(x),{mode:0o600});await fs.rename(temp,p);}
 finally{await fs.rm(temp,{force:true}).catch(()=>{});}
}
function observedInstruments(source,at) {
 const s=source?.source;
 if(s?.kind!=='trade-republic-session' || s.method!=='passive_visible_dom' || !s.portfolioWidgetComplete ||
    !Number.isSafeInteger(s.collectedAt)||s.collectedAt>at||at-s.collectedAt>900000||!Array.isArray(source?.positions))return [];
 return [...new Set(source.positions.filter(p=>isid(p?.id)&&p.marketValueEUR>0 && ['etf','stock','unknown',null,undefined].includes(p.type)).map(p=>p.id))].sort();
}

function fitWeekly(model,prepared,isin,at,assetType,horizon){
 if(!prepared)return null;
 const fit=model.fit(prepared,horizon,{asOf:at,assetType});
 return fit?.status==='available'&&fit.isin===isin&&fit.historyExchange===VENUE?fit:null;
}
export function heldWeeklyFit(model,isin,chart,at,assetType='etf',horizon='1y'){
 return fitWeekly(model,prepareWeekly(model,isin,chart,at),isin,at,assetType,horizon);
}

/** An equal new-money investment in a held share or fund, never the tax result of holding or selling it. */
export async function refreshHeldScenarios({root,wire,model,now=Date.now,accountVenues=null,onCaptured}={}){
 const at=now(),dir=cacheDir(root),liveFile=path.join(dir,'held-scenarios.json'),modelsFile=path.join(dir,'held-weekly-fits.json');
 await fs.mkdir(dir,{recursive:true});
 const source=await read(path.join(root,'..','mobile','private','portfolio-source.json')),ids=observedInstruments(source,at);
 const previous=await read(modelsFile),cached=previous?.schema===3&&previous.date===today(at)&&previous.modelId===model.modelId?previous.fits:{};
 const fits={},rows={},termRows={};
 let extra={};
 if(ids.some(id=>!accountVenues?.rows?.[id])){
  try{
   const proof=await deriveAccountVenues({exportsDirectory:path.join(root,'..','esportazioni'),destination:path.join(dir,'held-account-venues.json'),
    products:ids.map(isin=>({isin})),now:at,includeStocks:true});
   extra=proof.rows;
  }catch{/* A listing can still be described, but its account route stays unverified. */}
 }
 async function processHolding(isin){
  try{
   const requestId=isin+'.'+VENUE;
   const receipt=accountVenues?.rows?.[isin]??extra[isin];
   let verified=false;
   if(receipt){
    const proof=accountRoute(isin,receipt,now());
    if(proof.exchange!==VENUE)return;
    verified=true;
   }
   const [identity,session,ticker,chart]=await Promise.all([
    wire.get({type:'instrument',id:isin,jurisdiction:'IT'}),wire.get({type:'aggregateHistoryLight',range:'1d',id:requestId}),
    wire.get({type:'ticker',id:requestId}),cached?.[isin]?Promise.resolve(null):wire.get({type:'aggregateHistoryLight',range:'5y',id:requestId})]);
   const assetType=identity?.typeId==='stock'?'stock':identity?.typeId==='fund' && identity.legalTypeId==='FUND' && identity.fundInfo?.ucits===true?'etf':null;
   if(!assetType)return;
   const listing=listedVenue(isin,receipt??{exchange:VENUE,currency:'EUR'},identity),time=now();
   const termFits=cached?.[isin]||candidateTermFits(model,isin,chart,time,assetType);
   if(!Object.values(termFits).some(f=>f?.modelId===model.modelId))return;
   fits[isin]=termFits;
   const book=quoteRow(isin,sessionForQuote(listing,session,ticker,time),ticker,time);
   const scenarios={},allTerms={},prices=new Map();
   for(const [days] of targetTerms){
    const fit=termFits[days];
    let result=null;
    if(fit?.status==='available'){
     const relative=(book.bid+book.ask)/(2*fit.referenceCloseEUR);
     result=Math.abs(relative-1)<=.15 ? model.price(fit,{asOf:time,marketOpen:true,capital:CAPITAL,assetType,quote:book}) :
      {status:'unavailable',code:'price_scale',reason:'Scarto tra book e chiusura storica superiore al 15%.'};
     prices.set(days,result);
    }
    allTerms[days]=targetLeg(fit,book,result,verified);
   }
   termRows[isin]=allTerms;
   let annual=null;
   for(const [days] of periods){
    const fit=termFits[days];if(fit?.modelId!==model.modelId)continue;
    const result=prices.get(days)??model.price(fit,{asOf:time,marketOpen:true,capital:CAPITAL,assetType,quote:book});
    if(result?.status!=='available'||!Number.isFinite(result.meanNetEUR)||!Number.isFinite(result.p10NetEUR)||!Number.isFinite(result.probabilityProfitPct))continue;
    const scenario=privatePathScenario(fit,book,result,verified);if(scenario)scenarios[days]=scenario;
    const units=(CAPITAL-1)/book.ask;
    if(days===365&&units<=book.askSize&&units<=book.bidSize)annual={isin,assetType,capitalEUR:CAPITAL,horizonDays:365,netEUR:result.meanNetEUR,p10EUR:result.p10NetEUR,probability:result.probabilityProfitPct/100,
     quoteAt:result.quoteAt,fitAt:fit.fitAt,exchange:VENUE,venueVerified:verified,source:'Trade Republic aggregateHistoryLight 5y + ticker',modelId:fit.modelId,historyBars:fit.historyCount,quality:'scenario_only'};
   }
   if(annual||Object.keys(scenarios).length)rows[isin]={isin,...annual,scenarios};
  }catch{if(cached?.[isin])fits[isin]=cached[isin];}
 }
 let cursor=0;
 const worker=async()=>{while(cursor<ids.length)await processHolding(ids[cursor++]);};
 await Promise.all(Array.from({length:Math.min(4,ids.length)},worker));
 await save(modelsFile,{schema:3,date:today(at),modelId:model.modelId,fits});
 const asOf=now();
 const heldTargetData={schema:1,asOf,rows:termRows},heldData={schema:2,asOf,rows};
 await save(path.join(dir,'held-target-horizons.json'),heldTargetData);
 await save(liveFile,heldData);
 onCaptured?.({heldData,heldTargetData});
 return {asOf,requested:ids.length,qualified:Object.keys(rows).length};
}

export async function readHeldScenario(root,id,at,sourceQuoteAt){
 if(!isid(id))return null;
 const recent=t=>Number.isSafeInteger(t)&&t<=at&&at-t<=120000;
 const r=(await read(path.join(cacheDir(root),'held-scenarios.json')))?.rows?.[id];
 if(r?.isin!==id || r.horizonDays!==365 || r.capitalEUR!==CAPITAL || r.exchange!==VENUE || !recent(r.quoteAt) ||
    Math.abs(r.quoteAt-sourceQuoteAt)>60000 || !Number.isSafeInteger(r.fitAt)||r.fitAt>at||at-r.fitAt>14*DAY ||
    !Number.isFinite(r.netEUR)||!Number.isFinite(r.p10EUR)||!Number.isFinite(r.probability)||r.probability<0||r.probability>1)return null;
 return {netEUR:Math.round(r.netEUR*100)/100,p10EUR:Math.round(r.p10EUR*100)/100,probability:r.probability,quoteAt:r.quoteAt,
   fitAt:r.fitAt,exchange:VENUE,venueVerified:r.venueVerified===true};
}
