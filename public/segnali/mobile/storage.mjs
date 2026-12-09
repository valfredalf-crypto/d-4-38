import {sanitizeAlternative} from '../observed-action.mjs';
import {validateSnapshot,safeNotification} from './snapshot.mjs';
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
