import {sanitizeAlternative} from '../observed-action.mjs';
import {validateSnapshot,safeNotification,checkTransferPart,restoreTransfer} from './snapshot.mjs?v=transfer1';
import {checkReportPart,restoreReport,validateReportBundle} from './report-transfer.mjs';
const DB='tr-segnali-mobile-v1';
function open(signal) {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB,1);
    let dismissed=false;
    const cancel=()=>{dismissed=true;reject(new Error('L’archivio locale non risponde. Riprova da TR Segnali.'));};
    const cleanup=()=>signal?.removeEventListener('abort',cancel);
    signal?.addEventListener('abort',cancel,{once:true});
    if(signal?.aborted)cancel();
    request.onupgradeneeded=()=>{request.result.createObjectStore('state');request.result.createObjectStore('alerts',{keyPath:'at'});};
    request.onsuccess=()=>{cleanup();if(dismissed)request.result.close();else resolve(request.result);};
    request.onerror=()=>{cleanup();reject(request.error);};
    request.onblocked=()=>{cleanup();dismissed=true;reject(new Error('L’archivio è occupato. Chiudi le altre finestre di TR Segnali e riprova.'));};
  });
}
export async function getSnapshot() {const db=await open();try{return await new Promise((resolve,reject)=>{const r=db.transaction('state').objectStore('state').get('latest');r.onsuccess=()=>resolve(r.result || null);r.onerror=()=>reject(r.error);});}finally{db.close();}}
export async function saveSnapshotResult(s,{signal}={}) {
  validateSnapshot(s);
  const db=await open(signal);
  try{return await new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(new Error('Importazione interrotta. Riprova.'));return;}
    const tx=db.transaction('state','readwrite'),store=tx.objectStore('state');
    let changed=false,current;
    const cancel=()=>{try{tx.abort();}catch{/* The transaction has already completed. */}};
    signal?.addEventListener('abort',cancel,{once:true});
    const cleanup=()=>signal?.removeEventListener('abort',cancel);
    const r=store.get('latest');
    r.onsuccess=()=>{
      const old=r.result;
      changed=!old || (s.id!==old.id && (s.source.collectedAt>old.source.collectedAt || (s.source.collectedAt===old.source.collectedAt && s.generatedAt>old.generatedAt)));
      current=changed?s:old;
      if(changed)store.put(s,'latest');
    };
    tx.oncomplete=()=>{cleanup();resolve({changed,current,same:current.id===s.id});};
    tx.onerror=tx.onabort=()=>{cleanup();reject(tx.error||new Error('Salvataggio interrotto. Riprova.'));};
  });}finally{db.close();}
}
export async function saveSnapshot(s){return (await saveSnapshotResult(s)).changed;}
export async function saveAlert(raw) {const item=safeNotification(raw),db=await open();if(raw?.kind==='portfolio_review' && /^tr-review-\d{13}$/.test(item.tag||'') && typeof raw.body==='string')item.body=raw.body.slice(0,60000);if(raw?.action==='Rivaluta'){item.action='Rivaluta';const alternative=sanitizeAlternative(raw.alternative,item.tag);if(alternative)item.alternative=alternative;}try{await new Promise((resolve,reject)=>{const tx=db.transaction('alerts','readwrite'),st=tx.objectStore('alerts');st.put(item);const r=st.getAllKeys();r.onsuccess=()=>{const keys=r.result.sort((a,b)=>b-a);for(const k of keys)if(k<Date.now()-30*864e5 || keys.indexOf(k)>=400)st.delete(k);};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});return item;}finally{db.close();}}
export async function getAlerts(){const db=await open();try{return await new Promise((resolve,reject)=>{const r=db.transaction('alerts').objectStore('alerts').getAll();r.onsuccess=()=>resolve(r.result.sort((a,b)=>b.at-a.at));r.onerror=()=>reject(r.error);});}finally{db.close();}}
export async function clearPrivateData(){const db=await open();try{await new Promise((resolve,reject)=>{const tx=db.transaction(['state','alerts'],'readwrite');tx.objectStore('state').clear();tx.objectStore('alerts').clear();tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}finally{db.close();}}
export async function migrateLegacyAlerts() {}
export async function getClassifications(){const db=await open();try{return await new Promise((resolve,reject)=>{const r=db.transaction('state').objectStore('state').get('classifications');r.onsuccess=()=>resolve(r.result || {});r.onerror=()=>reject(r.error);});}finally{db.close();}}
export async function setClassification(id,assetClass){
 if(!/^[A-Z0-9._:-]{2,40}$/i.test(id) || !['equity','bond','other','unknown'].includes(assetClass))throw Error('Classificazione non valida');
 const db=await open();try{await new Promise((resolve,reject)=>{const tx=db.transaction('state','readwrite'),st=tx.objectStore('state'),r=st.get('classifications');r.onsuccess=()=>{const current=Object.assign(Object.create(null),r.result || {});if(assetClass==='unknown')delete current[id];else current[id]={assetClass,at:Date.now()};st.put(current,'classifications');};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}finally{db.close();}
}

// Keep one pending transfer private on this device. Only a fully verified snapshot
// replaces the last complete portfolio, regardless of push order or duplication.
const pendingKey='private-snapshot-transfer';
function updateTransfer(fn) {
  return open().then(db=>new Promise((resolve,reject)=>{
    const tx=db.transaction('state','readwrite'),store=tx.objectStore('state');
    const latest=store.get('latest'),pending=store.get(pendingKey);
    let result,issue;
    pending.onsuccess=()=>{try{result=fn(store,latest.result,pending.result);}catch(error){issue=error;tx.abort();}};
    tx.oncomplete=()=>{db.close();resolve(result);};
    tx.onabort=tx.onerror=()=>{db.close();reject(issue||tx.error||Error('Archivio del trasferimento non disponibile'));};
  }));
}
const order=(sourceAt,at,otherSource,otherAt)=>sourceAt-otherSource||at-otherAt;
function dominates(latest,m){
  if(!latest)return false;
  const diff=order(latest.source.collectedAt,latest.generatedAt,m.sourceAt,m.at);
  return diff>0 || diff===0 && !(latest.id===m.id && latest.coverage?.transferPending===m.sha256);
}
function progress(v){return {received:v.received,total:v.count,generatedAt:v.at,expired:Date.now()-v.at>900000};}
export async function getTransferProgress(){
  return updateTransfer((store,latest,pending)=>pending && !dominates(latest,pending)?progress(pending):null);
}
export async function receiveTransfer(m,{preview=false}={}){
  if(!preview)checkTransferPart(m);
  else checkTransferPart({...m,index:0,data:'AAAA'});
  const staged=await updateTransfer((store,latest,pending)=>{
    if(dominates(latest,m))return {ignored:true};
    if(pending && pending.sha256!==m.sha256 && order(pending.sourceAt,pending.at,m.sourceAt,m.at)>=0)return {ignored:true};
    let v=pending;
    if(!v || v.sha256!==m.sha256)v={id:m.id,sha256:m.sha256,sourceAt:m.sourceAt,at:m.at,count:m.count,received:0,parts:Array(m.count).fill(null)};
    if(v.id!==m.id||v.at!==m.at||v.sourceAt!==m.sourceAt||v.count!==m.count)throw Error('Identità del trasferimento incoerente');
    if(!preview){
      const previous=v.parts[m.index];
      if(previous && previous!==m.data)throw Error('Parte duplicata con dati diversi');
      if(!previous){v.parts[m.index]=m.data;v.received++;}
    }
    store.put(v,pendingKey);
    return v.received===v.count?{parts:v.parts}:{pending:progress(v)};
  });
  if(!staged.parts)return staged;
  const full=await restoreTransfer(m,staged.parts);
  return updateTransfer((store,latest,pending)=>{
    if(pending?.sha256!==m.sha256 || dominates(latest,m))return {ignored:true};
    store.put(full,'latest');store.delete(pendingKey);
    return {updated:true};
  });
}

const reportKey='latest-full-report',reportPending='private-report-transfer',archiveKey='archived-portfolio';
async function reportTransaction(fn,signal){
 const db=await open(signal);
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('state','readwrite'),st=tx.objectStore('state');
  const report=st.get(reportKey),pending=st.get(reportPending),latest=st.get('latest'),archived=st.get(archiveKey);
  const cancel=()=>{try{tx.abort();}catch{}};
  signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted)cancel();
  const close=()=>{signal?.removeEventListener('abort',cancel);db.close();};
  let value,issue;
  archived.onsuccess=()=>{try{value=fn(st,report.result,pending.result,latest.result,archived.result);}catch(error){issue=error;tx.abort();}};
  tx.oncomplete=()=>{close();resolve(value);};
  tx.onabort=tx.onerror=()=>{close();reject(issue||tx.error||Error('Archivio del rapporto non disponibile'));};
 });
}
export async function getReportData(){
 return reportTransaction((st,report,pending,latest,archived)=>({report:report||null,archivedSnapshot:archived||null,
  pending:pending?{received:pending.received,total:pending.count,generatedAt:pending.reportAt,expired:Date.now()-pending.at>86400000}:null}));
}
const newerSnapshot=(s,old)=>!old||s.source.collectedAt>old.source.collectedAt||s.source.collectedAt===old.source.collectedAt&&s.generatedAt>old.generatedAt;
function saveBundle(st,bundle,latest,archived,pending){
 if(bundle.snapshot&&newerSnapshot(bundle.snapshot,latest))st.put(bundle.snapshot,'latest');
 const old=bundle.archivedSnapshot;
 if(old&&(!archived||newerSnapshot(old,archived)))st.put(old,archiveKey);
 const saved={...bundle,receivedAt:Date.now(),importedOnDevice:true};
 st.put(saved,reportKey);
 if(!pending || pending.reportAt<=bundle.report.asOf)st.delete(reportPending);
 return {updated:true,reportAt:bundle.report.asOf,snapshotUpdated:!!bundle.snapshot&&newerSnapshot(bundle.snapshot,latest)};
}
export async function saveReportBundle(bundle,{signal}={}){
 await validateReportBundle(bundle);
 return reportTransaction((st,report,pending,latest,archived)=>{
  if(report?.report?.asOf>=bundle.report.asOf)return {ignored:true,currentAsOf:report.report.asOf};
  return saveBundle(st,bundle,latest,archived,pending);
 },signal);
}
export async function receiveReportTransfer(m){
 checkReportPart(m);
 const staged=await reportTransaction((st,report,pending)=>{
  if(report?.report?.asOf>=m.reportAt)return {ignored:true};
  if(pending&&pending.sha256!==m.sha256&&pending.reportAt>=m.reportAt)return {ignored:true};
  let v=pending;
  if(!v||v.sha256!==m.sha256)v={sha256:m.sha256,reportAt:m.reportAt,at:m.at,count:m.count,received:0,parts:Array(m.count).fill(null)};
  if(v.reportAt!==m.reportAt||v.at!==m.at||v.count!==m.count)throw Error('Identità del rapporto incoerente');
  const old=v.parts[m.index];if(old&&old!==m.data)throw Error('Parte del rapporto duplicata con dati diversi');
  if(!old){v.parts[m.index]=m.data;v.received++;}st.put(v,reportPending);
  return v.received===v.count?{parts:v.parts}:{pending:{received:v.received,total:v.count,generatedAt:v.reportAt}};
 });
 if(!staged.parts)return staged;
 const bundle=await restoreReport(m,staged.parts);
 return reportTransaction((st,report,pending,latest,archived)=>{
  if(pending?.sha256!==m.sha256||report?.report?.asOf>=m.reportAt)return {ignored:true};
  return saveBundle(st,bundle,latest,archived,pending);
 });
}
