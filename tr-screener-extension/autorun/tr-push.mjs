// TR Segnali only. Runtime subscriptions/keys stay on the PC and are never copied into this source.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {decorateObservedAlert} from './observed-action.mjs';
const SITE='https://valfredalf-crypto.github.io/d-4-38';
export const fingerprint=endpoint=>createHash('sha256').update(endpoint).digest('hex');
export function selectTarget(subscriptions,config){
 if(!Array.isArray(subscriptions))throw Error('Registro TR Segnali non valido');
 const unique=[...new Map(subscriptions.filter(s=>/^https:\/\//.test(s?.endpoint || '') && s.keys?.p256dh && s.keys?.auth).map(s=>[s.endpoint,s])).values()];
 if(config?.channel!=='segnali' || config?.verifiedBy!=='user_device_id' || !/^[a-f0-9]{64}$/.test(config.endpointHash || ''))return {status:'device_selection_required',targets:[],registered:unique.length};
 const targets=unique.filter(s=>fingerprint(s.endpoint)===config.endpointHash);
 if(targets.length!==1)return {status:'selected_device_not_registered',targets:[],registered:unique.length};
 return {status:'selected',targets,registered:unique.length};
}
export function allowedTag(tag){
 return /^tr-(?:notifiche-test|accesso|login|stato|watchdog|verifica)(?:-|$)/.test(tag) || /^tr-portafoglio-calo-(?:on|g\d+|[A-Z]{2}[A-Z0-9]{9}[0-9])$/.test(tag);
}
export function observedNotice(title,body,tag){return decorateObservedAlert({title,body,tag});}
export async function sendSignal({title,body='',tag='tr-screener',ttl=900,root=process.env.TR_LIVE || 'C:/Users/utente/Documents/TR-Screener-Autorun/push'}={}){
 if(!title)throw Error('Titolo mancante');
 if(!allowedTag(tag))return {status:'suspended_unvalidated_signal',sent:0,failed:0,channel:'segnali'};
 const notice=observedNotice(title,body,tag); title=notice.title;body=notice.body;
 const read=name=>JSON.parse(fs.readFileSync(path.join(root,'data','cache',name),'utf8'));
 let config=null;try{config=read('push-segnali-target.json');}catch{}
 const selection=selectTarget(read('push-iscritti.json'),config);
 if(!selection.targets.length)return {status:selection.status,sent:0,failed:0,registered:selection.registered,channel:'segnali'};
 const keys=read('push-vapid.json'),{sendPush}=await import(pathToFileURL(path.join(root,'lib','webpush.js')).href);
 const topic=createHash('sha256').update(tag).digest('base64url').slice(0,24),url=SITE+'/segnali/';
 let text=String(body),sent=0,failed=0,lastHttp=null;
 while(Buffer.byteLength(JSON.stringify({title,body:text,tag,url}))>2750 && text.includes('\n'))text=text.slice(0,text.lastIndexOf('\n'));
 if(Buffer.byteLength(JSON.stringify({title,body:text,tag,url}))>2750)throw Error('Avviso troppo grande, nessun invio');
 const financial=!tag.startsWith('tr-notifiche-test');
 const payload={kind:'info',src:'tr',cat:'info',tag,title:financial?(notice.lockscreenTitle || 'TR Segnali · Monitoraggio'):String(title).slice(0,120),body:financial?(notice.lockscreenBody || 'Apri TR Segnali per leggere i dettagli.'):text,at:Date.now(),url};
 if(financial)payload.detail={title:String(title).slice(0,120),body:text,action:notice.action || null,actionReason:notice.actionReason || null,actionVersion:notice.actionVersion || null};
 if(Buffer.byteLength(JSON.stringify(payload))>3000)throw Error('Avviso oltre il limite; nessun invio');
 for(const sub of selection.targets){const r=await sendPush(sub,payload,keys,{subject:SITE+'/',ttl:Math.min(3600,Math.max(60,Number(ttl)||900)),topic});lastHttp=r.status;if(r.ok)sent++;else failed++;}
 return {status:sent?'accepted_by_push_service':'failed',sent,failed,lastHttp,channel:'segnali',deviceReceiptVerified:false};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [title,body,tag,ttl]=process.argv.slice(2);
 try{const r=await sendSignal({title,body,tag,ttl});console.log(JSON.stringify(r));process.exitCode=r.status==='failed'?1:0;}catch(e){console.error(e.message);process.exitCode=1;}
}
