// Salvataggio permanente delle impostazioni dello screener (ordinamento, filtri, orizzonte) nell'account Google
// (chrome.storage.sync): su un PC nuovo o dopo la perdita dei dati del browser vengono ripristinate da sole.
// Gira nel mondo isolato dell'estensione, che condivide il localStorage della pagina Trade Republic.
// Una voce per screener (limite Chrome: 8 KB a voce, 100 KB in tutto).
(() => {
  if (window.__trsortBridge) return;
  window.__trsortBridge = true;

  // Sempre tema chiaro (sfondo bianco), anche nell'app desktop: Trade Republic usa html[data-theme="dark"|"light"].
  // Si imposta subito (document_start, niente lampo scuro) e si ripristina se l'app lo rimette scuro.
  const LIGHT = () => { const h = document.documentElement; if (h && h.getAttribute('data-theme') !== 'light') h.setAttribute('data-theme', 'light'); };
  LIGHT();
  try { new MutationObserver(LIGHT).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); } catch (e) { /* riprova sotto */ }
  addEventListener('DOMContentLoaded', LIGHT);
  setInterval(LIGHT, 2000);
  const KEY_RE = /^trsort\.(sel\.h|lastUrl|scrTab|expand|(?:w-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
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

  // Avvisi portafoglio: content.js (pagina) -> qui -> bg.js -> host locale it.trsort.push (push app TR Segnali).
  addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const p = ev.data && ev.data.__trsortPush;
    if (!p || typeof p.title !== 'string' || typeof p.body !== 'string') return;
    const msg = { push: { title: p.title.slice(0, 120), body: p.body.slice(0, 2300), tag: String(p.tag || 'tr-portafoglio').replace(/[^\w-]/g, '').slice(0, 60) } };
    try {
      chrome.runtime.sendMessage(msg, (r) => {
        const e = chrome.runtime.lastError;
        try { localStorage.setItem('trsort.pfpush', JSON.stringify({ t: Date.now(), tag: msg.push.tag, ok: !e && !!(r && r.ok), info: e ? e.message : r && (r.out || r.err) })); } catch (x) { /* spazio pieno */ }
      });
    } catch (e) { /* estensione ricaricata: la pagina va ricaricata */ }
  });

  // Stato dell'app (accesso richiesto / dati aggiornati) all'host locale: il watchdog lo legge anche quando il titolo
  // della finestra PWA mostra solo il nome dell'app. Subito se cambia, altrimenti ogni 2 minuti.
  let stSent = '', stAt = 0;
  setInterval(() => {
    const t = document.title || '';
    if (!/Trade Republic/.test(t) || (t === stSent && Date.now() - stAt < 120000)) return;
    stSent = t; stAt = Date.now();
    try { chrome.runtime.sendMessage({ stato: t.slice(0, 200) }, () => { void chrome.runtime.lastError; }); } catch (e) { /* estensione ricaricata */ }
  }, 15000);

  // Verifica automatica (ogni 30 min, content.js) -> bg.js -> host locale: log su disco e Drive, notifica se ci sono errori
  addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const t = ev.data && ev.data.__trsortTest;
    if (!t || typeof t !== 'object' || !Array.isArray(t.checks)) return;
    try { chrome.runtime.sendMessage({ test: Object.assign({}, t, { checks: t.checks.slice(0, 60) }) }, () => { void chrome.runtime.lastError; }); } catch (e) { /* estensione ricaricata */ }
  });

  // Dati ETF per la verifica a parte (content.js) -> bg.js -> host locale: file dati-etf.json solo sul PC
  addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data && ev.data.__trsortDati;
    if (!d || !Array.isArray(d.righe)) return;
    try { chrome.runtime.sendMessage({ dati: d }, () => { void chrome.runtime.lastError; }); } catch (e) { /* estensione ricaricata */ }
  });

  // Dati esterni validati (content.js) -> bg.js -> host locale -> risposta alla pagina (utente 8/12/2026 sera)
  addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const q = ev.data && ev.data.__trsortEsterni;
    if (!q || typeof q !== 'object') return;
    const msg = { esterni: { chiedi: Array.isArray(q.chiedi) ? q.chiedi.slice(0, 5000) : [], leggi: Array.isArray(q.leggi) ? q.leggi.slice(0, 600) : [] } };
    const fine = (r) => { try { window.postMessage({ __trsortEsterniR: { id: q.id, r } }, location.origin); } catch (e) { /* pagina chiusa */ } };
    try { chrome.runtime.sendMessage(msg, (r) => { const e = chrome.runtime.lastError; fine(e ? { ok: false, err: e.message } : r || null); }); } catch (e) { fine({ ok: false, err: 'estensione ricaricata' }); }
  });

  // Registro prezzi TR e classifiche «Rialzi recenti» (content.js, ogni 2 minuti) -> bg.js -> host locale: file solo sul PC
  addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const p = ev.data && ev.data.__trsortPrezzi;
    if (!p || typeof p !== 'object' || !Array.isArray(p.c)) return;
    try { chrome.runtime.sendMessage({ prezzi: { t: p.t, c: p.c.slice(0, 40000), vg: p.vg || null, classifiche: p.classifiche || null, aperto: !!p.aperto } }, () => { void chrome.runtime.lastError; }); } catch (e) { /* estensione ricaricata */ }
  });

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
