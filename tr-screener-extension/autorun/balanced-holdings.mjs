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

const observedProblems=new Map([
 ['market request timeout',['request_timeout','Trade Republic non ha risposto alla richiesta entro il tempo previsto.',true]],
 ['market stream rejected or ended',['subscription_ended','Il feed Trade Republic ha chiuso la richiesta.',true]],
 ['market socket closed',['socket_closed','La connessione dati di Trade Republic si è chiusa.',false]],
 ['market socket unavailable',['socket_unavailable','Connessione dati di Trade Republic indisponibile.',false]],
 ['expired or future book',['quote_time','Gli orari bid/ask risultano futuri o superano i 120 secondi.',true]],
 ['bid and ask timestamps unsynchronised',['quote_sides_out_of_sync','Bid e ask differiscono di oltre 30 secondi.',true]],
 ['no recent instrument session bar',['no_recent_session_bar','Ultima barra di seduta mancante o scaduta.',true]],
 ['intraday stream stalled',['intraday_stalled','Il feed intraday della seduta ha smesso di aggiornarsi.',true]],
 ['missing quoted price or size',['incomplete_book','Prezzi o quantità bid/ask mancanti.',true]],
 ['crossed book',['crossed_book','Il prezzo in denaro supera il prezzo in lettera.',true]],
 ['outside instrument session',['outside_session','La sede di negoziazione è fuori dall’orario di seduta.',false]],
 ['broker did not label book real-time',['not_realtime','La quotazione non è contrassegnata come in tempo reale.',false]],
 ['ticker venue mismatch',['wrong_venue','La sede del ticker differisce da quella richiesta.',false]],
 ['ticker currency mismatch',['wrong_currency','Il ticker utilizza una valuta diversa da EUR.',false]],
 ['account route expired or future',['account_route_expired','La conferma della sede del conto è scaduta o ha data futura.',false]],
 ['account listing or listing currency unverified',['listing_unverified','Sede o valuta dello strumento non confermata.',false]],
 ['book outside its instrument session',['quote_outside_session','Bid o ask sono esterni alla seduta verificata.',false]],
 ['unsupported_asset',['unsupported_asset','Lo strumento non risulta azione o ETF UCITS nel catalogo italiano.',false]],
 ['other_account_venue',['other_account_venue','La sede del conto differisce dal mercato della serie storica.',false]],
 ['no_model',['no_model','Nessun modello storico disponibile per lo strumento.',false]]
]);
const stageNames={route:'verifica della sede del conto',instrument:'anagrafica dello strumento',session:'serie intraday',ticker:'quotazione bid/ask',history:'serie storica',listing:'verifica della quotazione',forecast:'calcolo delle previsioni'};
/** An equal new-money investment in a held share or fund, never the tax result of holding or selling it. */
export async function refreshHeldScenarios({root,wire,model,now=Date.now,accountVenues=null,onCaptured}={}){
 const at=now(),dir=cacheDir(root),liveFile=path.join(dir,'held-scenarios.json'),modelsFile=path.join(dir,'held-weekly-fits.json');
 await fs.mkdir(dir,{recursive:true});
 const source=await read(path.join(root,'..','mobile','private','portfolio-source.json')),ids=observedInstruments(source,at);
 const previous=await read(modelsFile),cached=previous?.schema===3&&previous.date===today(at)&&previous.modelId===model.modelId?previous.fits:{};
 const fits={},rows={},termRows={},coverage={};
 let extra={};
 if(ids.some(id=>!accountVenues?.rows?.[id])){
  try{
   const proof=await deriveAccountVenues({exportsDirectory:path.join(root,'..','esportazioni'),destination:path.join(dir,'held-account-venues.json'),
    products:ids.map(isin=>({isin})),now:at,includeStocks:true});
   extra=proof.rows;
  }catch{/* A listing can still be described, but its account route stays unverified. */}
 }
 async function processHolding(isin,attempt=1,priorFailure=null){
  let stage='route',bookTimes={};
  const get=(request,requestStage)=>wire.get(request).catch(error=>{throw Object.assign(new Error(error.message),{requestStage});});
  try{
   const requestId=isin+'.'+VENUE;
   const receipt=accountVenues?.rows?.[isin]??extra[isin];
   let verified=false;
   if(receipt){
    const proof=accountRoute(isin,receipt,now());
    if(proof.exchange!==VENUE)throw Error('other_account_venue');
    verified=true;
   }
   const [identity,session,ticker,chart]=await Promise.all([
    get({type:'instrument',id:isin,jurisdiction:'IT'},'instrument'),get({type:'aggregateHistoryLight',range:'1d',id:requestId},'session'),
    get({type:'ticker',id:requestId},'ticker'),(fits[isin]||cached?.[isin])?Promise.resolve(null):get({type:'aggregateHistoryLight',range:'5y',id:requestId},'history')]);
   const assetType=identity?.typeId==='stock'?'stock':identity?.typeId==='fund' && identity.legalTypeId==='FUND' && identity.fundInfo?.ucits===true?'etf':null;
   stage='instrument';if(!assetType)throw Error('unsupported_asset');
   stage='listing';
   const listing=listedVenue(isin,receipt??{exchange:VENUE,currency:'EUR'},identity),time=now();
   stage='history';const termFits=fits[isin]||cached?.[isin]||candidateTermFits(model,isin,chart,time,assetType);
   if(!Object.values(termFits).some(f=>f?.modelId===model.modelId))throw Error('no_model');
   fits[isin]=termFits;
   for(const key of ['bid','ask'])if(Number.isSafeInteger(ticker?.[key]?.time))bookTimes[key+'At']=ticker[key].time;
   stage='session';const venue=sessionForQuote(listing,session,ticker,time);
   stage='ticker';const book=quoteRow(isin,venue,ticker,time);
   stage='forecast';
   const scenarios={},allTerms={},prices=new Map(),terms={};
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
    const fit=termFits[days];if(fit?.modelId!==model.modelId){terms[days]={code:'fit_unavailable',reason:'Serie storica insufficiente o modello non verificato per questa durata.'};continue;}
    const result=prices.get(days)??model.price(fit,{asOf:time,marketOpen:true,capital:CAPITAL,assetType,quote:book});
    if(result?.status!=='available'||!Number.isFinite(result.meanNetEUR)||!Number.isFinite(result.p10NetEUR)||!Number.isFinite(result.probabilityProfitPct)){
     terms[days]={code:result?.code||'unavailable_forecast',reason:typeof result?.reason==='string'?result.reason.slice(0,180):'Il modello non ha prodotto una stima completa per questa durata.'};continue;
    }
    const scenario=privatePathScenario(fit,book,result,verified);if(scenario)scenarios[days]=scenario;
    else terms[days]={code:'path_unverified',reason:'La distribuzione di scenario non corrisponde al book e al modello dello strumento.'};
    const units=(CAPITAL-1)/book.ask;
    if(days===365&&units<=book.askSize&&units<=book.bidSize)annual={isin,assetType,capitalEUR:CAPITAL,horizonDays:365,netEUR:result.meanNetEUR,p10EUR:result.p10NetEUR,probability:result.probabilityProfitPct/100,
     quoteAt:result.quoteAt,fitAt:fit.fitAt,exchange:VENUE,venueVerified:verified,source:'Trade Republic aggregateHistoryLight 5y + ticker',modelId:fit.modelId,historyBars:fit.historyCount,quality:'scenario_only'};
   }
   if(annual||Object.keys(scenarios).length)rows[isin]={isin,...annual,scenarios};
   coverage[isin]={status:rows[isin]?'observed':'unavailable',code:rows[isin]?'observed':'no_valid_paths',reason:rows[isin]?null:'Nessuna curva confrontabile alle scadenze richieste.',
    stage,attempts:attempt,checkedAt:time,...bookTimes,terms,...(priorFailure?{firstFailure:priorFailure}:{})};
  }catch(error){
   if(cached?.[isin])fits[isin]=cached[isin];
   const where=error.requestStage??stage;
   const [code,reason,retry]=observedProblems.get(error.message)??['unverified_'+where,'Dati non verificati durante '+stageNames[where]+'.',false];
   const observed={code,reason,stage:where,checkedAt:now(),...bookTimes};
   if(retry&&attempt===1&&now()-at<15000)return processHolding(isin,2,observed);
   coverage[isin]={status:'unavailable',attempts:attempt,...observed,...(priorFailure?{firstFailure:priorFailure}:{})};
  }
 }
 let cursor=0;
 const worker=async()=>{while(cursor<ids.length)await processHolding(ids[cursor++]);};
 await Promise.all(Array.from({length:Math.min(4,ids.length)},worker));
 await save(modelsFile,{schema:3,date:today(at),modelId:model.modelId,fits});
 const asOf=now();
 const heldTargetData={schema:1,asOf,rows:termRows},heldData={schema:2,asOf,rows,coverage};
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
