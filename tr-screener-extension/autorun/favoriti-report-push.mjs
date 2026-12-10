// Encrypted push to the already verified TR Segnali device. No account credentials here.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {acquireCaptureLock,selectSegnaliTarget} from './mobile/segnali/mobile-sync.mjs';
import {favoritesSlot,FAVORITES_SLOT_MS} from './favorites-schedule.mjs';
const MAX_BYTES=3000,SITE='https://valfredalf-crypto.github.io/d-4-38';
const sha=v=>createHash('sha256').update(v).digest('hex');
const clean=(v,n=100)=>Array.from(String(v??'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim()).slice(0,n).join('');
const percent=n=>(n>0?'+':'')+n.toFixed(2).replace('.',',')+'%';
const readJSON=async file=>JSON.parse(await fs.readFile(file,'utf8'));
async function writeJSON(file,value){const tmp=file+'.'+randomUUID()+'.tmp';try{await fs.writeFile(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'});await fs.rename(tmp,file);}finally{await fs.unlink(tmp).catch(()=>{});}}
function group(rows,key){
 if(!Array.isArray(rows)||rows.length>10)throw Error('Classifica Preferiti non valida');
 const seen=new Set();
 return rows.map(row=>{
  if(!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(row?.isin||'')||seen.has(row.isin)||!Number.isFinite(row[key])||row[key]<=0)throw Error('Riga Preferiti non valida');
  seen.add(row.isin);return row;
 });
}
function groups(report){
 const all=[{label:'ETF 30 min',rows:group(report.rankings?.ETF,'returnPct'),key:'returnPct'},{label:'Azioni 30 min',rows:group(report.rankings?.stock,'returnPct'),key:'returnPct'}];
 if(report.schedule?.endOfDay){
  for(const [field,label] of [['finalDaily','Giorno finale'],['maximumObservedDaily','Massimo giornaliero osservato']])for(const [type,title] of [['ETF','ETF'],['stock','Azioni']]){
   all.push({label:title+' · '+label,rows:group(report.endOfDay?.[field]?.[type]||[],'dailyPct'),key:'dailyPct'});
  }
 }
 return all;
}
export function fitFavoritesReport(report,{drive=null}={}){
 const slot=favoritesSlot(report?.slotAt);
 if(report?.schema!==1||report.kind!=='favorites-observed-report'||!slot.allowed||!Number.isSafeInteger(report.asOf)||report.asOf<slot.slotAt||report.asOf>=slot.slotAt+FAVORITES_SLOT_MS)throw Error('Rapporto Preferiti non valido');
 const sections=groups(report),eod=slot.endOfDay;
 const title='Preferiti · '+slot.localTime+(eod?' · fine giornata':' · rialzi 30 min');
 const driveUrl=drive?.folderVerified===true&&/^https:\/\/drive\.google\.com\/drive\/folders\/[A-Za-z0-9_-]+$/.test(drive.folderUrl||'')?drive.folderUrl:null;
 const coverage=report.coverage||{};
 const summary=report.inputEvidence?.sourceHealth?.status==='blocked_auth'?'Trade Republic richiede accesso: rilevazione sospesa.':report.inputEvidence?.sourceHealth?.status==='source_unavailable'?'Il lettore non ha verificato la lista Preferiti in questa fascia.':report.status==='blocked'?'Elenco dei Preferiti non verificato per questa fascia: classifica sospesa.':
  coverage.membershipScope==='visible_verified_sample'?'Classifica fra '+coverage.verifiedFavorites+' Preferiti verificati nel pannello, con variazione giornaliera >+1%. Totale della lista sconosciuto.':
  'Solo Preferiti con variazione giornaliera >+1%. Rialzo osservato su prezzi, non previsione o netto.';
 const screenshot=report.screenshot?.status==='captured'?'Screenshot acquisito.':'Screenshot non acquisito: '+clean(report.screenshot?.status||'unavailable',35)+'.';
 for(const nameLength of [24,12,0]){
  const lines=[slot.day+' '+slot.localTime+' (Roma). '+summary];
  for(const section of sections){
   lines.push(section.label+' ('+section.rows.length+'/10):');
   if(!section.rows.length)lines.push(report.status==='blocked'?'Non disponibile.':'Nessun rialzo confrontabile; baseline o prezzi recenti mancanti, oppure rialzi non positivi.');
   else section.rows.forEach((row,i)=>lines.push((i+1)+'. '+(nameLength?clean(row.name,nameLength)+' ':'')+row.isin+' '+percent(row[section.key])));
  }
  if(eod){
   lines.push('Massimo nei campioni semiorari e lettura corrente; non e il massimo intraday completo.');
   const health=report.inputEvidence?.historyHealth;
   if(health?.missingCoverage===true||report.inputEvidence?.historyError)lines.push('Archivio incompleto: alcune osservazioni non sono disponibili.');
   else if(health?.status!=='current')lines.push('Stato archivio storico non aggiornato o non verificato.');
  }
  lines.push(screenshot);
  if(Number.isSafeInteger(coverage.verifiedFavorites))lines.push('Preferiti verificati: '+coverage.verifiedFavorites+'.');
  if(driveUrl)lines.push('Cartella Drive verificata; nuovo upload da verificare: '+driveUrl);
  else lines.push('Rapporto completo salvato sul PC; Drive non verificato.');
  const message={kind:'info',src:'tr',cat:'info',tag:'tr-favorites-'+slot.key,title:'TR Segnali · Preferiti',body:'Apri TR Segnali per le classifiche osservate.',at:report.asOf,url:SITE+'/segnali/',detail:{title,body:lines.join('\n'),action:null,actionReason:null,actionVersion:'favorites-observed-v1'}};
  const payloadBytes=Buffer.byteLength(JSON.stringify(message));
  if(payloadBytes<=MAX_BYTES)return {message,payloadBytes,rowsIncluded:sections.reduce((n,g)=>n+g.rows.length,0),rowsTotal:sections.reduce((n,g)=>n+g.rows.length,0),nameCharacters:nameLength};
 }
 // EOD expands to sixty rows. Never silently omit the twenty requested 30-minute rows.
 const dailyCount=sections.slice(2).reduce((n,g)=>n+g.rows.length,0);
 if(eod&&dailyCount){
  const concise=structuredClone(report);concise.endOfDay={finalDaily:{ETF:[],stock:[]},maximumObservedDaily:{ETF:[],stock:[]}};
  concise.schedule={...concise.schedule,endOfDay:false};
  const prepared=fitFavoritesReport(concise,{drive});
  const extra='\n'+dailyCount+' righe di fine giornata nel rapporto completo; non incluse qui per il limite di invio.';
  prepared.message.detail.body+=extra;
  prepared.payloadBytes=Buffer.byteLength(JSON.stringify(prepared.message));
  if(prepared.payloadBytes<=MAX_BYTES)return {...prepared,rowsTotal:prepared.rowsIncluded+dailyCount,endOfDayRowsOmitted:dailyCount};
 }
 throw Error('Rapporto oltre 3000 byte: nessuna classifica troncata silenziosamente');
}
export async function sendFavoritesReport({root,report,drive=null,now=Date.now()}={}){
 const prepared=fitFavoritesReport(report,{drive});
 const base={slotAt:report.slotAt,sent:0,payloadBytes:prepared.payloadBytes,rowsIncluded:prepared.rowsIncluded,rowsTotal:prepared.rowsTotal,deviceReceiptVerified:false};
 if(now<report.slotAt||now>=report.slotAt+FAVORITES_SLOT_MS)return {...base,status:'expired_slot'};
 const cache=path.join(path.resolve(root),'data','cache'),archive=path.join(path.resolve(root),'..','mobile','private','revisioni-preferiti','delivery');
 await fs.mkdir(cache,{recursive:true});await fs.mkdir(archive,{recursive:true,mode:0o700});
 const getTarget=async()=>selectSegnaliTarget(await readJSON(path.join(cache,'push-iscritti.json')),await readJSON(path.join(cache,'push-segnali-target.json')));
 let sub;try{sub=await getTarget();}catch{return {...base,status:'device_unverified'};}
 const recipient=sha(sub.endpoint),release=await acquireCaptureLock(cache,now,'favorites-report.lock');
 if(!release)return {...base,status:'busy'};
 try{
  const file=path.join(archive,report.slotAt+'-'+recipient.slice(0,20)+'.json');let prior;
  try{prior=await readJSON(file);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(prior?.status==='accepted_by_push_service')return {...base,status:'already_sent',lastHttp:prior.lastHttp};
  if(prior&&['pending','uncertain'].includes(prior.status))return {...base,status:'delivery_unconfirmed'};
  const current=await getTarget();
  if(JSON.stringify(current)!==JSON.stringify(sub))return {...base,status:'device_changed'};
  const keys=await readJSON(path.join(cache,'push-vapid.json'));
  const {sendPush}=await import(pathToFileURL(path.resolve(root,'lib','webpush.js')).href);
  const marker={schema:1,slotAt:report.slotAt,recipient,at:now,payloadBytes:prepared.payloadBytes,sha256:sha(JSON.stringify(prepared.message)),rowsIncluded:prepared.rowsIncluded,rowsTotal:prepared.rowsTotal};
  await writeJSON(file,{...marker,status:'pending'});
  let response;
  try{response=await sendPush(sub,prepared.message,keys,{subject:SITE+'/',topic:sha('favorites-'+report.slotAt).slice(0,24),ttl:Math.max(1,Math.floor((report.slotAt+FAVORITES_SLOT_MS-now)/1000))});}
  catch{await writeJSON(file,{...marker,status:'uncertain'});return {...base,status:'delivery_unconfirmed'};}
  const http=Number.isInteger(response?.status)?response.status:null;
  const accepted=response?.ok===true&&http>=200&&http<300;
  const status=accepted?'accepted_by_push_service':http!==null&&(http<200||http>=300)?'rejected':'uncertain';
  await writeJSON(file,{...marker,status,lastHttp:http});
  return {...base,status:status==='uncertain'?'delivery_unconfirmed':status,lastHttp:http,sent:accepted?1:0};
 }finally{await release();}
}
