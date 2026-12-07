// TR Portafoglio: riceve solo gli avvisi del portafoglio spediti dal PC (estensione Trade Republic Screener).
// Ogni avviso resta sul telefono 30 giorni (cache 'tr-portafoglio'), nient'altro esce dal telefono.
const CACHE = 'tr-portafoglio';
const KEY = 'storico.json';
const DAYS = 30;
const MAX = 400;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

async function load() {
  try { const c = await caches.open(CACHE); const r = await c.match(KEY); return r ? await r.json() : []; } catch { return []; }
}
async function save(list) {
  const c = await caches.open(CACHE);
  await c.put(KEY, new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }));
}

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { title: 'TR Portafoglio', body: e.data ? e.data.text() : '' }; }
  const item = { title: String(m.title || 'TR Portafoglio'), body: String(m.body || ''), tag: m.tag || null, at: Number(m.at) || Date.now() };
  // iPhone: la notifica va mostrata SUBITO (in parallelo all'archivio), altrimenti iOS la considera una push silenziosa e la scarta
  const show = self.registration.showNotification(item.title, { body: item.body.slice(0, 500), tag: item.tag || undefined, icon: 'icona-192.png', badge: 'icona-192.png', data: { at: item.at } });
  const store = (async () => {
    try {
      const old = await load();
      const from = Date.now() - DAYS * 86400e3;
      await save([item, ...old.filter((i) => i.at >= from && i.at !== item.at)].slice(0, MAX));
      const cl = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of cl) c.postMessage({ type: 'nuovo', item });
    } catch { /* archivio non disponibile: la notifica si mostra comunque */ }
  })();
  e.waitUntil(Promise.all([show, store]));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const at = e.notification.data && e.notification.data.at;
  e.waitUntil((async () => {
    const cl = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (cl.length) {
      const c = cl[0];
      await c.focus();
      const list = await load();
      c.postMessage({ type: 'apri', item: list.find((i) => i.at === at) || null });
      return;
    }
    await self.clients.openWindow('./' + (at ? '?n=' + at : ''));
  })());
});
