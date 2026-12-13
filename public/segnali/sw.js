import {decorateObservedAlert} from './observed-action.mjs';
import {TRANSFER_KIND,SNAPSHOT_KIND,decodeSnapshotMessage,decodeGzipJSON,safeNotification} from './mobile/snapshot.mjs?v=transfer1';
import {getSnapshot,saveSnapshot,saveAlert,receiveTransfer,receiveReportTransfer,getReportData} from './mobile/storage.mjs?v=report-import4';
import {REPORT_TRANSFER_KIND} from './mobile/report-transfer.mjs';
// Scoped routing and signed account balance, 20261209.2. Artifact links for portfolio alerts, 20261213.1.
// Service worker dell'app «TR Segnali»: riceve le notifiche push spedite dal PC (scripts/segnali.js), le mostra e le
// conserva in un piccolo archivio locale che la pagina legge per l'elenco dei segnali ricevuti.
const STORE = 'tr-segnali';
const KEY = 'storico.json';
const MAX = 500;
let archiveQueue = Promise.resolve();
let receiptQueue = Promise.resolve();

function queueArchive(item) {
  const operation = archiveQueue.then(() => remember(item));
  archiveQueue = operation.catch(() => {});
  return operation;
}

function trackSystemNotification(title, options) {
  const receivedAt = Date.now();
  function record(accepted) {
    const receipt = {receivedAt, accepted};
    receiptQueue = receiptQueue.catch(() => {}).then(async () => {
      const cache = await caches.open(STORE);
      const old = await cache.match('ricezione.json').then(r => r?.json()).catch(() => null);
      if (old?.receivedAt > receivedAt) return;
      await cache.put('ricezione.json', new Response(JSON.stringify(receipt)));
      const clients = await self.clients.matchAll({type:'window', includeUncontrolled:true});
      for (const c of clients) if (c.url.startsWith(self.registration.scope)) c.postMessage({type:'ricezione', receipt});
    });
    return receiptQueue.catch(() => {});
  }
  return self.registration.showNotification(title, options).then(
    () => record(true),
    async err => { await record(false); throw err; }
  );
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Inizio della seduta di borsa in corso o dell'ultima: lunedì–venerdì alle 06:00 UTC (stessa regola di js/signals.js e della pagina)
function sessionStart(now = Date.now()) {
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 6);
  if (t > now) t -= 86400e3;
  while ([0, 6].includes(new Date(t).getUTCDay())) t -= 86400e3;
  return t;
}

// Una notifica resta fino all'inizio della prossima seduta di borsa, o finché non ne arriva un'altra sullo stesso strumento
async function remember(item) {
  const cache = await caches.open(STORE);
  const old = await cache.match(KEY).then((r) => (r ? r.json() : [])).catch(() => []);
  const from = sessionStart();
  const same = (i) => (item.kind==='portfolio_review' && i.tag===item.tag) || item.symbol && (i.symbol === item.symbol || (!i.symbol && item.isin && i.isin === item.isin));
  // le notifiche Trade Republic (src 'tr', sezione a parte nella pagina) restano 7 giorni
  const isTR = (i) => i.src === 'tr' || /^\S*\s*(Trade Republic|TR Screener|Portafoglio|Avvisi portafoglio|Telefono registrato)/.test(String(i.title || ''));
  // gli avvisi del portafoglio (scheda «Avvisi portafoglio», come la pagina su Artefatti) restano 30 giorni
  const isAv = (i) => /^tr-artefatti-[0-9a-f]{16}$/.test(i.tag || '');
  const keep = (i) => (isAv(i) ? i.at >= Date.now() - 30 * 86400e3 : isTR(i) ? i.at >= Date.now() - 7 * 86400e3 : i.at >= from);
  const list = [item, ...old.filter((i) => keep(i) && !same(i))].slice(0, MAX);
  await cache.put(KEY, new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }));
  // app aperta in primo piano: iOS non mostra il banner di sistema, quindi la pagina mostra il suo avviso
  for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) if (c.url.startsWith(self.registration.scope)) c.postMessage({ type: 'segnale', item });
}

