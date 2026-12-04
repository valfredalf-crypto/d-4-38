// Service worker dell'app «TR Segnali»: riceve le notifiche push spedite dal PC (scripts/segnali.js), le mostra e le
// conserva in un piccolo archivio locale che la pagina legge per l'elenco dei segnali ricevuti.
const STORE = 'tr-segnali';
const KEY = 'storico.json';
const MAX = 500;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

async function remember(item) {
  const cache = await caches.open(STORE);
  const old = await cache.match(KEY).then((r) => (r ? r.json() : [])).catch(() => []);
  const list = [item, ...old].slice(0, MAX);
  await cache.put(KEY, new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }));
  for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'segnale' });
}

self.addEventListener('push', (e) => {
  let m = {};
  try {
    m = e.data ? e.data.json() : {};
  } catch {
    m = { title: 'TR Segnali', body: e.data ? e.data.text() : '' };
  }
  const title = m.title || 'TR Segnali';
  const item = { kind: m.kind || 'info', cat: m.cat || null, title, body: m.body || '', isin: m.isin || null, at: m.at || Date.now() };
  e.waitUntil(
    Promise.all([
      remember(item),
      self.registration.showNotification(title, { body: item.body, tag: m.tag || undefined, icon: 'icona-192.png', badge: 'icona-192.png', vibrate: [200, 100, 200], requireInteraction: m.kind === 'buy' || m.kind === 'sell', data: { url: m.url || './' } }),
    ]),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) if (c.url.includes('/segnali') && 'focus' in c) return c.focus();
      return self.clients.openWindow('./');
    }),
  );
});
