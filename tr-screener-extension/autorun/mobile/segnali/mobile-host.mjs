/** Native-host adapter. All runtime artifacts remain under mobile/private on the PC. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {summarize,sendSnapshot} from './mobile-sync.mjs';
const finite=v=>typeof v==='number' && Number.isFinite(v) && v>=0?v:null;
export function sanitizeCapture(raw,now=Date.now()){
 if(raw?.kind!=='tr-portfolio-dom-v1' || raw.source?.kind!=='trade-republic-session' || raw.source?.method!=='passive_visible_dom')throw Error('Fonte mobile non riconosciuta');
 const collectedAt=raw.source.collectedAt;
 if(!Number.isFinite(collectedAt) || collectedAt<1e12 || collectedAt>now+120000)throw Error('Data acquisizione mobile non valida');
 if(raw.source.portfolioWidgetComplete!==true)throw Error('Widget portafoglio non riconciliato');
 if(!Array.isArray(raw.positions) || raw.positions.length>500 || Buffer.byteLength(JSON.stringify(raw))>200000)throw Error('Cattura mobile oltre limite');
 const ids=new Set(),positions=raw.positions.map(p=>{
  if(!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(p?.id || '') || ids.has(p.id))throw Error('Identità posizione non valida o duplicata');ids.add(p.id);
  const marketValueEUR=finite(p.marketValueEUR);if(marketValueEUR===null)throw Error('Valore EUR posizione non disponibile');
  const quantityRecent=Number.isFinite(p.quantityObservedAt) && p.quantityObservedAt<=now+120000 && now-p.quantityObservedAt<=15*60000;
  return {id:p.id,name:String(p.name || p.id).slice(0,100),type:null,marketValueEUR,
   quantity:quantityRecent?finite(p.quantity):null,avgPurchaseUIEUR:quantityRecent?finite(p.avgPurchaseUIEUR):null,
   averagePriceMeaning:'acquisto_medio_UI_non_fiscale',costBasisKnown:false,unitCostBasisEUR:null,priceEUR:null};
 });
 const total=finite(raw.portfolioValueEUR),sum=positions.reduce((n,p)=>n+p.marketValueEUR,0);
 if(total===null || Math.abs(sum-total)>positions.length*.02+1e-8)throw Error('Totale EUR del widget non riconciliato');
 const cashRecent=Number.isFinite(raw.cashObservedAt) && raw.cashObservedAt<=now+120000 && now-raw.cashObservedAt<=15*60000;
 return {source:{kind:'trade-republic-session',collectedAt,portfolioComplete:false,scope:'brokerage_visible_panel',quoteTimeKnown:false,
  portfolioWidgetComplete:raw.source.portfolioWidgetComplete===true,method:'passive_visible_dom'},positions,cashEUR:cashRecent?finite(raw.cashEUR):null,candidates:[],horizonDays:365,capitalEUR:5000};
}

/** The native host is one process per message. Serialize its complete private write/send transaction. */
export async function acquireCaptureLock(privateDir,now=Date.now()){
 const lock=path.join(privateDir,'sync.lock'),recovery=lock+'.recovery';
 const token=randomUUID();
 const create=async()=>{const handle=await fs.open(lock,'wx',0o600);try{await handle.writeFile(JSON.stringify({pid:process.pid,at:now,token}));await handle.sync();}catch(e){await handle.close();await fs.unlink(lock).catch(()=>{});throw e;}return async()=>{await handle.close();let lease;try{lease=JSON.parse(await fs.readFile(lock,'utf8'));}catch{return;}if(lease.token===token)await fs.unlink(lock).catch(()=>{});};};
 try{return await create();}catch(e){if(e.code!=='EEXIST')throw e;}
 // One recovery process at a time; an active owner is never interrupted.
 let guard;try{guard=await fs.open(recovery,'wx',0o600);}catch(e){if(e.code==='EEXIST')return null;throw e;}
 try{
  let lease,stat;try{stat=await fs.stat(lock);lease=JSON.parse(await fs.readFile(lock,'utf8'));}catch(e){if(e.code==='ENOENT'){try{return await create();}catch(x){if(x.code==='EEXIST')return null;throw x;}}return null;}
  if(!Number.isInteger(lease.pid)||lease.pid<=0||!Number.isFinite(lease.at)||now-lease.at<60000)return null;
  try{process.kill(lease.pid,0);return null;}catch(e){if(e.code!=='ESRCH')return null;} // Signal 0 checks existence; it does not terminate a process.
  const stale=lock+'.stale-'+randomUUID();try{await fs.rename(lock,stale);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  await fs.unlink(stale);
  try{return await create();}catch(e){if(e.code==='EEXIST')return null;throw e;}
 }finally{await guard.close();await fs.unlink(recovery).catch(()=>{});}
}
export async function receivePortfolio(raw,nativeDirectory,{now=Date.now()}={}){
 const source=sanitizeCapture(raw,now),privateDir=path.join(nativeDirectory,'mobile','private');
 await fs.mkdir(privateDir,{recursive:true});
 const release=await acquireCaptureLock(privateDir,now);
 if(!release)return {ok:true,stored:false,pushStatus:'busy',nextAt:now+60000,sent:0,deviceReceiptVerified:false};
 try {
 const file=path.join(privateDir,'portfolio-source.json'),snapshotFile=path.join(privateDir,'portfolio-snapshot.json');
 await fs.writeFile(file,JSON.stringify(source),{mode:0o600});await fs.writeFile(snapshotFile,JSON.stringify(summarize(source,now)),{mode:0o600});
 let result;
 try{result=await sendSnapshot(file,path.join(nativeDirectory,'push'),{now});}
 catch(e){result={status:'not_sent',reason:String(e.message).slice(0,180),deviceReceiptVerified:false};}
 const response={ok:true,stored:true,positions:source.positions.length,sourceAt:source.source.collectedAt,pushStatus:result.status,
  pushReason:result.reason || null,nextAt:result.nextAt || null,sent:result.sent || 0,failed:result.failed || 0,lastHttp:result.lastHttp || null,payloadBytes:result.payloadBytes || null,deviceReceiptVerified:false,scope:'brokerage_visible_panel',proposalsAvailable:false};
 await fs.writeFile(path.join(privateDir,'sync-status.json'),JSON.stringify(response),{mode:0o600});return response;
 } finally {await release();}
}
