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

  // Dedicated export protocol; bounded UTF-8 chunks fit native messaging even for the full universe.
  async function completeScreenerExportBridge(d) {
    const send = (payload) => new Promise((resolve) => {
      try { chrome.runtime.sendMessage({ dati: payload }, (r) => { const e = chrome.runtime.lastError; resolve(e ? { ok: false, err: e.message } : r || { ok: false, err: 'Host locale senza risposta' }); }); }
      catch (e) { resolve({ ok: false, err: String(e && e.message || e) }); }
    });
    const base = { kind: 'complete-screener-export', id: d.id };
    const progress = (phase, rows) => window.postMessage({ __trsortDatiR: { id: d.id, progress: { phase, rows, total: d.righe.length } } }, location.origin);
    let ack = await send({ ...base, phase: 'begin', expectedRows: d.righe.length, metadata: d.metadata });
    if (!ack.ok) return ack;
    progress('begin', 0);
    const enc = new TextEncoder(); let index = 0, rows = [], bytes = 2, acknowledgedRows = 0;
    const flush = async () => {
      const r = await send({ ...base, phase: 'chunk', index, righe: rows });
      if (r.ok) { acknowledgedRows += rows.length; index++; rows = []; bytes = 2; progress('chunk', acknowledgedRows); }
      return r;
    };
    for (const row of d.righe) {
      const size = enc.encode(JSON.stringify(row)).length + 1;
      if (size > 850000) return { ok: false, err: 'Record troppo grande: ' + String(row && row.isin || '?') + '; esportazione non completata' };
      if (bytes + size > 850000 && rows.length) { ack = await flush(); if (!ack.ok) return ack; }
      rows.push(row); bytes += size;
    }
    if (rows.length) { ack = await flush(); if (!ack.ok) return ack; }
    progress('finish', acknowledgedRows);
    return send({ ...base, phase: 'finish', chunks: index });
  }

  // Dati ETF per la verifica a parte (content.js) -> bg.js -> host locale: file dati-etf.json solo sul PC
  addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data && ev.data.__trsortDati;
    if (!d || !Array.isArray(d.righe)) return;
    if (d.kind === 'complete-screener-export') {
      completeScreenerExportBridge(d).then((r) => window.postMessage({ __trsortDatiR: { id: d.id, r } }, location.origin), (e) => window.postMessage({ __trsortDatiR: { id: d.id, r: { ok: false, err: String(e && e.message || e) } } }, location.origin));
      return;
    }
    try { chrome.runtime.sendMessage({ dati: d }, () => { void chrome.runtime.lastError; }); } catch (e) { /* estensione ricaricata */ }
  });

  // Observed favorites use a separate bounded transaction. Raw JSON bytes are
  // split, never rows/strings truncated; the native host checks the full digest.
  async function favoritesObservedBridge(snapshot) {
    if (snapshot?.schema===1 && snapshot.kind==='favorites-observed-snapshot' && !snapshot.favoritesSource &&
        ['blocked_auth','source_unavailable'].includes(snapshot.sourceStatus)) {
      // Only diagnostic codes cross the page/extension boundary. Error text may
      // contain account details or a URL and must never enter a private report.
      let reason;
      if(snapshot.sourceStatus==='source_unavailable'){
        const raw=typeof snapshot.reason==='string'?snapshot.reason:'';
        const http=/^Preferiti (GET|POST|DELETE) HTTP ([1-5]\d\d)$/.exec(raw);
        const known={
          'Accesso richiesto o connessione nativa non disponibile':'native_connection_unavailable',
          'Failed to fetch':'network_request_failed',
          'Elenco nativo Preferiti non identificato':'favorites_list_unidentified',
          'Più elenchi Preferiti: identità ambigua':'ambiguous_favorites_lists',
          'Formato elenco Preferiti non verificato':'list_response_unverified',
          'Preferiti incompleti: continuazione nativa non verificata':'pagination_unverified',
          'Paginazione Preferiti ripetuta':'pagination_loop',
          'Conteggio Preferiti incoerente durante paginazione':'membership_count_mismatch',
          'Identità non leggibile nei Preferiti':'membership_identity_unreadable',
          'Elemento duplicato durante paginazione Preferiti':'duplicate_member',
          'Sessione cambiata durante la lettura dei Preferiti':'session_changed'
        };
        reason=http?'watchlist_'+http[1].toLowerCase()+'_http_'+http[2]:(Object.hasOwn(known,raw)?known[raw]:'source_error_unknown');
      }
      return new Promise(resolve=>{
        try{chrome.runtime.sendMessage({favoritesObserved:{id:'fav-'+crypto.randomUUID(),phase:'status',status:snapshot.sourceStatus,observedAt:snapshot.capturedAt,...(reason?{reason}:{})}},r=>{
          const error=chrome.runtime.lastError;resolve(error?{ok:false,err:error.message}:r||{ok:false,err:'favorites_native_no_response'});
        });}catch{resolve({ok:false,err:'favorites_extension_unavailable'});}
      });
    }
    if (!snapshot || snapshot.schema !== 1 || snapshot.kind !== 'favorites-observed-snapshot' ||
        !Array.isArray(snapshot.instruments) || !Array.isArray(snapshot.favoritesSource?.items) ||
        snapshot.instruments.length > 50000 || snapshot.favoritesSource.items.length > 50000)
      return {ok:false,err:'favorites_snapshot_incomplete',retainedLastValidSource:true};
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
    if (bytes.length > 24 * 1024 * 1024) return {ok:false,err:'favorites_snapshot_over_24_mib',retainedLastValidSource:true};
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const sha256 = [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
    const id = 'fav-' + crypto.randomUUID(), size = 540000, chunks = Math.ceil(bytes.length / size);
    const send = payload => new Promise(resolve => {
      try { chrome.runtime.sendMessage({favoritesObserved:{...payload,id}}, r => {
        const error=chrome.runtime.lastError; resolve(error?{ok:false,err:error.message}:r||{ok:false,err:'favorites_native_no_response'});
      }); } catch { resolve({ok:false,err:'favorites_extension_unavailable'}); }
    });
    let ack = await send({phase:'begin',expectedBytes:bytes.length,expectedChunks:chunks,expectedRows:snapshot.instruments.length,expectedMembers:snapshot.favoritesSource.items.length,sha256});
    if (!ack.ok) return ack;
    const failed = async r => { await send({phase:'abort'}); return {...r,retainedLastValidSource:true}; };
    for (let index=0; index<chunks; index++) {
      const part=bytes.subarray(index*size,Math.min((index+1)*size,bytes.length));let binary='';
      for (let p=0; p<part.length; p+=8192) binary+=String.fromCharCode(...part.subarray(p,p+8192));
      ack=await send({phase:'chunk',index,data:btoa(binary)});
      if (!ack.ok) return failed(ack);
    }
    ack=await send({phase:'finish',chunks});
    return ack.ok ? ack : failed(ack);
  }
  let favoritesSending=false;
  addEventListener('message', ev => {
    if (location.origin!=='https://app.traderepublic.com' || ev.source!==window || ev.origin!==location.origin) return;
    const snapshot=ev.data?.__trsortFavorites;if (!snapshot || typeof snapshot!=='object') return;
    const ack=r=>window.postMessage({__trsortFavoritesR:{id:snapshot.id,capturedAt:snapshot.capturedAt,r}},location.origin);
    if (favoritesSending) { ack({ok:false,err:'favorites_import_in_progress',retainedLastValidSource:true}); return; }
    favoritesSending=true;
    favoritesObservedBridge(snapshot).then(ack,()=>ack({ok:false,err:'favorites_transport_failed',retainedLastValidSource:true})).finally(()=>{favoritesSending=false;});
  });

  // Trasporto completo in blocchi: il background serializza le scritture dell'host fra tutte le finestre.
  async function esterniCompleti(q) {
    const send = (o) => new Promise((resolve) => {
      try { chrome.runtime.sendMessage({ esterni: o }, (r) => { const e = chrome.runtime.lastError; resolve(e ? { ok: false, err: e.message } : r || { ok: false, err: 'nessuna risposta' }); }); }
      catch (e) { resolve({ ok: false, err: 'estensione ricaricata: ' + e.message }); }
    });
    const chiedi = Array.isArray(q.chiedi) ? q.chiedi : [], leggi = Array.isArray(q.leggi) ? q.leggi : [];
    const out = { ok: true, dati: {}, stato: null, lettura: { mancanti: [], troppoGrandi: [] } };
    let last = null;
    for (let i = 0; i < chiedi.length; i += 5000) {
      last = await send({ chiedi: chiedi.slice(i, i + 5000), leggi: [] });
      if (!last || !last.ok) return last || { ok: false, err: 'richiesta esterni non completata' };
    }
    for (let i = 0; i < leggi.length; i += 600) {
      let pending = leggi.slice(i, i + 600);
      while (pending.length) {
        last = await send({ chiedi: [], leggi: pending });
        if (!last || !last.ok) return last || { ok: false, err: 'lettura esterni non completata' };
        Object.assign(out.dati, last.dati || {});
        const info = last.lettura;
        if (!info) return { ok: false, err: 'host esterni precedente: aggiornare il protocollo di completezza' };
        out.lettura.mancanti.push(...(info.mancanti || []));
        out.lettura.troppoGrandi.push(...(info.troppoGrandi || []));
        const rest = Array.isArray(info.restanti) ? info.restanti : [];
        if (rest.length >= pending.length || rest.some((isin) => !pending.includes(isin))) return { ok: false, err: 'lettura esterni incompleta: nessun avanzamento' };
        pending = rest;
      }
    }
    if (!last) last = await send({ chiedi: [], leggi: [] });
    if (!last || !last.ok) return last || { ok: false, err: 'host esterni non disponibile' };
    out.stato = Object.assign({}, last.stato || {}, { mancantiRisposta: out.lettura.mancanti.length, recordTroppoGrandi: out.lettura.troppoGrandi.length });
    return out;
  }
  // Dati esterni validati (content.js) -> bg.js -> host locale -> risposta alla pagina (utente 8/12/2026 sera)
  addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const q = ev.data && ev.data.__trsortEsterni;
    if (!q || typeof q !== 'object') return;
    const fine = (r) => { try { window.postMessage({ __trsortEsterniR: { id: q.id, r } }, location.origin); } catch (e) { /* pagina chiusa */ } };
    esterniCompleti(q).then(fine, (e) => fine({ ok: false, err: String(e && e.message || e) }));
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

