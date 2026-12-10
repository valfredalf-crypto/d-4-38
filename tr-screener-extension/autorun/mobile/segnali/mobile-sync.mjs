import {loadStableGrowthContext,filterStableSnapshot} from '../../stable-growth-filter.mjs';
/** Single encrypted Web Push snapshot. Secrets and portfolio remain on the PC.
 * CLI: node mobile-sync.mjs <private-source.json> [private-push-directory]
 * Private source has observed positions, gross forecasts, explicit costs/tax,
 * source.portfolioComplete, cashEUR, horizonDays and optional capitalEUR.
 * This module does not obtain broker credentials or send trading orders.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {saveCompleteAnalysis} from './last-complete-analysis.mjs';
import {calculateSwitchScenarios,readSwitchInputs,includeLastComparisons,switchTargetPerformance} from './switch-scenarios.mjs';
import {includeScreenRankings} from './screen-rankings.mjs';
import {gzipSync} from 'node:zlib';
import {planBalancedReallocation,rankNewInvestments,BALANCED_DEFAULTS} from '../reallocation.mjs';
import {validateSnapshot,MAX_PUSH_BYTES,SNAPSHOT_KIND,TRANSFER_KIND,packSnapshot} from './mobile/snapshot.mjs';
import {currentPortfolioCash} from './portfolio-cash.mjs';
const horizonList=[7,30,365,1096,1826],types=['stock','etf','crypto'];
const cleanText=(s,max=80)=>String(s || '').slice(0,max);
const num=v=>typeof v==='number' && Number.isFinite(v)?v:null;
const round=v=>num(v)===null?null:Math.round(v*100)/100;
const sha=s=>createHash('sha256').update(s).digest('hex');
const labels={unknown_cost_basis:'Costo fiscale di una o più posizioni da verificare',missing_gross_distribution:'Distribuzioni lorde non disponibili',horizon_mismatch:'Previsioni non disponibili alla stessa scadenza',missing_costs:'Costi di esecuzione incompleti',stale_costs:'Spread osservati da aggiornare',missing_tax:'Ipotesi fiscali da completare',stale_forecast:'Previsioni da aggiornare',insufficient_risk_metadata:'Dati di rischio insufficienti'};

export function summarize(source,now=Date.now(),screenReport=null,switchInputs=null) {
  if(!source || !source.source || !['trade-republic-session','trade-republic-export'].includes(source.source.kind))throw new Error('Serve uno snapshot della sessione o un export Trade Republic');
  if(!Array.isArray(source.positions) || source.positions.length>500)throw new Error('Elenco posizioni non valido');
  if(!Number.isFinite(source.source.collectedAt) || source.source.collectedAt>now+120000)throw new Error('Data acquisizione portafoglio non disponibile');
  if(source.source.method==='passive_visible_dom')source={...source,...currentPortfolioCash(source,now)};
  const positions=source.positions.map(p=>({id:cleanText(p.id,40),name:cleanText(p.name || p.id),assetType:p.type,
    marketValueEUR:round(p.marketValueEUR),quantity:num(p.quantity),unitCostBasisEUR:num(p.unitCostBasisEUR),
    costBasisKnown:p.costBasisKnown===true,priceEUR:num(p.priceEUR)}));
  const candidates=Array.isArray(source.candidates)?source.candidates:[];
  const horizonDays=horizonList.includes(source.horizonDays)?source.horizonDays:365;
  const capitalEUR=Number.isFinite(source.capitalEUR) && source.capitalEUR>0?source.capitalEUR:5000;
  const constraints={...BALANCED_DEFAULTS,...source.constraints};
  let plan;
  if(Number.isFinite(source.cashEUR) && source.cashEUR<0){
    plan={status:'blocked',proposals:[],blockedReasons:['Saldo negativo: nessuna liquidità disponibile per nuovi acquisti.'],constraints};
  }else if(source.source.portfolioComplete!==true || now-source.source.collectedAt>15*60000 || num(source.cashEUR)===null){
    plan={status:'blocked',proposals:[],blockedReasons:[source.source.portfolioComplete!==true?'Copertura del portafoglio non confermata':num(source.cashEUR)===null?'Saldo di liquidità non rilevato':'Posizioni da aggiornare'],constraints};
  }else plan=planBalancedReallocation({positions:source.positions,candidates,cashEUR:source.cashEUR,horizonDays,asOf:now,constraints,
    cashAnnualRatePct:source.cashAnnualRatePct ?? 0,cashTaxRate:source.cashTaxRate ?? 0});
  const names=new Map([...source.positions,...candidates].map(p=>[p.id,p.name || p.id]));
  const proposals=(plan.proposals || []).slice(0,5).map(p=>({fromId:p.fromId,toId:p.toId,fromName:cleanText(names.get(p.fromId) || p.fromId),toName:cleanText(names.get(p.toId) || p.toId),status:p.status,
    amountEUR:round(p.amountEUR),expectedIncrementalNetEUR:round(p.expectedIncrementalNetEUR),saleTaxEUR:round(p.saleTaxEUR),
    totalImmediateCostsEUR:round(p.totalImmediateCostsEUR),immediateExecutionCostsEUR:round(p.immediateExecutionCostsEUR),
    downsideIncrementalEUR:round(p.downsideIncrementalEUR),holdNetExpectedEUR:round(p.holdNetExpectedEUR),reallocateNetExpectedEUR:round(p.reallocateNetExpectedEUR),
    concentrationBefore:p.concentrationBefore,concentrationAfter:p.concentrationAfter,
    why:'Vantaggio condizionato al modello dopo costi e imposte; confronto prudenziale senza correlazioni inventate.',
    riskNote:p.risk?.diversificationComplete?'Metadati di diversificazione disponibili.':'Settore o area geografica incompleti: rischio di concentrazione non interamente misurato.',
    blockedReasons:p.blockedReasons || []}));
  const rankings=[],rankCoverage=[];
  for(const h of horizonList)for(const type of types){const r=rankNewInvestments({candidates:candidates.filter(c=>c.type===type),capitalEUR,horizonDays:h,asOf:now,constraints});const five=r.ranked.slice(0,5);rankCoverage.push({assetType:type,horizonDays:h,eligible:r.ranked.length,unavailable:r.unavailable.length,included:five.length});five.forEach((v,i)=>rankings.push({id:v.id,name:cleanText(v.name,50),assetType:type,horizonDays:h,rank:i+1,capitalEUR,
    netMeanEUR:round(v.netExpectedEUR),netP10EUR:round(v.lowerNetEUR),netP90EUR:round(v.upperNetEUR),probabilityGain:Math.round(v.probabilityProfit*1000)/1000,status:v.status}));}
  const snapshot={schemaVersion:1,id:'pc-'+now,generatedAt:now,profile:'balanced',source:{kind:source.source.kind,collectedAt:source.source.collectedAt,portfolioComplete:source.source.portfolioComplete===true,scope:cleanText(source.source.scope,64),quoteTimeKnown:source.source.quoteTimeKnown===true,portfolioWidgetComplete:source.source.portfolioWidgetComplete===true},
    positions,cashEUR:round(source.cashEUR),cashObservedAt:source.source.method==='passive_visible_dom'?source.cashObservedAt:null,reallocation:{status:plan.status,horizonDays,proposals,
      blockedReasons:[...new Set((plan.blockedReasons || []).map(x=>labels[x] || cleanText(x,180)))].slice(0,6),
      reason:plan.reason || (proposals.length?'':'Nessuno spostamento supera i controlli disponibili.'),
      constraints:{maxPositionWeightPct:constraints.maxPositionWeight*100,maxCryptoWeightPct:constraints.maxCryptoWeight*100,maxTurnoverPct:constraints.maxTurnoverWeight*100,minCashWeightPct:constraints.minCashWeight*100}},
    rankings,coverage:{positionsIncluded:positions.length,positionsReported:source.positions.length,rankingsIncluded:rankings.length,rankingsBeforePayloadLimit:rankings.length,rankGroups:rankCoverage,omittedGroups:[],modelValidated:false}};
  const valued=positions.filter(p=>num(p.marketValueEUR)!==null&&p.marketValueEUR>=0),observedTotal=valued.reduce((sum,p)=>sum+p.marketValueEUR,0);
  snapshot.observedAllocation={totalObservedEUR:round(observedTotal),denominator:'observed_positions_only',coverageKnown:source.source.portfolioComplete===true,marketValuesComplete:valued.length===positions.length,label:'Pesi rispetto alle sole posizioni osservate; non sono pesi del portafoglio globale.',positions:positions.map(p=>({id:p.id,weightObservedPositionsPct:observedTotal>0&&num(p.marketValueEUR)!==null?Math.round(p.marketValueEUR/observedTotal*10000)/100:null}))};
  includeScreenRankings(snapshot,screenReport,now);
  for(const proposal of snapshot.reallocation.proposals){
    proposal.targetPerformance=switchTargetPerformance(proposal,{...switchInputs,source,report:screenReport,now});
  }
  if(switchInputs && (screenReport || switchInputs.history || switchInputs.priorSnapshot?.reallocation?.byPosition)){
    Object.assign(snapshot.reallocation,calculateSwitchScenarios({source,report:screenReport,now,...switchInputs}));
    includeLastComparisons(snapshot,switchInputs,now);
  }
  return validateSnapshot(snapshot,now);
}
export function envelope(snapshot){const bytes=Buffer.from(JSON.stringify(snapshot)),gz=gzipSync(bytes,{level:9});return {kind:SNAPSHOT_KIND,encoding:'gzip-base64',sha256:sha(bytes),data:gz.toString('base64'),at:snapshot.generatedAt,tag:'tr-segnali-mobile-sync',title:'TR Segnali · portafoglio aggiornato',body:'Apri TR Segnali per consultare i dati ricevuti dal PC.',url:'https://valfredalf-crypto.github.io/d-4-38/segnali/mobile/'};}
export function fitSinglePush(input,{maxBytes=MAX_PUSH_BYTES}={}) {
  const s=structuredClone(input),selected=s.reallocation?.horizonDays || 365;
  let message=envelope(s);
  // Drop entire ranking groups, never positions or already calculated proposals.
  const groupKeys=[...new Set(s.rankings.map(r=>r.assetType+'|'+r.horizonDays))].sort((a,b)=>{const ah=Number(a.split('|')[1]),bh=Number(b.split('|')[1]);return Number(ah===selected)-Number(bh===selected) || bh-ah || a.localeCompare(b);});
  while(Buffer.byteLength(JSON.stringify(message))>maxBytes && groupKeys.length){const group=groupKeys.shift(),[assetType,h]=group.split('|');s.rankings=s.rankings.filter(r=>r.assetType!==assetType || r.horizonDays!==Number(h));s.coverage.omittedGroups.push({assetType,horizonDays:Number(h),reason:'single_push_size_limit'});const c=s.coverage.rankGroups.find(x=>x.assetType===assetType && x.horizonDays===Number(h));if(c)c.included=0;s.coverage.rankingsIncluded=s.rankings.length;message=envelope(s);}
  const payloadBytes=Buffer.byteLength(JSON.stringify(message));
  if(payloadBytes>maxBytes)throw new Error('Portafoglio e proposte oltre il limite di una notifica: nessun dato posseduto è stato troncato. Usa l’import locale JSON.');
  return {snapshot:s,message,payloadBytes};
}
const wireBytes = message => Buffer.byteLength(JSON.stringify(message));
export function prepareSnapshotDelivery(input,{maxBytes=MAX_PUSH_BYTES}={}) {
  const normal=envelope(input);
  if(wireBytes(normal)<=maxBytes)return {snapshot:input,messages:[normal],payloadBytes:wireBytes(normal)};
  // Keep the original portfolio immutable. Finance fields stay inside encrypted Web Push.
  const sha256=sha(JSON.stringify(input));
  const compressed=gzipSync(JSON.stringify(packSnapshot(input)),{level:9});
  const header={kind:TRANSFER_KIND,id:input.id,at:input.generatedAt,sourceAt:input.source.collectedAt,sha256,
    title:'TR Segnali · Sincronizzazione portafoglio',body:'Apri TR Segnali per consultare i dati ricevuti dal PC.',tag:'tr-mobile-sync'};
  const room=maxBytes-wireBytes({...header,count:400,index:399,data:''});
  const chunkSize=3*Math.floor(room/4);
  const count=Math.ceil(compressed.length/chunkSize);
  if(chunkSize<48||count>400)throw Error('Trasferimento oltre il limite consentito');
  const messages=[];
  // Previously installed workers understand v1. Give them a usable complete portfolio
  // when it fits. Their copy labels omitted rankings and never drops held positions,
  // a proposal or one of the position-specific comparisons to make space.
  const compatible=structuredClone(input);
  compatible.coverage={...compatible.coverage,transferPending:sha256,transferExpected:count};
  try {
    const legacy=fitSinglePush(compatible,{maxBytes});
    messages.push(legacy.message);
  }catch(error){
    if(!String(error.message).startsWith('Portafoglio e proposte oltre'))throw error;
  }
  for(let index=0;index<count;index++){
    const data=compressed.subarray(index*chunkSize,(index+1)*chunkSize).toString('base64');
    messages.push({...header,count,index,data});
  }
  const payloadBytes=Math.max(...messages.map(wireBytes));
  if(payloadBytes>maxBytes)throw Error('Parte del trasferimento oltre il limite');
  return {snapshot:input,messages,payloadBytes};
}

export function selectSegnaliTarget(subscriptions,config){
  if(!Array.isArray(subscriptions))throw new Error('Registro TR Segnali non valido');
  if(config?.channel!=='segnali'||config?.verifiedBy!=='user_device_id'||!/^[a-f0-9]{64}$/.test(config.endpointHash||''))throw new Error('Telefono TR Segnali da verificare: nessun dato finanziario inviato');
  const valid=subscriptions.filter(s=>/^https:\/\//.test(s?.endpoint||'')&&typeof s.keys?.p256dh==='string'&&s.keys.p256dh&&typeof s.keys?.auth==='string'&&s.keys.auth);
  const selected=[...new Map(valid.map(s=>[s.endpoint,s])).values()].filter(s=>sha(s.endpoint)===config.endpointHash);
  if(selected.length!==1)throw new Error('Destinatario TR Segnali assente o cambiato: nessun dato finanziario inviato');
  return selected[0];
}
/** The native host is one process per message. Serialize its complete private write/send transaction. */
export async function acquireCaptureLock(privateDir,now=Date.now(),name='sync.lock'){
 const lock=path.join(privateDir,name),recovery=lock+'.recovery';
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
export function includesFundedComparison(snapshot) {
  if (!Number.isFinite(snapshot.cashEUR)) return false;
  const terms = [30,91,183,365,1095];
  return (snapshot.reallocation?.byPosition || []).some(position =>
    (position.horizons || []).some(group => (group.scenarios || []).some(row => {
      const table = row.targetPerformance || [];
      return row.fromId === position.fromId && row.toId !== row.fromId &&
        table.length === terms.length && terms.every(term => table.some(point => point.horizonDays === term)) &&
        table.some(point => point.comparison?.status === 'available');
    })));
}

export async function sendSnapshot(sourceFile,privatePushDirectory,{now=Date.now(),force=false,screenReport,switchInputs,preparedSnapshot}={}){
  const root=path.resolve(privatePushDirectory),cache=path.join(root,'data','cache');
  let config;try{config=JSON.parse(await fs.readFile(path.join(cache,'push-segnali-target.json'),'utf8'));}catch{throw new Error('Telefono TR Segnali da verificare: nessun dato finanziario inviato');}
  // A direct sync and a native-host capture share the same delivery transaction.
  const release=await acquireCaptureLock(cache,now,'snapshot-delivery.lock');
  if(!release)return {status:'busy',sent:0,nextAt:now+60000,channel:'segnali',deviceReceiptVerified:false};
  try {
  // Route validation precedes throttling, source processing and reading private keys.
  const sub=selectSegnaliTarget(JSON.parse(await fs.readFile(path.join(cache,'push-iscritti.json'),'utf8')),config);
  const endpointHash=sha(sub.endpoint),source=JSON.parse(await fs.readFile(sourceFile,'utf8'));
  const sourceAt=source.source?.collectedAt;
  if(!Number.isFinite(sourceAt) || sourceAt>now+120000 || now-sourceAt>15*60000)
    return {status:'source_expired',sent:0,needsFreshCapture:true,channel:'segnali',deviceReceiptVerified:false};
  const loaded=switchInputs??await readSwitchInputs(root);
  if(loaded.marketReady===false || (screenReport&&loaded.screenReport&&screenReport.asOf!==loaded.screenReport.asOf))
   return {status:'market_generation_pending',sent:0,nextAt:now+5000,channel:'segnali',deviceReceiptVerified:false};
  if(preparedSnapshot&&preparedSnapshot.source?.collectedAt!==sourceAt)return {status:'newer_source_available',sent:0,channel:'segnali',deviceReceiptVerified:false};
  const stableContext=await loadStableGrowthContext(path.dirname(root),now);
  const summary=filterStableSnapshot(preparedSnapshot??summarize(source,now,screenReport===undefined?loaded.screenReport:screenReport,loaded),stableContext);
  const prepared=prepareSnapshotDelivery(summary),stateFile=path.join(cache,'segnali-mobile-sync-state.json');
  let state={};try{state=JSON.parse(await fs.readFile(stateFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw new Error('Stato sincronizzazione TR Segnali non leggibile: nessun invio');}
  const sameTarget=state.endpointHash===endpointHash;
  if(sameTarget && sourceAt<state.sourceAt)return {status:'older_source',sent:0,channel:'segnali',deviceReceiptVerified:false};
  const semantic={...prepared.snapshot,id:null,generatedAt:null,source:{...prepared.snapshot.source,collectedAt:null}};
  if(semantic.stableGrowthFilter)semantic.stableGrowthFilter={...semantic.stableGrowthFilter,asOf:null,decisions:(semantic.stableGrowthFilter.decisions||[]).map(d=>({...d,receipt:d.receipt?{...d.receipt,evaluatedAt:null}:undefined}))};
  const contentHash=sha(JSON.stringify(semantic));
  const members=Object.fromEntries(summary.positions.map(p=>[sha(p.id),Number.isFinite(p.quantity)?sha(String(p.quantity)):null]));
  const membershipHash=sha(JSON.stringify(Object.keys(members).sort()));
  const cashHash=Number.isFinite(summary.cashEUR)?sha(String(summary.cashEUR)):null;
  const previousMembers=sameTarget?state.members || {}:{};
  const structural=sameTarget && state.schema===2 && (membershipHash!==state.membershipHash ||
    Object.entries(members).some(([id,qty])=>qty && previousMembers[id] && qty!==previousMembers[id]) ||
    (cashHash && cashHash!==state.cashHash));
  const refreshDue=sameTarget && sourceAt>state.sourceAt && now-state.sourceAt>=10*60000;
  const firstScreenDelivery=sameTarget && state.screenRanksDelivered!==true && prepared.snapshot.rankings.length>0;
  const hasFundedComparison=includesFundedComparison(prepared.snapshot);
  const firstFundedDelivery=sameTarget && state.fundedComparisonVersion!==1 && hasFundedComparison;
  if(!force && sameTarget && state.schema===2 && !structural && !refreshDue && !firstScreenDelivery && !firstFundedDelivery){
    if(state.contentHash===contentHash)return {status:'unchanged',sent:0,channel:'segnali',deviceReceiptVerified:false};
    if(now-state.sentAt<5*60000)return {status:'throttled',sent:0,nextAt:state.sentAt+5*60000,channel:'segnali',deviceReceiptVerified:false};
  }
  const keys=JSON.parse(await fs.readFile(path.join(cache,'push-vapid.json'),'utf8'));
  const {sendPush}=await import(pathToFileURL(path.join(root,'lib','webpush.js')).href);
  const queueFile=path.join(cache,'segnali-mobile-transfer.json');
  let queue;
  try{queue=JSON.parse(await fs.readFile(queueFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw Error('Coda privata di sincronizzazione non leggibile');}
  const matches=queue?.endpointHash===endpointHash && queue?.sourceAt===sourceAt && queue?.contentHash===contentHash &&
    Array.isArray(queue.messages) && Number.isSafeInteger(queue.next) && queue.next>=0 && queue.next<queue.messages.length &&
    now-queue.startedAt<120000;
  if(!matches)queue={endpointHash,sourceAt,contentHash,startedAt:now,messages:prepared.messages,next:0};
  const saveQueue=async()=>{
    const tmp=queueFile+'.'+randomUUID()+'.tmp';
    try{await fs.writeFile(tmp,JSON.stringify(queue),{mode:0o600,flag:'wx'});await fs.rename(tmp,queueFile);}
    finally{await fs.unlink(tmp).catch(()=>{});}
  };
  let sent=0,failed=0,lastHttp=null;
  for(;queue.next<queue.messages.length;){
    const currentConfig=JSON.parse(await fs.readFile(path.join(cache,'push-segnali-target.json'),'utf8'));
    const currentSub=selectSegnaliTarget(JSON.parse(await fs.readFile(path.join(cache,'push-iscritti.json'),'utf8')),currentConfig);
    if(sha(currentSub.endpoint)!==endpointHash||currentSub.keys.p256dh!==sub.keys.p256dh||currentSub.keys.auth!==sub.keys.auth)throw Error('Destinatario cambiato durante la sincronizzazione');
    const message=queue.messages[queue.next];
    const key=message.kind===TRANSFER_KIND?'tr-sync-'+message.sha256+'-'+message.index:'tr-segnali-mobile-sync';
    const topic=createHash('sha256').update(key).digest('base64url').slice(0,24);
    try{
      const r=await sendPush(sub,message,keys,{subject:'https://valfredalf-crypto.github.io/d-4-38/',ttl:900,topic});
      lastHttp=Number.isInteger(r.status)?r.status:null;
      if(!(r.ok===true&&lastHttp>=200&&lastHttp<300)){failed++;break;}
    }catch{failed++;break;}
    sent++;queue.next++;
    if(queue.messages.length>1 && queue.next<queue.messages.length)await saveQueue();
  }
  if(failed && queue.messages.length>1)await saveQueue();
  const complete=queue.next===queue.messages.length;
  if(complete){
    for(const id of Object.keys(members))if(!members[id] && previousMembers[id])members[id]=previousMembers[id];
    const next={schema:2,sentAt:now,sourceAt,contentHash,fundedComparisonVersion:hasFundedComparison || (sameTarget && state.fundedComparisonVersion===1)?1:0,snapshotId:queue.messages.find(m=>m.kind===TRANSFER_KIND)?.id??summary.id,endpointHash,membershipHash,members,screenRanksDelivered:(sameTarget && state.screenRanksDelivered===true)||prepared.snapshot.rankings.length>0,rankingsIncluded:prepared.snapshot.rankings.length,cashHash:cashHash || (sameTarget?state.cashHash:null) || null};
    const tmp=stateFile+'.'+process.pid+'.'+randomUUID()+'.tmp';
    try{await fs.writeFile(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});await fs.rename(tmp,stateFile);}
    finally{await fs.unlink(tmp).catch(()=>{});}
    const receipt={id:next.snapshotId,at:now,http:lastHttp,accepted:queue.next,total:queue.messages.length};
    try{await saveCompleteAnalysis(path.dirname(root),source,prepared.snapshot,receipt);}
    catch{console.warn('Archivio privato dell’ultima analisi completa non aggiornato.');}

  }
  if(complete)await fs.unlink(queueFile).catch(e=>{if(e.code!=='ENOENT')throw e;});
  return {status:complete?'accepted_by_push_service':queue.next?'partial':'failed',sent,failed,lastHttp,partsAccepted:queue.next,partsExpected:queue.messages.length,payloadBytes:prepared.payloadBytes,positions:summary.positions.length,rankingsIncluded:complete?prepared.snapshot.rankings.length:0,channel:'segnali',deviceReceiptVerified:false};
  } finally {await release();}
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const file=process.argv[2],root=process.argv[3] || process.env.TR_LIVE;
  if(!file || !root){console.error('Uso: node mobile-sync.mjs <snapshot-privato.json> <directory-push-privata>');process.exitCode=2;}
  else try{console.log(JSON.stringify(await sendSnapshot(file,root)));}catch(e){console.error(e.message);process.exitCode=1;}
}
