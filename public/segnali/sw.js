// TR Segnali è dismessa dal 13/12/2026. Questo service worker sostituisce quello dell'app:
// toglie l'iscrizione alle notifiche di questo telefono e poi si rimuove. I dati salvati restano dove sono
// (spariscono togliendo l'icona dalla schermata Home). Gli avvisi del portafoglio arrivano all'app «Avvisi portafoglio».
const NUOVA_APP = 'https://valfredalf-crypto.github.io/d-4-38/avvisi/';

async function dismetti() {
  try {
    const s = await self.registration.pushManager.getSubscription();
    if (s) await s.unsubscribe();
  } catch { /* iscrizione già tolta */ }
  try { await self.registration.unregister(); } catch { /* già rimosso */ }
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(dismetti()));
// nessuna gestione delle pagine: arrivano sempre dalla rete, cioè l'avviso di dismissione

// una notifica partita prima della dismissione va comunque mostrata (iPhone): rimanda alla nuova app
self.addEventListener('push', (e) => {
  e.waitUntil(self.registration.showNotification('TR Segnali è dismessa', {
    body: 'Gli avvisi del portafoglio arrivano all\u2019app «Avvisi portafoglio». Tocca per aprirla.',
    tag: 'tr-segnali-dismessa',
    data: { url: NUOVA_APP },
  }).then(dismetti));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.openWindow(NUOVA_APP));
});
