import {reviewMatchesSnapshot,assertReportHoldings} from './portfolio-report-capture.mjs';
import {loadStableGrowthContext,filterStableSnapshot} from './stable-growth-filter.mjs';
import {WEEKLY_TREND_VERSION} from './weekly-trend-evidence.mjs';
// Full private report delivery. The Google Drive desktop mirror is read back;
// its verification is distinct from cloud upload or receipt on the iPhone.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {checkedDirectory,archiveName,mirrorVerifiedReport} from './portfolio-drive-mirror.mjs';
import {acquireCaptureLock,selectSegnaliTarget} from './mobile/segnali/mobile-sync.mjs';
import {validateSnapshot} from './mobile/segnali/mobile/snapshot.mjs';
import {previousCompleteAnalysis} from './mobile/segnali/last-complete-analysis.mjs';
import {REPORT_TRANSFER_KIND,validateReportBundle,MAX_REPORT_BUNDLE_BYTES} from './mobile/segnali/mobile/report-transfer.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const readJSON=async file=>JSON.parse(await fs.readFile(file,'utf8'));
async function writeJSON(file,value){
 const temp=file+'.'+randomUUID()+'.tmp';
 try{await fs.writeFile(temp,JSON.stringify(value),{mode:0o600,flag:'wx'});await fs.rename(temp,file);}
 finally{await fs.rm(temp,{force:true});}
}

