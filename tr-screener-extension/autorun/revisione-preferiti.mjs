// Observed Favorites reports only. This module never changes the broker list or trades.
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {favoritesSlot,FAVORITES_SLOT_MS} from './favorites-schedule.mjs';
import {sourceFailureReason} from './favorites-source.mjs';
import {acquireCaptureLock} from './mobile/segnali/mobile-sync.mjs';
import {sendFavoritesReport} from './favoriti-report-push.mjs';
const nativeRoot=path.dirname(fileURLToPath(import.meta.url));
export const FAVORITES_HISTORY_MAX_BYTES=96*1024*1024;
const FAVORITES_SOURCE_MAX_BYTES=24*1024*1024;
const execFileAsync=promisify(execFile),sha=value=>createHash('sha256').update(value).digest('hex');
const readJSON=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const date=t=>Number.isSafeInteger(t)?new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',dateStyle:'short',timeStyle:'medium'}).format(t)+' Roma':'non disponibile';
const clean=value=>String(value??'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,200);
const pct=value=>Number.isFinite(value)?(value>0?'+':'')+value.toFixed(4).replace('.',',')+'%':'non disponibile';
async function writeAtomic(file,value){const tmp=file+'.'+randomUUID()+'.tmp';try{await fs.writeFile(tmp,value,{mode:0o600,flag:'wx'});await fs.rename(tmp,file);}finally{await fs.unlink(tmp).catch(()=>{});}}
async function limitedJSON(file,max=FAVORITES_SOURCE_MAX_BYTES){const stat=await fs.stat(file);if(stat.size>max)throw Object.assign(Error('Input troppo grande'),{code:'INPUT_SIZE_LIMIT'});const raw=await fs.readFile(file);return {value:JSON.parse(raw.toString('utf8')),raw,bytes:raw.length,sha256:sha(raw)};}
export function favoritesSourceHealth(raw,snapshot,asOf){
 const valid=raw&&['available','blocked_auth','source_unavailable'].includes(raw.status)&&Number.isSafeInteger(raw.at)&&Number.isSafeInteger(raw.observedAt)&&raw.observedAt>=1e12&&raw.observedAt<=raw.at&&raw.at<=asOf+1000;
 if(!valid)return {status:'unverified',blocksCurrentSource:false};
 const superseded=Number.isSafeInteger(snapshot?.capturedAt)&&raw.observedAt<snapshot.capturedAt;
 return {status:superseded?'superseded':raw.status,at:raw.at,observedAt:raw.observedAt,blocksCurrentSource:!superseded&&raw.status!=='available',
  ...(!superseded&&raw.status==='source_unavailable'&&sourceFailureReason(raw.reason)?{reason:raw.reason}:{})};
}
export function favoritesHistoryHealth(raw,slot,asOf){
 if(!raw||raw.sampleDay!==slot.day||raw.samplingMinutes!==30||raw.maxBytes!==FAVORITES_HISTORY_MAX_BYTES||!Number.isSafeInteger(raw.at)||raw.at>asOf+1000)return {status:'unverified',samplingMinutes:30,maxBytes:FAVORITES_HISTORY_MAX_BYTES,missingCoverage:null,retentionWarning:null};
 return {status:asOf-raw.at<=120000?'current':'stale',sampleDay:raw.sampleDay,at:raw.at,samplingMinutes:30,maxBytes:raw.maxBytes,missingCoverage:raw.missingCoverage===true,retentionWarning:raw.retentionWarning===true,lastRecordedAt:Number.isSafeInteger(raw.lastRecordedAt)?raw.lastRecordedAt:null,historyStatus:clean(raw.historyStatus)};
}
export async function captureFavorites({directory,evidencePath,outputPath}){
 if(process.platform!=='win32')return {status:'capture_unavailable',reason:'windows_desktop_required'};
 try{
  const {stdout}=await execFileAsync('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-File',path.join(directory,'capture-favorites.ps1'),'-EvidencePath',evidencePath,'-OutputPath',outputPath],{windowsHide:true,timeout:25000,maxBuffer:64000});
  const value=JSON.parse(stdout.trim().replace(/^\uFEFF/,''));
  if(value?.status!=='captured')return {status:typeof value?.status==='string'?value.status:'capture_unavailable'};
  const bytes=await fs.readFile(outputPath);
  if(bytes.length<100||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||sha(bytes)!==value.sha256)throw Error('PNG non verificato');
  return {...value,bytes:bytes.length,file:path.basename(outputPath)};
 }catch(error){await fs.unlink(outputPath).catch(()=>{});return {status:'capture_unavailable',reason:error.killed?'timeout':clean(error.code||'helper_failed')};}
}
export function renderFavoritesReport(report){
 const lines=['TR Segnali · Preferiti: rialzi osservati',
  'Slot: '+report.schedule.day+' '+report.schedule.localTime+' (Europe/Rome). Calcolo: '+date(report.asOf),
  report.coverage?.membershipScope==='visible_verified_sample'
   ? 'Classifica fra '+report.coverage.verifiedFavorites+' Preferiti verificati nel pannello visibile. Totale della lista sconosciuto. Soglia giornaliera superiore a +1%.'
   : 'Ambito: strumenti della lista Preferiti ufficiale con variazione giornaliera strettamente superiore a +1%.',
  '30 minuti: (prezzo finale / prezzo iniziale - 1) × 100. Stessa sede, valuta, fonte e giornata.',
  'Variazioni osservate di prezzo: non sono guadagni netti, previsioni, segnali di acquisto o ordini.',
  'Tolleranza baseline: '+report.interval.baselineToleranceMs/1000+' s prima del punto a -30 min; prezzo finale non oltre '+report.interval.maxQuoteAgeMs/1000+' s.',
  'Stato: '+report.status+(report.reason?' · '+report.reason:''),
  ...(report.inputEvidence?.sourceHealth?.status==='source_unavailable'?['Motivo indisponibilità fonte: '+(report.inputEvidence.sourceHealth.reason||'non classificato')]:[]),
  'Fonte: snapshot '+date(report.inputEvidence?.capturedAt)+'; appartenenza verificata '+date(report.inputEvidence?.membershipAt)+'.',
  'Copertura: '+JSON.stringify(report.coverage),
  'Screenshot: '+report.screenshot.status+(report.screenshot.status==='captured'?' · '+report.screenshot.file+' · '+date(report.screenshot.capturedAt):' · nessuna immagine sostitutiva'),
  ''];
 for(const [type,title] of [['ETF','ETF'],['stock','Azioni']]){
  const rows=report.rankings[type];lines.push('Primi '+rows.length+' '+title+' per rialzo osservato negli ultimi 30 minuti (massimo 10)');
  if(!rows.length)lines.push('Nessun rialzo positivo confrontabile. Stato baseline: '+report.baselineStatus+'.');
  rows.forEach((r,i)=>lines.push((i+1)+'. '+clean(r.name)+' · '+r.isin+' · 30 min '+pct(r.returnPct)+' · giorno '+pct(r.dailyPct)+'\n   '+r.startPrice+' → '+r.endPrice+' '+r.currency+' · '+r.exchange+' · '+date(r.startAt)+' → '+date(r.endAt)+' · intervallo effettivo '+r.actualIntervalMs/60000+' min · '+clean(r.source)));
  lines.push('');
 }
 if(report.schedule.endOfDay){
  lines.push('RIEPILOGO DI FINE GIORNATA');
  lines.push('Massimi limitati ai campioni semiorari conservati e alla lettura corrente; non coprono i movimenti tra i campioni.');
  lines.push('Stato archivio storico: '+JSON.stringify(report.inputEvidence?.historyHealth||{status:'unverified'}));
  lines.push(report.endOfDay?.disclaimer||'Nessun riepilogo verificato: fonte o appartenenza non disponibile.');
  for(const [key,title] of [['finalDaily','Ultima variazione giornaliera con prezzo recente'],['maximumObservedDaily','Massimo rialzo giornaliero fra i campioni semiorari e la lettura corrente']])for(const [type,label] of [['ETF','ETF'],['stock','Azioni']]){
   const rows=report.endOfDay?.[key]?.[type]||[];lines.push(title+' · '+label+' ('+rows.length+'/10)');
   if(!rows.length)lines.push('Non disponibile: nessuna osservazione idonea.');
   rows.forEach((r,i)=>lines.push((i+1)+'. '+clean(r.name)+' · '+r.isin+' · '+pct(r.dailyPct)+' · '+date(r.peakAt??r.at)+' · '+(r.observationCount??0)+' campioni'+(key==='maximumObservedDaily'?' · ultima variazione osservata '+pct(r.latestObservedDailyPct)+' del '+date(r.latestObservedAt):'')));
  }
  lines.push('Copertura giornaliera: '+JSON.stringify(report.endOfDay?.coverage||{}));
 }
 lines.push('ESCLUSIONI E DATI MANCANTI');
 for(const item of report.exclusions)lines.push(clean(item.isin)+' · '+clean(item.reason));
 lines.push('Integrita fonti: '+JSON.stringify(report.inputEvidence));
 return lines.join('\n')+'\n';
}
async function driveFolderMarker(nativeDirectory){
 const marker=await readJSON(path.join(nativeDirectory,'mobile','private','codex-favorites-drive-verifica.json'));
 const s=marker.sentinel;
 if(marker.schema!==1||marker.kind!=='favorites-drive-owner-verification'||marker.normalUser!==true||marker.verification!=='drive_api_content_sha256'||
    typeof marker.verified!=='string'||!path.isAbsolute(marker.verified)||!Number.isSafeInteger(marker.verifiedAt)||
    !/^[A-Za-z0-9_-]+$/.test(marker.folderId||'')||marker.folderUrl!=='https://drive.google.com/drive/folders/'+marker.folderId||
    !s||s.name!=='codex-favorites-sentinel.txt'||!Number.isSafeInteger(s.bytes)||s.bytes<1||!/^[a-f0-9]{64}$/.test(s.sha256||''))return null;
 return marker;
}
async function checkedDrive(nativeDirectory){
 const marker=await driveFolderMarker(nativeDirectory);
 if(!marker)return null;
 const s=marker.sentinel;
 const bytes=await fs.readFile(path.join(marker.verified,s.name));
 if(bytes.length!==s.bytes||sha(bytes)!==s.sha256)return null;
 return marker;
}
export async function mirrorFavoritesReport({directory,slotDirectory,manifest}){
 const slot=favoritesSlot(manifest.slotAt);
 const expected=path.join(directory,'mobile','private','revisioni-preferiti',slot.key);
 if(!slot.allowed||path.resolve(slotDirectory)!==path.resolve(expected)||manifest.schema!==1||!Array.isArray(manifest.files))return {status:'invalid_source'};
 let marker;try{marker=await checkedDrive(directory);}catch{}
 if(!marker)return {status:'mount_unverified'};
 const result={folderVerified:true,folderUrl:marker.folderUrl,folderId:marker.folderId,cloudUploadVerified:false,files:[]};
 try{
  const destination=path.join(marker.verified,slot.key);await fs.mkdir(destination,{recursive:true});
  for(const record of manifest.files){
   if(!['report.json','report.txt','preferiti.png'].includes(record.name)||!Number.isSafeInteger(record.bytes)||!/^[a-f0-9]{64}$/.test(record.sha256||''))return {...result,status:'invalid_source'};
   const source=path.join(slotDirectory,record.name),bytes=await fs.readFile(source);
   if(bytes.length!==record.bytes||sha(bytes)!==record.sha256)return {...result,status:'source_integrity_failed',file:record.name};
   const dest=path.join(destination,record.name);let existed=false;
   try{await fs.copyFile(source,dest,constants.COPYFILE_EXCL);}catch(error){if(error.code!=='EEXIST')throw error;existed=true;}
   const output=await fs.readFile(dest);if(output.length!==bytes.length||sha(output)!==record.sha256)return {...result,status:'slot_conflict',file:record.name};
   result.files.push({...record,status:existed?'already_mirrored':'mirrored_locally'});
  }
  // The manifest is written last: its presence means every listed local copy passed the hash check.
  const manifestBytes=Buffer.from(JSON.stringify(manifest,null,2)),dest=path.join(destination,'manifest.json');
  try{await fs.writeFile(dest,manifestBytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;}
  if(sha(await fs.readFile(dest))!==sha(manifestBytes))return {...result,status:'slot_conflict',file:'manifest.json'};
  return {...result,status:result.files.every(f=>f.status==='already_mirrored')?'already_mirrored':'mirrored_locally'};
 }catch(error){return {...result,status:'local_archive_pending',code:clean(error.code||'unavailable')};}
}
export async function runFavoritesReview({directory=nativeRoot,preview=false,now=Date.now,engine=null,capture=captureFavorites,send=sendFavoritesReport,mirror=mirrorFavoritesReport}={}){
 const asOf=now(),slot=favoritesSlot(asOf);
 if(!slot.allowed)return {status:'outside_schedule',...slot};
 const privateDir=path.join(directory,'mobile','private'),reports=path.join(privateDir,'revisioni-preferiti');
 await fs.mkdir(reports,{recursive:true,mode:0o700});
 const release=await acquireCaptureLock(reports,asOf,preview?'preview.lock':'run.lock');
 if(!release)return {status:'busy',slotAt:slot.slotAt};
 try{
  const slotDirectory=path.join(reports,preview?'preview-'+slot.key+'-'+asOf:slot.key);
  await fs.mkdir(slotDirectory,{recursive:true,mode:0o700});
  let report,manifest;
  try{report=await readJSON(path.join(slotDirectory,'report.json'));manifest=await readJSON(path.join(slotDirectory,'manifest.json'));}
  catch(error){
   if(error.code!=='ENOENT')throw error;
   const inputPath=path.join(privateDir,'favorites-observed.json'),historyPath=path.join(privateDir,'favorites-observed-history-'+slot.day+'.json');
   let input,history,sourceError=null,historyError=null;
   try{input=await limitedJSON(inputPath);}catch(error){sourceError=clean(error.code||'invalid_json');}
   try{history=await limitedJSON(historyPath,FAVORITES_HISTORY_MAX_BYTES);}catch(error){historyError=clean(error.code||'invalid_json');}
   let historical=Array.isArray(history?.value)?history.value:[];
   if(history?.value&&!Array.isArray(history.value))historyError='history_schema_invalid';
   let rawSourceHealth;try{rawSourceHealth=await readJSON(path.join(privateDir,'favorites-source-health.json'));}catch{}
   const sourceHealth=favoritesSourceHealth(rawSourceHealth,input?.value,asOf);
   const build=engine||(await import('./favorites-observed.mjs')).buildFavoritesReport;
   report=build({snapshot:sourceHealth.blocksCurrentSource?null:(input?.value??null),asOf,history:historical});
   if(sourceHealth.blocksCurrentSource)report.reason=sourceHealth.status==='blocked_auth'?'authentication_required':'source_unavailable';
   report.slotAt=slot.slotAt;report.schedule={...report.schedule,...slot};
   let rawHealth;try{rawHealth=await readJSON(path.join(privateDir,'favorites-history-health.json'));}catch{}
   const historyHealth=favoritesHistoryHealth(rawHealth,slot,asOf);
   report.inputEvidence={sourceHealth,historyHealth,capturedAt:input?.value?.capturedAt??null,membershipAt:input?.value?.favoritesSource?.checkedAt??null,sourceSha256:input?.sha256??null,sourceBytes:input?.bytes??0,historySha256:history?.sha256??null,historyBytes:history?.bytes??0,historySnapshots:historical.length,sourceError,historyError};
   if(report.endOfDay){report.endOfDay.coverage={...report.endOfDay.coverage,historySamplingMinutes:30,historyHealthStatus:historyHealth.status,archiveMissingCoverage:historyHealth.missingCoverage,retentionWarning:historyHealth.retentionWarning,historyReadError:historyError};}
   const reasonCounts={};for(const item of report.exclusions||[])reasonCounts[item.reason]=(reasonCounts[item.reason]||0)+1;
   report.baselineStatus=report.status==='blocked'?'fonte_non_verificata':(reasonCounts.baseline_30m_missing||reasonCounts.comparable_30m_baseline_missing)?'attesa_baseline':(report.coverage.comparable30m>0?'disponibile':'nessun_confronto_idoneo');
   const evidencePath=path.join(slotDirectory,'source.json');
   if(input)await writeAtomic(evidencePath,input.raw);
   report.screenshot=preview?{status:'preview_not_captured'}:report.status==='blocked'?{status:sourceHealth.status==='blocked_auth'||input?.value?.status==='blocked_auth'||input?.value?.favoritesSource?.authenticated===false?'blocked_auth':'panel_unverified'}:await capture({directory,evidencePath,outputPath:path.join(slotDirectory,'preferiti.png')});
   const reportBytes=Buffer.from(JSON.stringify(report,null,2)),textBytes=Buffer.from(renderFavoritesReport(report));
   await writeAtomic(path.join(slotDirectory,'report.json'),reportBytes);await writeAtomic(path.join(slotDirectory,'report.txt'),textBytes);
   const files=[{name:'report.json',bytes:reportBytes.length,sha256:sha(reportBytes)},{name:'report.txt',bytes:textBytes.length,sha256:sha(textBytes)}];
   if(report.screenshot.status==='captured'){
    const png=await fs.readFile(path.join(slotDirectory,'preferiti.png'));files.push({name:'preferiti.png',bytes:png.length,sha256:sha(png)});
   }
   manifest={schema:1,kind:'favorites-report-manifest',slotAt:slot.slotAt,asOf,files};
   await writeAtomic(path.join(slotDirectory,'manifest.json'),JSON.stringify(manifest,null,2));
  }
  // A slot is immutable. A retry reuses its data and only retries unfinished channels.
  if(manifest.schema!==1||manifest.slotAt!==slot.slotAt||report.slotAt!==slot.slotAt||!Array.isArray(manifest.files)||!manifest.files.some(f=>f.name==='report.json')||!manifest.files.some(f=>f.name==='report.txt')||new Set(manifest.files.map(f=>f.name)).size!==manifest.files.length)throw Error('Manifest dello slot non valido');
  for(const record of manifest.files){if(!['report.json','report.txt','preferiti.png'].includes(record.name))throw Error('Artefatto non autorizzato nel manifest');const raw=await fs.readFile(path.join(slotDirectory,record.name));if(raw.length!==record.bytes||sha(raw)!==record.sha256)throw Error('Integrita del rapporto slot non verificata');}
  if(preview)return {status:'preview',slotAt:slot.slotAt,slotDirectory,reportStatus:report.status,screenshot:report.screenshot.status,baselineStatus:report.baselineStatus};
  // The folder ID was checked through Drive. A blocked mounted volume must not delay Web Push.
  const marker = await driveFolderMarker(directory).catch(() => null);
  const destination = marker ? {folderVerified:true, folderUrl:marker.folderUrl, cloudUploadVerified:false} : null;
  const mirrorResult = Promise.resolve().then(() => mirror({directory,slotDirectory,manifest}))
    .catch(error => ({status:'local_archive_pending',code:clean(error.code||'unavailable')}));
  let delivery;
  try {
   delivery = await send({root:path.join(directory,'push'),report,drive:destination,now:now()});
  } catch (error) {
   delivery = {status:'push_error',sent:0,code:clean(error.code||'unavailable')};
  }
  const receiptFile = path.join(slotDirectory,'receipt.json');
  const receipt = {schema:1,slotAt:slot.slotAt,checkedAt:now(),reportStatus:report.status,
   baselineStatus:report.baselineStatus,screenshot:report.screenshot.status,drive:{status:'mirror_pending'},delivery};
  await writeAtomic(receiptFile,JSON.stringify(receipt,null,2));
  receipt.drive = await mirrorResult;
  receipt.checkedAt = now();
  await writeAtomic(receiptFile,JSON.stringify(receipt,null,2));
  return {status:'completed',...receipt,slotDirectory};
 }finally{await release();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const result=await runFavoritesReview({preview:process.argv.includes('--preview')});console.log(JSON.stringify(result));if(!['completed','preview','outside_schedule','busy'].includes(result.status))process.exitCode=1;}
 catch(error){console.error(clean(error.message));process.exitCode=1;}
}
