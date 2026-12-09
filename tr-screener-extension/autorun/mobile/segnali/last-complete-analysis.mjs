import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {validAccountContext} from './portfolio-cash.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const fileFor=directory=>path.join(directory,'mobile','private','ultima-analisi-completa.json');
const terms=[30,91,183,365,1095];
const liveRows=snapshot=>(snapshot?.reallocation?.byPosition||[]).flatMap(p=>(p.horizons||[]).flatMap(g=>g.scenarios||[]));
export function hasCurrentAlternatives(snapshot){return liveRows(snapshot).length>0;}

function accountKey(source){
 const scope=source?.source?.accountContext;
 return source?.source?.method==='passive_visible_dom' && validAccountContext(scope)?sha(scope):null;
}
function complete(snapshot){
 const rows=liveRows(snapshot);
 return rows.length>0 && rows.every(r=>r.targetPerformance?.length===terms.length &&
  terms.every(d=>r.targetPerformance.some(point=>point.horizonDays===d && point.comparison &&
    (point.comparison.status==='available'||typeof point.comparison.reason==='string')))) &&
  rows.some(r=>r.targetPerformance.some(point=>point.comparison.status==='available'));
}

// Called only inside the authenticated delivery lock after the last accepted part.
export async function saveCompleteAnalysis(directory,source,snapshot,receipt){
 const account=accountKey(source);
 if(!account || !Number.isFinite(source.cashEUR) || source.cashAccountContext!==source.source.accountContext ||
   !Number.isSafeInteger(receipt?.at) || receipt.at!==snapshot.generatedAt ||
   receipt.id!==snapshot.id || !Number.isInteger(receipt.http) || receipt.http<200 || receipt.http>=300 || !(receipt.accepted>0) ||
   receipt.accepted!==receipt.total || snapshot.source.collectedAt!==source.source.collectedAt || !complete(snapshot))return false;
 const file=fileFor(directory),tmp=file+'.'+randomUUID()+'.tmp';
 const record={version:1,account,receipt,digest:sha(JSON.stringify(snapshot)),snapshot};
 await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
 try{await fs.writeFile(tmp,JSON.stringify(record),{mode:0o600,flag:'wx'});await fs.rename(tmp,file);}
 finally{await fs.rm(tmp,{force:true});}
 return true;
}
export async function previousCompleteAnalysis(directory,source,snapshot,asOf){
 const account=accountKey(source);
 if(!account||hasCurrentAlternatives(snapshot))return null;
 try{
  const record=JSON.parse(await fs.readFile(fileFor(directory),'utf8')),old=record.snapshot,receipt=record.receipt;
  if(record.version!==1||account!==record.account||!old||old.id!==receipt?.id||old.generatedAt!==receipt.at||
     old.generatedAt>=asOf||old.generatedAt<old.source?.collectedAt||old.id===snapshot?.id||
     !(receipt.http>=200&&receipt.http<300&&receipt.accepted>0&&receipt.accepted===receipt.total)||
     record.digest!==sha(JSON.stringify(old))||!complete(old))return null;
  return old;
 }catch{return null;}
}
