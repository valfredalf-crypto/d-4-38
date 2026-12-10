// Session-status notifications only. No broker requests, orders, login or credentials.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

export const NOTICE=Object.freeze({title:'Trade Republic: accesso richiesto',body:"Trade Republic richiede nuovamente l'accesso sul PC. La sincronizzazione del portafoglio e sospesa finche la sessione non e confermata. Apri l'app sul PC; conferma sul telefono solo quando compare la richiesta ufficiale.",tag:'tr-accesso'});
const FRESH=120000, RETRY=180000, REMINDER=7200000;
const rome=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Rome',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function inWindow(now){const p=Object.fromEntries(rome.formatToParts(now).map(p=>[p.type,p.value]));const n=Number(p.hour)*60+Number(p.minute);return n>=450&&n<1380;}
export function inspectSource(source,now){
  if(!source || typeof source.t!=='number' || !Number.isFinite(source.t) || typeof source.titolo!=='string')return {status:'source_unavailable',sourceAt:null};
  const age=now-source.t;
  if(age<0 || age>FRESH)return {status:age<0?'future_source':'stale_source',sourceAt:source.t};
  const title=source.titolo.trim();
  if(/^Trade Republic\b/i.test(title)&&/\baccesso richiesto\b/i.test(title))return {status:'login_required',sourceAt:source.t};
  // Current producer contains only t/titolo. A non-login route or cached data
  // do not attest broker authentication. Never emit a recovery claim from them.
  return {status:'authentication_unverified',sourceAt:source.t};
}
export function receipt(raw,exitCode){
  let r;try{r=typeof raw==='string'?JSON.parse(raw.trim()):raw;}catch{return {status:'uncertain',accepted:false,lastHttp:null};}
  if(exitCode===0&&r?.status==='accepted_by_push_service'&&r.sent===1&&r.failed===0&&Number.isInteger(r.lastHttp)&&r.lastHttp>=200&&r.lastHttp<300)return {status:'accepted_by_push_service',accepted:true,lastHttp:r.lastHttp,deviceReceiptVerified:false};
  if(r?.status==='failed'&&r.sent===0&&Number.isInteger(r.lastHttp)&&r.lastHttp>=300)return {status:'failed',accepted:false,lastHttp:r.lastHttp};
  if(['device_selection_required','selected_device_not_registered','suspended_unvalidated_signal'].includes(r?.status))return {status:'not_sent',accepted:false,lastHttp:null};
  return {status:'uncertain',accepted:false,lastHttp:null};
}
export function atomicJSON(file,value){
  const tmp=file+'.'+process.pid+'.'+randomUUID()+'.tmp';
  try{fs.writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'});fs.renameSync(tmp,file);}finally{try{fs.unlinkSync(tmp);}catch{}}
}
function readJSON(file){try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch(e){if(e.code==='ENOENT')return undefined;throw e;}}
export function validState(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||!Number.isFinite(value.createdAt))throw Error('Invalid monitor state');
  for(const key of ['createdAt','episodeAt','lastAcceptedAt','lastAttemptAt','lastCheckAt','legacyCheckedAt'])if(value[key]!==undefined&&(!Number.isFinite(value[key])||value[key]<0))throw Error('Invalid monitor timestamp');
  if(value.deliveryStatus!==undefined&&!['pending','uncertain','failed','not_sent','accepted_by_push_service','legacy_recorded'].includes(value.deliveryStatus))throw Error('Invalid delivery state');
  return value;
}
export function migrateLegacy(legacy,now){
  if(legacy!==undefined&&(!legacy||typeof legacy!=='object'||Array.isArray(legacy)))throw Error('Invalid legacy monitor state');
  const state={version:1,createdAt:now,legacyCheckedAt:now};
  if(!legacy?.loginDa)return state;
  const da=Date.parse(legacy.loginDa),avviso=Date.parse(legacy.loginAvviso),tentativo=Date.parse(legacy.loginTentativo);
  if(Number.isFinite(da)&&da<=now){
    state.episodeAt=da;
    if(['pending','uncertain'].includes(legacy.loginEsito)){state.deliveryStatus='uncertain';state.migratedAmbiguous=true;}
    else if(Number.isFinite(avviso)&&avviso<=now){state.lastAcceptedAt=avviso;state.deliveryStatus='legacy_recorded';}
    if(Number.isFinite(tentativo)&&tentativo<=now)state.lastAttemptAt=tentativo;
  }
  return state;
}
export async function cycle({state,source,now,save,send}){
  const s={...state},seen=inspectSource(source,now);
  s.lastCheckAt=now;s.sourceStatus=seen.status;s.sourceAt=seen.sourceAt;
  if(seen.status!=='login_required'){save(s);return s;}
  if(!s.episodeAt)s.episodeAt=now;
  // Read-only legacy migration plus durable pending-before-send prevents crash
  // duplicates. Ambiguous receipt never causes an automatic retry.
  if(!inWindow(now)||['pending','uncertain'].includes(s.deliveryStatus)||(s.lastAcceptedAt&&now-s.lastAcceptedAt<REMINDER)||(s.lastAttemptAt&&now-s.lastAttemptAt<RETRY)){save(s);return s;}
  s.lastAttemptAt=now;s.deliveryStatus='pending';save(s);
  let result;try{result=await send(NOTICE);}catch{result={status:'uncertain',accepted:false,lastHttp:null};}
  s.deliveryStatus=result.status;s.lastHttp=result.lastHttp??null;s.deviceReceiptVerified=false;
  if(result.accepted===true)s.lastAcceptedAt=now;
  save(s);return s;
}
export function sendThroughCLI(root,notice){
  return new Promise(resolve=>{
    let output='',done=false;
    const child=spawn(process.execPath,[path.join(root,'tr-push.mjs'),notice.title,notice.body,notice.tag],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
    const finish=r=>{if(done)return;done=true;clearTimeout(timer);resolve(r);};
    const uncertain=()=>finish({status:'uncertain',accepted:false,lastHttp:null});
    const timer=setTimeout(()=>{child.kill();uncertain();},20000);
    child.stdout.on('data',data=>{output+=data.toString();if(output.length>65536){child.kill();uncertain();}});
    child.stderr.on('data',()=>{}); // never persist sender output or credentials
    child.once('error',uncertain);child.once('close',code=>finish(receipt(output,code)));
  });
}
export async function acquireProcessLock(root,override){
  const key=createHash('sha256').update(path.resolve(root).toLowerCase()).digest('hex').slice(0,20);
  const endpoint=override||(process.platform==='win32'?'\\\\.\\pipe\\TR-Segnali-Session-Login-'+key:{host:'127.0.0.1',port:45881});
  const server=net.createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(endpoint,resolve);});
  return server;
}
export async function run(root,{once=false}={}){
  const lock=await acquireProcessLock(root);
  const stateFile=path.join(root,'session-login-state.json'),healthFile=path.join(root,'session-login-health.json');
  let state,stopping=false;const startedAt=Date.now();let ticks=0;
  const health=(active,status,extra={})=>atomicJSON(healthFile,{version:1,owner:'session-login-watch',active,t:Date.now(),pid:process.pid,startedAt,ticks,status,automaticLogin:false,...extra});
  let wake;const stop=()=>{stopping=true;wake?.();};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{
    // Corrupt existing state is an error, never a reason to reset deduplication.
    const existing=readJSON(stateFile);
    state=existing===undefined?migrateLegacy(readJSON(path.join(root,'stato.json')),Date.now()):validState(existing);
    atomicJSON(stateFile,state);
    while(!stopping){
      const now=Date.now();ticks++;health(true,'checking');
      let source;try{source=readJSON(path.join(root,'app-stato.json'));}catch{source=null;}
      state=await cycle({state,source,now,save:s=>atomicJSON(stateFile,s),send:n=>sendThroughCLI(root,n)});
      health(true,state.sourceStatus,{sourceAt:state.sourceAt,deliveryStatus:state.deliveryStatus||'not_requested',lastAcceptedAt:state.lastAcceptedAt||null,deviceReceiptVerified:false});
      if(once)break;
      if(!stopping)await new Promise(resolve=>{const timer=setTimeout(()=>{wake=null;resolve();},30000);wake=()=>{clearTimeout(timer);wake=null;resolve();};});
    }
  }finally{try{health(false,'stopped');}catch{};await new Promise(resolve=>lock.close(resolve));process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const root=path.dirname(fileURLToPath(import.meta.url));
  run(root,{once:process.argv.includes('--once')}).catch(e=>{console.error('session-login-watch: '+(e.code||e.name||'error'));process.exitCode=1;});
}
