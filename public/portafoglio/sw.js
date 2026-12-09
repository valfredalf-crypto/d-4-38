import {SNAPSHOT_KIND,decodeSnapshotMessage,safeNotification} from './snapshot.mjs';
import {saveSnapshot,saveAlert} from './storage.mjs';
const STATIC='tr-portafoglio-shell-20261209-v2';
const ASSETS=['./','app.mjs','styles.css','snapshot.mjs','storage.mjs','manifest.webmanifest','icona-192.png','icona-512.png'];
self.addEventListener('install',e=>e.waitUntil((async()=>{const c=await caches.open(STATIC);await c.addAll(ASSETS);await self.skipWaiting();})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k.startsWith('tr-portafoglio-shell-') && k!==STATIC)await caches.delete(k);await self.clients.claim();})()));
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url),scope=new URL(self.registration.scope);
  if(e.request.method!=='GET' || url.origin!==scope.origin || !url.pathname.startsWith(scope.pathname))return;
  if(url.pathname.endsWith('chiave.json'))return;
  e.respondWith((async()=>{try{const r=await fetch(e.request);if(r.ok && !url.search){const c=await caches.open(STATIC);await c.put(e.request,r.clone());}return r;}catch{const c=await caches.open(STATIC);return await c.match(e.request,{ignoreSearch:true}) || await c.match('./');}})());
});
self.addEventListener('push',e=>{
  let raw={};try{raw=e.data?.json() || {};}catch{raw={title:'TR Portafoglio',body:e.data?.text() || ''};}
  const structured=raw.kind===SNAPSHOT_KIND;
  const item=safeNotification(structured?{title:'Portafoglio aggiornato',body:'Apri l’app per dati, avvisi e scenari di riallocazione.',tag:'tr-mobile-sync',at:raw.at}:raw);
  // iOS requires a visible notification; confidential amounts stay in the app.
  const show=self.registration.showNotification(item.title,{body:item.body.slice(0,500),tag:item.tag || undefined,icon:'icona-192.png',badge:'icona-192.png',data:{at:item.at,tab:structured?'portfolio':'alerts'}});
  const store=(async()=>{
    try{
      let updated=false;
      if(structured)updated=await saveSnapshot(await decodeSnapshotMessage(raw));else await saveAlert(item);
      const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
      for(const c of clients)if(c.url.startsWith(self.registration.scope))c.postMessage({type:structured?'snapshot':'nuovo',updated,item:structured?null:item});
    }catch(error){await saveAlert({title:'Sincronizzazione non completata',body:String(error.message || error),tag:'tr-mobile-sync-error',at:Date.now()});}
  })();
  e.waitUntil(Promise.all([show,store]));
});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil((async()=>{const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});const c=clients.find(c=>c.url.startsWith(self.registration.scope));const tab=e.notification.data?.tab || 'alerts';if(c){await c.focus();c.postMessage({type:'apri',tab});}else await self.clients.openWindow('./?tab='+encodeURIComponent(tab));})());});