// Replays an existing original report; never reruns a review or sends an email.
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  if(!process.argv.includes('--latest'))throw Error('Uso: node portfolio-report-sync.mjs --latest [--send]');
  const nativeDirectory=path.dirname(fileURLToPath(import.meta.url)),privateRoot=path.join(nativeDirectory,'mobile/private'),reports=path.join(privateRoot,'revisioni-portafoglio');
  const files=(await fs.readdir(reports)).filter(x=>/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.json$/.test(x)).sort();
  if(!files.length)throw Error('Nessuna revisione originale disponibile');
  const review=await readJSON(path.join(reports,files.at(-1))),reportFile=path.join(reports,files.at(-1).replace(/\.json$/,'.txt'));
  const source=await readJSON(path.join(privateRoot,'portfolio-source.json')).catch(()=>null),snapshot=await readJSON(path.join(privateRoot,'portfolio-snapshot.json')).catch(()=>null);
  assertReportHoldings(review,await fs.readFile(reportFile));
  const previous=await previousCompleteAnalysis(nativeDirectory,source,snapshot,review.asOf);
  const args={nativeDirectory,reportFile,slotAt:review.slotAt,asOf:review.asOf,snapshot,previous};
  if(process.argv.includes('--prepare')){
   const archive=await mirrorVerifiedReport(args),prepared=await archivePortfolioBundle({...args,archive}),wire=prepareReportDelivery(prepared.bundle);
   console.log(JSON.stringify({status:'prepared_without_sending',slotAt:review.slotAt,asOf:review.asOf,bytes:wire.bytes,sha256:wire.sha256,
    parts:wire.messages.length,maxPartBytes:Math.max(...wire.messages.map(m=>Buffer.byteLength(JSON.stringify(m)))),
    compressedBytes:wire.messages.reduce((n,m)=>n+Buffer.from(m.data,'base64').length,0),snapshotId:prepared.bundle.snapshot?.id??null,
    archivedSnapshotId:prepared.bundle.archivedSnapshot?.id??null,mirrorVerified:prepared.mirrorVerified,willSend:false}));
  }else if(!process.argv.includes('--send'))console.log(JSON.stringify({status:'preview',slotAt:review.slotAt,asOf:review.asOf,reportFile,willSend:false}));
  else{const archive=await mirrorVerifiedReport(args);console.log(JSON.stringify(await syncPortfolioReport({...args,archive})));}
 }catch(error){console.error(error.message);process.exitCode=1;}
}
function usableSnapshot(value,asOf){
 try{validateSnapshot(value,asOf);return value.generatedAt<=asOf+120000&&asOf-value.source.collectedAt<=7*86400000?value:null;}catch{return null;}
}
export async function loadVerifiedReportArchive(nativeDirectory,asOf){
 const root=path.join(nativeDirectory,'mobile','private');
 try{
  const config=await readJSON(path.join(root,'report-sync-archive.json'));
  if(config.schema!==1||typeof config.file!=='string'||!/^revisioni-portafoglio\/snapshot-[A-Za-z0-9._:-]+\.json$/.test(config.file)||
    !/^[a-f0-9]{64}$/.test(config.sha256||'')||!Number.isSafeInteger(config.verifiedAt)||config.verifiedAt<1e12||config.verifiedAt>Date.now()+120000)return null;
  const raw=await fs.readFile(path.join(root,config.file));
  if(sha(raw)!==config.sha256)return null;
  const snapshot=usableSnapshot(JSON.parse(raw),asOf);
  return snapshot?.id===config.snapshotId?snapshot:null;
 }catch{return null;}
}
export function prepareReportDelivery(bundle,{now=Date.now(),maxBytes=3000}={}){
 const raw=Buffer.from(JSON.stringify(bundle));if(raw.length>MAX_REPORT_BUNDLE_BYTES)throw Error('Rapporto completo oltre il limite');
 const compressed=gzipSync(raw,{level:9}),header={kind:REPORT_TRANSFER_KIND,at:now,reportAt:bundle.report.asOf,sha256:sha(raw)};
 const chunkSize=3*Math.floor((maxBytes-Buffer.byteLength(JSON.stringify({...header,index:399,count:400,data:''})))/4);
 const count=Math.ceil(compressed.length/chunkSize);
 if(chunkSize<48||count>400)throw Error('Troppi frammenti nel rapporto');
 const messages=Array.from({length:count},(_,index)=>({...header,index,count,data:compressed.subarray(index*chunkSize,(index+1)*chunkSize).toString('base64')}));
 if(messages.some(m=>Buffer.byteLength(JSON.stringify(m))>maxBytes))throw Error('Frammento oltre il limite');
 return {messages,sha256:header.sha256,bytes:raw.length};
}
export async function archivePortfolioBundle({nativeDirectory,reportFile,slotAt,asOf,snapshot,previous,archive}){
 const privateRoot=path.join(nativeDirectory,'mobile','private'),reports=path.join(privateRoot,'revisioni-portafoglio');
 const stem=new Date(asOf).toISOString().replace(/:/g,'-');
 if(path.resolve(reportFile)!==path.resolve(reports,stem+'.txt'))throw Error('Origine rapporto non valida');
 const review=await readJSON(path.join(reports,stem+'.json'));
 if(review.slotAt!==slotAt||review.asOf!==asOf)throw Error('Identità rapporto non coerente');
 const localText=await fs.readFile(reportFile),reportSha=sha(localText);
 assertReportHoldings(review,localText);
 let directory=null;
 if(['already_mirrored','mirrored_locally'].includes(archive?.status)&&archive.sha256===reportSha&&archive.bytes===localText.length){
  directory=await checkedDirectory(privateRoot).catch(()=>null);
  if(directory){const mirrored=await fs.readFile(path.join(directory,archiveName(slotAt)));if(!mirrored.equals(localText))throw Error('Rapporto Drive diverso dall’originale');}
 }
 const localFile=path.join(reports,stem+'.bundle.json');
 let existing;try{existing=await fs.readFile(localFile);}catch(e){if(e.code!=='ENOENT')throw e;}
 if(existing){
  const saved=await validateReportBundle(JSON.parse(existing),asOf);
  if(saved.snapshot && Array.isArray(review.positions) && !reviewMatchesSnapshot(review,saved.snapshot))throw Error('Snapshot del bundle diverso dalla revisione');
  if(saved.report.slotAt!==slotAt||saved.report.asOf!==asOf||saved.report.sha256!==reportSha||saved.report.bytes!==localText.length||saved.report.text!==localText.toString('utf8'))throw Error('Bundle originale diverso dal rapporto della fascia');
  if(directory){const dest=path.join(directory,saved.archive.companionName);try{await fs.writeFile(dest,existing,{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}if(!(await fs.readFile(dest)).equals(existing))throw Error('Companion Drive già presente con contenuto diverso');}
  return {bundle:saved,file:localFile,bytes:existing.length,sha256:sha(existing),mirrorVerified:!!directory};
 }
 const stableContext=await loadStableGrowthContext(nativeDirectory,asOf);
 const valid=usableSnapshot(snapshot,asOf);
 const aligns=valid && (!Array.isArray(review.positions)||reviewMatchesSnapshot(review,valid));
 const currentRaw=aligns && valid.source.collectedAt<=asOf && asOf-valid.source.collectedAt<=900000 ? valid : null;
 const current=currentRaw?filterStableSnapshot(currentRaw,stableContext):null;
 const candidates=[usableSnapshot(previous,asOf),await loadVerifiedReportArchive(nativeDirectory,asOf),(aligns&&!current)?valid:null].filter(s=>s && s.source.collectedAt<=asOf);
 // Prefer the dated complete portfolio with known holdings over a partial capture.
 candidates.sort((a,b)=>Number(b.positions.every(p=>Number.isFinite(p.quantity)))-Number(a.positions.every(p=>Number.isFinite(p.quantity)))||
  Number(!!b.reallocation?.byPosition?.some(p=>p.horizons?.some(h=>h.scenarios?.length)))-Number(!!a.reallocation?.byPosition?.some(p=>p.horizons?.some(h=>h.scenarios?.length)))||b.source.collectedAt-a.source.collectedAt);
 // A verified, complete current portfolio already contains the holdings needed
 // by the phone. Omit the large dated snapshot in this case: each push part is
 // delivered independently by iOS, so unnecessary parts reduce reliability.
 // Keep the archive when the current capture is partial or unavailable.
 const source=current?.source;
 const currentPanelVerified=source?.kind==='trade-republic-session'&&source.method==='passive_visible_dom'&&
  source.scope==='brokerage_visible_panel'&&source.portfolioWidgetComplete===true;
 const currentHoldingsVerified=!!current&&(source.portfolioComplete===true||currentPanelVerified)&&
  Array.isArray(current.positions)&&current.positions.every(p=>Number.isFinite(p.quantity)&&p.quantity>0);
 const archived=currentHoldingsVerified?null:candidates.find(s=>s.id!==current?.id)||null;
 const bundle={schema:1,kind:'tr-portfolio-report-bundle-v1',report:{slotAt,asOf,text:localText.toString('utf8'),bytes:localText.length,sha256:reportSha},
  snapshot:current,archivedSnapshot:archived,archive:{status:directory?'local_mirror_verified':'drive_pending',cloudUploadVerified:false,
   folderId:'10-V62kebiPyVmDUF3EOhav0wx6P-GuIv',name:archiveName(slotAt),companionName:archiveName(slotAt).replace(/\.txt$/,'.json')},
  accountStatus:current?'observed_recently':'fresh_portfolio_unavailable',stableGrowthFilter:{version:WEEKLY_TREND_VERSION,currentProposalsFiltered:review.stableGrowthFilter?.version===WEEKLY_TREND_VERSION&&review.stableGrowthFilter?.asOf===asOf,archivedProposalsAreNotCurrent:true}};
 await validateReportBundle(bundle,asOf);
 const raw=Buffer.from(JSON.stringify(bundle)),temp=localFile+'.'+randomUUID()+'.tmp';
 try{await fs.writeFile(temp,raw,{mode:0o600,flag:'wx'});try{await fs.link(temp,localFile);}catch(e){if(e.code!=='EEXIST')throw e;if(!(await fs.readFile(localFile)).equals(raw))throw Error('Bundle originale già presente con contenuto diverso');}}finally{await fs.unlink(temp).catch(()=>{});}
 if(directory){
  const dest=path.join(directory,bundle.archive.companionName);
  try{await fs.writeFile(dest,raw,{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}
  const readback=await fs.readFile(dest);
  if(!readback.equals(raw))throw Error('Companion Drive già presente con contenuto diverso');
  // The actual source for the outgoing bundle is the verified private Drive mirror.
  return {bundle:await validateReportBundle(JSON.parse(readback),asOf),file:localFile,bytes:readback.length,sha256:sha(readback),mirrorVerified:true};
 }
 return {bundle,file:localFile,bytes:raw.length,sha256:sha(raw),mirrorVerified:false};
}
export async function syncPortfolioReport(args){
 const {nativeDirectory,asOf,slotAt}=args,now=args.now??Date.now(),root=args.root??path.join(nativeDirectory,'push');
 const cache=path.join(root,'data','cache'),reports=path.join(nativeDirectory,'mobile','private','revisioni-portafoglio');
 const getTarget=async()=>selectSegnaliTarget(await readJSON(path.join(cache,'push-iscritti.json')),await readJSON(path.join(cache,'push-segnali-target.json')));
 const sub=await getTarget(),recipient=sha(sub.endpoint),release=await acquireCaptureLock(cache,now,'report-bundle-delivery.lock');
 const base={slotAt,asOf,sent:0,deviceReceiptVerified:false};if(!release)return {...base,status:'busy'};
 try{
  const file=path.join(reports,slotAt+'-'+recipient.slice(0,20)+'.bundle-delivery.json');
  let state;try{state=await readJSON(file);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(state){
   if(state.schema!==1||state.recipient!==recipient||state.slotAt!==slotAt||!Number.isSafeInteger(state.asOf)||
    state.asOf<slotAt||state.asOf>=slotAt+1800000||!Array.isArray(state.messages)||!state.messages.length||state.messages.length>400||
    !Number.isInteger(state.next)||state.next<0||state.next>state.messages.length)throw Error('Coda privata del rapporto non valida');
   // A retry can rebuild the review at a later time in the same slot. Resume the
   // already selected original report; never splice fragments from two reviews.
   base.asOf=state.asOf;
  }
  if(state?.status==='accepted_by_push_service')return {...base,status:'already_sent',partsAccepted:state.next,partsExpected:state.messages.length,mirrorVerified:state.mirrorVerified};
  if(state && state.next<state.messages.length){
   // A previous executable could have queued mismatched holdings. Resume only the
   // original validated transfer; keep the cursor of an accepted slot intact.
   const stem=new Date(state.asOf).toISOString().replace(/:/g,'-');
   const oldReview=await readJSON(path.join(reports,stem+'.json'));
   const queuedBundle=await readJSON(path.join(reports,stem+'.bundle.json'));
   const oldText=await fs.readFile(path.join(reports,stem+'.txt'));
   assertReportHoldings(oldReview,oldText);
   if(oldReview.asOf!==state.asOf || oldReview.slotAt!==slotAt ||
      queuedBundle.report.sha256!==sha(oldText) || sha(Buffer.from(JSON.stringify(queuedBundle)))!==state.sha256 ||
      (queuedBundle.snapshot && Array.isArray(oldReview.positions) && !reviewMatchesSnapshot(oldReview,queuedBundle.snapshot)))
    throw Error('Trasferimento sospeso: il bundle in coda non corrisponde alla revisione');
  }
  if(!state){
   const prepared=await archivePortfolioBundle(args);
   if(prepared.bundle.stableGrowthFilter?.version!==WEEKLY_TREND_VERSION||prepared.bundle.stableGrowthFilter.currentProposalsFiltered!==true)return {...base,status:'legacy_report_archived_only',reason:'Rapporto conservato come storico; proposte correnti prive del filtro sul trend settimanale.'};
   const wire=prepareReportDelivery(prepared.bundle,{now});
   state={schema:1,recipient,slotAt,asOf,startedAt:now,mirrorVerified:prepared.mirrorVerified,sha256:wire.sha256,bytes:wire.bytes,
    messages:wire.messages,next:0,status:'prepared',snapshotId:prepared.bundle.snapshot?.id??null,archivedSnapshotId:prepared.bundle.archivedSnapshot?.id??null};
   await writeJSON(file,state);
  }
  if(now-state.startedAt>86400000)return {...base,status:'transfer_expired'};
  const keys=await readJSON(path.join(cache,'push-vapid.json'));
  const send=args.sendPush??(await import(pathToFileURL(path.join(root,'lib','webpush.js')).href)).sendPush;
  let sent=0,lastHttp=null;
  for(;state.next<state.messages.length;){
   const target=await getTarget();
   if(target.endpoint!==sub.endpoint||target.keys.auth!==sub.keys.auth||target.keys.p256dh!==sub.keys.p256dh)throw Error('Destinatario cambiato durante il rapporto');
   const m=state.messages[state.next];
   try{const response=await send(sub,m,keys,{subject:'https://valfredalf-crypto.github.io/d-4-38/',ttl:86400,topic:sha('report-'+state.sha256+'-'+m.index).slice(0,24)});
    lastHttp=Number.isInteger(response?.status)?response.status:null;
    if(!(response?.ok===true&&lastHttp>=200&&lastHttp<300))break;
   }catch{break;}
   sent++;state.next++;state.status=state.next===state.messages.length?'accepted_by_push_service':'partial';state.lastHttp=lastHttp;
   await writeJSON(file,state);
  }
  return {...base,status:state.next===state.messages.length?'accepted_by_push_service':state.next?'partial':'failed',sent,lastHttp,
   partsAccepted:state.next,partsExpected:state.messages.length,mirrorVerified:state.mirrorVerified,cloudUploadVerified:false,
   sha256:state.sha256,bytes:state.bytes,snapshotId:state.snapshotId,archivedSnapshotId:state.archivedSnapshotId};
 }finally{await release();}
}
