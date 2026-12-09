import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';

const halfHour=1800000;
const formatter=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const label=at=>formatter.format(at).replace(':','-');
const hash=b=>createHash('sha256').update(b).digest('hex');
export function archiveName(slotAt){
 const local=label(slotAt);
 // The second autumn 02:00/02:30 is a different slot. Preserve both files.
 const suffix=label(slotAt-3600000)===local?' (UTC+01)':'';
 return local+suffix+' - Analisi portafoglio TR Segnali.txt';
}
export async function checkedDirectory(root){
 const marker=JSON.parse(await fs.readFile(path.join(root,'codex-drive-owner-verifica.json'),'utf8'));
 const s=marker.sentinel;
 if(marker.normalUser!==true||typeof marker.verified!=='string'||!path.isAbsolute(marker.verified)||
    path.basename(marker.verified).toLowerCase()!=='analisi portafoglio'||!Array.isArray(marker.examined)||
    !marker.examined.some(x=>x?.matching===true&&x.sentinel===true&&path.join(x.base,'analisi portafoglio')===marker.verified)||
    !s||typeof s.name!=='string'||!/^\d{4}-\d\d-\d\d \d\d-\d\d - Analisi portafoglio TR Segnali\.txt$/.test(s.name)||
    !/^[a-f0-9]{64}$/.test(s.sha256)||!Number.isSafeInteger(s.bytes)||s.bytes<1)return null;
 const sentinel=await fs.readFile(path.join(marker.verified,s.name));
 return sentinel.length===s.bytes&&hash(sentinel)===s.sha256?marker.verified:null;
}
export async function mirrorVerifiedReport({nativeDirectory,reportFile,slotAt,asOf}){
 const root=path.join(nativeDirectory,'mobile','private'),reports=path.join(root,'revisioni-portafoglio');
 if(!Number.isSafeInteger(slotAt)||slotAt%halfHour!==0||!Number.isSafeInteger(asOf)||asOf<slotAt||asOf>=slotAt+halfHour)return {status:'invalid_slot'};
 const stem=new Date(asOf).toISOString().replace(/:/g,'-');
 if(path.resolve(reportFile)!==path.resolve(reports,stem+'.txt'))return {status:'invalid_source'};
 try{
  const review=JSON.parse(await fs.readFile(path.join(reports,stem+'.json'),'utf8'));
  if(review.asOf!==asOf||review.slotAt!==slotAt)return {status:'invalid_source'};
  const directory=await checkedDirectory(root).catch(()=>null);
  if(!directory)return {status:'mount_unverified',slotAt};
  const name=archiveName(slotAt),dest=path.join(directory,name),raw=await fs.readFile(reportFile),sha256=hash(raw);
  if(!raw.length||!raw.toString('utf8',0,90).startsWith('TR Segnali · Revisione del portafoglio'))return {status:'invalid_source'};
  let existed=false;
  try{await fs.copyFile(reportFile,dest,constants.COPYFILE_EXCL);}catch(error){if(error.code!=='EEXIST')throw error;existed=true;}
  const output=await fs.readFile(dest);
  if(output.length!==raw.length||hash(output)!==sha256)return {status:'slot_conflict',slotAt,name};
  return {status:existed?'already_mirrored':'mirrored_locally',slotAt,asOf,name,bytes:raw.length,sha256};
 }catch(error){return {status:'local_archive_pending',slotAt,code:typeof error.code==='string'?error.code:'unavailable'};}
}
