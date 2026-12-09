import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const filename='screen-generation.json';
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const timestamp=v=>Number.isSafeInteger(v)&&v>0;
function inputFailure(r){
 return r?.reason==='balanced_cache_unavailable'||!!r?.errors?.market||(Array.isArray(r?.screenCoverage)&&!r.screenCoverage.length)||
  (r?.examined>0&&Object.keys(r.errors||{}).length>=r.examined);
}
export function coherentMarket(g){
 const r=g?.screenReport,h=r?.held?.asOf;
 if(g?.schema!==1||!timestamp(r?.asOf)||g.asOf!==r.asOf||!timestamp(h)||h>r.asOf||!Array.isArray(r.rows))return false;
 if(inputFailure(r))return false;
 return [[g.heldData,h],[g.heldTargetData,h],[g.candidateData,r.asOf],[g.targetData,r.asOf]].every(([x,t])=>x?.asOf===t&&object(x.rows));
}
async function read(file){
 try{return JSON.parse(await fs.readFile(file,'utf8'));}
 catch(e){if(e.code==='ENOENT')return null;throw e;}
}
export async function readMarketGeneration(pushRoot){
 const dir=path.join(pushRoot,'data','cache','balanced-candidates');
 let committed;
 try{committed=await read(path.join(dir,filename));}catch(e){if(e instanceof SyntaxError)return {marketReady:false};throw e;}
 if(committed!==null)return coherentMarket(committed)?{...committed,marketReady:true}:{marketReady:false};
 // Before the first atomic commit, accept split files only when all their cycle stamps match.
 const [screenReport,heldData,heldTargetData,candidateData,targetData]=await Promise.all(
  ['screen-live.json','held-scenarios.json','held-target-horizons.json','screen-gross.json','screen-target-horizons.json'].map(name=>read(path.join(dir,name))));
 const legacy={schema:1,asOf:screenReport?.asOf,screenReport,heldData,heldTargetData,candidateData,targetData};
 if(inputFailure(screenReport))return {...legacy,marketReady:false};
 if(screenReport?.held?.asOf)return {...legacy,marketReady:coherentMarket(legacy)};
 return {...legacy,marketReady:true}; // Legacy ranking-only reports or a first portfolio without a screener.
}
export async function commitMarketGeneration(dir,g,acquireLock){
 if(!coherentMarket(g))return false;
 const release=await acquireLock(dir,Date.now(),'market-generation.lock');
 if(!release)return false;
 const dest=path.join(dir,filename),temp=dest+'.'+randomUUID()+'.tmp';
 try{
  let previous;
  try{previous=await read(dest);}catch(e){if(!(e instanceof SyntaxError))throw e;}
  if(previous&&coherentMarket(previous)&&previous.asOf>=g.asOf)return false;
  await fs.writeFile(temp,JSON.stringify(g),{mode:0o600,flag:'wx'});
  await fs.rename(temp,dest);
  return true;
 }finally{await fs.rm(temp,{force:true}).finally(release);}
}