// Link degli avvisi del portafoglio: solo la pagina o il report su Artefatti Claude, con al massimo un'ancora #nome
const ARTIFACT_LINK = /^https:\/\/claude\.ai\/artifact\/[A-Za-z0-9_-]{8,64}(?:#[A-Za-z0-9-]{1,140})?$/;
function artifactLink(value) { return typeof value === 'string' && ARTIFACT_LINK.test(value) ? value : null; }

self.addEventListener('push', (e) => {
  let m = {};
  try {
    m = e.data ? e.data.json() : {};
  } catch {
    m = { title: 'TR Segnali', body: e.data ? e.data.text() : '' };
  }
  if(m.kind===REPORT_TRANSFER_KIND){
    const tag='tr-report-full-'+m.reportAt,title='TR Segnali · Rapporto completo';
    const show=trackSystemNotification(title,{body:'Il rapporto e i dati disponibili vengono importati automaticamente.',tag,renotify:false,
      icon:'icona-192.png',badge:'icona-192.png',data:{kind:'portfolio_review',at:m.reportAt}});
    const store=(async()=>{
      try{
        const result=await receiveReportTransfer(m);
        if(result.updated){
          const full=(await getReportData()).report;
          if(full)await queueArchive({kind:'portfolio_review',src:'tr',tag:'tr-review-'+full.report.slotAt,title:'Rapporto completo importato automaticamente',body:full.report.text,at:full.report.asOf});
        }
        for(const c of await self.clients.matchAll({type:'window',includeUncontrolled:true}))if(c.url.startsWith(self.registration.scope))
          c.postMessage({type:result.pending?'report-pending':'portfolio-review',...result});
      }catch(error){
        await saveAlert({title:'Rapporto non importato',body:String(error.message||error),at:Date.now()}).catch(()=>{});
        for(const c of await self.clients.matchAll({type:'window',includeUncontrolled:true}))if(c.url.startsWith(self.registration.scope))c.postMessage({type:'report-error'});
      }
    })();
    e.waitUntil(Promise.all([show,store]));return;
  }
  if(m.kind==='tr-portfolio-review-v1'){
    const now=Date.now(),slot=m.slotAt;
    if(!Number.isSafeInteger(slot)||slot<1e12||slot%1800000!==0||!Number.isSafeInteger(m.at)||
       m.at<slot||m.at>=slot+1800000||m.at>now+120000)return;
    const tag='tr-review-'+slot,title='Revisione del portafoglio',body='Apri TR Segnali per leggere il rapporto.';
    const store=(async()=>{
      let text;
      try{
        const data=await decodeGzipJSON(m,m.kind,60000);
        if(typeof data?.body!=='string' || !Number.isInteger(data.positionsTotal) || data.positionsTotal<0 ||
           data.positionsTotal>500 || !Number.isInteger(data.positionsIncluded) || data.positionsIncluded<0 ||
           data.positionsIncluded>data.positionsTotal)throw Error('Rapporto non valido');
        text=data.body;
      }catch{text='Revisione ricevuta senza dettaglio leggibile. Il rapporto completo è conservato sul PC.';}
      const item={kind:'portfolio_review',src:'tr',tag,title,body:text,at:m.at};
      await Promise.allSettled([queueArchive(item),saveAlert(item)]);
      const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
      for(const client of clients)if(client.url.startsWith(self.registration.scope))client.postMessage({type:'portfolio-review'});
    })();
    const show=trackSystemNotification(title,{body,tag,icon:'icona-192.png',badge:'icona-192.png',data:{kind:'portfolio_review',at:m.at}});
    e.waitUntil(Promise.all([show,store]));return;
  }
  if(m.kind===SNAPSHOT_KIND || m.kind===TRANSFER_KIND){
    const title='TR Segnali · Sincronizzazione portafoglio',tag='tr-mobile-sync';
    const at=Number.isSafeInteger(m.at)?m.at:Date.now();
    const show=trackSystemNotification(title,{body:'Apri l’app per consultare i dati ricevuti dal PC.',tag,renotify:false,
      icon:'icona-192.png',badge:'icona-192.png',data:{kind:'portfolio_snapshot',at,...(m.kind===TRANSFER_KIND?{transferId:m.id}:{})}});
    const notify=async message=>{for(const c of await self.clients.matchAll({type:'window',includeUncontrolled:true}))if(c.url.startsWith(self.registration.scope))c.postMessage(message);};
    const store=(async()=>{
      try{
        let result;
        if(m.kind===TRANSFER_KIND)result=await receiveTransfer(m);
        else{
          const s=await decodeSnapshotMessage(m);
          if(s.coverage?.transferPending){
            result=await receiveTransfer({kind:TRANSFER_KIND,id:s.id,at:s.generatedAt,sourceAt:s.source.collectedAt,
              sha256:s.coverage.transferPending,count:s.coverage.transferExpected},{preview:true});
          }else result={updated:await saveSnapshot(s)};
        }
        if(result.pending)await notify({type:'snapshot-pending',...result.pending});
        else if(result.updated)await notify({type:'snapshot',updated:true});
      }catch(error){
        await saveAlert({title:'Sincronizzazione non completata',body:String(error.message||error),at:Date.now()}).catch(()=>{});
        await notify({type:'snapshot-error'});
      }
    })();
    e.waitUntil(Promise.all([show,store]));return;
  }
  const original = m.detail && typeof m.detail.title==='string' && typeof m.detail.body==='string' ? {...m,title:m.detail.title,body:m.detail.body,action:m.detail.action,actionVersion:m.detail.actionVersion,alternative:m.detail.alternative} : m;
  const notice=decorateObservedAlert(original);
  const title = notice.title || 'TR Segnali';
  // Avvisi del portafoglio: link alla sezione completa su Artefatti Claude (solo indirizzi claude.ai/artifact)
  const link = artifactLink(m.link);
  const sezione = link && ['cali', 'riallocazioni', 'report'].includes(m.sezione) ? m.sezione : null;
  const item = { ...(link ? {link} : {}), ...(sezione ? {sezione} : {}), kind: m.kind || 'info', cat: m.cat || null, symbol: m.symbol || null, title, body: notice.body || '', action:notice.action || null, actionReason:notice.actionReason || null, actionVersion:notice.actionVersion || null, ...(notice.alternative?{alternative:notice.alternative}:{}), isin: m.isin || null, at: m.at || Date.now(), tag: m.tag || null, src: m.src || (/^tr-/.test(String(m.tag || '')) ? 'tr' : null) };
  // sul telefono: stessa etichetta per lo stesso strumento (la nuova sostituisce la vecchia); quelle delle sedute passate si chiudono
  const closeOld = async () => {
    try {
      const from = sessionStart();
      for (const n of await self.registration.getNotifications()) if (n.data?.at < from) n.close();
    } catch { /* elenco delle notifiche non disponibile su questo telefono */ }
  };
  e.waitUntil(
    Promise.all([
      Promise.allSettled([queueArchive(item), saveAlert(item), closeOld()]),
      trackSystemNotification(link ? String(m.title || title).slice(0, 120) : item.src === 'tr' && !String(item.tag || '').startsWith('tr-notifiche-test') ? (notice.lockscreenTitle || 'TR Segnali · Nuovo avviso') : title, { body: link ? String(m.body || '').slice(0, 300) : item.src === 'tr' && !String(item.tag || '').startsWith('tr-notifiche-test') ? (notice.lockscreenBody || 'Apri TR Segnali per leggere i dettagli.') : item.body, tag: m.tag || undefined, icon: 'icona-192.png', badge: 'icona-192.png', vibrate: [200, 100, 200], requireInteraction: m.kind === 'buy' || m.kind === 'sell', data: { url: new URL('./', self.registration.scope).href, at: item.at, ...(link ? {link} : {}) } }),
    ]),
  );
});

// Tocco sulla notifica: apre TR Segnali e la mostra anche dentro l'app (riquadro in alto con «Apri Trade Republic»)
async function portfolioNotificationTab(notification){
  if(notification.data?.kind==='portfolio_review'||/^tr-review-\d{13}$/.test(notification.tag||''))return 'reallocate';
  let timer;
  try{
    const current=await Promise.race([getSnapshot(),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1000);})]);
    const data=notification.data;
    if(current?.generatedAt===data.at && !current.coverage?.transferPending && (!data.transferId||current.id===data.transferId) &&
       (current.reallocation?.scenarioCoverage || current.reallocation?.byPosition?.length || current.reallocation?.proposals?.length))return 'reallocate';
  }catch{/* A pending or unreadable snapshot still opens the portfolio and its transfer status. */}
  finally{clearTimeout(timer);}
  return 'portfolio';
}
async function openPortfolioNotification(notification){
  const scope=self.registration.scope,base=new URL('mobile/',scope),tab=await portfolioNotificationTab(notification);
  const target=new URL(base);if(tab!=='portfolio')target.searchParams.set('tab',tab);
  const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const panel=clients.find(c=>c.url.startsWith(base.href));
  if(panel){
    if(tab==='reallocate' && typeof panel.navigate==='function'){
      const updated=await panel.navigate(target.href).catch(()=>null);
      if(updated){await updated.focus().catch(()=>{});return updated;}
    }
    const focused=await panel.focus().catch(()=>null);
    if(focused){focused.postMessage({type:'apri',tab});return focused;}
  }
  const home=clients.find(c=>c.url.startsWith(scope)&&typeof c.navigate==='function');
  if(home){
    const moved=await home.navigate(target.href).catch(()=>null);
    if(moved){await moved.focus().catch(()=>{});return moved;}
  }
  return self.clients.openWindow(target.href);
}
self.addEventListener('notificationclick', (e) => {
  const n=e.notification;
  if(['portfolio_snapshot','portfolio_review'].includes(n.data?.kind)||/^tr-review-\d{13}$/.test(n.tag||'')){
    n.close();e.waitUntil(openPortfolioNotification(n));return;
  }
  const link = artifactLink(n.data?.link);
  let item = { title: n.title, body: n.body, at: n.data?.at || Date.now(), ...(n.tag ? { tag: n.tag } : {}), ...(link ? { src: 'tr', link } : {}) };
  n.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (list) => {
      // avvisi diversi possono avere la stessa ora: si cerca per ora ed etichetta, poi solo per ora
      try { const r = await (await caches.open(STORE)).match(KEY); const saved = r ? await r.json() : []; item = (n.tag && saved.find(x => x.at === item.at && x.tag === n.tag)) || (!link && saved.find(x => x.at === item.at)) || item; } catch { /* Notification remains usable if local cache is unavailable. */ }
      if (link && !artifactLink(item.link)) item = { ...item, link };
      const target = new URL('./?n=' + item.at + (n.tag ? '&t=' + encodeURIComponent(n.tag) : ''), self.registration.scope).href;
      const home = (u) => { const x = new URL(u); return x.origin + x.pathname === self.registration.scope || x.origin + x.pathname === self.registration.scope + 'index.html'; };
      // Solo finestre appartenenti a TR Segnali; mai altre app dello stesso dominio.
      const mine = list.filter((x) => x.url.startsWith(self.registration.scope) && 'focus' in x);
      const c = mine.find((x) => home(x.url)) || mine[0];
      // avvisi con link: se è aperta solo un'altra pagina dell'app (pannello Portafoglio), si porta alla pagina principale
      if (c && link && !home(c.url) && 'navigate' in c) {
        const w = await c.focus().catch(() => null);
        return (w || c).navigate(target).catch(() => self.clients.openWindow(target));
      }
      if (c) {
        const w = await c.focus().catch(() => null);
        (w || c).postMessage({ type: 'apri', item });
        return w;
      }
      return self.clients.openWindow(target);
    }),
  );
});


