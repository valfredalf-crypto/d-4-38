'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');
const interval=1800000;
function json(file){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}}
function active(pid){try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}}
function lastCompleted(logs,at){
 const names=fs.readdirSync(logs).filter(n=>/^verifica-\d+\.json$/.test(n)).sort().reverse();
 for(const n of names){const t=Number(n.slice(9,-5));if(t<at-at%interval)break;
  if(t<=at){const report=json(path.join(logs,n));if(report?.checkedAt===new Date(t).toISOString()&&Number.isInteger(report.rows)&&typeof report.exportId==='string')return report;}}
 return null;
}
function beginDatasetSlot(directory,at=Date.now()){
 const logs=path.join(directory,'verifiche-codex');fs.mkdirSync(logs,{recursive:true});const slotAt=at-at%interval;
 const lock=path.join(logs,'dataset-verifica-attiva.lock'),recovery=lock+'.recovery-'+slotAt,token=randomUUID();
 const existing=lastCompleted(logs,at);if(existing)return {at,slotAt,existing,status:'already_verified'};
 const claim=()=>fs.writeFileSync(lock,JSON.stringify({pid:process.pid,at,slotAt,token}),{flag:'wx',mode:0o600});
 try{claim();}catch(e){
  if(e.code!=='EEXIST')throw e;
  const held=json(lock);
  if(held&&Number.isInteger(held.pid)&&active(held.pid))return {at,slotAt,status:'in_progress'};
  if(!held){try{if(at-fs.statSync(lock).mtimeMs<1200000)return {at,slotAt,status:'in_progress'};}catch{return {at,slotAt,status:'in_progress'};}}
  try{fs.writeFileSync(recovery,token,{flag:'wx',mode:0o600});}catch(err){if(err.code==='EEXIST')return {at,slotAt,status:'in_progress'};throw err;}
  try{if(json(lock)?.token!==held?.token)return {at,slotAt,status:'in_progress'};fs.unlinkSync(lock);claim();}
  finally{if(fs.existsSync(recovery)&&fs.readFileSync(recovery,'utf8')===token)fs.unlinkSync(recovery);}
 }
 const release=()=>{if(json(lock)?.token===token)fs.unlinkSync(lock);};process.once('exit',release);
 try{os.setPriority(process.pid,os.constants.priority.PRIORITY_BELOW_NORMAL);}catch{}
 // A report may have been committed between the first scan and this lock.
 const completed=lastCompleted(logs,at);if(completed){release();return {at,slotAt,existing:completed,status:'already_verified'};}
 return {at,slotAt,status:'claimed',release};
}
module.exports={beginDatasetSlot};
