// Avvisi portafoglio: service worker dell'app per iPhone.
// Riceve gli avvisi dal PC (notifiche web push cifrate), li conserva su questo telefono e li mostra come notifica.
// Nel repository c'è solo il codice: i testi degli avvisi arrivano solo con le notifiche.
const VERSIONE = 'avvisi-shell-20261213-1';
const DATI = 'avvisi-dati';
const FILE = ['./', 'index.html', 'manifest.webmanifest', 'icona-180.png', 'icona-192.png', 'icona-512.png'];
const MASSIMO = 100; // come la pagina «Avvisi portafoglio» su Artefatti: gli ultimi 100
const LINK_OK = /^https:\/\/claude\.ai\/artifact\/[A-Za-z0-9_-]{8,64}(?:#[A-Za-z0-9-]{1,140})?$/;
const TAG_OK = /^avviso-[0-9a-f]{16}$/;
const SEZIONI = ['cali', 'riallocazioni', 'report'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSIONE).then((c) => Promise.allSettled(FILE.map((f) => c.add(new Request(f, { cache: 'reload' }))))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('avvisi-shell-') && k !== VERSIONE) await caches.delete(k);
    await self.clients.claim();
  })());
});
// pagina e icone: prima la rete (versione aggiornata), senza rete la copia salvata
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    try {
      const r = await fetch(req);
      if (r.ok && (req.mode === 'navigate' || FILE.some((f) => req.url === new URL(f, self.registration.scope).href))) {
        const c = await caches.open(VERSIONE);
        await c.put(req.mode === 'navigate' ? new URL('./', self.registration.scope).href : req, r.clone());
      }
      return r;
    } catch (err) {
      const c = await caches.open(VERSIONE);
      return (await c.match(req.mode === 'navigate' ? new URL('./', self.registration.scope).href : req)) || Response.error();
    }
  })());
});

const testo = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice(0, n);
async function leggi(nome, vuoto) {
  try { const r = await (await caches.open(DATI)).match(nome); return r ? await r.json() : vuoto; } catch { return vuoto; }
}
async function scrivi(nome, valore) {
  await (await caches.open(DATI)).put(nome, new Response(JSON.stringify(valore), { headers: { 'content-type': 'application/json' } }));
}

// un messaggio del PC diventa un avviso dell'app; null se non è valido
function avviso(m) {
  if (!m || typeof m !== 'object' || !TAG_OK.test(m.tag || '') || !Number.isFinite(m.at)) return null;
  const link = typeof m.link === 'string' && LINK_OK.test(m.link) ? m.link : null;
  return {
    tag: m.tag,
    at: m.at,
    ricevuto: Date.now(),
    sezione: SEZIONI.includes(m.sezione) ? m.sezione : null,
    link,
    titolo: testo(m.detail?.title || m.title, 200),
    riassunto: testo(m.body, 400),
    testo: testo(m.detail?.body || m.body, 2400),
  };
}

self.addEventListener('push', (e) => {
  let m = null;
  try { m = e.data ? e.data.json() : null; } catch { m = null; }
  const a = avviso(m);
  e.waitUntil((async () => {
    if (a) {
      const lista = await leggi('avvisi.json', []);
      const nuova = [a, ...lista.filter((x) => x && x.tag !== a.tag)].sort((x, y) => y.at - x.at).slice(0, MASSIMO);
      await scrivi('avvisi.json', nuova);
      const stato = await leggi('stato.json', {});
      const nonLetti = Math.min(99, (stato.nonLetti || 0) + 1);
      await scrivi('stato.json', { ...stato, nonLetti, ultimo: a.ricevuto });
      try { await self.navigator.setAppBadge?.(nonLetti); } catch { /* badge non supportato */ }
      for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ tipo: 'nuovo', tag: a.tag });
    }
    // su iPhone ogni notifica ricevuta va mostrata
    await self.registration.showNotification(a ? testo(m.title, 120) || 'Avvisi portafoglio' : 'Avvisi portafoglio', {
      body: a ? testo(m.body, 300) || a.titolo : 'Nuovo messaggio dal PC: apri l’app.',
      tag: a ? a.tag : 'avviso-generico',
      icon: 'icona-192.png',
      badge: 'icona-192.png',
      data: { tag: a ? a.tag : null },
    });
  })());
});

// tocco sulla notifica: l'app si apre sull'avviso
self.addEventListener('notificationclick', (e) => {
  const tag = e.notification.data?.tag;
  e.notification.close();
  const url = new URL(tag ? './?a=' + encodeURIComponent(tag) : './', self.registration.scope).href;
  e.waitUntil((async () => {
    const lista = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => c.url.startsWith(self.registration.scope));
    const c = lista[0];
    if (c) {
      const w = await c.focus().catch(() => null);
      (w || c).postMessage({ tipo: 'apri', tag });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
