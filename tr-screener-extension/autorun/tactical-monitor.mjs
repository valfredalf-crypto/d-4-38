import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {archiveBook,bookWindow,evaluateTactical} from './tactical-model.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
async function readJson(file,fallback){
  try{return JSON.parse(await fs.readFile(file,'utf8'));}
  catch(e){if(e.code==='ENOENT' && fallback!==undefined)return fallback;throw e;}
}
async function save(file,obj){
  const temp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(temp,JSON.stringify(obj),{mode:0o600});await fs.rename(temp,file);}
  finally{await fs.rm(temp,{force:true}).catch(()=>{});}
}
async function locked(dir,fn){
  const pathname=path.join(dir,'tactical-monitor.lock'),token=randomUUID();
  await fs.mkdir(dir,{recursive:true});
  async function acquire(){
    const fd=await fs.open(pathname,'wx',0o600);
    try{await fd.writeFile(JSON.stringify({token,pid:process.pid,at:Date.now()}));}
    finally{await fd.close();}
  }
  try{await acquire();}
  catch(e){
    if(e.code!=='EEXIST')throw e;
    const owner=await readJson(pathname,null).catch(()=>null);
    if(!owner || !Number.isInteger(owner.pid) || !Number.isFinite(owner.at) || Date.now()-owner.at<180000)return {status:'already_running'};
    let alive=true;try{process.kill(owner.pid,0);}catch(err){alive=err.code!=='ESRCH';}
    if(alive)return {status:'already_running'};
    if((await readJson(pathname,null))?.token!==owner.token)return {status:'already_running'};
    await fs.unlink(pathname);try{await acquire();}catch(err){if(err.code==='EEXIST')return {status:'already_running'};throw err;}
  }
  try{return await fn();}
  finally{if((await readJson(pathname,null))?.token===token)await fs.unlink(pathname);}
}
export function authenticatedVenue(receipt,evidence,asOf){
  const r=receipt?.rows?.[evidence.isin];
  if(receipt?.schema!==1 || !r || !/^[A-Z0-9]{2,8}$/.test(evidence.exchange||'') ||
     r.exchange!==evidence.exchange || r.currency!=='EUR' || (r.isin!==undefined && r.isin!==evidence.isin) ||
     !Number.isSafeInteger(r.asOf) || r.asOf>asOf || asOf-r.asOf>86400000)return false;
  if(r.source==='authenticated_native_ticker_export')return r.requestId===evidence.isin+'.'+evidence.exchange;
  if(r.isin!==evidence.isin || !['authenticated_home_instrument_exchange','authenticated_executable_quote'].includes(r.source))return false;
  return true;
}
export async function runMonitor({notify=false,asOf=Date.now(),root=process.env.TR_LIVE||'C:/Users/utente/Documents/TR-Screener-Autorun/push',
  data=process.env.TR_TACTICAL_DATA||path.join(root,'data','cache','tactical'),
  products=path.join(here,'tactical-products.json'),portfolioPath=process.env.TR_TACTICAL_PORTFOLIO||path.resolve(root,'..','mobile','private','portfolio-source.json'),
  venues=process.env.TR_TACTICAL_VENUES||path.join(data,'account-venues.json'),send,now=()=>Date.now()}={}) {
  async function run(){
    const [list,history,live,portfolio,venueReceipt]=await Promise.all([
      readJson(products),readJson(path.join(data,'history.json')),readJson(path.join(data,'live.json')),
      readJson(portfolioPath,null).catch(()=>null),readJson(venues,null).catch(()=>null)]);
    if(!Array.isArray(list)||list.length>13||new Set(list.map(p=>p.isin)).size!==list.length||
       !history?.rows||!live?.rows||!history.generation||history.generation!==live.generation)throw Error('Generazioni di storico e book non riconciliate');
    const window=bookWindow(asOf),filename=window?path.join(data,'book-window-'+window.replace(':','')+'.json'):null;
    const archive=filename?await readJson(filename,{schema:1,window,days:{}}):null;
    if(archive && (archive.schema!==1 || archive.window!==window || !archive.days || typeof archive.days!=='object' || Array.isArray(archive.days)))throw Error('Archivio bid/ask della finestra non leggibile');
    const status={status:'completed',asOf,mode:notify?'notify':'check',requested:list.length,bookReceived:0,eligible:0,sent:0,
      suppressed:0,notificationFailures:0,samplesAdded:0,window,archivedDates:archive?Object.keys(archive.days).length:0,reasons:{},validation:[],notificationResults:{}};
    const signals=[];
    for(const product of list){
      const isin=product.isin,q=live.rows[isin],series=history.rows[isin];
      if(q)status.bookReceived++;
      if(!authenticatedVenue(venueReceipt,{isin,exchange:q?.exchange},asOf)){
        const reason=q?'sede di esecuzione del conto non attestata':'book in EUR assente';
        status.reasons[reason]=(status.reasons[reason]||0)+1;
        continue;
      }
      const instrument={...product,quoteVenue:q.exchange};
      if(archive && notify && archiveBook(archive,instrument,q,asOf))status.samplesAdded++;
      const result=evaluateTactical(instrument,series,q,portfolio,asOf,5000,archive);
      if(result.signal)signals.push({...result.signal,accountVenue:venueReceipt.rows[isin]});
      else status.reasons[result.reason]=(status.reasons[result.reason]||0)+1;
      if(result.observed)status.validation.push({isin,horizons:result.observed});
    }
    status.eligible=signals.length;
    if(!notify)return status;
    if(archive && status.samplesAdded){
      for(const day of Object.keys(archive.days))if(Date.parse(day+'T00:00:00Z')<asOf-405*86400000)delete archive.days[day];
      await save(filename,archive);status.archivedDates=Object.keys(archive.days).length;
    }
    const receiptsFile=path.join(data,'tactical-notification-receipts.json');
    const receipts=await readJson(receiptsFile,{schema:1,events:{}});
    if(receipts.schema!==1 || !receipts.events || typeof receipts.events!=='object' || Array.isArray(receipts.events))throw Error('Registro notifiche non leggibile');
    for(const [key,r] of Object.entries(receipts.events))if(r.at<asOf-35*86400000)delete receipts.events[key];
    for(const evidence of signals) {
      if(receipts.events[evidence.eventKey]){status.suppressed++;continue;}
      // Persist before the external call. Ambiguous delivery must not cause another push after restart.
      if(now()-evidence.quoteAt>120000 || now()<evidence.quoteAt){status.suppressed++;continue;}
      receipts.events[evidence.eventKey]={at:now(),status:'delivery_pending'};
      await save(receiptsFile,receipts);
      let result;
      try{
        const sender=send||((await import('./tr-push.mjs')).sendSignal);
        result=await sender({evidence,root});
      } catch {result={status:'delivery_uncertain'};}
      const confirmed=result?.status==='accepted_by_push_service' && result.sent>0;
      if(confirmed)status.sent++;else status.notificationFailures++;
      const label=confirmed?'accepted_by_push_service':String(result?.status||'delivery_uncertain');
      receipts.events[evidence.eventKey]={at:now(),status:label};
      if(['device_selection_required','selected_device_not_registered','stale_quote','suspended_unvalidated_signal'].includes(label))delete receipts.events[evidence.eventKey];
      status.notificationResults[label]=(status.notificationResults[label]||0)+1;
      await save(receiptsFile,receipts);
    }
    await save(path.join(data,'tactical-status.json'),status);
    return status;
  }
  return notify?locked(data,run):run();
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  try{
    if(process.argv.length!==3||!['--check','--notify'].includes(process.argv[2]))throw Error('Uso: node tactical-monitor.mjs --check|--notify');
    const status=await runMonitor({notify:process.argv[2]==='--notify'});console.log(JSON.stringify(status));
    if(status.notificationFailures)process.exitCode=2;
  }catch(error){console.error(error.message);process.exitCode=1;}
}
