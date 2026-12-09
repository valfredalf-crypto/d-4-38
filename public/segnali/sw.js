// Scoped routing version 20261209.
// Service worker dell'app «TR Segnali»: riceve le notifiche push spedite dal PC (scripts/segnali.js), le mostra e le
// conserva in un piccolo archivio locale che la pagina legge per l'elenco dei segnali ricevuti.
const STORE = 'tr-segnali';
const KEY = 'storico.json';
const MAX = 500;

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
  const same = (i) => item.symbol && (i.symbol === item.symbol || (!i.symbol && item.isin && i.isin === item.isin));
  // le notifiche Trade Republic (src 'tr', sezione a parte nella pagina) restano 7 giorni
  const isTR = (i) => i.src === 'tr' || /^\S*\s*(Trade Republic|TR Screener|Portafoglio|Avvisi portafoglio|Telefono registrato)/.test(String(i.title || ''));
  const keep = (i) => (isTR(i) ? i.at >= Date.now() - 7 * 86400e3 : i.at >= from);
  const list = [item, ...old.filter((i) => keep(i) && !same(i))].slice(0, MAX);
  await cache.put(KEY, new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }));
  // app aperta in primo piano: iOS non mostra il banner di sistema, quindi la pagina mostra il suo avviso
  for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) if (c.url.startsWith(self.registration.scope)) c.postMessage({ type: 'segnale', item });
}

self.addEventListener('push', (e) => {
  let m = {};
  try {
    m = e.data ? e.data.json() : {};
  } catch {
    m = { title: 'TR Segnali', body: e.data ? e.data.text() : '' };
  }
  const title = m.title || 'TR Segnali';
  const item = { kind: m.kind || 'info', cat: m.cat || null, symbol: m.symbol || null, title, body: m.body || '', isin: m.isin || null, at: m.at || Date.now(), tag: m.tag || null, src: m.src || (/^tr-/.test(String(m.tag || '')) ? 'tr' : null) };
  // sul telefono: stessa etichetta per lo stesso strumento (la nuova sostituisce la vecchia); quelle delle sedute passate si chiudono
  const closeOld = async () => {
    try {
      const from = sessionStart();
      for (const n of await self.registration.getNotifications()) if (n.data?.at < from) n.close();
    } catch { /* elenco delle notifiche non disponibile su questo telefono */ }
  };
  e.waitUntil(
    Promise.all([
      remember(item),
      closeOld(),
      self.registration.showNotification(title, { body: item.body, tag: m.tag || undefined, icon: 'icona-192.png', badge: 'icona-192.png', vibrate: [200, 100, 200], requireInteraction: m.kind === 'buy' || m.kind === 'sell', data: { url: new URL('./', self.registration.scope).href, at: item.at } }),
    ]),
  );
});

// Tocco sulla notifica: apre TR Segnali e la mostra anche dentro l'app (riquadro in alto con «Apri Trade Republic»)
self.addEventListener('notificationclick', (e) => {
  const n = e.notification;
  const item = { title: n.title, body: n.body, at: n.data?.at || Date.now() };
  n.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (list) => {
      // Solo finestre appartenenti a TR Segnali; mai altre app dello stesso dominio.
      const c = list.find((x) => x.url.startsWith(self.registration.scope) && 'focus' in x);
      if (c) {
        const w = await c.focus().catch(() => null);
        (w || c).postMessage({ type: 'apri', item });
        return w;
      }
      return self.clients.openWindow('./?n=' + item.at);
    }),
  );
});

