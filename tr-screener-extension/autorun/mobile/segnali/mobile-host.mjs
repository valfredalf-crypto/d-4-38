/** Native-host adapter. All runtime artifacts remain under mobile/private on the PC. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {readSwitchInputs,collectSwitchHistory} from './switch-scenarios.mjs';
import {randomUUID} from 'node:crypto';
import {summarize,sendSnapshot,acquireCaptureLock} from './mobile-sync.mjs';
import {currentPortfolioCash,validAccountContext} from './portfolio-cash.mjs';
export {acquireCaptureLock};
const finite=v=>typeof v==='number' && Number.isFinite(v) && v>=0?v:null;
export function sanitizeCapture(raw,now=Date.now()){
 if(raw?.kind!=='tr-portfolio-dom-v1' || raw.source?.kind!=='trade-republic-session' || raw.source?.method!=='passive_visible_dom')throw Error('Fonte mobile non riconosciuta');
 const collectedAt=raw.source.collectedAt;
 if(!Number.isFinite(collectedAt) || collectedAt<1e12 || collectedAt>now+120000)throw Error('Data acquisizione mobile non valida');
 if(raw.source.portfolioWidgetComplete!==true)throw Error('Widget portafoglio non riconciliato');
 if(!Array.isArray(raw.positions) || raw.positions.length>500 || Buffer.byteLength(JSON.stringify(raw))>200000)throw Error('Cattura mobile oltre limite');
 const ids=new Set(),positions=raw.positions.map(p=>{
  if(!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(p?.id || '') || ids.has(p.id))throw Error('Identità posizione non valida o duplicata');ids.add(p.id);
  const marketValueEUR=finite(p.marketValueEUR);if(marketValueEUR===null || marketValueEUR===0)throw Error('Valore EUR posizione non disponibile o nullo');
  const quantityRecent=Number.isFinite(p.quantityObservedAt) && p.quantityObservedAt<=now+120000 && now-p.quantityObservedAt<=15*60000;
  return {id:p.id,name:String(p.name || p.id).slice(0,100),type:null,marketValueEUR,
   quantity:quantityRecent?finite(p.quantity):null,avgPurchaseUIEUR:quantityRecent?finite(p.avgPurchaseUIEUR):null,
   quantityObservedAt:quantityRecent?p.quantityObservedAt:null,
   averagePriceMeaning:'acquisto_medio_UI_non_fiscale',costBasisKnown:false,unitCostBasisEUR:null,priceEUR:null};
 });
 const total=finite(raw.portfolioValueEUR),sum=positions.reduce((n,p)=>n+p.marketValueEUR,0);
 if(total===null || Math.abs(sum-total)>positions.length*.02+1e-8)throw Error('Totale EUR del widget non riconciliato');
 const accountContext=validAccountContext(raw.source.accountContext)?raw.source.accountContext:null;
 return {source:{kind:'trade-republic-session',collectedAt,portfolioComplete:false,scope:'brokerage_visible_panel',quoteTimeKnown:false,
  portfolioWidgetComplete:raw.source.portfolioWidgetComplete===true,method:'passive_visible_dom',accountContext},positions,...currentPortfolioCash(raw,now),candidates:[],horizonDays:365,capitalEUR:5000};
}

async function writePrivate(file,data) {
 const temp=file+'.'+randomUUID()+'.tmp';
 try{await fs.writeFile(temp,JSON.stringify(data),{mode:0o600,flag:'wx'});await fs.rename(temp,file);}
 finally{await fs.unlink(temp).catch(()=>{});}
}
export async function receivePortfolio(raw,nativeDirectory,{now=Date.now()}={}){
 const source=sanitizeCapture(raw,now),privateDir=path.join(nativeDirectory,'mobile','private');
 await fs.mkdir(privateDir,{recursive:true});
 const release=await acquireCaptureLock(privateDir,now);
 if(!release)return {ok:true,stored:false,pushStatus:'busy',nextAt:now+60000,sent:0,deviceReceiptVerified:false};
 try {
 const file=path.join(privateDir,'portfolio-source.json'),snapshotFile=path.join(privateDir,'portfolio-snapshot.json');
 let previous;
 try{previous=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 const sourceAt=source.source.collectedAt;
 if(now-sourceAt>15*60000 || sourceAt<previous?.source?.collectedAt)
   return {ok:false,stored:false,pushStatus:now-sourceAt>15*60000?'source_expired':'older_source',sourceAt,sent:0,needsFreshCapture:true,deviceReceiptVerified:false};
 await writePrivate(file,source);
 const switchInputs=await readSwitchInputs(path.join(nativeDirectory,'push'));
 if(!switchInputs.marketReady)return {ok:true,stored:true,sourceAt,pushStatus:'market_generation_pending',nextAt:now+5000,sent:0};
 return await publishSnapshot({nativeDirectory,privateDir,file,snapshotFile,source,switchInputs,now});
 } finally {await release();}
}

// The same transaction is used when a new executable book arrives between two portfolio captures.
export async function updateScreenSnapshot(nativeDirectory,screenReport,now=Date.now()) {
 const privateDir=path.join(nativeDirectory,'mobile','private'),file=path.join(privateDir,'portfolio-source.json');
 const snapshotFile=path.join(privateDir,'portfolio-snapshot.json');
 let release;try{release=await acquireCaptureLock(privateDir,now);}catch(e){if(e.code==='ENOENT')return {pushStatus:'awaiting_portfolio'};throw e;}
 if(!release)return {pushStatus:'busy'};
 try{
  let source;try{source=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {pushStatus:'awaiting_portfolio'};throw e;}
  if(!Array.isArray(source?.positions) || source.positions.some(p=>!Number.isFinite(p?.marketValueEUR)||p.marketValueEUR<=0))
    return {pushStatus:'incomplete_portfolio_capture'};
  const sourceAt=source?.source?.collectedAt;
  if(!Number.isSafeInteger(sourceAt)||sourceAt>now||now-sourceAt>900000||source.source.portfolioWidgetComplete!==true)return {pushStatus:'source_expired'};
  const switchInputs=await readSwitchInputs(path.join(nativeDirectory,'push'));
  if(!switchInputs.marketReady)return {pushStatus:'market_generation_pending',nextAt:now+5000,sent:0};
  if(switchInputs.screenReport?.asOf!==screenReport.asOf)return {pushStatus:'newer_screen_available'};
  return await publishSnapshot({nativeDirectory,privateDir,file,snapshotFile,source,switchInputs,now});
 }finally{await release();}
}
async function publishSnapshot({nativeDirectory,privateDir,file,snapshotFile,source,switchInputs,now}) {
 const screenReport=switchInputs.screenReport;
 const snapshot=summarize(source,now,screenReport,switchInputs);
 const history=collectSwitchHistory(snapshot,switchInputs,now);
 if(history.signature)await writePrivate(path.join(privateDir,'switch-history.json'),history);
 await writePrivate(snapshotFile,snapshot);
 let result;
 try{result=await sendSnapshot(file,path.join(nativeDirectory,'push'),{now,screenReport,switchInputs,preparedSnapshot:snapshot});}
 catch(e){result={status:'not_sent',reason:String(e.message).slice(0,180),deviceReceiptVerified:false};}
 const response={ok:true,stored:true,positions:source.positions.length,sourceAt:source.source.collectedAt,pushStatus:result.status,
  pushReason:result.reason || null,nextAt:result.nextAt || null,sent:result.sent || 0,failed:result.failed || 0,lastHttp:result.lastHttp || null,payloadBytes:result.payloadBytes || null,deviceReceiptVerified:false,scope:'brokerage_visible_panel',rankingsPrepared:snapshot.rankings.length,rankingsSent:result.sent?result.rankingsIncluded:null,proposalsAvailable:false};
 await writePrivate(path.join(privateDir,'sync-status.json'),response);return response;
}