const SHELL='tr-segnali-shell-20261213-artefatti2';
const ASSETS=['./','observed-action.mjs','manifest.webmanifest','icona-192.png','icona-512.png','mobile/','mobile/app.mjs','mobile/import-portfolio.mjs','mobile/styles.css','mobile/snapshot.mjs','mobile/storage.mjs','mobile/report-transfer.mjs','mobile/balanced-plan.mjs'];
const RELEASE_ASSETS=['mobile/app.mjs?v=20261210-horizons1','mobile/storage.mjs?v=report-import4','mobile/snapshot.mjs?v=transfer1','mobile/import-portfolio.mjs?v=report-import4'];
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const cache=await caches.open(SHELL);
  await cache.addAll([...ASSETS,...RELEASE_ASSETS].map(url=>new Request(new URL(url,self.registration.scope),{cache:'reload'})));
})()));
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url),scope=new URL(self.registration.scope);
  if(e.request.method!=='GET'||url.origin!==scope.origin||!url.pathname.startsWith(scope.pathname))return;
  const relative=url.pathname.slice(scope.pathname.length),documentRequest=['','index.html','mobile/','mobile/index.html'].includes(relative);
  if(!documentRequest&&!ASSETS.includes(relative))return;
  const versioned=!!url.search&&!documentRequest;
  e.respondWith((async()=>{
    const cache=await caches.open(SHELL);
    try{
      const response=await fetch(e.request,documentRequest?{cache:'no-cache'}:undefined);
      if(response.ok && (!url.search||RELEASE_ASSETS.includes(relative+url.search)))await cache.put(e.request,response.clone());
      return response;
    }catch{
      const cached=await cache.match(e.request,{ignoreSearch:!versioned});
      return cached || new Response('Pagina non disponibile offline',{status:503});
    }
  })());
});

self.addEventListener('activate',e=>e.waitUntil((async()=>{try{const c=await caches.open(STORE),r=await c.match(KEY);if(!r)return;const items=await r.json();const updated=items.map(i=>({...i,...decorateObservedAlert(i),at:i.at}));if(JSON.stringify(items)!==JSON.stringify(updated))await c.put(KEY,new Response(JSON.stringify(updated),{headers:{'content-type':'application/json'}}));}catch{/* Preserve the existing archive if storage is unavailable. */}})()));
