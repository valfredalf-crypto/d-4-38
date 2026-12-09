// Select only the ID voluntarily shown by the user's current TR Segnali client.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {fingerprint,sendSignal} from './tr-push.mjs';
export async function selectDevice(id,{root=process.env.TR_LIVE || 'C:/Users/utente/Documents/TR-Screener-Autorun/push',now=Date.now(),test=false}={}){
 const requested=String(id || '').trim().toUpperCase();if(!/^[A-F0-9]{12}$/.test(requested))throw Error('Serve l’ID telefono di 12 caratteri mostrato da TR Segnali');
 const cache=path.join(root,'data','cache'),subs=JSON.parse(await fs.readFile(path.join(cache,'push-iscritti.json'),'utf8'));
 const unique=[...new Map(subs.map(s=>[s.endpoint,s])).values()],match=unique.filter(s=>fingerprint(s.endpoint).slice(0,12).toUpperCase()===requested);
 if(match.length!==1)throw Error('ID non registrato o ambiguo: nessun destinatario modificato e nessun invio');
 await fs.writeFile(path.join(cache,'push-segnali-target.json'),JSON.stringify({channel:'segnali',verifiedBy:'user_device_id',endpointHash:fingerprint(match[0].endpoint),confirmedAt:now,notificationMode:'observed_only'}),{mode:0o600});
 let delivery=null;if(test)delivery=await sendSignal({root,title:'TR Segnali: prova notifiche',body:'Collegamento al PC verificato per questo dispositivo. Questa prova non contiene dati del conto e non esegue operazioni.',tag:'tr-notifiche-test',ttl:900});
 return {selected:true,channel:'segnali',recipients:1,delivery,deviceReceiptVerified:false};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))try{console.log(JSON.stringify(await selectDevice(process.argv[2],{test:process.argv.includes('--test')})));}catch(e){console.error(e.message);process.exitCode=1;}
