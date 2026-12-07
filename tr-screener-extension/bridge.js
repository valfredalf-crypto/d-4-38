// Salvataggio permanente delle impostazioni dello screener (ordinamento, filtri, orizzonte) nell'account Google
// (chrome.storage.sync): su un PC nuovo o dopo la perdita dei dati del browser vengono ripristinate da sole.
// Gira nel mondo isolato dell'estensione, che condivide il localStorage della pagina Trade Republic.
// Una voce per screener (limite Chrome: 8 KB a voce, 100 KB in tutto).
(() => {
  if (window.__trsortBridge) return;
  window.__trsortBridge = true;
  const KEY_RE = /^trsort\.(sel\.h|lastUrl|scrTab|expand|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
  const sent = {};
  let ready = false;
  try {
    chrome.storage.sync.get(null, (all) => {
      for (const k in all || {}) {
        if (!KEY_RE.test(k) || typeof all[k] !== 'string') continue;
        sent[k] = all[k];
        if (localStorage.getItem(k) === null) localStorage.setItem(k, all[k]); // ripristino solo di quel che manca
      }
      ready = true;
      backup();
    });
  } catch (e) { /* storage non disponibile */ }
  function backup() {
    if (!ready) return;
    try {
      const out = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!KEY_RE.test(k)) continue;
        const v = localStorage.getItem(k);
        if (v !== sent[k] && v.length < 8000) out[k] = v;
      }
      if (!Object.keys(out).length) return;
      chrome.storage.sync.set(out, () => { if (!chrome.runtime.lastError) Object.assign(sent, out); });
    } catch (e) { /* estensione ricaricata: riprova al giro dopo */ }
  }
  setInterval(backup, 5000);
  addEventListener('visibilitychange', () => { if (document.hidden) backup(); });
  addEventListener('pagehide', backup);

  // App desktop (finestra PWA): all'apertura torna all'ultima pagina usata (bacheca e scheda), anche dopo l'accesso.
  // Vale solo per la prima pagina raggiunta in una nuova finestra: F5 e navigazione normale non vengono toccati.
  const isApp = matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: minimal-ui)').matches;
  if (isApp) {
    const LK = 'trsort.lastUrl';
    const noSave = (p) => p === '/' || /^\/(login|logout|register|signup)/.test(p);
    const check = () => {
      const p = location.pathname;
      if (/^\/login/.test(p)) return;
      if (!sessionStorage.getItem('trsort.restored')) {
        sessionStorage.setItem('trsort.restored', '1');
        const saved = localStorage.getItem(LK);
        if (saved && saved !== location.href && saved.indexOf(location.origin + '/') === 0) { location.replace(saved); return; }
      }
      if (!noSave(p)) { try { localStorage.setItem(LK, location.href); } catch (e) { /* spazio pieno */ } }
    };
    check();
    setInterval(check, 3000);
  }
})();
