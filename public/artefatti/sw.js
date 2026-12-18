// Artefatti IBKR: tiene sul telefono la pagina e le icone, così l'app si apre anche senza rete.
// I dati non passano di qui: li legge la pagina dal PC e ne conserva l'ultima copia.
const VERSIONE = 'artefatti-shell-20261218-1';
const FILE = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icona-180.png', 'icona-192.png', 'icona-512.png'];
const CASA = () => new URL('./', self.registration.scope).href;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSIONE).then((c) => c.addAll(FILE.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('artefatti-shell-') && k !== VERSIONE) await caches.delete(k);
    await self.clients.claim();
  })());
});
// prima la rete (versione aggiornata), senza rete la copia salvata
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
  const chiave = req.mode === 'navigate' ? CASA() : req;
  e.respondWith((async () => {
    const c = await caches.open(VERSIONE);
    try {
      const r = await fetch(req);
      if (r.ok && (req.mode === 'navigate' || FILE.some((f) => req.url === new URL(f, self.registration.scope).href))) await c.put(chiave, r.clone());
      return r;
    } catch (err) { return (await c.match(chiave)) || Response.error(); }
  })());
});
