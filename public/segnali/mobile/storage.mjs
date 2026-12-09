import {sanitizeAlternative} from '../observed-action.mjs';
import {validateSnapshot,safeNotification} from './snapshot.mjs';
const DB='tr-segnali-mobile-v1';
function open() { return new Promise((resolve,reject)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>{r.result.createObjectStore('state');r.result.createObjectStore('alerts',{keyPath:'at'});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}); }
export async function getSnapshot() {const db=await open();try{return await new Promise((resolve,reject)=>{const r=db.transaction('state').objectStore('state').get('latest');r.onsuccess=()=>resolve(r.result || null);r.onerror=()=>reject(r.error);});}finally{db.close();}}
export async function saveSnapshot(s) {
  validateSnapshot(s);const db=await open();
  try{return await new Promise((resolve,reject)=>{let changed=false;const tx=db.transaction('state','readwrite'),st=tx.objectStore('state'),r=st.get('latest');r.onsuccess=()=>{const old=r.result;if(!old || (s.id!==old.id && (s.source.collectedAt>old.source.collectedAt || (s.source.collectedAt===old.source.collectedAt && s.generatedAt>old.generatedAt)))){st.put(s,'latest');changed=true;}};tx.oncomplete=()=>resolve(changed);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}finally{db.close();}
}
export async function saveAlert(raw) {const item=safeNotification(raw),db=await open();if(raw?.action==='Rivaluta'){item.action='Rivaluta';const alternative=sanitizeAlternative(raw.alternative,item.tag);if(alternative)item.alternative=alternative;}try{await new Promise((resolve,reject)=>{const tx=db.transaction('alerts','readwrite'),st=tx.objectStore('alerts');st.put(item);const r=st.getAllKeys();r.onsuccess=()=>{const keys=r.result.sort((a,b)=>b-a);for(const k of keys)if(k<Date.now()-30*864e5 || keys.indexOf(k)>=400)st.delete(k);};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});return item;}finally{db.close();}}
export async function getAlerts(){const db=await open();try{return await new Promise((resolve,reject)=>{const r=db.transaction('alerts').objectStore('alerts').getAll();r.onsuccess=()=>resolve(r.result.sort((a,b)=>b.at-a.at));r.onerror=()=>reject(r.error);});}finally{db.close();}}
export async function clearPrivateData(){const db=await open();try{await new Promise((resolve,reject)=>{const tx=db.transaction(['state','alerts'],'readwrite');tx.objectStore('state').clear();tx.objectStore('alerts').clear();tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}finally{db.close();}}
export async function migrateLegacyAlerts() {}
export async function getClassifications(){const db=await open();try{return await new Promise((resolve,reject)=>{const r=db.transaction('state').objectStore('state').get('classifications');r.onsuccess=()=>resolve(r.result || {});r.onerror=()=>reject(r.error);});}finally{db.close();}}
export async function setClassification(id,assetClass){
 if(!/^[A-Z0-9._:-]{2,40}$/i.test(id) || !['equity','bond','other','unknown'].includes(assetClass))throw Error('Classificazione non valida');
 const db=await open();try{await new Promise((resolve,reject)=>{const tx=db.transaction('state','readwrite'),st=tx.objectStore('state'),r=st.get('classifications');r.onsuccess=()=>{const current=Object.assign(Object.create(null),r.result || {});if(assetClass==='unknown')delete current[id];else current[id]={assetClass,at:Date.now()};st.put(current,'classifications');};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}finally{db.close();}
}
