// ==UserScript==
// @name         Trade Republic Screener Sort
// @namespace    tr-screener-sort
// @version      5.4.13
// @description  Screener Trade Republic per azioni ed ETF con netti attesi, rialzi osservati e schede Algsto storiche per azioni, ETF e crypto.
// @match        https://app.traderepublic.com/*
// @run-at       document-idle
// @inject-into  page
// @grant        none
// @updateURL    https://raw.githubusercontent.com/valfredalf-crypto/d-4-38/claude/trade-republic-monte-carlo-app-ysf7po/tr-screener-extension/ios/tr-screener.user.js
// @downloadURL  https://raw.githubusercontent.com/valfredalf-crypto/d-4-38/claude/trade-republic-monte-carlo-app-ysf7po/tr-screener-extension/ios/tr-screener.user.js
// ==/UserScript==

(function () {
  'use strict';
  if (window.__trSortV51) return;
  window.__trSortV51 = true;
  // Sempre tema chiaro (anche dove manca bridge.js, es. userscript iPhone)
  (() => {
    const L = () => { const h = document.documentElement; if (h && h.getAttribute('data-theme') !== 'light') h.setAttribute('data-theme', 'light'); };
    L();
    try { new MutationObserver(L).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); } catch (e) { /* niente */ }
    setInterval(L, 2000);
  })();

  const MONTHS = { gen: 0, feb: 1, mar: 2, apr: 3, mag: 4, giu: 5, lug: 6, ago: 7, set: 8, ott: 9, nov: 10, dic: 11 };
  const LABELS = {
    name: 'Strumento', isin: 'ISIN', price: 'Ultimo prezzo (€)', change: 'Variazione oggi (%)',
    ter: 'TER (%)', aum: 'Dimensione fondo (Mln €)', distribution: 'Dividendi', issuer: 'Emittente',
    replication: 'Replica', currency: 'Valuta', underlyingIndex: 'Indice di riferimento', etfType: 'Tipo',
    yield: 'Rendimento dividendo (%)', peRatio: 'Rapporto P/E', pbRatio: 'Rapporto P/B', beta: 'Beta',
    inceptionDate: 'Data di lancio (anno)', domicile: 'Domicilio', bid: 'Denaro (€)', ask: 'Lettera (€)',
    open: 'Apertura (€)', close: 'Chiusura (€)', dayHigh: 'Massimo del giorno (€)', dayLow: 'Minimo del giorno (€)',
    week52High: 'Massimo 52 settimane (€)', week52Low: 'Minimo 52 settimane (€)'
  };
  const PCT = new Set(['ter', 'yield', 'dividendYield']);
  // La colonna Performance (grafico di oggi) si ordina sulla variazione di oggi.
  const SORT_AS = { sparkline: 'change', 'local.sparkline1d': 'technical.deltaClosingPricePct1d' };

  /* ---------- screener azioni (tabella lato server): ordinamento e filtri su tutto il mercato ---------- */
  // Lo screener azioni carica solo 100 titoli alla volta, gia ordinati da Trade Republic.
  // Ordinamento: si chiede a TR (onSortingChange). Filtri sulle colonne TR: si aggiungono alla richiesta
  // items/query nello stesso formato del pulsante "Filtro" dell'app, cosi TR filtra l'intero mercato.
  const srvOps = new Map(), srvKey = new Map();
  let optCache = null, optT = 0;
  function qClient() {
    try { return document.querySelector('[data-v-app]').__vue_app__._context.provides.VUE_QUERY_CLIENT || null; } catch (e) { return null; }
  }
  function srvOptions() {
    if (optCache && Date.now() - optT < 600e3) return optCache;
    const qc = qClient();
    let d = null;
    try { d = qc && qc.getQueryData(['screenerOptions']); } catch (e) { d = null; }
    if (!d || !d.filtersMap || !d.columnsMap) return optCache;
    const fmap = new Map();
    for (const fl of d.filtersMap.values()) {
      if (!fl || !fl.indicator || (fl.type !== 'range' && fl.type !== 'select')) continue;
      const ps = fl.indicator.periods || [];
      if (ps.length) ps.forEach((p) => { if (!fmap.has(fl.indicator.name + p)) fmap.set(fl.indicator.name + p, { f: fl, p }); });
      else if (!fmap.has(fl.indicator.name)) fmap.set(fl.indicator.name, { f: fl, p: null });
    }
    optCache = { cols: d.columnsMap, fmap };
    optT = Date.now();
    return optCache;
  }
  function srvCol(colId) { const o = srvOptions(); return (o && o.cols.get(colId)) || null; }
  function srvFilter(colId) {
    const o = srvOptions();
    const k = String(colId).split('.').slice(1).join('.');
    return (o && k && o.fmap.get(k)) || null;
  }
  const isServer = (ast) => !!(ast && ast._dt && ast._dt.props && ast._dt.props.tableMode === 'server');
  function screenerIdOf(ast) { const sc = ast._dt && ast._dt.parent; return (sc && sc.props && sc.props.screenerId) || null; }
  // TR salva le percentuali come frazioni (0,125 = 12,5%): nel pannello si scrive in %
  function fixedScale(ast, colId) {
    if (!isServer(ast)) return null;
    const c = srvCol(colId);
    return c && c.type === 'PERCENTAGE' ? 100 : null;
  }
  function isSrvFilter(ast, colId, fl) {
    if (!isServer(ast)) return false;
    const m = srvFilter(colId);
    if (!m) return false;
    return m.f.type === 'range' ? (num(fl.min) !== null || num(fl.max) !== null) : !!(fl.vals && fl.vals.length);
  }
  function buildOps(ast, st) {
    const ops = [];
    for (const [colId, fl] of activeFilters(st)) {
      if (!isSrvFilter(ast, colId, fl)) continue;
      const m = srvFilter(colId);
      const v = { filterId: m.f.id, type: m.f.type };
      if (m.p) v.period = m.p;
      if (m.f.type === 'range') {
        const sc = fixedScale(ast, colId) || fl.scale || 1;
        const mn = num(fl.min), mx = num(fl.max);
        v.config = { target: { min: mn === null ? null : mn / sc, max: mx === null ? null : mx / sc } };
      } else {
        const opts = (m.f.setup && m.f.setup.options) || [];
        const vals = (fl.vals || []).map((l) => { const o = opts.find((x) => x.label === l || x.value === l); return o ? o.value : null; }).filter(Boolean);
        if (!vals.length) continue;
        v.config = { target: vals };
      }
      ops.push({ op: 'add', path: '', value: v });
    }
    return ops;
  }
  // allinea i filtri da mandare a TR e, se sono cambiati, ricarica lo screener da capo
  function syncServer(ast) {
    if (!isServer(ast)) return;
    const id = screenerIdOf(ast), st = state.get(ast);
    if (!id || !st) return;
    const ops = buildOps(ast, st);
    const key = JSON.stringify(ops) + (isStockScrId(id) && !isSelStockId(id) && needsFull(id) ? '|full' : '');
    srvOps.set(id, ops);
    if ((srvKey.get(id) || '[]') === key) { srvKey.set(id, key); return; }
    srvKey.set(id, key);
    const qc = qClient();
    try { if (qc) qc.resetQueries({ predicate: (q) => q.queryKey && q.queryKey[0] === 'screenerInstrumentsInfinite' && q.queryKey[1] === id }); } catch (e) { /* al prossimo giro */ }
  }
  const nativeFetch = window.fetch;
  let ultimiHdr = null; // intestazioni dell'ultima richiesta dell'app allo screener (servono agli obiettivi delle azioni)
  let wlHdr = null; // idem per i Preferiti
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (/\/watchlists\/api\/v2\/watchlists/.test(url)) { const h = (init && init.headers) || (input instanceof Request ? input.headers : null); if (h) wlHdr = h; }
      if (/portfolio/i.test(url) && !/screeners/.test(url)) {
        const pr = nativeFetch.apply(window, arguments);
        pr.then((r) => { if (r && r.ok) r.clone().json().then((j) => pfCaptureObj('rest:' + url.split('?')[0].split('/').slice(-2).join('/'), j)).catch(() => {}); }).catch(() => {});
        return pr;
      }
      const m = /\/screeners\/api\/v2\/screeners\/([0-9a-f-]{36})\/items\/query/.exec(url);
      const ops = (m && srvOps.get(m[1])) || [];
      const method = String((init && init.method) || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (method !== 'GET' && /\/screeners\/api\/v2\/screeners(\/[0-9a-f-]{36})?\/?(\?|$)/.test(url)) {
        const pr9 = nativeFetch.apply(window, arguments);
        pr9.then(() => { selList.t = 0; setTimeout(() => { loadSelList(true); }, 400); }).catch(() => {});
        return pr9;
      }
      if (m && method === 'POST' && (ops.length || selMaybe(m[1]) || stockMaybe(m[1]))) {
        return (async () => {
          const body = init && init.body !== undefined ? init.body : (input instanceof Request ? await input.clone().text() : '');
          let arr = null;
          try { arr = JSON.parse(typeof body === 'string' && body ? body : '[]'); } catch (e) { arr = null; }
          if (!Array.isArray(arr)) return nativeFetch.call(window, input, init);
          const keyOf = (o) => (o && o.value ? o.value.filterId + '|' + (o.value.period || '') : '');
          const mine = new Set(ops.map(keyOf));
          const merged = arr.filter((o) => !mine.has(keyOf(o))).concat(ops);
          const hdrs = (init && init.headers) || (input instanceof Request ? input.headers : null);
          if (hdrs) ultimiHdr = hdrs;
          if (await isSelStock(m[1])) {
            try { return await selStockResponse(m[1], url, merged, hdrs); } catch (e) { if (e && e.trsortIncomplete) throw e; /* richiesta originale */ }
          }
          // ogni altro screener azioni (anche appena creato): colonne fondamentali sempre richieste (netto atteso,
          // vademecum, convenienza); con ordinamento o filtro su una colonna calcolata, lista completa in una risposta
          if (isStockScrId(m[1])) {
            if (isRiaId(m[1])) {
              riaServiti.add(m[1]);
              // rialzi recenti: sotto i 10.000 EUR/giorno di scambi il prezzo si muove a salti e non e confrontabile
              try {
                const b9 = await selBaseOps(1e4), ho9 = new Set(merged.map(keyOf));
                return await fullStockResponse(m[1], url, merged.concat(b9.filter((o) => !ho9.has(keyOf(o)))), hdrs);
              } catch (e) { if (e && e.trsortIncomplete) throw e; /* pagine TR */ }
            }
            if (needsFull(m[1])) { try { return await fullStockResponse(m[1], url, merged, hdrs); } catch (e) { if (e && e.trsortIncomplete) throw e; /* pagine TR */ } }
            try {
              const nb = JSON.stringify(merged), u2 = withCols(url);
              const r2 = input instanceof Request
                ? await nativeFetch.call(window, new Request(u2, { method: 'POST', headers: input.headers, credentials: input.credentials || 'include', body: nb, signal: input.signal }))
                : await nativeFetch.call(window, u2, Object.assign({}, init || {}, { body: nb }));
              if (r2.ok) return r2;
            } catch (e) { /* richiesta originale */ }
          }
          if (!ops.length) return nativeFetch.call(window, input, init);
          const nb = JSON.stringify(merged);
          if (input instanceof Request) return nativeFetch.call(window, new Request(input, Object.assign({}, init || {}, { body: nb })));
          return nativeFetch.call(window, input, Object.assign({}, init || {}, { body: nb }));
        })();
      }
    } catch (e) { /* richiesta originale */ }
    return nativeFetch.call(window, input, init);
  };

  /* ---------- schede «Azioni selezionate» / «ETF selezionati»: soglie per orizzonte 6M / 1A / 3A / 5A ---------- */
  // Fonte: documento «Filtri screener Trade Republic: cut-off per orizzonte». Categorici (vanno rispettati tutti) solo
  // gli indicatori piu importanti dell'orizzonte; gli altri criteri del documento fanno punteggio: ne serve almeno
  // la meta fra quelli con il dato disponibile (dato mancante = neutro). Elenco ordinato per netto atteso
  // dell'orizzonte scelto. Scelta dei categorici e soglie verificate sul mercato TR (1.373 azioni) il 7/12/2026:
  // posizione nel range 52S a 3A e 5A portata da 20%/10% a 40% (con le soglie originali il gruppo 5 anni
  // aveva il netto atteso a 5 anni piu basso degli altri gruppi). Azioni: solo capitalizzazione >= 1 Mld EUR e
  // scambi medi su TR >= 10.000 EUR/giorno (il valore scambiato TR conta solo gli scambi su Trade Republic).
  // «ETF selezione 2» / «Azioni selezione 2» (richiesta utente 7/12/2026): stessa macchina delle schede selezionati
  // (orizzonte, lista completa, storico) ma solo i criteri della tabella utente e il modello netto atteso v2 (m2Net)
  const SEL_RE = /selezionat|selezione\s*2/i;
  const SEL2_RE = /selezione\s*2/i;
  const SEL_H = [
    { label: '6 mesi', exp: 'expScore6m' }, { label: '1 anno', exp: 'expScore1y' },
    { label: '3 anni', exp: 'expScore3y' }, { label: '5 anni', exp: 'expScore5y' }
  ];
  let selH = (() => { const v = parseInt(localStorage.getItem('trsort.sel.h') || '0', 10); return v >= 0 && v < 4 ? v : 0; })();
  const PG_SORT_KEYS = ['pg1w', 'pg1m', 'pg1y', 'pg3y', 'pg5y'];
  const PG_SORT_LABELS = ['1 settimana', '1 mese', '1 anno', '3 anni', '5 anni'];
  const PG_SORT_STORE = 'trsort.pg.h';
  let pgSortMetric = (() => { try { return localStorage.getItem('trsort.pg.liveMetric') === 'probability' ? 'probability' : 'net'; } catch (e) { return 'net'; } })();
  let pgSortKey = (() => { try { const k = localStorage.getItem(PG_SORT_STORE); return PG_SORT_KEYS.includes(k) ? k : 'pg1y'; } catch (e) { return 'pg1y'; } })();
  const API = 'https://api.traderepublic.com/api-gateway/screeners/api/v2/screeners';
  const selList = { t: 0, map: new Map(), p: null };
  function loadSelList(force) {
    if (selList.p) return selList.p;
    if (!force && selList.t && Date.now() - selList.t < 600e3) return Promise.resolve(selList.map);
    selList.p = (async () => {
      try {
        const r = await nativeFetch.call(window, API, { credentials: 'include' });
        if (r.ok) {
          const j = await r.json();
          const m = new Map();
          (Array.isArray(j) ? j : (j && j.items) || []).forEach((x) => { if (x && x.id) m.set(String(x.id), { name: String(x.name || ''), type: String(x.type || '') }); });
          selList.map = m;
          selList.t = Date.now();
        }
      } catch (e) { /* riprova alla prossima richiesta */ }
      selList.p = null;
      return selList.map;
    })();
    return selList.p;
  }
  function documentedSelection(ast, displayName) {
    if (!/^(ETF|Azioni) selezione 2$/i.test(displayName)) return {};
    const screener = ast.props.screener || {};
    const id = isServer(ast) ? screenerIdOf(ast) : sid(ast);
    const directory = id && selList.map.get(String(id));
    const nativeName = directory ? directory.name : String(screener.id) === String(id) ? screener.name : null;
    if (!id || String(nativeName || '').trim().toLowerCase() !== displayName.trim().toLowerCase()) return {};
    const members = [...new Set(ast.props.rows.map((row) => String(row.isin || row.id || ''))
      .filter((isin) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin)))];
    return { screenerId: String(id), nativeName, members };
  }
  function isSelStockId(id) { const x = selList.map.get(String(id)); return !!(x && x.type === 'SCREENER' && SEL_RE.test(x.name)); }
  function selMaybe(id) { return !selList.t || isSelStockId(id); }
  async function isSelStock(id) {
    if (!selList.t) await Promise.race([loadSelList(), sleep(4000)]);
    else if (!selList.map.has(String(id))) await Promise.race([loadSelList(true), sleep(4000)]); // screener nuovo
    return isSelStockId(id);
  }
  function isStockScrId(id) { const x = selList.map.get(String(id)); return !!(x && x.type === 'SCREENER'); }
  function stockMaybe(id) { return !selList.t || !selList.map.has(String(id)) || isStockScrId(id); }
  // stato ordinamento/filtri dell'utente per lo screener (tabella aperta, altrimenti quello salvato)
  function needsFull(id) {
    let ast = null, st = null;
    try { ast = astCache.find((a) => !a.isUnmounted && screenerIdOf(a) === id) || null; st = ast ? state.get(ast) : null; } catch (e) { ast = null; }
    if (!st) { try { st = JSON.parse(localStorage.getItem('trsort.w-' + id) || 'null'); } catch (e) { st = null; } ast = null; }
    if (!st) return false;
    const scope = ast ? colKind(ast) : isRiaId(id) ? 3 : isSelStockId(id) ? (selVarId(id) === 2 ? 4 : 1) : 0;
    const k = chiaveOk(st.key, scope);
    if (k && PERF_BY_ID[k]) return true;
    return activeFilters({ filters: filtriVecchi(Object.assign({}, st.filters || {})) }).some(([c, f]) => PERF_BY_ID[c] || !(ast ? isSrvFilter(ast, c, f) : srvFilter(c)));
  }
  function withCols(url) {
    const u = new URL(url);
    const c = new Set((u.searchParams.get('columns') || '').split(',').filter(Boolean));
    const n = c.size;
    SEL_COLS.forEach((x) => c.add(x));
    if (c.size === n) return url;
    u.searchParams.set('columns', [...c].join(','));
    return u.toString().replace(/%2C/gi, ',');
  }
  // Lista completa: prosegue fino all'esaurimento del cursore, senza limiti nascosti di pagine.
  function incompleteStockData(detail) {
    const e = new Error('Dati screener incompleti: ' + detail);
    e.trsortIncomplete = true;
    return e;
  }
  function stockPageCursor(j, cursors) {
    if (!j || !Array.isArray(j.items)) throw incompleteStockData('risposta senza elenco strumenti');
    const next = j.cursor || null;
    if (next !== null) {
      if (typeof next !== 'string' || !j.items.length || cursors.has(next)) throw incompleteStockData('cursore ripetuto o pagina senza avanzamento');
      cursors.add(next);
    }
    return next;
  }
  const fullC = new Map();
  async function fullStockResponse(id, url, userOps, headers) {
    const u = new URL(url);
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.searchParams.get('cursor')) return json({ total: null, items: [], cursor: null });
    const sb = u.searchParams.get('sortBy') || 'technical.trAvgDailyValueTraded5d';
    const so = String(u.searchParams.get('sortOrder') || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
    const cols = [...new Set([...(u.searchParams.get('columns') || '').split(',').filter(Boolean), ...SEL_COLS, sb])].sort();
    const key = id + '|' + cols.join(',') + '|' + JSON.stringify(userOps) + '|' + sb + '|' + so;
    const ttl = marketOpen(Date.now()) ? 240e3 : 900e3;
    let ent = fullC.get(key);
    if (!ent || (!ent.p && Date.now() - ent.t > ttl)) {
      ent = { t: 0, items: null, p: null };
      const base = url.split('?')[0];
      ent.p = (async () => {
        const hd = new Headers(headers || {});
        hd.set('content-type', 'application/json');
        const body = JSON.stringify(userOps);
        let all = [], cur = null;
        const cursors = new Set();
        do {
          let q2 = base + '?pageSize=1000&sortBy=' + encodeURIComponent(sb) + '&sortOrder=' + so + '&columns=' + cols.join(',');
          if (cur) q2 += '&cursor=' + encodeURIComponent(cur);
          let r;
          try { r = await nativeFetch.call(window, q2, { method: 'POST', credentials: 'include', headers: hd, body }); } catch (e) { throw incompleteStockData('rete: ' + String(e && e.message || e)); }
          if (!r.ok) throw incompleteStockData('HTTP ' + r.status);
          let j;
          try { j = await r.json(); } catch (e) { throw incompleteStockData('JSON non leggibile'); }
          cur = stockPageCursor(j, cursors);
          all = all.concat(j.items);
        } while (cur);
        const seen = new Set();
        ent.items = all.filter((x) => x && x.isin && !seen.has(x.isin) && seen.add(x.isin));
        if(typeof algStoreNative==='function') algStoreNative('stock',ent.items);
        try { secPeUpdate(ent.items); } catch (e) { /* al prossimo caricamento */ }
        ent.t = Date.now();
        ent.p = null;
        return ent.items;
      })();
      for (const k of [...fullC.keys()]) if (k.split('|')[0] === id) fullC.delete(k); // una sola lista per screener
      fullC.set(key, ent);
    }
    let items;
    try { items = ent.p ? await ent.p : ent.items; } catch (e) { if (fullC.get(key) === ent) fullC.delete(key); throw e; }
    return json({ total: items.length, items, cursor: null });
  }
  const isSelEtf = (ast) => !!(ast && !isServer(ast) && ast.props.screener && SEL_RE.test(String(ast.props.screener.name || '')) && ast.props.columns.some((c) => c.id === 'ter'));
  const isSelStockAst = (ast) => !!(ast && isServer(ast) && isSelStockId(screenerIdOf(ast)));
  const selVarId = (id) => { const x = selList.map.get(String(id)); return x && SEL2_RE.test(x.name) ? 2 : 1; };
  const selVar = (ast) => (isServer(ast) ? selVarId(screenerIdOf(ast)) : SEL2_RE.test(String((ast.props.screener && ast.props.screener.name) || '')) ? 2 : 1);
  const selKind = (ast) => (isSelEtf(ast) || isSelStockAst(ast) ? selVar(ast) : 0); // 0 scheda normale, 1 selezionati, 2 selezione 2
  const selKey = (ast, hi) => (selVar(ast) === 2 ? M2_IDS[hi] : ['exp6m', 'exp1y', 'exp3y', 'exp5y'][hi]); // netto atteso dell'orizzonte
  // SCHEDE «RIALZI RECENTI» (utente 9/12/2026): ogni scheda Screener con «rialzi recenti» nel nome (ETF o azioni) e
  // l'elenco completo ordinato per il rialzo dell'orizzonte scelto nella barra (15 min ... 18 h, registro prezzi TR).
  // Scheda normale per tutto il resto (filtri, colonne, ordinamento al clic): niente criteri di selezione, niente avvisi.
  const RIA_RE = /rialzi\s*recenti/i;
  const riaServiti = new Set(); // screener azioni «rialzi recenti» gia serviti con l'elenco completo
  const RIA_OBSERVED = new Set([15, 20, 30, 60, 90, 120, 720]);
  const isObservedRiaKey = id => typeof id === 'string' && /^rz\d+$/.test(id) && RIA_OBSERVED.has(Number(id.slice(2)));
  const RIA_EXPECTED_H = [
    {id: 'rzExpected1w', h: 7 / 365.25, lbl: '7 giorni'},
    {id: 'rzExpected1m', h: 1 / 12, lbl: '1 mese'},
    {id: 'rzExpected3m', h: 0.25, lbl: '3 mesi'},
    {id: 'rzExpected1y', h: 1, lbl: '1 anno'}
  ];
  const isExpectedRiaKey = id => typeof id === 'string' && id.startsWith('rzExpected');
  const RIA_H = [[15, '15 min'], [20, '20 min'], [30, '30 min'], [60, '60 min'], [90, '90 min'], [120, '120 min'], [180, '3 h'], [360, '6 h'], [540, '9 h'], [720, '12 h'], [1080, '18 h']];
  const isRiaId = (id) => { const x = selList.map.get(String(id)); return !!(x && x.type === 'SCREENER' && RIA_RE.test(String(x.name || ''))); };
  const isRiaEtf = (ast) => !!(ast && !isServer(ast) && ast.props.screener && RIA_RE.test(String(ast.props.screener.name || '')) && ast.props.columns.some((c) => c.id === 'ter'));
  const isRiaStock = (ast) => !!(ast && isServer(ast) && isRiaId(screenerIdOf(ast)));
  const isRiaAst = (ast) => isRiaEtf(ast) || isRiaStock(ast);
  // con un filtro di Trade Republic (settori, regioni, indici, emittenti) la scheda ETF mostra le righe consegnate dall'app
  const riaEtfIntera = (ast) => isRiaEtf(ast) && !(etfCOk(etfC) && etfC.n > 0 && Number(ast.props.totalCount) > 0 && Number(ast.props.totalCount) < 0.8 * etfC.n);
  const colKind = (ast) => {
    if (isRiaAst(ast)) return 3;
    const kind = selKind(ast);
    return kind === 2 && isSelStockAst(ast) ? 4 : kind; // 2 = ETF selezione 2, 4 = Azioni selezione 2
  };
  // ETF a leva e short fuori (come nelle altre schede dell'estensione: non sono nell'elenco completo salvato)
  const riaOk = (ast, r) => isRiaStock(ast) || !isLev(r);

  // criteri: g '>' / '>=' soglia, 'in' [min, max] inclusi, '<' minore stretto (valori >= 0); t = [6M, 1A, 3A, 5A]
  // Audit primario 09/12/2026: raw invariato, campi contestati esclusi dai calcoli.
  const DATA_QUALITY_EVIDENCE = Object.freeze({
    IE00B53SZB19: { asOf: '2026-12-07', source: 'https://www.ishares.com/uk/individual/en/products/253741/ishares-nasdaq-100-ucits-etf', confirmedPB: 8.77, note: 'P/E 30,71 e P/B 8,77 riscontrati con emittente al 07/12/2026; dati originali preservati.' },
    IE00B4L5Y983: { asOf: '2026-12-07', source: 'https://www.ishares.com/uk/individual/en/products/251882/ishares-msci-world-ucits-etf-acc-fund', index: 'MSCI World Index (Net)', confirmedPB: 4.02, note: 'Alias NASDAQ-100 errato; indice principale MSCI World e P/E/P/B confermati dall’emittente.' },
    LU1834988278: { asOf: '2026-12-07', source: 'https://www.amundietf.fr/mapi/ProductAPI/getProductsData', index: 'STOXX Europe 600 Energy Screened+ Index', note: 'Alias Oil & Gas obsoleto; indice attuale Energy Screened+, con Siemens Energy e Vestas.' },
    IE00082MOBL9: { asOf: '2026-12-08', source: 'https://globalxetfs.eu/funds/eusd', inception: '2025-09-02', note: 'Avvio 02/09/2025: dati antecedenti all’avvio non sono rendimenti effettivi della classe.' },
    IE00B6YX5B26: { asOf: '2026-12-08', source: 'https://www.ssga.com/uk/en_gb/institutional/etfs/state-street-spdr-sp-emerging-markets-dividend-aristocrats-ucits-etf-dist-spyv-gy', quarantine: ['pbRatio', 'yield'], note: 'P/B TR 1,638 contro emittente 0,94: data/metodo irrisolti. Yield TR non definito: distribuzione 4,62% e indice 6,04% sono grandezze distinte. Nessuna sostituzione automatica.' }
  });
  const dataQualityId = (r) => typeof r === 'string' ? r : String(r && (r.isin || r.id) || '');
  const fieldQuarantine = (r, k) => { const e = DATA_QUALITY_EVIDENCE[dataQualityId(r)]; return !!(e && e.quarantine && e.quarantine.includes(k)); };
  function historyQuarantine(r, key, observation, history, now = Date.now()) {
    const years = key === 'y3' ? 3 : key === 'y5' ? 5 : 0;
    if (!years) return null; // Non limita mai un orizzonte di previsione.
    const ev = DATA_QUALITY_EVIDENCE[dataQualityId(r)];
    const asOf = observation && Number.isFinite(observation.t) && observation.t > 0 ? Math.min(observation.t, now) : now;
    if (ev && ev.inception) {
      const anniversary = new Date(ev.inception + 'T00:00:00Z'); anniversary.setUTCFullYear(anniversary.getUTCFullYear() + years);
      if (asOf < anniversary.getTime()) return 'Storico insufficiente: classe avviata il ' + ev.inception + '; il valore grezzo non rappresenta ' + years + ' anni effettivi. Fonte: ' + ev.source;
    }
    if (history && Number.isFinite(history.span) && history.span > 0 && history.span < years * 365.25 - 7) return 'Storico osservato di ' + Math.floor(history.span) + ' giorni: insufficiente per ' + years + ' anni effettivi.';
    return null;
  }
  function qualityFlags(r) {
    const ev = DATA_QUALITY_EVIDENCE[dataQualityId(r)];
    if (!ev) return [];
    return [{ status: ev.quarantine ? 'unresolved_quarantined' : 'primary_source_evidence', asOf: ev.asOf, source: ev.source,
      fields: ev.quarantine || (ev.index ? ['index'] : ['y3', 'y5']), note: ev.note, rawPreserved: true,
      indexUsed: ev.index ? String(r.underlyingIndex || r.index || '') : undefined, originalIndexAlias: r.index }];
  }
  function qualityText(r) { return qualityFlags(r).map((e) => 'Qualita dati: ' + e.note + ' Fonte ' + e.source + ' (' + e.asOf + ')').join('; '); }
  const SN0 = (r, k) => { if (fieldQuarantine(r, k)) return null; const v = r[k]; const n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : null; };
  // DATI DI MERCATO LIVE (richiesta utente 7/12/2026: "tutti gli indicatori prospettici, netti attesi compresi, vanno
  // ricalcolati quando arrivano gli aggiornamenti di mercato"). Lo screener TR fotografa prezzo, P/E, dividendo ecc. al
  // momento del caricamento; l'ultimo prezzo TR (ticker, perf[isin].px) arriva dopo. Con f = prezzo live / prezzo dello
  // screener (ETF senza prezzo nella riga: chiusura precedente TR) - utili, dividendi, cassa e patrimonio restano quelli: prezzo = live, P/E, P/B, Prezzo/FCF e
  // capitalizzazione x f, rendimento da dividendo / f; massimo, minimo e posizione nel range 52S dalla stessa risposta TR
  // del prezzo live. Solo se il prezzo live differisce meno del 15% da quello dello screener (stessa valuta, dato sano).
  // Tutti i calcoli (netti attesi v1 e v2 di ogni orizzonte, vademecum, punteggi, convenienza prezzo) leggono da qui e si
  // ricalcolano a ogni ridisegno; il modello v2 tiene i risultati al massimo 3 s.
  const LIVE_K = { 'technical.quoteLastPriceToday': 1, price: 1, 'fundamental.peRatio': 2, peRatio: 2, 'fundamental.pbRatio': 2, pbRatio: 2,
    'fundamental.priceToFreeCashFlow': 2, 'fundamental.marketCap': 2, 'fundamental.dividendYield': 3, yield: 3,
    'technical.highLowFraction52w': 4, 'technical.highPrice52w': 5, 'technical.lowPrice52w': 6 };
  const LIVE_T0 = (window.performance && performance.timeOrigin) || Date.now(); // solo prezzi TR arrivati in questa sessione
  // P/E E P/B DEGLI ETF (utente 8/12/2026 «Correggi»). Molti swap riportano in Trade Republic il P/E del paniere di titoli
  // in garanzia, non quello dell'indice: Amundi 54 su 72 fuori di oltre il 10% dai fisici sullo stesso indice, iShares 4 su
  // 20. Quindi: swap fuori di oltre il 10% dai fisici sullo stesso indice = mediana dei fisici; swap senza fisico gemello di un
  // emittente che sbaglia nella maggior parte dei casi controllabili = P/E non usabile; materie prime, VIX e simili = nessun
  // P/E. La regola si ricalcola dai dati a ogni nuova lista. undefined = dato TR tenuto.
  const IDX_VIA = /^(nr|tr|gr|cr|net|gross|total|return|index|hedged|hdg|ucits|price|pr|ntr|dtr|currency|daily|tax|monthly)$/, IDX_CUR = /^(eur|usd|gbp|chf|jpy|cny|eurh|euro)$/;
  const idxNorm = (r) => {
    const w = String(r.underlyingIndex || '').toLowerCase().replace(/emerging markets?/g, 'em').replace(/health ?care/g, 'healthcare').replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9&]+/g, ' ').split(' ').filter((x) => x && !IDX_VIA.test(x));
    while (w.length && IDX_CUR.test(w[w.length - 1])) w.pop();
    return w.join(' ');
  };
  const COMM_RE = /commodit|metal|futures|carry|enhanced roll|optimi[sz]ed roll|steepen|cmci|bcom/i;
  const pTxt = (v) => String(r2(v)).replace('.', ',');
  const medi = (a) => { a = a.slice().sort((x, y) => x - y); const n = a.length; return n % 2 ? a[n >> 1] : (a[n / 2 - 1] + a[n / 2]) / 2; };
  // niente gemello per ETF con opzioni (buffer, covered call: P/E e range non sono quelli dell'indice) o con un nome che
  // contraddice l'indice dichiarato da TR (es. «MSCI ACWI» con indice «MSCI World»)
  const GEM_NO = /buffer|covered call|buy ?write|premium income|option|protect|floor|defined outcome|autocall/i, ACWI = /acwi|all country/i;
  const gemOk = (r) => !GEM_NO.test(String(r.name || '') + ' ' + String(r.underlyingIndex || '')) && !(ACWI.test(String(r.name || '')) && !ACWI.test(String(r.underlyingIndex || '')));
  let gem = { src: undefined, pe: new Map(), all: new Map(), iss: new Map(), fix: new Map(), byI: new Map() };
  // fuori = oltre il 10% dalla mediana dei fisici e oltre il 3% da ognuno di loro
  const peFuori = (p, g) => Math.abs(p / g.pe - 1) > 0.1 && !g.tutti.some((q) => Math.abs(p / q - 1) <= 0.03);
  function gemelli() {
    const src = etfC && etfC.rows;
    if (gem.src === src) return gem;
    const pe = new Map(), all = new Map(), iss = new Map(), byI = new Map();
    for (const r of src || []) {
      const k = idxNorm(r);
      if (!k || !gemOk(r)) continue;
      if (!all.has(k)) all.set(k, []);
      all.get(k).push(String(r.isin || r.id));
      byI.set(String(r.isin || r.id), r);
      if (r.replication === 'Swap' || isBondEtf(r) || isLev(r)) continue;
      const p = SN0(r, 'peRatio'), b = SN0(r, 'pbRatio');
      if (!(p >= 3 && p <= 150)) continue;
      if (!pe.has(k)) pe.set(k, { pe: [], pb: [] });
      pe.get(k).pe.push(p);
      if (b > 0) pe.get(k).pb.push(b);
    }
    for (const [k, v] of pe) pe.set(k, { pe: medi(v.pe), pb: v.pb.length ? medi(v.pb) : null, n: v.pe.length, tutti: v.pe });
    for (const r of src || []) {
      const p = SN0(r, 'peRatio'), g = r.replication === 'Swap' && !isBondEtf(r) && p > 0 && gemOk(r) ? pe.get(idxNorm(r)) : null;
      if (!g) continue;
      const I = String(r.issuer || '?'), x = iss.get(I) || { n: 0, off: 0 };
      x.n++;
      if (peFuori(p, g)) x.off++;
      iss.set(I, x);
    }
    gem = { src, pe, all, iss, fix: new Map(), byI };
    return gem;
  }
  function peFix(r) {
    if (!isEtfR(r)) return undefined;
    const G = gemelli(), i = String(r.isin || r.id || '') + '|' + SN0(r, 'peRatio') + '|' + (r.replication || '');
    if (G.fix.has(i)) return G.fix.get(i);
    let out;
    const p = SN0(r, 'peRatio'), txt = String(r.name || '') + ' ' + String(r.underlyingIndex || '');
    if (p > 0 && ((!/^(equit|azion)/i.test(String(r.etfType || '')) && COMM_RE.test(txt)) || /\bvix\b/i.test(txt))) {
      out = { pe: null, pb: null, why: 'materie prime o derivati: il P/E di Trade Republic (' + pTxt(p) + ') non è quello dell\'indice' };
    } else if (r.replication === 'Swap' && p > 0 && !isBondEtf(r) && gemOk(r)) {
      const g = G.pe.get(idxNorm(r));
      if (g && peFuori(p, g)) out = { pe: g.pe, pb: g.pb, why: 'P/E di ' + g.n + ' ETF fisici sullo stesso indice; quello TR dello swap (' + pTxt(p) + ') è del paniere in garanzia' };
      else if (!g) {
        const x = G.iss.get(String(r.issuer || '?'));
        if (x && x.n >= 5 && x.off > x.n / 2) out = { pe: null, pb: null, why: 'swap ' + r.issuer + ' senza ETF fisico sullo stesso indice: il P/E TR (' + pTxt(p) + ') è con ogni probabilità del paniere in garanzia (sbagliato in ' + x.off + ' casi su ' + x.n + ' controllabili)' };
      }
    }
    G.fix.set(i, out);
    return out;
  }
  // Confronti puntuali per ISIN. Il P/E prospettico e quello riportato da TR possono
  // avere denominatori diversi. Le mediane del catalogo non rettificano i singoli fondi.
  const VALX = { c: {}, ver: 0, memo: new Map(), stato: new Map(), k: null };
  // chiave TR -> [campo esterno, tolleranza relativa, tolleranza assoluta, verso prudente (+1 alto, -1 basso), ETF]
  const VAL_K = {
    'fundamental.peRatio': ['pe', 0.2, 0, 1], 'fundamental.pbRatio': ['pb', 0.2, 0, -1], 'fundamental.dividendYield': ['dy', 0.25, 0.004, -1],
    'fundamental.returnOnEquity': ['roe', 0.25, 0.03, -1], 'fundamental.annualDebtToEbitda': ['nde', 0.3, 0.5, 1],
    peRatio: ['pe', 0.2, 0, 1, true], pbRatio: ['pb', 0.2, 0, -1, true], ter: ['ter', 0.15, 0.0005, 1, true]
  };
  const VAL_OK = { pe: (y) => y > 0 && y < 250, pb: (y) => y > 0 && y < 60, dy: (y) => y >= 0 && y < 0.25, roe: (y) => y > -2 && y < 2, nde: (y) => y > -20 && y < 30, ter: (y) => y > 0 && y < 0.03 };
  const VAL_NOMI = { pe: 'P/E', pb: 'P/B', dy: 'dividendo', roe: 'ROE', nde: 'debito netto/EBITDA', ter: 'TER' };
  // rapporto TR / Yahoo degli ETF fisici (mediana, almeno 50 coppie): P/E (Yahoo sugli utili attesi; in mancanza
  // trailing/forward delle azioni Yahoo) e P/B. Si ricalcola a ogni nuovo elenco ETF e a ogni nuovo dato Yahoo.
  function valK(campo) {
    const rows = etfC && etfC.rows, c = VALX.kc || (VALX.kc = {}), o = c[campo];
    const now = Date.now();
    if (o && o.rows === rows && o.ver === VALX.ver && now < o.expiresAt) return o;
    let expiresAt = now + VAL_ETA;
    const fresh = (e) => {
      if (!e || e.err || !Number.isFinite(e.td) || e.td > now || now - e.td >= VAL_ETA) return false;
      expiresAt = Math.min(expiresAt, e.td + VAL_ETA);
      return true;
    };
    const a = [], b = [], lo = campo === 'pe' ? 3 : 0.2, hi = campo === 'pe' ? 150 : 60;
    for (const r of rows || []) {
      const e = VALX.c[String(r.isin || r.id || '')], p = SN0(r, campo === 'pe' ? 'peRatio' : 'pbRatio');
      if (fresh(e) && e.etf && e[campo] > lo && e[campo] < hi && p > lo && p < hi && r.replication !== 'Swap') a.push(p / e[campo]);
    }
    if (campo === 'pe') for (const e of Object.values(VALX.c)) if (fresh(e) && !e.etf && e.fd && e.fd.pe > 3 && e.fd.pef > 3 && e.fd.pe < 150 && e.fd.pef < 150) b.push(e.fd.pe / e.fd.pef);
    const v = a.length >= 50 ? medi(a) : b.length >= 50 ? medi(b) : 1;
    c[campo] = { rows, ver: VALX.ver, expiresAt, v, n: a.length >= 50 ? a.length : b.length, da: a.length >= 50 ? 'ETF' : b.length >= 50 ? 'azioni' : null };
    if (campo === 'pe') VALX.k = c[campo];
    return c[campo];
  }
  const valKpe = () => valK('pe').v;
  const VAL_ETA = 4 * 86400e3;
  // crescita attesa che un ROE darebbe nel modello (dividendo al 40%): ROE oltre ±40% = fuori scala, crescita 4%
  const gProxy = (roe) => (roe === null || !isFinite(roe) ? Infinity : Math.abs(roe) > 0.4 ? 4 : clamp(30 * roe + 2, -3, 9));
  function valida(r, k, n) {
    const d = VAL_K[k], isin = String(r.isin || r.id || ''), e = VALX.c[isin];
    if (!d) return n;
    const now = Date.now(), fresh = e && !e.err && Number.isFinite(e.td) && e.td > 0 && e.td <= now && now - e.td < VAL_ETA;
    if (d[4] && (d[0] === 'pe' || d[0] === 'pb')) {
      const field = d[0], key = isin + '|' + field;
      const external = fresh && e.etf && Number.isFinite(e[field]) && VAL_OK[field](e[field]) ? e[field] : null;
      const proxy = peFix(r);
      const note = proxy ? proxy.why : '';
      const reported = SN0(r, k);
      let value = n, status = proxy ? 'stima da fondi comparabili' : 'dato TR', explanation = note;
      if (field === 'pe' && external !== null) {
        explanation = [note, 'Yahoo P/E forward ' + external + ', sulla base di utili prospettici'].filter(Boolean).join(' · ');
      } else if (field === 'pb' && external !== null && n !== null) {
        const conflict = Math.abs(n - external) > d[1] * Math.max(Math.abs(n), Math.abs(external));
        if (conflict) {
          const primary = DATA_QUALITY_EVIDENCE[isin];
          const primaryValue = primary && primary.confirmedPB;
          const primaryAt = primary && typeof primary.asOf === 'string' ? Date.parse(primary.asOf) : NaN;
          const primaryFresh = Number.isFinite(primaryAt) && primaryAt <= now && now - primaryAt <= 7 * 864e5;
          const matchesPrimary = primaryFresh && Number.isFinite(primaryValue) && Math.abs(reported - primaryValue) <= 0.01;
          status = matchesPrimary ? 'dato TR riscontrato con emittente' : 'discorde, escluso';
          if (!matchesPrimary) value = null;
          explanation = [note, 'P/B Yahoo ' + external + ', data o metodologia da riconciliare'].filter(Boolean).join(' · ');
        } else if (!proxy) status = 'coerente con Yahoo entro tolleranza';
      }
      VALX.stato.set(key, {stato: status, tr: reported, y: field === 'pb' ? external : null, k: 1, kt: 1, g: null, v: value, nota: explanation});
      return value;
    }
    if (!fresh) { VALX.stato.delete(isin + '|' + d[0]); return n; }
    const etf = !!d[4], campo = d[0];
    let y = etf ? (e.etf ? e[campo] : null) : (!e.etf && e.fd ? e.fd[campo] : null);
    if (typeof y !== 'number' || !isFinite(y) || !(VAL_OK[campo] ? VAL_OK[campo](y) : true)) y = null; // valori Yahoo impossibili scartati
    let nota = '';
    // azioni con prezzo e bilancio in valute diverse (GBp/GBP, CAD/USD, HKD/CNY...): P/E e P/B di Yahoo non confrontabili
    if (!etf && y !== null && (campo === 'pe' || campo === 'pb') && e.fd && e.fd.fcur && e.cur && e.fd.fcur !== e.cur) { y = null; nota = 'Yahoo non usato: prezzo in ' + e.cur + ', bilancio in ' + e.fd.fcur; }
    const kk = 1, kt = 1, g = null;
    let ys = y;
    const nb = n;
    const peB = campo === 'pb' ? SNb(r, etf ? 'peRatio' : 'fundamental.peRatio') : null; // P/E validato, stessa base del P/B
    const key = isin + '|' + k + '|' + n + '|' + VALX.ver + '|' + e.td + '|' + kk + '|' + kt + '|' + g + '|' + peB;
    if (VALX.memo.has(key)) return VALX.memo.get(key);
    if (VALX.memo.size > 60000) VALX.memo.clear();
    // solo Yahoo: P/E nell'intervallo del modello (3-150); ETF solo fisici azionari (swap, materie prime, VIX: P/E del paniere)
    if (nb === null && ys !== null) {
      const txt = String(r.name || '') + ' ' + String(r.underlyingIndex || '');
      if ((campo === 'pe' && (ys < 3 || ys > 150)) || (etf && (campo === 'pe' || campo === 'pb') && (r.replication === 'Swap' || !/^(equit|azion)/i.test(String(r.etfType || '')) || COMM_RE.test(txt) || /\bvix\b/i.test(txt)))) {
        nota = 'Yahoo non usato da solo: fuori intervallo o ETF non fisico azionario'; ys = null;
      }
    }
    const ok = (a, b) => (Math.abs(a - b) <= Math.max(d[2], d[1] * Math.max(Math.abs(a), Math.abs(b))));
    // valore prudente: ROE e P/B secondo la crescita attesa che ne viene; gli altri nel verso fisso
    const prud = (vals) => {
      if (campo === 'roe' || campo === 'pb') {
        const pe = peB;
        if (campo === 'roe' || pe > 0) {
          const gp = (x) => gProxy(campo === 'roe' ? x : x / pe);
          let best = vals[0]; for (const x of vals) if (gp(x) < gp(best) - 1e-9) best = x;
          return best;
        }
        return Math.min(...vals);
      }
      return d[3] > 0 ? Math.max(...vals) : Math.min(...vals);
    };
    let v = nb, stato;
    if (nb === null && ys === null) stato = null;
    else if (nb === null) { v = ys; stato = 'solo Yahoo'; }
    else if (ys === null && g === null) stato = 'solo TR';
    else if (ys !== null && ok(nb, ys)) stato = 'validato';
    else if (ys === null && ok(nb, g)) stato = 'validato (stesso indice)';
    else if ((campo === 'pe' || campo === 'pb') && nb <= 0) stato = 'discordi: tenuto TR (in perdita)';
    else if (ys !== null && g !== null && ok(ys, g)) { v = ys; stato = 'TR scartato'; }
    else { v = prud([nb, ...[ys, g].filter((z) => z !== null)]); stato = 'discordi: prudente'; }
    if (stato) VALX.stato.set(isin + '|' + campo, { stato, tr: n, y: ys, k: kk, kt, g, v, nota }); else VALX.stato.delete(isin + '|' + campo);
    VALX.memo.set(key, v);
    return v;
  }
  function valTxt(r) { // riga del riquadro: stato degli indicatori dello strumento
    const isin = String(r.isin || r.id || ''), o = [];
    for (const c of ['pe', 'pb', 'dy', 'roe', 'nde', 'ter']) {
      const s = VALX.stato.get(isin + '|' + c); if (!s) continue;
      const f = (x) => (x === null ? '-' : c === 'dy' || c === 'roe' || c === 'ter' ? virg(r2(x * 100)) + '%' : virg(r2(x)));
      o.push(VAL_NOMI[c] + ' ' + s.stato + ' (TR ' + f(s.tr) + (s.kt && s.kt !== 1 && s.tr !== null ? ' ÷ ' + virg(r2(s.kt)) + ' (base Yahoo) = ' + f(s.tr / s.kt) : '') + ' · Yahoo ' + f(s.y) + (s.k !== 1 && s.y !== null ? ' = utili attesi × ' + virg(r2(s.k)) : '') + (s.g !== null ? ' · stesso indice ' + f(s.g) : '') + ' → usato ' + f(s.v) + (s.nota ? '; ' + s.nota : '') + ')');
    }
    return (o.length ? 'Indicatori: ' + o.join('; ') : 'Indicatori: nessun dato esterno (solo Trade Republic)') + (qualityText(r) ? '; ' + qualityText(r) : '');
  }
  // come SN ma senza l'adeguamento al prezzo live (P/E e P/B si adeguano dello stesso fattore: il loro rapporto non cambia)
  function SNb(r, k) {
    if (fieldQuarantine(r, k)) return null;
    let n = SN0(r, k);
    if ((k === 'peRatio' || k === 'pbRatio') && n !== null) { const fx = peFix(r); if (fx) { n = k === 'peRatio' ? fx.pe : fx.pb; if (n === null) { VALX.stato.delete(String(r.isin || r.id || '') + (k === 'peRatio' ? '|pe' : '|pb')); return null; } } }
    return VAL_K[k] ? valida(r, k, n) : n;
  }
  // Un solo prezzo compatibile per i calcoli: dati acquisiti in questa sessione,
  // finiti, non futuri, entro il 15% della scala del prezzo di riferimento.
  // I rapporti nh/rng restano ancorati al prezzo della risposta performance.
  // Executable prices are kept separate from last trades and historical prices.
  const pgExecutableQuotes = new Map(), pgQuoteMetadata = new Map(), pgLiveMemo = new WeakMap();
  const pgQuoteOverride = new WeakMap();
  const PG_EXECUTABLE_MAX_AGE = 120000;
  const dailyTickerRecords = new Map();
  function captureDailyTicker(isin, ticker, exchange, receivedAt, home) {
    if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin) || /^XF000/.test(isin) || !ticker.last || !ticker.pre ||
        !cryptoResponseExchange(ticker.last, exchange) || !cryptoResponseExchange(ticker.pre, exchange)) return;
    const price = v => typeof v === 'number' || typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
    const last = ticker.last, pre = ticker.pre, lastPrice = price(last.price), previousClose = price(pre.price);
    const tradeAt = Number(last.time), withReferenceTime = pre.time != null && pre.time !== '', referenceReportedAt = withReferenceTime ? Number(pre.time) : null;
    if (![lastPrice, previousClose].every(n => Number.isFinite(n) && n > 0) || !Number.isSafeInteger(tradeAt) || tradeAt <= 1e12 || tradeAt > receivedAt ||
        withReferenceTime && (!Number.isSafeInteger(referenceReportedAt) || referenceReportedAt <= 1e12 || referenceReportedAt > receivedAt) ||
        berGiorno(tradeAt) !== berGiorno(receivedAt)) return;
    for (const leg of [last, pre, ticker, home]) {
      const units = leg ? [leg.currencyId, typeof leg.currency === 'object' && leg.currency ? leg.currency.id : leg.currency] : [];
      if (units.some(v => typeof v === 'string' && ['GBp','ZAc','ILa'].includes(v.trim()))) return;
    }
    const unit = cryptoCurrencyEvidence([['ticker.last',last],['ticker.pre',pre],['ticker',ticker],['homeInstrumentExchange',home]]);
    // Each price must either declare its own unit or inherit a verified common one.
    if (!unit.currency || !cryptoCurrencyEvidence([['last',last],['ticker',ticker],['home',home]]).currency ||
        !cryptoCurrencyEvidence([['pre',pre],['ticker',ticker],['home',home]]).currency) return;
    const valuePct = (lastPrice / previousClose - 1) * 100;
    if (!Number.isFinite(valuePct)) return;
    const old = dailyTickerRecords.get(isin) || (typeof perf !== 'undefined' && perf[isin] && perf[isin].dailyTicker);
    if (old && (old.tradeAt > tradeAt || old.tradeAt === tradeAt && old.receivedAt > receivedAt)) return;
    const record = {valuePct, tradeAt, receivedAt, referenceReportedAt, lastPrice, previousClose, exchange, currency:unit.currency,
      lastPriceDecimal:String(last.price), previousCloseDecimal:String(pre.price), isin, source:'Trade Republic ticker.last / ticker.pre', unit:'percent_price_return', currencyEvidence:unit.fields, referenceBasis:'previous-close field from the same ticker; field time is not its historical fixing time'};
    dailyTickerRecords.set(isin, record);
    if (!old || old.tradeAt !== tradeAt || old.valuePct !== valuePct || old.exchange !== exchange) { perfDirty = true; requestPerfPaint(); }
  }
  function dailyTickerEvidence(row, asOf = Date.now()) {
    const isin = String(row && (row.isin || row.id) || '');
    const current = dailyTickerRecords.get(isin), saved = typeof perf !== 'undefined' && perf[isin] && perf[isin].dailyTicker;
    const record = current || saved, no = reason => ({status:'missing',valuePct:null,tradeAt:null,receivedAt:null,referenceReportedAt:null,lastPrice:null,previousClose:null,exchange:null,currency:null,source:null,reason});
    if (!record || record.isin !== isin || record.source !== 'Trade Republic ticker.last / ticker.pre' || !Number.isFinite(record.valuePct) ||
        !(record.lastPrice > 0) || !(record.previousClose > 0) || Math.abs(record.valuePct - (record.lastPrice / record.previousClose - 1) * 100) > 1e-10 || !record.exchange || !/^[A-Z]{3}$/.test(record.currency) ||
        !Number.isSafeInteger(record.tradeAt) || !Number.isSafeInteger(record.receivedAt) || record.tradeAt > record.receivedAt || record.receivedAt > asOf)
      return no('Ultimo scambio e chiusura precedente abbinati non disponibili');
    const requestedExchange = row && (row.exchangeId || (typeof row.exchange === 'string' ? row.exchange : null));
    if (requestedExchange && requestedExchange !== record.exchange) return no('Sede della quotazione diversa dalla riga richiesta');
    const fresh = asOf - record.tradeAt <= 120000 && berGiorno(record.tradeAt) === berGiorno(asOf);
    return {...record, status:fresh ? 'fresh' : 'stale', reason:fresh ? null : 'Ultimo dato disponibile con orario, oltre la finestra live o della seduta precedente'};
  }
  async function pgCaptureExecutable(isin, ticker, exchange, now = Date.now()) {
    if (!ticker || !exchange || !cryptoResponseExchange(ticker, exchange)) return;
    const present = (v) => v !== null && v !== undefined && v !== '';
    const number = (v) => present(v) && Number.isFinite(Number(v)) ? Number(v) : null;
    const bid = number(ticker.bid && ticker.bid.price), ask = number(ticker.ask && ticker.ask.price);
    const bidAt = number(ticker.bid && ticker.bid.time), askAt = number(ticker.ask && ticker.ask.time);
    const bidAskValid = bid > 0 && ask >= bid && bidAt > 1e12 && askAt > 1e12 && Math.max(bidAt, askAt) <= now + 60000;
    if (!bidAskValid && !(ticker.last && ticker.pre)) return;
    let meta = pgQuoteMetadata.get(isin);
    const metaCurrency = meta && meta.payload ? cryptoCurrencyEvidence([['homeInstrumentExchange', meta.payload]]) : null;
    const metaTTL = metaCurrency && metaCurrency.currency ? 6 * 3600e3 : 30000;
    if (!meta || now - meta.t > metaTTL) {
      const direct = cryptoCurrencyEvidence([['ticker.bid', ticker.bid], ['ticker.ask', ticker.ask], ['ticker', ticker]]);
      const needDailyUnit = ticker.last && ticker.pre && (!cryptoCurrencyEvidence([['last',ticker.last],['ticker',ticker]]).currency || !cryptoCurrencyEvidence([['pre',ticker.pre],['ticker',ticker]]).currency);
      if (!direct.currency || needDailyUnit) {
        const home = await q({ type: 'homeInstrumentExchange', id: isin }, 4000);
        meta = { t: now, payload: home && home.exchangeId ? { exchangeId: home.exchangeId, currencyId: home.currencyId, currency: home.currency } : null };
      } else meta = { t: now, payload: null };
      pgQuoteMetadata.set(isin, meta);
    }
    const same = meta.payload && meta.payload.exchangeId === exchange ? meta.payload : null;
    captureDailyTicker(isin, ticker, exchange, now, same);
    if (!bidAskValid) return;
    const bidCurrency = cryptoCurrencyEvidence([['ticker.bid', ticker.bid], ['ticker', ticker], ['homeInstrumentExchange', same]]);
    const askCurrency = cryptoCurrencyEvidence([['ticker.ask', ticker.ask], ['ticker', ticker], ['homeInstrumentExchange', same]]);
    if (bidCurrency.currency && bidCurrency.currency === askCurrency.currency && typeof recordObservedMid === 'function')
      recordObservedMid(isin, ticker, exchange, bidCurrency.currency, bid, ask, bidAt, askAt, now);
    const preCurrency = cryptoCurrencyEvidence([['ticker.pre', ticker.pre], ['ticker', ticker], ['homeInstrumentExchange', same]]);
    const previousClose = number(ticker.pre && ticker.pre.price), previousCloseAt = number(ticker.pre && ticker.pre.time);
    const previous = pgExecutableQuotes.get(isin), time = Math.min(bidAt, askAt);
    if (previous && time < Math.min(previous.bidAt, previous.askAt)) return;
    pgExecutableQuotes.set(isin, { bid, ask, bidAt, askAt, exchange, bidCurrency: bidCurrency.currency, askCurrency: askCurrency.currency,
      previousClose, previousCloseAt, previousCloseCurrency: preCurrency.currency, referenceBasis: 'pre field in same ticker response; publication time unknown unless explicitly supplied',
      retrievedAt: now, source: 'Trade Republic ticker', requestId: isin + '.' + exchange, currencyEvidence: { bid: bidCurrency, ask: askCurrency } });
    if (!previous || previous.bid !== bid || previous.ask !== ask || previous.bidAt !== bidAt || previous.askAt !== askAt ||
        previous.bidCurrency !== bidCurrency.currency || previous.askCurrency !== askCurrency.currency || previous.exchange !== exchange ||
        previous.previousClose !== previousClose || previous.previousCloseAt !== previousCloseAt || previous.previousCloseCurrency !== preCurrency.currency) {
      perfDirty = true; pgQueueRanks();
      if(typeof algScheduleRanking==='function') algScheduleRanking(isin);
    }
  }
  function pgExecutableQuote(r, now = Date.now()) {
    const no = (why) => ({ ok: false, why });
    if (!r) return no('Strumento non disponibile');
    const quote = pgExecutableQuotes.get(String(r.isin || r.id || ''));
    if (!marketOpen(now)) return no('Mercato chiuso: nessuna quotazione eseguibile attuale attestata');
    if (!quote) return no('Bid/ask eseguibili non ancora acquisiti');
    if (quote.bidCurrency !== 'EUR' || quote.askCurrency !== 'EUR' || !quote.exchange) return no('Valuta EUR e borsa dei due prezzi non verificate');
    if (![quote.bid, quote.ask, quote.bidAt, quote.askAt].every(Number.isFinite) || !(quote.bid > 0) || quote.ask < quote.bid) return no('Bid/ask non validi');
    if (Math.max(quote.bidAt, quote.askAt) > now + 60000 || now - Math.min(quote.bidAt, quote.askAt) > PG_EXECUTABLE_MAX_AGE || Math.abs(quote.bidAt - quote.askAt) > 60000) return no('Bid/ask non sincronizzati o più vecchi di 2 minuti');
    let base = SN0(r, 'technical.quoteLastPriceToday');
    if (!(base > 0)) base = SN0(r, 'price');
    if (!(base > 0) && quote.previousCloseCurrency === 'EUR' && Number.isFinite(quote.previousClose) && quote.previousClose > 0 && (!quote.previousCloseAt || quote.previousCloseAt <= now + 60000)) base = quote.previousClose;
    const mid = (quote.bid + quote.ask) / 2;
    if (!(base > 0) || Math.abs(mid / base - 1) > 0.15) return no('Scala del prezzo eseguibile non coerente con i fondamentali');
    return { ok: true, ...quote, mid, base, quoteAt: Math.min(quote.bidAt, quote.askAt),
      quotedSpread: (quote.ask - quote.bid) / mid, executionCost: 1 - quote.bid / quote.ask };
  }
  const pgSelectedH = () => ({ pg1w: 1 / 52, pg1m: 1 / 12, pg1y: 1, pg3y: 3, pg5y: 5 }[pgSortKey] || 1);
  function pgLiveScenario(r, h = pgSelectedH(), now = Date.now()) {
    const quote = pgExecutableQuote(r, now), no = (why) => ({ available: false, why, h, quote });
    if (!quote.ok) return no(quote.why);
    if (r && isEtfR(r) && r.pbRatio != null) {
      SNb(r, 'pbRatio');
      const pb = VALX.stato.get(dataQualityId(r) + '|pb');
      if (pb && pb.stato === 'discorde, escluso') return no('P/B discordante tra fonti: proiezione sospesa');
    }
    if (!Number.isFinite(h) || h <= 0) return no('Orizzonte non valido');
    const stamp = [PG_CAP, m2Bump, VALX.ver, Math.floor(now / 3000), quote.exchange,
      quote.base, quote.bid, quote.ask, quote.bidAt, quote.askAt].join('|');
    let memo = pgLiveMemo.get(r);
    if (!memo || memo.stamp !== stamp) {
      memo = { stamp, modelRow: Object.assign({}, r), horizons: new Map() };
      pgLiveMemo.set(r, memo);
    }
    if (memo.horizons.has(h)) return memo.horizons.get(h);
    // La stessa quotazione alimenta tutti gli orizzonti; i fondamentali sono calcolati
    // sulla copia di lavoro, così la cache può riusarli senza cambiare la riga nativa.
    const modelRow = memo.modelRow;
    pgQuoteOverride.set(modelRow, { px: quote.mid, base: quote.base, t: now, tt: quote.quoteAt, sp: quote.quotedSpread,
      spreadTime: quote.quoteAt, source: 'bid/ask midpoint, same exchange EUR' });
    let result;
    try {
      const basisReason = pgForecastReason(modelRow);
      if (basisReason) return no(basisReason);
      const x = m2In(modelRow), n = m2Net(modelRow, h);
      if (fieldQuarantine(r, 'pbRatio') || fieldQuarantine(r, 'yield')) return no(qualityText(r));
      if (!x || x.bad || x.sigSrc === 'valore tipico della categoria') return no(x && x.bad || 'Volatilità o fondamentali osservati insufficienti');
      if (!n || !Number.isFinite(n.net) || !Number.isFinite(n.pgGrossMean) || !Number.isFinite(n.pgPriceOnlyMean) || !(n.pgGrossMean > 0) || !(n.pgPriceOnlyMean > 0)) return no(n && n.why || 'Proiezione fondamentale non disponibile');
      const s = sigScen(modelRow, n.sig, h), error = pgErr(s), sigma = Math.sqrt(s * s * h + error * error * h * h);
      if (!Number.isFinite(sigma)) return no('Distribuzione non disponibile');
      const entryRatio = quote.mid / quote.ask, invested = 1 - 1 / PG_CAP;
      const taxBasis = 1 + entryRatio * (n.pgMeanTaxBasis - 1);
      const postTaxCost = n.pgStampCost * invested * entryRatio;
      const dist = pgNetDistribution({ grossMedian: n.pgGrossMean * Math.exp(-sigma * sigma / 2), taxBasis, sigma, capital: PG_CAP,
        taxRate: n.tGain, spread: quote.executionCost, buyFee: 1, sellFee: 1, deductibleFees: !x.etf, postTaxCost });
      if (!dist) return no('Calcolo netto non disponibile');
      result = { available: true, h, capital: PG_CAP, quote, meanNetPct: dist.meanNet * 100, meanNetEUR: dist.meanNetEur,
        probabilityProfitPct: dist.probabilityProfit * 100, p10NetPct: dist.p10Net * 100, p10NetEUR: dist.p10Net * PG_CAP,
        medianNetPct: dist.medianNet * 100, p90NetPct: dist.p90Net * 100,
        pricePerformancePct: (n.pgPriceOnlyMean * entryRatio - 1) * 100,
        model: { version: 'live-margin-5.3.2', calibrated: false, calculatedAt: now, capital: PG_CAP, buyFee: 1, sellFee: 1, deductibleFees: !x.etf, grossMean: n.pgGrossMean, priceOnlyGrossMean: n.pgPriceOnlyMean,
          sigma, taxBasis, taxRate: n.tGain, taxScenario: n.pgTaxScenario, postTaxCost, spread: quote.executionCost, entryRatio,
          futureSpreadAssumption: 'Same relative bid/ask spread as observed now; future executable price is unknown',
          dividends: 'Deterministic after-tax cash dividends reinvested at mid, without extra reinvestment fees; excluded from pricePerformancePct' } };
    } finally { pgQuoteOverride.delete(modelRow); }
    memo.horizons.set(h, result);
    return result;
  }
  const pgLiveMargin = (r) => { const x = pgLiveScenario(r); return x.available ? x.meanNetPct : null; };
  const pgLivePrice = (r, h, now = Date.now()) => {
    const x = pgLiveScenario(r, h, now);
    if (!x.available) return null;
    trackObservedExpiry(x.quote.quoteAt + PG_EXECUTABLE_MAX_AGE + 1);
    return x.pricePerformancePct;
  };
  function pgObservedRisk(r) {
    const e = r && trC[String(r.isin || r.id || '')];
    if (!e || e.f) return { volatility: null, maxDrawdown: null, span: null, retrievedAt: null };
    const dd = [e.dda, ...['y', 'y3', 'y5'].map(k => e[k] && e[k].dd)].filter(Number.isFinite).map(Math.abs);
    return { volatility: Number.isFinite(e.sig) && e.sig >= 0 && e.span >= 330 ? e.sig * 100 : null,
      maxDrawdown: dd.length && e.span > 0 ? Math.max(...dd) : null, span: e.span || null, retrievedAt: e.ts || null };
  }
  function pgDataQuality(r) {
    const q = pgExecutableQuote(r), quality = qualityText(r), x = r && m2In(r);
    return quality || pgForecastReason(r) || (x && x.bad) || (!q.ok ? q.why : 'Bid/ask verificati; previsione non validata');
  }
  const pgCoverageMemo = new WeakMap();
  function pgLiveCoverage(ast) {
    const rows = ast ? baseRows(ast) : [...rowByIsin.values()];
    const view = ast ? ast.props.rows : rows, now = Date.now(), h = pgSelectedH();
    const cached = ast && pgCoverageMemo.get(ast);
    if (cached && cached.rows === rows && cached.view === view && cached.value.total === rows.length &&
        cached.value.viewTotal === view.length && cached.h === h && cached.capital === PG_CAP && now < cached.until) return cached.value;
    const fresh = new Set();
    let until = now + 2000;
    for (const r of rows) {
      const id = String(r.isin || r.id);
      if (!pgExecutableQuotes.has(id)) continue;
      const q = pgExecutableQuote(r, now);
      if (!q.ok) continue;
      fresh.add(id);
      until = Math.min(until, q.quoteAt + PG_EXECUTABLE_MAX_AGE + 1);
    }
    let estimates = 0;
    for (const r of view) if (fresh.has(String(r.isin || r.id)) && pgLiveScenario(r, h, now).available) estimates++;
    const label = view.length ? 'Stime live ' + estimates + '/' + view.length + ' in vista' :
      rows.length ? 'Nessuna riga in vista con i filtri attuali' : 'Nessuna riga disponibile';
    const value = { available: fresh.size, total: rows.length, estimates, viewTotal: view.length,
      scopeLabel: label + ' · Bid/ask freschi ' + fresh.size + '/' + rows.length + ' prima dei filtri locali' +
        (estimates < view.length ? ' · copertura stime parziale' : '') };
    if (ast) pgCoverageMemo.set(ast, {rows, view, h, capital: PG_CAP, until, value});
    return value;
  }
  function riaExpectedValue(row, h) {
    const z = pgLiveScenario(row, h);
    if (!z.available) return null;
    trackObservedExpiry(z.quote.quoteAt + PG_EXECUTABLE_MAX_AGE + 1);
    return z.pricePerformancePct;
  }
  function paintLiveMetric(c, pc, r) {
    let text = 'n.d.', tip = '', color = '';
    const num = (v) => fmtN(v) + '%', compact = (v) => Number(v).toExponential(3).replace('.', ','),
      tipNum = (v) => Math.abs(v) >= 1e7 ? compact(v) + '%' : num(v),
      tipEur = (v) => Math.abs(v) >= 1e12 ? compact(v) + ' €' : tpEur(v), clock = observedTimeFormat.format;
    if (pc.fmt === 'dataQuality') { text = pgDataQuality(r); tip = text + '\nAssenza di anomalie registrate non certifica i fondamentali né la previsione.'; }
    else if (pc.fmt === 'observedVol' || pc.fmt === 'observedMdd') {
      const risk = pgObservedRisk(r), value = pc.fmt === 'observedVol' ? risk.volatility : risk.maxDrawdown;
      if (Number.isFinite(value)) text = num(value);
      tip = 'Solo misura storica disponibile; nessun valore tipico o ribasso stimato sostituisce un dato assente.' +
        (risk.span ? '\nStorico disponibile: ' + Math.round(risk.span) + ' giorni.' : '') + (risk.retrievedAt ? '\nAcquisizione: ' + new Date(risk.retrievedAt).toLocaleString('it-IT') : '') + '\nNon è un limite alle perdite future.';
    } else {
      const z = pgLiveScenario(r, pc.h || pgSelectedH());
      if (!z.available) tip = z.why;
      else {
        const q = z.quote;
        trackObservedExpiry(q.quoteAt + PG_EXECUTABLE_MAX_AGE + 1);
        if (pc.fmt === 'riaExpected') {
          text = num(z.pricePerformancePct);
          color = z.pricePerformancePct > 0 ? '#138a43' : z.pricePerformancePct < 0 ? '#d32f2f' : '';
          tip = 'Proiezione cumulata del modello fondamentale a ' + pc.lbl + ' dal prezzo di acquisto (ask) attuale.' +
            '\nPrezzo medio futuro stimato ' + tipEur(q.mid * z.model.priceOnlyGrossMean) + ' / ask ' + tipEur(q.ask) + ' − 1 = ' + text +
            '\nSolo variazione del prezzo. Dividendi distribuiti, imposte e commissioni esclusi. Accuratezza previsionale non dimostrata sul periodo scelto.';
        } else if (pc.fmt === 'livePrice') {
          text = num(z.pricePerformancePct);
          tip = 'Performance futura STIMATA del solo prezzo: (prezzo medio futuro del modello / ask attuale − 1) × 100.' +
            '\nCumulativa per ' + pc.lbl + ', percorso fondamentale ricalcolato anno per anno. Dividendi pagati in contanti esclusi; imposte, commissioni e spread di vendita esclusi. Non è il rendimento netto.';
        } else {
          const period = (PG_H.find(x => x[0] === z.h) || [0, z.h + ' anni'])[1];
          text = period + ' · ' + num(z.meanNetPct) + ' · ' + pgEur(z.meanNetPct) + ' · P(utile) ' + num(z.probabilityProfitPct).replace('+', '') + ' · P10 ' + pgEur(z.p10NetPct) + ' · ' + clock(q.quoteAt);
          color = z.meanNetPct > 0 ? '#138a43' : '#d32f2f';
          const tax = z.model.taxScenario;
          const dividends = tax && tax.foreignDividendWithholding === null ?
            'dividendi 26%; quota white-list non verificata' :
            'dividendi: ipotesi estero 15%, poi Italia 26% sul netto = 37,1%; residenza/trattato/ritenuta non verificati, crediti/rimborsi esclusi; non limite massimo';
          tip = 'Margine netto: media condizionale a ' + period + '; capitale ' + tipEur(PG_CAP) +
            '\nMedia ' + tipNum(z.meanNetPct) + '; P(utile) ' + tipNum(z.probabilityProfitPct).replace('+', '') + '; P10 ' + tipNum(z.p10NetPct) + ' (' + tipEur(z.p10NetPct * PG_CAP / 100) + '). Il 10% degli esiti è peggiore; non perdita massima.' +
            '\nFiscalità di scenario non verificata: guadagni 26%; ' + (tax ? dividends : 'dividendi: scenario non disponibile') + '.' +
            '\nCosti: 1 € acquisto + 1 € vendita; bollo stimato 0,2% annuo. Acquisto all’ask; spread bid/ask una sola volta.' +
            '\nVendita: stesso spread relativo odierno, bid futuro ignoto. Dividendi reinvestiti a mid senza altre commissioni.';
        }
        tip += '\nAsk ' + tipEur(q.ask) + '; bid ' + tipEur(q.bid) + '; mid ' + tipEur(q.mid) + '; borsa ' + q.exchange + '; EUR.' +
          '\nOra bid ' + clock(q.bidAt) + ', ask ' + clock(q.askAt) + ' (Roma); freschi ≤2 minuti. Senza profondità; esecuzione non garantita.' +
          '\nModello NON CALIBRATO/VALIDATO; non promessa di guadagno.';
      }
    }
    let span = c.querySelector('.trsort-pv');
    if (!span) { span = document.createElement('span'); span.className = 'trsort-pv'; c.appendChild(span); }
    if (span.textContent !== text) span.textContent = text;
    if (span.style.color !== color) span.style.color = color;
    if (c.title !== tip) c.title = tip;
  }

  function modelLiveQuote(r, now = Date.now()) {
    if (!r) return null;
    if (pgQuoteOverride.has(r)) return pgQuoteOverride.get(r);
    try {
      const isin = String(r.isin || r.id || ''), p = perf[isin], k = liveTk.get(isin);
      const valid = (q) => !!q && !q.f && Number.isFinite(q.px) && q.px > 0 &&
        Number.isFinite(q.t) && q.t > LIVE_T0 && q.t <= now + 60000 && now - q.t <= 864e5 &&
        (q.tt === null || q.tt === undefined || (Number.isFinite(q.tt) && q.tt > 0 && q.tt <= now + 60000));
      let base = SN0(r, 'technical.quoteLastPriceToday');
      if (!(base > 0)) base = SN0(r, 'price');
      if (!(base > 0) && valid(p) && Number.isFinite(p.d) && p.d > -50 && p.d < 100) base = p.px / (1 + p.d / 100);
      if (!(base > 0)) return null;
      const compatible = (q) => valid(q) && Math.abs(q.px / base - 1) <= 0.15;
      const pp = compatible(p) ? p : null, kk = compatible(k) ? k : null;
      if (!pp && !kk) return null;
      const useTick = !!kk && (!pp || (Number.isFinite(kk.tt) && Number.isFinite(pp.tt) ? kk.tt >= pp.tt : kk.t >= pp.t));
      const q = useTick ? kk : pp;
      const spreadOk = (v) => Number.isFinite(v) && v >= 0 && v < 1;
      const sq = spreadOk(q.sp) ? q : pp && spreadOk(pp.sp) ? pp : null;
      return { px: q.px, t: q.t, tt: q.tt || null, base, sp: sq ? sq.sp : null,
        spreadTime: sq ? sq.t : null, source: useTick ? 'ticker' : 'performance' };
    } catch (e) { return null; } // dati non ancora inizializzati
  }
  const SN = (r, k, senzaVal) => {
    if (fieldQuarantine(r, k)) return null;
    let n = SN0(r, k);
    const t = LIVE_K[k];
    if ((k === 'peRatio' || k === 'pbRatio') && n !== null) { const fx = peFix(r); if (fx) { n = k === 'peRatio' ? fx.pe : fx.pb; if (n === null) { VALX.stato.delete(String(r.isin || r.id || '') + (k === 'peRatio' ? '|pe' : '|pb')); return null; } } }
    if (VAL_K[k] && !senzaVal) { n = valida(r, k, n); if (n === null) return null; }
    if (!t || (n === null && t !== 1)) return n;
    try {
      const p = perf[String(r.isin || r.id || '')], quote = modelLiveQuote(r);
      if (!quote) return n;
      const f = quote.px / quote.base;
      if (t === 1) return quote.px;
      // A reference price must accompany the screener multiple. Previous close is
      // useful for checking the price scale, but is no evidence for the multiple's basis.
      if ((t === 2 || t === 3) && !(SN0(r, 'technical.quoteLastPriceToday') > 0 || SN0(r, 'price') > 0)) return n;
      if (t === 2) return n * f;
      if (t === 3) return n / f;
      if (!p || !rngSano(p, String(r.isin || r.id || ''))) return n;
      const H = p.px / p.nh, L = H / p.rng;
      if (t === 5) return H;
      if (t === 6) return L;
      return H > L ? Math.max(0, Math.min(1, (quote.px - L) / (H - L))) : n;
    } catch (e) { return n; } // prima dell'avvio dei dati live
  };
  const SP = (a, b) => (a > 0 && b > 0 ? (a / b - 1) * 100 : null);
  const S100 = (r, k) => { const v = SN(r, k); return v === null ? null : v * 100; };
  const PX = (r) => SN(r, 'technical.quoteLastPriceToday');
  const FIN_RE = /bancar|assicur|investiment/i;
  const nonFin = (r, k) => (FIN_RE.test(String(r['descriptive.businessSector'] || '')) ? null : SN(r, k));
  const SEL_COLS = ['isin', 'core.shortName', 'technical.quoteLastPriceToday', 'technical.deltaClosingPricePct1d', 'technical.highPrice52w', 'technical.lowPrice52w',
    'technical.gapPctLastEarnings', 'technical.smaPrice200d',
    'technical.emaPrice50d', 'technical.smaPrice150d', 'technical.highLowFraction52w', 'technical.todayIsLow52w', 'technical.adrPct20d',
    'technical.atrPct14d', 'technical.trAvgDailyValueTraded5d', 'technical.rsi14d', 'technical.mfi14d', 'technical.adx14d',
    'technical.plusDi14d', 'technical.minusDi14d', 'technical.macdLine', 'fundamental.quarterlyEpsGrowthLatest',
    'fundamental.annualEpsGrowthLatest', 'fundamental.annualEpsGrowth1y', 'fundamental.annualEpsGrowth2y', 'fundamental.annualEpsGrowth3y',
    'fundamental.peRatio', 'fundamental.dividendYield', 'fundamental.pbRatio',
    'fundamental.beta', 'fundamental.annualSalesGrowthLatest', 'fundamental.returnOnEquity', 'fundamental.returnOnInvestedCapital',
    'fundamental.operatingMargin', 'fundamental.netProfitMargin', 'fundamental.annualFreeCashFlowLatest', 'fundamental.annualDebtToEbitda',
    'fundamental.debtToEquity', 'descriptive.businessSector', 'fundamental.marketCap',
    'fundamental.priceToFreeCashFlow', 'fundamental.evToEbitda', 'fundamental.targetPrice', 'fundamental.pegRatio'];

  // L'app carica gli ETF 100 alla volta chiedendo i dettagli di ognuno: ~3.000 ETF tengono occupata la pagina per
  // 2-3 minuti. Dopo il primo caricamento completo si salvano (24 h) solo gli ETF che possono superare i categorici
  // di almeno un orizzonte (niente leva, TER < 0,70%, dimensione > 50 Mln): le aperture successive sono immediate.
  // (dal 7/12 «ETF selezione 2» non ha il minimo di dimensione: in cache tutti gli ETF senza leva, ~1,6 MB)
  // 8/12/2026: la lista salvata sta in IndexedDB (nel localStorage non c'era piu posto) e porta una versione: quella
  // di prima aveva solo gli ETF sopra 50 Mln e va ricaricata una volta
  const ETFC_V = 4, ETFC_TTL = 24 * 3600e3, ETFC_MAX = 7 * 24 * 3600e3;
  try { localStorage.removeItem('trsort.etfrows'); } catch (e) { /* niente */ }
  let etfC = null, etfCLetta = false;
  // lista rimasta nel localStorage dalle versioni di prima: si usa subito e poi passa in IndexedDB
  try { etfC = JSON.parse(localStorage.getItem('trsort.etfrows3') || 'null') || JSON.parse(localStorage.getItem('trsort.etfrows2') || 'null'); } catch (e) { etfC = null; }
  const etfCOk = (c) => !!(c && Array.isArray(c.rows) && c.rows.length > 50);
  // si puo usare per completare la lista (anche se non e di oggi)
  const etfCUso = () => etfCOk(etfC) && Date.now() - etfC.t < ETFC_MAX;
  // lista completa e recente: non serve ricaricare
  const etfCFresh = () => etfCOk(etfC) && etfC.v === ETFC_V && etfC.complete === true && Array.isArray(etfC.allRows) && etfC.allRows.length === etfC.sourceReceived && Date.now() - etfC.t < ETFC_TTL;
  const etfDb = () => new Promise((res, rej) => {
    const o = indexedDB.open('trsort-etf', 1);
    o.onupgradeneeded = () => o.result.createObjectStore('c');
    o.onsuccess = () => res(o.result);
    o.onerror = () => rej(o.error);
  });
  const etfLocaleVia = () => { try { localStorage.removeItem('trsort.etfrows2'); localStorage.removeItem('trsort.etfrows3'); } catch (e) { /* niente */ } };
  async function etfScrivi(c) {
    try {
      const db = await etfDb();
      await new Promise((res, rej) => { const t = db.transaction('c', 'readwrite'); t.objectStore('c').put(c, 'rows'); t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); });
      db.close();
      etfLocaleVia(); // solo dopo che la copia e al sicuro
    } catch (e) { /* resta quella in memoria */ }
  }
  async function etfLeggi() {
    try {
      const db = await etfDb();
      const x = await new Promise((res) => { const q = db.transaction('c').objectStore('c').get('rows'); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); });
      db.close();
      if (etfCOk(x) && (!etfCOk(etfC) || x.t >= etfC.t)) { etfC = x; etfLocaleVia(); }
      else if (etfCOk(etfC)) await etfScrivi(etfC);
    } catch (e) { /* senza IndexedDB si ricarica dall'app */ }
    etfCLetta = true;
  }
  const etfCPronto = etfLeggi();
  function etfStatic(r) {
    return !isLev(r); // leva e short: modelli non applicabili
  }
  // ETF che l'app ha consegnato a ogni scheda (serve a sapere se l'elenco e arrivato tutto: contando tutta la pagina,
  // una scheda riaperta con le sole prime righe risultava completa)
  const etfVivi = new WeakMap();
  // Conserva quanto l'app ha effettivamente consegnato, prima del merge con vecchie cache.
  // Anche un caricamento parziale deve essere esportabile senza promuoverlo a completo.
  const etfReceived = new WeakMap();
  const etfSourceIds = new Set(); // ISIN ricevuti da una scheda o dal catalogo ETF di Trade Republic
  function captureEtfReceived(ast, rows) {
    if (!Array.isArray(rows)) return;
    let e = etfReceived.get(ast);
    if (!e) { e = { rows: new Map(), batches: 0, largestBatchRows: 0, largestBatchUnique: 0, largestBatchWithoutId: 0, observedAt: null, lastArray: null }; etfReceived.set(ast, e); }
    e.lastArray = rows; e.batches++; e.observedAt = Date.now();
    const ids = new Set(), changedRows=[]; let withoutId = 0;
    for (const r of rows) {
      const id = r && (r.isin || r.id);
      if (!id) { withoutId++; continue; }
      ids.add(String(id));
      etfSourceIds.add(String(id));
      const before=e.rows.get(String(id));
      e.rows.set(String(id), JSON.parse(JSON.stringify(r)));
      if(!before || before.name!==r.name || before['core.shortName']!==r['core.shortName'] ||
         before.price!==r.price || before['technical.quoteLastPriceToday']!==r['technical.quoteLastPriceToday']) changedRows.push(r);
    }
    if(changedRows.length && typeof algStoreNative==='function') algStoreNative('etf',changedRows);
    if (rows.length >= e.largestBatchRows) {
      e.largestBatchRows = rows.length; e.largestBatchUnique = ids.size; e.largestBatchWithoutId = withoutId;
    }
  }
  const viviDi = (ast) => { let s = etfVivi.get(ast); if (!s) etfVivi.set(ast, (s = new Set())); return s; };
  const vuoto = (v) => v === null || v === undefined || v === '';
  // L'app consegna alcune righe senza i dettagli (TER, P/E, dimensione...): una riga incompleta non deve cancellare quella
  // completa gia salvata, altrimenti lo strumento risulta n.d. ed esce da classifica e avvisi (visto l'8/12/2026)
  const ETF_CAMPI = ['name', 'ter', 'peRatio', 'pbRatio', 'yield', 'aum', 'etfType', 'distribution', 'underlyingIndex', 'region', 'sector'];
  const etfUnite = new WeakMap();
  function etfCompleta(r, c) {
    if (!c || c === r || !ETF_CAMPI.some((k) => vuoto(r[k]) && !vuoto(c[k]))) return r;
    const g = etfUnite.get(r);
    if (g && g.c === c && Object.keys(r).every((k) => vuoto(r[k]) || g.o[k] === r[k])) return g.o; // stesso oggetto: i calcoli in memoria restano
    const o = Object.assign({}, c);
    // Conserva l'eta della fonte ereditata: il nuovo salvataggio dell'elenco non rende freschi questi campi.
    const cachedFields = Object.assign({}, c._trsortCachedFields || {});
    const oldSnapshot = etfC && Number.isFinite(etfC.t) ? etfC.t : null;
    for (const k in c) if (k !== '_trsortCachedFields' && vuoto(r[k]) && !vuoto(c[k])) {
      if (!cachedFields[k]) cachedFields[k] = { t: oldSnapshot, basis: 'cache_snapshot_not_field_publication', fresh: false };
    }
    for (const k in r) if (k !== '_trsortCachedFields' && !vuoto(r[k])) {
      o[k] = r[k];
      if (r._trsortCachedFields && r._trsortCachedFields[k]) cachedFields[k] = r._trsortCachedFields[k];
      else delete cachedFields[k];
    }
    if (Object.keys(cachedFields).length) o._trsortCachedFields = cachedFields;
    else delete o._trsortCachedFields;
    etfUnite.set(r, { c, o });
    return o;
  }
  function saveEtfC(rows, totale, vivi) {
    if (!(totale > 0) || !vivi || !vivi.size || vivi.size < totale) return;
    if (etfCOk(etfC) && etfC.n > 0 && totale < 0.8 * etfC.n) return; // elenco filtrato: quello completo salvato resta
    // elenco arrivato per intero: gli ETF che non ci sono piu escono dalla lista salvata
    rows = rows.filter((r) => vivi.has(String(r.isin || r.id)));
    const allRows = rows.map((r) => { const o = {}; for (const k in r) { const v = r[k]; if (!vuoto(v)) o[k] = v; } return o; });
    const keep = allRows.filter(etfStatic);
    etfC = { t: Date.now(), n: rows.length, v: ETFC_V, complete: true, sourceTotal: totale, sourceReceived: vivi.size, rows: keep, allRows };
    if(typeof algStoreNative==='function') algStoreNative('etf',allRows);
    etfScrivi(etfC);
  }
  function etfMerged(cur) {
    const m = new Map();
    for (const r of (etfC.allRows || etfC.rows)) {
      const id = String(r.isin || r.id || '');
      if (id) { etfSourceIds.add(id); m.set(id, r); }
    }
    for (const r of cur) { const i = String(r.isin || r.id); m.set(i, etfCompleta(r, m.get(i))); }
    return [...m.values()];
  }
  const SEL_Y = [0.5, 1, 3, 5];
  // RANGE 52 SETTIMANE (utente 8/12/2026 «Correggi»): quello di Trade Republic e rotto se il massimo e oltre 30 volte il
  // minimo, se il prezzo sta oltre il 25% sopra il massimo, o se risulta sotto il massimo molto piu di quanto lo strumento
  // sia mai sceso nell'anno (S&P 500 IE00B3YCGJ38: massimo 87 volte il prezzo). Allora vale quello di un ETF sullo stesso
  // indice con un range sano (la posizione nel range e la stessa); senza gemello, nessun range.
  function rngSano(p, isin) {
    if (!p || p.f || !(p.nh > 0) || !(p.rng >= 1) || p.rng > 30 || p.nh > 1.25) return false;
    const e = trC[isin], dd = e && e.y && typeof e.y.dd === 'number' ? Math.abs(e.y.dd) : null;
    return !(dd !== null && (1 - p.nh) * 100 > dd + 25);
  }
  // classe coperta in una valuta / non coperta: il range 52 settimane cambia (S&P 500: ~77% non coperto, ~55% coperto EUR).
  // null = gestione attiva o «enhanced»: nessun gemello affidabile
  function rngTag(r) {
    const t = (String(r.name || '') + ' ' + String(r.underlyingIndex || '')).toLowerCase().replace(/\bun-?hedged\b|\bnon[- ]hedged\b/g, ' ');
    if (/\bactive\b|enhanced|premium|equal weight/.test(t)) return null;
    if (!/hedg|\bhdg\b|\b(eur|usd|chf|gbp|jpy)h\b/.test(t)) return 'U';
    const m = t.match(/\b(eur|usd|chf|gbp|jpy|sek|mxn|cad|aud)[- ]?(?:daily )?(?:hedg|hdg)|hedged (?:to |in )?(eur|usd|chf|gbp|jpy|sek|mxn|cad|aud)\b|\b(eur|usd|chf|gbp|jpy)h\b/);
    if (m) return 'H' + (m[1] || m[2] || m[3]);
    const c = t.match(/\b(eur|usd|chf|gbp|jpy|sek|mxn|cad|aud)h?\b/g);
    return 'H' + (c ? [...new Set(c.map((x) => x.slice(0, 3)))].sort().join('') : '?');
  }
  function rngDi(isin, r) {
    const p = perf[isin];
    if (!p || p.f || !(p.nh > 0) || !(p.rng >= 1)) return null;
    if (rngSano(p, isin)) return { nh: p.nh, rng: p.rng, da: null };
    if (!isEtfR(r) || !gemOk(r)) return null;
    const tag = rngTag(r), G = gemelli(), ok = [];
    if (tag === null || isLev(r)) return null;
    for (const j of G.all.get(idxNorm(r)) || []) {
      const g = G.byI.get(j);
      if (j !== isin && g && rngSano(perf[j], j) && (!p || !(p.t > 0) || Math.abs(perf[j].t - p.t) < 6 * 3600e3) && !isLev(g) && rngTag(g) === tag) ok.push(j);
    }
    if (!ok.length) return null;
    return { nh: medi(ok.map((j) => perf[j].nh)), rng: medi(ok.map((j) => perf[j].rng)), da: ok[0], n: ok.length };
  }
  function etfRangePos(r) {
    const e = rngDi(String(r.isin || r.id), r);
    if (!e || !(e.rng > 1)) return null;
    const lo = 1 / e.rng, p = perf[String(r.isin || r.id)], q = modelLiveQuote(r);
    const nh = q && p && p.px > 0 ? e.nh * q.px / p.px : e.nh;
    return clamp((nh - lo) / (1 - lo), 0, 1) * 100;
  }
  function etfHv(r, k) { if (k === 's200') return priceDev(r); const h = etfH[String(r.isin || r.id)]; return h && !h.f && typeof h[k] === 'number' ? h[k] : null; }

  /* ---------- VADEMECUM (documento utente "Vademecum_classifica_ETF_azioni", 7/12/2026) ----------
     Passo 1 obbligatorio: azioni valore medio scambiato 5G > 300 k EUR; ETF dimensione > 50 Mln EUR (il valore
     scambiato degli ETF non esiste nei dati TR: volume 0 nello storico, requisito non applicabile).
     Passo 2: ogni parametro 2/1/0 punti (dato mancante = 1 punto, come il free cash flow nel documento).
     Passo 3: moltiplicatore per gruppo e orizzonte. Passo 4: classe A/B/C. Passo 5: punteggio % = punti / max. */
  const VAD_M = { trend: [3, 2, 1, 1], fond: [2, 2, 3, 3], strut: [1, 1, 2, 3], prezzo: [1, 2, 2, 3] };
  const VAD_C = { s: { a: [18, 17, 18, 20], b: [13, 12, 13, 14] }, e: { a: [13, 11, 11, 15], b: [9, 8, 8, 11] } };
  const isEtfR = (r) => !!r && (r.ter !== undefined || r.etfType !== undefined || r.distribution !== undefined || etfSourceIds.has(String(r.isin || r.id || '')));
  const VAD_BANK = /banc|bank|assicur|insur/i;
  const pts = (v, two, one) => (v === null || v === undefined || !isFinite(v) ? 1 : two(v) ? 2 : one(v) ? 1 : 0);
  const r2 = (x) => Math.round(x * 100) / 100;
  // F3: media crescita EPS (attuale, FY-1, FY-2, FY-3) in %, massimo 15%
  function epsAvg(r) {
    const v = ['fundamental.annualEpsGrowthLatest', 'fundamental.annualEpsGrowth1y', 'fundamental.annualEpsGrowth2y', 'fundamental.annualEpsGrowth3y'].map((k) => S100(r, k)).filter((x) => x !== null);
    return v.length ? Math.min(15, v.reduce((a, b) => a + b, 0) / v.length) : null;
  }
  // F5 azioni (annuo, lordo): dividendo % + F3 + F4; F4 = ((P/E settore o 16) / P/E)^(1/N) - 1, N = anni (min 1)
  function stockGross(r, N) {
    const f3 = epsAvg(r), pe = SN(r, 'fundamental.peRatio');
    if (f3 === null || !(pe > 0)) return null;
    const dyv = S100(r, 'fundamental.dividendYield');
    const ref = secPE[r['descriptive.businessSector']] || 16;
    return (dyv === null ? 0 : dyv) + f3 + (Math.pow(ref / pe, 1 / Math.max(1, N)) - 1) * 100;
  }
  // F7 ETF (annuo, lordo): 100 / P/E indice + 1,5 - TER %
  // ETF obbligazionari: TR da il P/E degli emittenti, che non misura il rendimento di un fondo di obbligazioni
  // (F7 dava +11% annuo a un high yield con cedola 6,5%): per questi si usa il rendimento cedolare - TER
  // un ETF che Trade Republic classifica azionario non e obbligazionario, anche con settore "Obbligazioni..." (visto su
  // MSCI ACWI e altri 12, che restavano senza netto)
  const isBondEtf = (r) => !/^(equit|azion)/i.test(String(r.etfType || '')) && (/fixed/i.test(String(r.etfType || '')) || /obbligaz/i.test(String(r.sector || '')) || /\bbond|treasur|govt|gilt|\btips\b|aggregate|corporate|high yield|floating rate|t-bill|money market/i.test(String(r.name || '') + ' ' + String(r.underlyingIndex || '')));
  // Native ETF rows use the application contract "yield = fraction". This is
  // an explicit model input convention, not a magnitude guess or a claim that
  // an independent native formatter has been verified. Imported/conflicting
  // unit metadata is unavailable until reconciled with the provider schema.
  const ETF_YIELD_UNIT_CONTRACT = Object.freeze({ unit: 'fraction', basis: 'Contratto applicativo ETF TR: frazione; formatter nativo non verificato indipendentemente' });
  function etfYieldInfo(r) {
    const declared = r && r.__trsortUnits && r.__trsortUnits.yield;
    if (declared !== undefined && declared !== 'fraction') return { pct: null, unit: null, basis: 'Unità yield ambigua o incompatibile: ' + String(declared) };
    const raw = SN(r, 'yield');
    if (!Number.isFinite(raw) || raw < 0) return { pct: null, unit: 'fraction', basis: ETF_YIELD_UNIT_CONTRACT.basis };
    return { pct: raw * 100, unit: 'fraction', basis: ETF_YIELD_UNIT_CONTRACT.basis };
  }
  function etfGross(r) {
    const t = SN(r, 'ter'), ter = t === null || t < 0 ? 0.35 : t * 100; // TER mancante: costo medio, non zero
    if (isBondEtf(r)) {
      const y = etfYieldInfo(r).pct;
      if (y === null) return null;
      return y > 0 && y <= 9 ? y - ter : null; // fuori scala nei dati TR (es. 14,6%): n.d.
    }
    const pe = SN(r, 'peRatio');
    if (!(pe > 0)) return null;
    return 100 / pe + 1.5 - ter;
  }
  // netto sull'orizzonte: crescita annua composta per h anni, poi 26% di imposta sul guadagno (x 0,74)
  function vadNet(G, h) {
    if (G === null || !isFinite(G)) return null;
    if (G <= -100) return -100;
    const cum = Math.pow(1 + G / 100, h) - 1;
    return r2((cum > 0 ? cum * 0.74 : cum) * 100);
  }
  const F6 = (r, hi) => vadNet(stockGross(r, SEL_Y[hi]), 1);
  const F7 = (r) => vadNet(etfGross(r), 1);
  // tipo di ETF: 2 globale o indice ampio, 1 regionale o settoriale, 0 tematico, a leva o short
  const BROAD_RE = /msci world|msci acwi|all[- ]?world|ftse developed world|global aggregate|total world|s&p 500|msci usa\b|total (us )?market|russell (1000|3000)\b|\bworld\b|\bglobal\b/i;
  const NARROW_RE = /information tech|\btech|tecnolog|health|sanit|financ|energ|utilit|industrial|materials|consumer|real estate|immobil|telecom|communicat|semicond|bank|insur|pharma|biotech|oil|gold|silver|mining|miner|momentum|value|quality|min(imum)? vol|dividend|small cap|esg leaders?\b.*sector|equal weight sector/i;
  const THEME_RE = /cyber|robot|automation|artificial|\bai\b|blockchain|crypto|bitcoin|metaverse|gaming|esport|cloud|clean|hydrogen|battery|lithium|uranium|nuclear|space|defen[cs]|cannabis|genom|electric|mobility|digital|innovation|fintech|water|acqua|disrupt|quantum|\b5g\b|internet of things|\biot\b|smart|ageing|aging|millennial|kensho|thematic|megatrend|future|e-commerce|ecommerce|security|semiconductor|biotech|renewable|solar|wind/i;
  function etfKind(r) {
    const index = String(r.underlyingIndex || '').trim() || r.index;
    const txt = [r.name, index, r.sector].filter(Boolean).join(' | ');
    if (isLev(r) || THEME_RE.test(txt)) return 0;
    const sec = String(r.sector || ''), reg = String(r.region || '');
    if (BROAD_RE.test(String(index || r.name || '')) && !NARROW_RE.test(txt)) return 2;
    if (reg === 'Globale' && /tra i diversi settori/i.test(sec) && !/small/i.test(sec)) return 2;
    return 1;
  }
  function vadPass(r) {
    if (isEtfR(r)) { const a = SN(r, 'aum'); return a !== null && a > 50e6; }
    const v = SN(r, 'technical.trAvgDailyValueTraded5d');
    return v !== null && v > 3e5;
  }
  function vad(r, hi) {
    if (!r) return null;
    if (!vadPass(r)) return { excl: true };
    const etf = isEtfR(r), L = [];
    if (!etf) {
      // tabella convenienza dell'utente: in lista solo chi non e sopra il prezzo obiettivo, ha il range 52S sotto il 40%
      // ed e almeno «conveniente» (5 su 8); classe A da 7 («molto conveniente»)
      const T4 = (convParams(r, true) || []).filter((x) => x.s4), t = tabSomma(T4, false), porta = azPorta(r);
      const cls = !porta.ok || t.sc === null || t.sc < 5 ? 'C' : t.sc >= 7 ? 'A' : 'B';
      return { pts: t.pts, max: t.maxA, pct: t.sc === null ? 0 : Math.round(t.sc / 8 * 1000) / 10, cls, sc: t.sc, porta, net: F6(r, hi), etf,
        L: T4.map((x) => ({ n: x.n, v: x.v, p: x.pt !== null ? x.pt : x.n === 'P/E (terzili)' || x.n === 'Crescita EPS annuale attuale' ? null : 0, m: 1, g: null })) };
    }
    const add = (n, v, p, g) => L.push({ n, v: v === null || v === undefined || !isFinite(v) ? null : r2(v), p, g, m: VAD_M[g][hi] });
    const f1 = etfRangePos(r);
    add('Posizione range 52S (F1)', f1, pts(f1, (v) => v >= 50 && v <= 95, (v) => v >= 25), 'trend');
    const f2 = priceDev(r);
    add('Prezzo vs SMA 200G (F2)', f2, pts(f2, (v) => v >= 0 && v <= 25, (v) => v >= -10 && v <= 40), 'trend');
    add('Tipo di ETF', null, etfKind(r), 'strut');
    const t0 = SN(r, 'ter'), t = t0 !== null && t0 < 0 ? null : t0;
    add('TER %', t === null ? null : t * 100, pts(t === null ? null : t * 100, (v) => v < 0.3, (v) => v <= 0.6), 'strut');
    const f7 = F7(r);
    add('Rendimento netto atteso ETF % (F7)', f7, pts(f7, (v) => v > 5, (v) => v >= 3), 'prezzo');
    const tot = L.reduce((a, x) => a + x.p * x.m, 0), max = L.reduce((a, x) => a + 2 * x.m, 0);
    const C = VAD_C.e;
    return { pts: tot, max, pct: Math.round(tot / max * 1000) / 10, cls: tot >= C.a[hi] ? 'A' : tot >= C.b[hi] ? 'B' : 'C', L, net: etf ? F7(r) : F6(r, hi), etf };
  }
  window.__trsortVad = vad;
  function docScore(r, hi) { if (!r) return undefined; const v = vad(r, hi); return !v || v.excl ? null : v.pct; }
  function vadEval(r, hi) { const v = vad(r, hi); const ok1 = !!v && !v.excl; return { ok: ok1 && v.cls !== 'C', hard: ok1, soft: ok1 ? v.pct / 100 : 0, fails: ok1 ? (v.cls === 'C' ? ['classe C'] : []) : ['requisito obbligatorio'], v }; }
  const evalStock = vadEval;
  const evalEtf = vadEval;

  // opzioni filtro grezze (id dei filtri capitalizzazione e valore scambiato)
  let rawOpt = null;
  async function selBaseOps(min) {
    if (!rawOpt) {
      try { const r = await nativeFetch.call(window, API + '/options', { credentials: 'include' }); if (r.ok) rawOpt = await r.json(); } catch (e) { rawOpt = null; }
    }
    const o = rawOpt;
    if (!o || !Array.isArray(o.indicators) || !Array.isArray(o.filters)) return [];
    const op = (name, period, min) => {
      const ind = o.indicators.find((x) => x.name === name);
      const fl = ind && o.filters.find((x) => x.indicatorId === ind.id && x.type === 'range');
      if (!fl) return null;
      const v = { filterId: fl.id, type: 'range', config: { target: { min, max: null } } };
      if (period) v.period = period;
      return { op: 'add', path: '', value: v };
    };
    return [op('trAvgDailyValueTraded', '5d', min || 3e5)].filter(Boolean);
  }
  const selUniM = new Map(); // una lista per scheda (selezionati e selezione 2 insieme non si rubano la cache)
  const selInfo = { stock: null, stock2: null };
  async function selUniverse(id, cols, userOps, headers, v) {
    const key = id + '|' + cols.join(',') + '|' + JSON.stringify(userOps);
    const selUni = selUniM.get(id);
    if (selUni && selUni.key === key && (selUni.p || Date.now() - selUni.t < (marketOpen(Date.now()) ? 240e3 : 900e3))) return selUni.p || selUni.items;
    const ent = { key, t: 0, items: null, p: null };
    ent.p = (async () => {
      // selezione 2: nessun filtro di base (richiesta utente "togli tutti i filtri")
      // selezione 2: solo scambi medi su TR >= 10.000 EUR/giorno (sotto, prezzo e uscita poco affidabili)
      const body = JSON.stringify((await selBaseOps(v === 2 ? 1e4 : 3e5)).concat(userOps));
      const hd = new Headers(headers || {});
      hd.set('content-type', 'application/json');
      let all = [], cur = null;
        const cursors = new Set();
      do {
        let u = API + '/' + id + '/items/query?pageSize=1000&sortBy=technical.trAvgDailyValueTraded5d&sortOrder=desc&columns=' + cols.join(',');
        if (cur) u += '&cursor=' + encodeURIComponent(cur);
        let r;
        try { r = await nativeFetch.call(window, u, { method: 'POST', credentials: 'include', headers: hd, body }); } catch (e) { throw incompleteStockData('rete: ' + String(e && e.message || e)); }
        if (!r.ok) throw incompleteStockData('HTTP ' + r.status);
        let j;
        try { j = await r.json(); } catch (e) { throw incompleteStockData('JSON non leggibile'); }
        cur = stockPageCursor(j, cursors);
        all = all.concat(j.items);
      } while (cur);
      const seen = new Set();
      ent.items = all.filter((x) => x && x.isin && !seen.has(x.isin) && seen.add(x.isin));
      if(typeof algStoreNative==='function') algStoreNative('stock',ent.items);
      try { secPeUpdate(ent.items); } catch (e) { /* al prossimo caricamento */ }
      if (v === 2 && !userOps.length) { try { raUniverse(ent.items); } catch (e) { /* al prossimo caricamento */ } }
      ent.t = Date.now();
      ent.p = null;
      return ent.items;
    })();
    selUniM.set(id, ent);
    try { return await ent.p; } catch (e) { if (selUniM.get(id) === ent) selUniM.delete(id); throw e; }
  }
  async function selStockResponse(id, url, userOps, headers) {
    const u = new URL(url);
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.searchParams.get('cursor')) return json({ total: null, items: [], cursor: null });
    const sb = u.searchParams.get('sortBy');
    const cols = [...new Set([...(u.searchParams.get('columns') || '').split(',').filter(Boolean), ...SEL_COLS, ...(sb ? [sb] : [])])].sort();
    const v = selVarId(id);
    const items = await selUniverse(id, cols, userOps, headers, v);
    const hi = selH;
    const tradable = (r) => (SN(r, 'technical.trAvgDailyValueTraded5d') || 0) > 3e5;
    const cand = v === 2 ? m2StockList(items, hi) : items.filter((r) => tradable(r) && evalStock(r, hi).ok);
    if (sb) {
      const dir = String(u.searchParams.get('sortOrder') || 'desc').toLowerCase() === 'asc' ? 1 : -1;
      const v = (r) => (r[sb] === undefined || r[sb] === '' ? null : r[sb]);
      cand.sort((a, b) => cmp(v(a), v(b), dir));
    }
    selInfo[v === 2 ? 'stock2' : 'stock'] = { n: cand.length, of: items.length, h: hi };
    return json({ total: cand.length, items: cand, cursor: null });
  }

  // storico giornaliero ETF (1 anno) -> SMA 200, RSI 14 (Wilder), ADR 20
  let etfH = {};
  try { etfH = JSON.parse(localStorage.getItem('trsort.etfh') || '{}') || {}; } catch (e) { etfH = {}; }
  const ETFH_TTL = 12 * 3600e3;
  for (const k of Object.keys(etfH)) if (!etfH[k] || Date.now() - etfH[k].t > 2 * ETFH_TTL) delete etfH[k];
  let etfHBusy = false, etfHDirty = false, etfHSaved = 0;
  // unione con quanto salvato dalle altre finestre: vince il piu recente, un segnaposto non sostituisce mai un dato buono
  function mergeEtfH() {
    let n = false;
    try {
      const disk = JSON.parse(localStorage.getItem('trsort.etfh') || '{}') || {};
      for (const k in disk) { const d = disk[k], m = etfH[k]; if (d && d.t && Date.now() - d.t <= 2 * ETFH_TTL && (!m || (m.f && !d.f) || (d.t > m.t && !(d.f && !m.f)))) { etfH[k] = d; n = true; } }
    } catch (e) { /* niente */ }
    return n;
  }
  function saveEtfH() { etfHSaved = Date.now(); try { mergeEtfH(); localStorage.setItem('trsort.etfh', JSON.stringify(etfH)); } catch (e) { /* spazio pieno */ } }
  function senzaMedie(h) { if (h && !h.f) h.s200 = h.sma = h.rsi = h.adr = null; }
  async function fetchHist(isin) {
    const one = (ex) => q({ type: 'aggregateHistoryLight', range: '1y', id: isin + '.' + ex }, 10000);
    let a = await one('TIB');
    if (!a || !Array.isArray(a.aggregates) || a.aggregates.length < 30) {
      const he = await q({ type: 'homeInstrumentExchange', id: isin }, 5000);
      const ex = he && he.exchangeId;
      if (ex && ex !== 'TIB') a = await one(ex);
    }
    const ag = pulisci(((a && a.aggregates) || []).map((x) => ({ h: parseFloat(x.high), l: parseFloat(x.low), c: parseFloat(x.close) })).filter((x) => x.c > 0));
    if (ag.length < 30) {
      const old = etfH[isin];
      // nessuna risposta (rete, riconnessione): lo storico buono resta e si riprova (2 min, dal terzo fallimento 1 ora)
      if (old && !old.f) { old.fail = (old.fail || 0) + 1; old.retry = Date.now() + (old.fail < 3 ? 120e3 : 3600e3); return; }
      if (!ws || ws.readyState !== 1) return; // canale caduto: non e un dato
      etfH[isin] = { t: Date.now() - ETFH_TTL + 3600e3, f: 1 }; return;
    }
    const cl = ag.map((x) => x.c), last = cl[cl.length - 1];
    const n200 = Math.min(200, cl.length);
    const sma = cl.slice(-n200).reduce((s, x) => s + x, 0) / n200;
    let g = 0, l = 0;
    for (let i = 1; i <= 14; i++) { const d = cl[i] - cl[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= 14; l /= 14;
    for (let i = 15; i < cl.length; i++) { const d = cl[i] - cl[i - 1]; g = (g * 13 + Math.max(d, 0)) / 14; l = (l * 13 + Math.max(-d, 0)) / 14; }
    const a20 = ag.slice(-20).filter((x) => x.h > 0 && x.l > 0 && x.h >= x.l);
    etfH[isin] = {
      t: Date.now(),
      s200: cl.length >= 150 ? Math.round((last / sma - 1) * 1e4) / 100 : null,
      sma: cl.length >= 150 ? Math.round(sma * 1e4) / 1e4 : null, // media 200g: lo scostamento si ricalcola col prezzo live
      rsi: Math.round((l === 0 ? 100 : 100 - 100 / (1 + g / l)) * 100) / 100,
      adr: a20.length >= 10 ? Math.round(a20.reduce((s, x) => s + (x.h / x.l - 1), 0) / a20.length * 1e4) / 100 : null
    };
    if (trC[isin] && trC[isin].sporco) senzaMedie(etfH[isin]);
  }
  async function etfHistRun() {
    if (etfHBusy || !ws || ws.readyState !== 1 || (!isLeader && (document.visibilityState !== 'visible' || performance.now() < 90e3))) return;
    const now = Date.now(), want = [], seen = new Set(), margine = isLeader ? 0 : 120e3;
    for (const ast of astCache) {
      const st = state.get(ast), sel = isSelEtf(ast);
      if (!sel && (isServer(ast) || !ast.props.columns.some((c) => c.id === 'ter'))) continue;
      // schede ETF normali: storico per le righe a schermo; per tutta la tabella se ordinata o filtrata su una colonna che lo usa
      const usa = (id) => /^(exp|ra)/.test(String(id || '')) || id === 'convLive' || id === 'rzVol';
      const tutte = sel || (!!st && (usa(st.key) || activeFilters(st).some(([id]) => usa(id))));
      const hi = selH;
      const rows = !tutte && isRiaEtf(ast) ? riaForecastRows(ast, now)
        : sel && selVar(ast) !== 2 ? baseRows(ast).filter((r) => evalEtf(r, hi).hard)
        : baseRows(ast).filter((r) => etfStatic(r) && (tutte || hot.has(String(r.isin || r.id))));
      for (const r of rows) {
        const i = String(r.isin || r.id || '');
        if (!i || seen.has(i)) continue;
        seen.add(i);
        const h = etfH[i];
        if (h && h.retry > now) continue;
        if (!h || now - h.t > ETFH_TTL + margine || (!h.f && h.sma === undefined)) want.push(i);
      }
    }
    if (!want.length) return;
    etfHBusy = true;
    let k = 0, done = 0;
    const worker = async () => {
      while (k < want.length && ws && ws.readyState === 1) {
        const i = want[k++];
        try { await fetchHist(i); } catch (e) { /* salta l'ETF */ }
        done++;
        etfHDirty = true;
        if (done % 20 === 0) badge('ETF: storico prezzi ' + done + '/' + want.length + '…', 'hist');
        if (Date.now() - etfHSaved > 15000) saveEtfH();
      }
    };
    badge('ETF: storico prezzi 0/' + want.length + '…', 'hist');
    await Promise.all(Array.from({ length: 4 }, worker));
    badge('', 'hist');
    saveEtfH();
    etfHBusy = false;
  }

  // barra orizzonte (in basso a sinistra, sopra «Filtri colonne»)
  function setSelH(i) {
    selH = i;
    try { localStorage.setItem('trsort.sel.h', String(i)); } catch (e) { /* spazio pieno */ }
    const qc = qClient();
    for (const ast of astCache) {
      const stock = isSelStockAst(ast);
      if ((!stock && !isSelEtf(ast)) || selVar(ast) === 2) continue;
      const st = getState(ast);
      st.key = selKey(ast, i);
      st.dir = -1;
      st.box = null;
      save(ast, st);
      applyView(ast, true);
      if (stock) {
        const id = screenerIdOf(ast);
        try { if (qc) qc.resetQueries({ predicate: (x) => x.queryKey && x.queryKey[0] === 'screenerInstrumentsInfinite' && x.queryKey[1] === id }); } catch (e) { /* al prossimo giro */ }
      }
    }
    perfDirty = true; // anche le schede normali filtrate su Convenienza si riapplicano (entro 8 s)
    selBar();
  }
  function showPgSortColumns() {
    // La scelta del periodo conserva un netto standard e rende visibile il margine live.
    // Non modifica le preferenze delle altre schede, comprese «Rialzi recenti».
    for (const sel of [2, 4]) {
      if (!astCache.some(a => !a.isUnmounted && colKind(a) === sel)) continue;
      const view = sel2ViewFor(sel);
      if (view.visibility.pgLiveMargin === false) {
        setSel2View({ ...view, visibility: { ...view.visibility, pgLiveMargin: true } }, true, sel);
      } else refreshSel2Columns(sel);
    }
  }
  function setPgSort(key, persist = true) {
    if (!PG_SORT_KEYS.includes(key)) return false;
    pgSortKey = key;
    showPgSortColumns();
    if (persist) { try { localStorage.setItem(PG_SORT_STORE, key); } catch (e) { /* resta in memoria */ } }
    for (const ast of astCache) {
      if ((!isSelEtf(ast) && !isSelStockAst(ast)) || selVar(ast) !== 2) continue;
      const st = getState(ast);
      st.key = 'pgLiveMargin'; st.dir = -1; st.box = null;
      save(ast, st);
      applyView(ast, true);
      mark(ast, st);
    }
    perfDirty = true;
    paintPerf();
    refreshCount();
    selBar();
    requestAnimationFrame(() => {
      const header = [...document.querySelectorAll('[role="columnheader"][data-column-id="pgLiveMargin"]')].find((h) => h.getClientRects().length);
      if (header) header.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
    });
    return true;
  }
  function selTip(hi) {
    const m = (g) => 'x' + VAD_M[g][hi];
    return 'Vademecum · orizzonte ' + SEL_H[hi].label +
      '\nAzioni: valore scambiato 5G > 300 k EUR; tabella su 8 (obiettivo, range 52S, P/E, utili). In lista: non sopra l\'obiettivo, range < 40%, almeno 5/8 (A da 7).' +
      '\nETF: dimensione > 50 Mln; range 52S e SMA 200 ' + m('trend') + ', tipo e TER ' + m('strut') + ', netto atteso F7 ' + m('prezzo') + '; classe A >= ' + VAD_C.e.a[hi] + ', B >= ' + VAD_C.e.b[hi] +
      '\nIn lista classi A e B (C escluse). Classifica: netto atteso dell\'orizzonte dal piu alto, ricalcolato sui dati live.' +
      '\nOrdinando per Punteggio comanda il punteggio: rendimento annuo atteso 45%, convenienza prezzo 30%, rialzo atteso 15%, criteri 10%.' +
      '\n\nSelezione 2 · ' + SEL_H[hi].label + ': tutti gli ETF senza leva/short (i criteri P/E, TER, SMA 200 e range 52S contano nel punteggio, non escludono); azioni con netto atteso calcolabile (P/E > 0, dati non fuori scala) e scambi medi su TR >= 10.000 EUR/giorno. Classifica: netto atteso dell\'orizzonte dal piu alto, mosso soprattutto dal rialzo atteso (analisti e crescita).' +
      ' Azioni forti solo sotto l\'obiettivo e con range 52S < 40%. Dal 2° anno pesa la volatilita. Stima, non garanzia.';
  }
  function selBar() {
    const sels = astCache.filter((a) => isSelEtf(a) || isSelStockAst(a));
    let bar = document.getElementById('trsort-sel');
    if (!sels.length) { if (bar) bar.style.display = 'none'; return; }
    if (!bar) {
      bar = el('div', { id: 'trsort-sel' });
      const legacy = el('span', { className: 'trs-legacy' });
      legacy.appendChild(el('span', { className: 'trs-t', textContent: 'Selezionati · orizzonte' }));
      SEL_H.forEach((h, i) => {
        const b = el('button', { type: 'button', textContent: h.label });
        b.addEventListener('click', (e) => { e.stopPropagation(); setSelH(i); });
        legacy.appendChild(b);
      });
      bar.appendChild(legacy);
      const net = el('span', { className: 'trs-net' });
      net.appendChild(el('span', { className: 'trs-t', textContent: 'Margine netto live · periodo' }));
      PG_SORT_KEYS.forEach((key, i) => {
        const b = el('button', { type: 'button', textContent: PG_SORT_LABELS[i], title: 'Ordina il margine netto al prezzo attuale per il periodo scelto; confronto limitato alle quotazioni valide' });
        b.setAttribute('data-pg-sort', key);
        b.addEventListener('click', (e) => { e.stopPropagation(); setPgSort(key); });
        net.appendChild(b);
      });
      for (const [mode, label] of [['net','Netto €'],['probability','Probabilità di utile']]) {
        const b = el('button',{type:'button',textContent:label});
        b.setAttribute('data-pg-live-metric',mode);
        b.addEventListener('click',e=>{
          e.stopPropagation(); pgSortMetric=mode;
          try { localStorage.setItem('trsort.pg.liveMetric',mode); } catch(e) { /* in memoria */ }
          setPgSort(pgSortKey);
        });
        net.appendChild(b);
      }
      bar.appendChild(net);
      const coverage = el('span', { className: 'trs-live-coverage', textContent: 'Copertura quotazioni in verifica' });
      bar.appendChild(coverage);
      const capLabel = el('label', { className: 'trs-cap', textContent: 'Capitale € ' });
      const capInput = el('input', { type: 'number', min: '10', max: '1000000000', step: 'any', value: String(PG_CAP), title: 'Capitale investito: aggiorna importi e commissioni percentuali dei guadagni netti attesi' });
      capInput.setAttribute('aria-label', 'Capitale investito in euro');
      capInput.setAttribute('data-net-capital', '1');
      let capTimer = null;
      const capCommit = (report) => {
        const ok = setPgCapital(capInput.value);
        capInput.setCustomValidity(ok ? '' : 'Inserisci un capitale tra 10 e 1.000.000.000 euro.');
        if (!ok && report) capInput.reportValidity();
      };
      capInput.addEventListener('input', () => { clearTimeout(capTimer); capTimer = setTimeout(() => capCommit(false), 250); });
      capInput.addEventListener('change', () => { clearTimeout(capTimer); capCommit(true); });
      capInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(capTimer); capCommit(true); } });
      capLabel.appendChild(capInput);
      bar.appendChild(capLabel);
      bar.appendChild(el('span', { className: 'trs-validation', textContent: 'Stime non validate', title: 'I controlli verificano dati e calcoli. La capacità di prevedere guadagni futuri del modello PG non è dimostrata.', style: 'color:#8a4b00;font-weight:600;white-space:nowrap;margin-left:6px;' }));
      const exportButton = el('button', { type: 'button', textContent: 'Esporta CSV', title: 'Carica ed esporta tutte le azioni e gli ETF disponibili, inclusi quelli esclusi dai filtri; i dati mancanti restano dichiarati.' });
      exportButton.setAttribute('data-complete-export', '1');
      exportButton.addEventListener('click', (e) => { e.stopPropagation(); exportCompleteScreener(exportButton); });
      bar.appendChild(exportButton);
      bar.setAttribute('data-net-capital-revision', '2026-12-09.1');
      bar.appendChild(el('span', { className: 'trs-n' }));
      ['mousedown', 'click', 'wheel', 'keydown'].forEach((ev) => bar.addEventListener(ev, (e) => e.stopPropagation()));
      document.body.appendChild(bar);
    }
    bar.style.display = 'flex';
    const capInput = bar.querySelector('[data-net-capital]');
    if (capInput && document.activeElement !== capInput && capInput.value !== String(PG_CAP)) capInput.value = String(PG_CAP);
    const netSels = sels.filter((a) => selVar(a) === 2);
    bar.querySelector('.trs-legacy').style.display = sels.some((a) => selVar(a) !== 2) ? 'inline-flex' : 'none';
    bar.querySelector('.trs-net').style.display = netSels.length ? 'inline-flex' : 'none';
    const coverage = bar.querySelector('.trs-live-coverage');
    if (coverage) {
      coverage.style.display = netSels.length ? 'inline' : 'none';
      let text = 'Copertura quotazioni in verifica';
      if (typeof pgLiveCoverage === 'function') {
        try { const labels = netSels.map((a) => (isSelStockAst(a) ? 'Azioni · ' : 'ETF · ') + pgLiveCoverage(a).scopeLabel); if (labels.length) text = [...new Set(labels)].join(' · '); } catch (e) { /* al prossimo controllo */ }
      }
      if (coverage.textContent !== text) coverage.textContent = text;
    }
    bar.querySelector('.trs-cap').style.display = netSels.length ? 'inline-flex' : 'none';
    bar.querySelector('.trs-validation').style.display = netSels.length ? 'inline-flex' : 'none';
    bar.querySelector('[data-complete-export]').style.display = netSels.length ? 'inline-flex' : 'none';
    bar.querySelectorAll('.trs-legacy button').forEach((b, i) => { b.classList.toggle('on', i === selH); b.title = selTip(i); });
    const selected = new Set(netSels.map((a) => { const st = state.get(a); return st && st.key; }));
    bar.querySelectorAll('[data-pg-sort]').forEach((b) => b.classList.toggle('on', selected.has('pgLiveMargin') && b.getAttribute('data-pg-sort') === pgSortKey));
    bar.querySelectorAll('[data-pg-live-metric]').forEach(b=>{
      const active=selected.has('pgLiveMargin') && pgSortMetric===b.getAttribute('data-pg-live-metric');
      b.classList.toggle('on',active); b.setAttribute('aria-pressed',String(active));
    });
    const parts = [];
    for (const a of sels) {
      if (!isSelStockAst(a)) continue;
      const k = selVar(a) === 2 ? 'stock2' : 'stock', x = selInfo[k];
      parts.push((k === 'stock2' ? 'azioni sel.2 ' : 'azioni ') + (x && x.h === selH ? x.n + ' su ' + x.of : '…'));
    }
    for (const a of sels) {
      if (!isSelEtf(a)) continue;
      const st = state.get(a);
      const n = st && st.view ? st.view.length : 0;
      parts.push((selVar(a) === 2 ? 'ETF sel.2 ' : 'ETF ') + n + (loads.has(a) ? ' (caricamento ' + baseRows(a).length + '/' + total(a) + ', solo 1 volta al giorno)' : ''));
    }
    const t = parts.join(' · ');
    const sp = bar.querySelector('.trs-n');
    if (sp.textContent !== t) sp.textContent = t;
  }
  function selTick() {
    // il nome delle schede azioni viene SOLO dall'elenco degli screener di Trade Republic: la tabella aperta porta
    // l'etichetta fissa «Screener azioni» (adaptDT). Copiarla qui (w109-w115) faceva perdere «rialzi recenti» e
    // «selezione 2» alle schede azioni. Le rinomine le coglie l'intercettore: ogni modifica a /screeners rilegge l'elenco.
    loadSelList();
    for (const ast of astCache) {
      if (!isSelEtf(ast) && !isSelStockAst(ast)) continue;
      const st = getState(ast);
      if (st.selInit) continue;
      st.selInit = true;
      // classifica predittiva: si riparte dal netto atteso dell'orizzonte (poi resta la scelta dell'utente)
      const net2 = selVar(ast) === 2;
      if (net2) {
        const previous = restore(ast);
        const storedHorizon = previous && previous.key || st.key;
        if (!localStorage.getItem(PG_SORT_STORE) && PG_SORT_KEYS.includes(storedHorizon)) {
          pgSortKey = storedHorizon;
          try { localStorage.setItem(PG_SORT_STORE, pgSortKey); } catch (e) { /* resta in memoria */ }
        }
        const scope = colKind(ast);
        if (!st.key && previous) st.key = chiaveOk(previous.key, scope);
        refreshSel2Columns(scope);
      }
      const vk = (net2 ? 'trsort.liveMargin.v1.' : 'trsort.rank2.') + sid(ast);
      if (!st.key || !localStorage.getItem(vk)) {
        if (net2) {
          // L'orizzonte resta nella preferenza PG; la nuova classifica usa il margine live.
          // Una scelta salvata nel singolo screener migra solo se manca quella condivisa.
          if (!localStorage.getItem(PG_SORT_STORE) && PG_SORT_KEYS.includes(st.key)) {
            pgSortKey = st.key;
            try { localStorage.setItem(PG_SORT_STORE, pgSortKey); } catch (e) { /* resta in memoria */ }
          }
          st.key = visibleColFor(PERF_BY_ID.pgLiveMargin, colKind(ast)) ? 'pgLiveMargin' : pgSortKey;
        } else st.key = selKey(ast, selH);
        st.dir = -1; save(ast, st); applyView(ast, true);
        try { localStorage.setItem(vk, '1'); } catch (e) { /* spazio pieno */ }
      }
    }
    selBar();
    etfHistRun();
  }
  // barra «Rialzi recenti» (sopra la barra dei selezionati): l'orizzonte scelto ordina la scheda dal rialzo piu alto
  let riaH = (() => { const v = parseInt(localStorage.getItem('trsort.ria.h') || '60', 10); return RIA_H.some((h) => h[0] === v) ? v : 60; })();
  let riaObservationMode = (() => {
    try { return localStorage.getItem('trsort.ria.observations') === 'live' ? 'live' : 'verified'; }
    catch (e) { return 'verified'; }
  })();
  let riaExpectedId = (() => {
    try {
      const id = localStorage.getItem('trsort.ria.expected');
      if (RIA_EXPECTED_H.some(period => period.id === id)) return id;
    } catch (e) { /* storage unavailable */ }
    return RIA_EXPECTED_H[0].id;
  })();
  const riaAperte = () => astCache.filter((a) => !a.isUnmounted && isRiaAst(a));
  function setRiaH(min) {
    if (!RIA_H.some(([m]) => m === min)) return;
    riaH = min;
    try { localStorage.setItem('trsort.ria.h', String(min)); } catch (e) { /* spazio pieno */ }
    for (const ast of riaAperte()) {
      const st = getState(ast);
      st.key = 'rz' + min; st.dir = -1; st.box = null;
      refreshProp(ast, 'columns');
      const dt = findDT(ast);
      if (dt) { refreshProp(dt, 'columnVisibility'); refreshProp(dt, 'columnOrder'); }
      save(ast, st);
      applyView(ast, true);
    }
    riaContaT = 0;
    riaBar();
    try { paintPerf(); } catch (e) { /* al prossimo giro */ }
  }
  function setRiaExpectedH(id) {
    if (id === riaExpectedId || !RIA_EXPECTED_H.some(period => period.id === id)) return;
    riaExpectedId = id;
    try { localStorage.setItem('trsort.ria.expected', id); } catch (e) { /* storage unavailable */ }
    for (const ast of riaAperte()) {
      const st = getState(ast);
      refreshProp(ast, 'columns');
      const dt = findDT(ast);
      if (dt) { refreshProp(dt, 'columnVisibility'); refreshProp(dt, 'columnOrder'); }
      const hiddenFilters = Object.keys(st.filters || {}).filter(key => isExpectedRiaKey(key) && key !== id);
      for (const key of hiddenFilters) delete st.filters[key];
      const sortingExpected = isExpectedRiaKey(st.key);
      if (sortingExpected) st.key = id;
      if (sortingExpected || hiddenFilters.length) { st.box = null; save(ast, st); applyView(ast, true); }
    }
    requestPerfPaint();
  }
  let riaContaT = 0, riaContaTxt = '';
  function riaBar() {
    const rs = riaAperte();
    let bar = document.getElementById('trsort-ria');
    if (!rs.length) { if (bar) bar.style.display = 'none'; return; }
    if (!bar) {
      bar = el('div', { id: 'trsort-ria' });
      bar.appendChild(el('span', { className: 'trs-t', textContent: 'Rialzi recenti · ultimi' }));
      RIA_H.forEach(([m, l]) => {
        const b = el('button', { type: 'button', textContent: l });
        b.dataset.m = String(m);
        b.title = RIA_OBSERVED.has(m)
          ? 'Ordina dal rendimento osservato più alto. (Prezzo attuale / prezzo di ' + l + ' prima − 1) × 100. Se manca un prezzo confrontabile la riga mostra n.d.'
          : 'Ordina la scheda per il rialzo degli ultimi ' + l + ', dal piu alto.\nStessa giornata di borsa: variazione giornaliera di adesso − variazione giornaliera di ' + l + ' prima (punti %). A cavallo di una chiusura: variazione % del prezzo.\nA mercato chiuso la finestra finisce all\'ultima chiusura (23:00).\nPrezzi di Trade Republic registrati dall\'estensione. Dato del passato, non una previsione.';
        b.addEventListener('click', (e) => { e.stopPropagation(); setRiaH(m); });
        bar.appendChild(b);
      });
      const mode = el('select', {id:'trsort-ria-observations', title:'Base di confronto per i rialzi osservati'});
      for (const [value, label] of [['verified','Ultima osservazione verificata'], ['live','Solo live TR (≤ 2 min)']])
        mode.appendChild(el('option', {value, textContent:label}));
      mode.value = riaObservationMode;
      mode.onchange = () => {
        riaObservationMode = mode.value === 'live' ? 'live' : 'verified';
        try { localStorage.setItem('trsort.ria.observations', riaObservationMode); } catch (e) { /* storage unavailable */ }
        setRiaH(riaH);
      };
      bar.appendChild(mode);
      const expected = el('select', { id: 'trsort-ria-expected' });
      for (const period of RIA_EXPECTED_H) expected.appendChild(el('option', {value: period.id, textContent: period.lbl}));
      expected.value = riaExpectedId;
      expected.onchange = () => setRiaExpectedH(expected.value);
      bar.appendChild(el('label', { className: 'trs-expected' }, ['Rialzo atteso ', expected]));
      bar.appendChild(el('span', { className: 'trs-n' }));
      ['mousedown', 'click', 'wheel', 'keydown'].forEach((ev) => bar.addEventListener(ev, (e) => e.stopPropagation()));
      document.body.appendChild(bar);
    }
    const sb = document.getElementById('trsort-sel'), sopra = sb && sb.style.display !== 'none' ? (sb.offsetHeight || 34) + 58 : 52;
    bar.style.display = 'flex';
    if (bar.style.bottom !== sopra + 'px') bar.style.bottom = sopra + 'px';
    bar.querySelectorAll('button').forEach((b) => {
      const selected = Number(b.dataset.m) === riaH;
      b.classList.toggle('on', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    const mode = bar.querySelector('#trsort-ria-observations');
    mode.disabled = !RIA_OBSERVED.has(riaH);
    const ora = Date.now();
    if (ora - riaContaT > 5000) {
      riaContaT = ora;
      const min = riaH, parts = [];
      for (const a of rs) {
        const st = state.get(a), v = (st && st.view) || [];
        let n = 0; for (const r of v) { const x = riaRankVal(r, min); if (x !== null && x !== undefined) n++; }
        parts.push((isRiaStock(a) ? 'azioni ' : 'ETF ') + n + ' con il dato su ' + v.length + (loads.has(a) ? ' (caricamento…)' : ''));
      }
      riaContaTxt = parts.join(' · ');
      if (!regAperto(ora)) riaContaTxt += RIA_OBSERVED.has(min) ? ' · mercato chiuso' : ' · mercato chiuso: fino alla chiusura delle ' + oraTxt(ultimaChiusura(ora));
    }
    const sp = bar.querySelector('.trs-n');
    if (sp.textContent !== riaContaTxt) sp.textContent = riaContaTxt;
  }
  function riaTick() {
    const rs = riaAperte();
    for (const ast of rs) {
      const st = getState(ast);
      if (st.riaInit) continue;
      st.riaInit = true;
      // scheda azioni riconosciuta dopo la prima richiesta (appena rinominata): si richiede l'elenco completo
      if (isRiaStock(ast)) {
        const id9 = screenerIdOf(ast);
        if (id9 && !riaServiti.has(String(id9))) { try { const qc9 = qClient(); if (qc9) qc9.resetQueries({ predicate: (q9) => q9.queryKey && q9.queryKey[0] === 'screenerInstrumentsInfinite' && q9.queryKey[1] === id9 }); } catch (e) { /* al prossimo giro */ } }
      }
      // alla prima apertura la scheda parte ordinata per l'orizzonte della barra (poi resta la scelta dell'utente)
      const vk = 'trsort.riaInit.' + sid(ast);
      if (!st.key || (/^rz\d+$/.test(st.key) && st.key !== 'rz' + riaH) || !localStorage.getItem(vk)) { st.key = 'rz' + riaH; st.dir = -1; save(ast, st); applyView(ast, true); try { localStorage.setItem(vk, '1'); } catch (e) { /* spazio pieno */ } }
    }
    riaBar();
    // Richiedi il grafico intraday per le prime righe della classifica visibile.
    const s = new Set();
    for (const ast of rs) {
      const st = state.get(ast), mk = /^rz(\d+)$/.exec(String((st && st.key) || ''));
      if (!mk || !RIA_OBSERVED.has(+mk[1]) || !st.view) continue;
      for (const r of st.view.slice(0, 30)) { const i = String(r.isin || r.id || ''); if (i) s.add(i); }
    }
    regChart = s;
  }
  window.__trsortSel = { h: () => selH, setH: (i) => setSelH(i), evalStock, evalEtf, universe: (id) => { const e = id ? selUniM.get(id) : [...selUniM.values()][0]; return e && e.items; }, m2Net: (r, h) => m2Net(r, h), m2Crit: (r, hi) => m2Crit(r, hi), m2Score: () => m2Sc, m2EtfSec: (rows) => { etfSecN = -1; m2EtfSec(rows); return etfSecPE; }, m2StockList: (it, hi) => m2StockList(it, hi), m2EtfOk: (r, hi) => m2EtfOk(r, hi), info: () => selInfo, etfH: () => etfH, etfRows: () => { const a = astCache.find(isSelEtf); return a ? baseRows(a) : []; }, vad, expected: (r, h) => expected(r, h) };

  /* ---------- colonne performance 1 settimana / 1 mese / 3 mesi (dati Trade Republic) ---------- */
  // Netto atteso (stima annua composta, poi orizzonte):
  //  - ancora di valutazione: rendimento degli utili 1/P/E e dividendo + crescita reale (metodo building-block / CAPE),
  //    correzione value con P/B, + inflazione 2%; obbligazioni: rendimento a scadenza (yield); altri: 2% + premio 1%
  //  - CAPM se c'e il beta (risk free 2,5% + beta x premio 4,5%)
  //  - storico composto 5/3/1 anni (pesi 0,5/0,3/0,2), limitato a +/-20% annuo, peso 25% fino a 1 anno, 15% a 3 anni, 10% a 5 anni
  //  - convenienza prezzo: scostamento del prezzo live dalla media 200g; in calo (1M e 3M negativi) niente bonus e sconto prudente
  //  - penalita di volatilita (sigma^2/2) da ATR 14 giorni o dall'escursione 52 settimane
  //  - breve periodo (fino a 1 anno): momentum 12-1 mesi, vicinanza al massimo 52 settimane, inversione a 1 settimana
  //  - costi annui: TER, imposta di bollo 0,2% sul valore (Trade Republic Italia), tassa sui dividendi
  //    (scenari non verificati: azioni 15% estero + 26% sul netto frontiera, senza inferenza ISIN; ETF 26% senza quota white-list verificata)
  //  - costi una tantum: spread reale denaro/lettera (o 0,2%), commissioni 1 EUR acquisto + 1 EUR vendita (~0,2% su 1.000 EUR)
  //  - scenario guadagno azioni/ETF 26%; nessuna agevolazione white-list senza quota verificata; crypto ha modello separato
  //  Orizzonti: 3 mesi, 6 mesi, 1 anno, 3 anni, 5 anni. Stima statistica, non una previsione certa.
  const LEV_RE = /(\d(?:[.,]\d)?x\b|\blev\b|leverag|(?<!ultra[- ])\bshort\b(?![- ]?(?:term|termin|duration|maturity|dated|income))|\bdaily\b|inverse|\bultra\b(?![- ]short)|\bbear\b|\bbull\b)/i;
  // leva scritta solo nell'indice (LevDAX, «2.5 Leveraged», «Daily (x7)»): nell'indice «Daily» e «Short Treasury» non sono leva
  const LEV_X = /levdax|\blev\b|leverag|\(x\d+\)|\bx\d+\b|\b\d(?:[.,]\d)?x\b|inverse|\bbear\b|\bbull\b|(?<!ultra[- ])\bshort\b(?![- ]?(?:term|termin|bond|treasur|duration|maturity|dated|income|government|gov))/i;
  const isLev = (r) => !!r && (LEV_RE.test(String(r.name || '')) || LEV_X.test(String(r.name || '') + ' ' + String(r.underlyingIndex || '')));
  const GOV_RE = /(gov|treasur|bund|\bbtp|sovereign|staatsanl|t-bill|gilt|oat\b)/i;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const F = (row, ...keys) => { for (const k of keys) { const v = row[k]; if (v !== null && v !== undefined && v !== '') return v; } return null; };
  const N = (v) => { const n = Number(v); return isFinite(n) ? n : null; };
  // Convenienza del prezzo d'acquisto: scostamento % del prezzo attuale dalla media a 200 giorni (azioni: colonne TR
  // dello screener; ETF: storico giornaliero). Negativo = prezzo sotto la tendenza = acquisto piu conveniente.
  function priceDev(row) {
    if (!row) return null;
    const a = SP(PX(row), SN(row, 'technical.smaPrice200d'));
    if (a !== null) return a;
    const isin = String(row.isin || row.id || '');
    const h = etfH[isin];
    if (!h || h.f) return null;
    const p = modelLiveQuote(row);
    const live = p ? SP(p.px, h.sma) : null; // ultimo prezzo compatibile contro la media 200g
    return live !== null ? Math.round(live * 100) / 100 : typeof h.s200 === 'number' ? h.s200 : null;
  }
  // quota dello scostamento che si ipotizza rientri entro l'orizzonte (ritorno verso la media, prudente)
  const convF = (h) => (h <= 0.25 ? 0.05 : h <= 0.5 ? 0.1 : h <= 1 ? 0.15 : h <= 3 ? 0.3 : 0.4);

  // ---------- Convenienza prezzo (documento utente "Parametri a differenza", versione completa, 7/12/2026 sera) ----------
  // Due misure nella stessa colonna, ricalcolate a ogni ridisegno della tabella (circa ogni 8 s) con l'ultimo dato TR:
  // 1) PUNTEGGIO (sezione 4 "Scala del prezzo piu conveniente"): ogni parametro 2/1/0 punti con le soglie del documento.
  //    Azioni (max 8): upside > +15% 2, 0..+15% 1, < 0 0; posizione nel range 52S < 40% 2, 40-70% 1, > 70% 0;
  //    P/E: terzili fra le azioni confrontate (universo della scheda), terzo piu basso 2, di mezzo 1, piu alto o negativo 0;
  //    crescita EPS annuale attuale > +8% 2, 0..+8% 1, < 0 0. Giudizio: >= 7 molto conveniente, 5-6 conveniente,
  //    3-4 nella media, <= 2 caro. ETF (max 6): P/E dell'indice, terzili fra gli ETF confrontati (cache ETF TR, senza
  //    obbligazionari e leva); prezzo vs SMA 200G > +5% 2, 0..+5% 1, < 0 0; posizione nel range 52S > 50% 2, 25-50% 1,
  //    < 25% 0. Giudizio: >= 5 molto conveniente, 3-4 conveniente, <= 2 caro. Parametro senza dato: totale riportato in
  //    proporzione sul massimo (servono azioni 3 parametri su 4, ETF 2 su 3).
  // ETF DALL'8/12/2026: valgono solo la scala a 3 parametri e la % di etfPct (vedi convScore). Il margine
  // pesato e la regola "evitare" qui sotto non si applicano piu agli ETF.
  // 2) MARGINE PESATO (sezione 3 differenze + tabella "Parametri classificati per impatto sul guadagno netto"): ogni
  //    elemento 2/1/0 punti (soglie della sezione 4 dove il documento le da, altrimenti regola di lettura: favorevole 2,
  //    sfavorevole 0). Il peso del parametro d'impatto per l'orizzonte scelto (6 mesi-1 anno / 3 anni / 5 anni) va alla
  //    media dei punti dei suoi elementi con il dato; % = somma pesata / massimo pesato dei parametri con il dato.
  //    Azioni: Valutazione 40/30/20 = P/E terzili + scarto di valutazione + premio per il rischio + margine verso il
  //    prezzo obiettivo; Crescita EPS 20/30/35 = crescita EPS + crescita reale; Volatilita 20/15/10 = scenario sfavorevole
  //    (volatilita annua da ADR % 20G); Qualita 10/15/20 = rendimento da cassa extra; Dividendo 10/10/15 = dividendo %.
  //    ETF: Valutazione 35/35/35 = P/E terzili + scarto + premio per il rischio; Trend 30/25/20 = distanze da minimo e
  //    massimo 52S + posizione nel range + SMA 200G; Volatilita 25/20/15 = scenario sfavorevole; TER 10/20/30 = costo extra.
  //    Azioni: distanze 52S, posizione nel range e SMA 200G non sono nella tabella d'impatto (peso 0 nel margine; la
  //    posizione nel range conta nel punteggio).
  // Sezione 5: premio netto negativo = "evitare" (in fondo all'ordinamento); spread denaro-lettera mostrato (sotto l'1%).
  // Ordinamento: punteggio, a parita margine pesato. Prezzo: ultimo prezzo TR (ticker, aggiornato ogni pochi minuti a
  // mercato aperto per le righe visibili) con minimo/massimo 52S della stessa risposta; se manca o differisce > 15% dal
  // prezzo dello screener (valuta diversa / dato vecchio) si usano le colonne dello screener.
  // "Vicino a zero" (il documento non da un numero): scarto di valutazione fino a +10% del P/E normale, distanza dal
  // minimo 52S fino a 10%, costo extra fino a +0,05 punti di TER. Dati a mano: titoli di Stato 10 anni e inflazione
  // (clic destro sulla cella); P/E normale = mediana del settore TR (o 16); P/E storico dell'indice = 16; TER medio dei
  // simili = media dei 5 ETF piu grandi con lo stesso indice (almeno 3 concorrenti).
  let secPE = {}, peTerS = null; // peTerS: [terzile 1, terzile 2, n] del P/E positivo delle azioni confrontate
  let secPeN = 0, secPeT = 0, peMedS = 0; // ampiezza e momento della lista; peMedS = mediana P/E di tutte le azioni
  try { const o = JSON.parse(localStorage.getItem('trsort.secpe') || 'null') || {}; secPE = o.m || {}; peTerS = Array.isArray(o.pt) ? o.pt : null; secPeN = o.n || 0; secPeT = o.t || 0; peMedS = o.md > 0 ? o.md : 0; } catch (e) { secPE = {}; }
  const terz = (v) => { v.sort((a, b) => a - b); const n = v.length; return n >= 9 ? [v[Math.floor(n / 3)], v[Math.floor(2 * n / 3)], n] : null; };
  const SECK = 'descriptive.businessSector';
  function secPeUpdate(items) {
    try { raTargets(items); } catch (e) { /* al prossimo caricamento */ } // obiettivi per il calcolo degli ETF
    if (items.length < secPeN * 0.9 && Date.now() - secPeT < 864e5) return;
    const by = {};
    const tutte = [];
    for (const r of items) { const pe = SN(r, 'fundamental.peRatio'), sc = r[SECK]; if (pe > 0 && pe < 200) tutte.push(pe); if (sc && pe > 0 && pe < 200) (by[sc] = by[sc] || []).push(pe); }
    if (tutte.length >= 20) { tutte.sort((a, b) => a - b); peMedS = tutte[Math.floor(tutte.length / 2)]; }
    const m = {};
    for (const k in by) { const v = by[k].sort((a, b) => a - b); if (v.length >= 5) m[k] = v[Math.floor(v.length / 2)]; }
    const pt = terz(items.map((r) => SN(r, 'fundamental.peRatio')).filter((x) => x > 0));
    if (Object.keys(m).length) {
      if (JSON.stringify(m) !== JSON.stringify(secPE)) m2Bump++;
      secPE = m;
      if (pt) peTerS = pt;
      secPeN = items.length; secPeT = Date.now();
      try { localStorage.setItem('trsort.secpe', JSON.stringify({ t: secPeT, n: secPeN, m, pt: peTerS, md: peMedS })); } catch (e) { /* spazio pieno */ }
    }
  }
  const BANK_RE = /banc|bank|assicur|insur/i;
  const lvl = (v, conv, neu) => (v === null || v === undefined || !isFinite(v) ? null : conv(v) ? 2 : neu(v) ? 1 : 0);
  // dati a mano (documento, sezione 5): BTP 10 anni 4,2% (ANSA, chiusura 7/12/2026), inflazione 5,5% (Istat NIC novembre 2026, provvisorio)
  const CONV_MAN0 = { btp: 4.2, infl: 5.5, t: Date.UTC(2026, 11, 7) };
  let convMan = CONV_MAN0;
  try { const m = JSON.parse(localStorage.getItem('trsort.convman') || 'null'); if (m && m.btp > -5 && m.infl > -20) convMan = m; } catch (e) { convMan = CONV_MAN0; }
  function convManEdit() {
    const f = (x) => String(x).replace('.', ',');
    const a = prompt('Convenienza prezzo - dati da inserire a mano (documento, sezione 5):\nrendimento titoli di Stato 10 anni %  ;  inflazione annua %', f(convMan.btp) + ' ; ' + f(convMan.infl));
    if (a === null) return;
    const v = a.split(/[;\s]+/).filter(Boolean).map((x) => parseFloat(x.replace(',', '.')));
    if (v.length !== 2 || !v.every((x) => isFinite(x))) { alert('Scrivi due numeri, es. 4,2 ; 5,5'); return; }
    convMan = { btp: v[0], infl: v[1], t: Date.now() };
    try { localStorage.setItem('trsort.convman', JSON.stringify(convMan)); } catch (e) { /* spazio pieno */ }
    m2Bump++; perfDirty = true; // filtri e ordine seguono subito i nuovi dati
  }
  // TER medio degli ETF simili: i 5 ETF piu grandi (dimensione fondo) con lo stesso indice, escluso l'ETF stesso (almeno 3)
  // terzili del P/E degli ETF confrontati: cache ETF TR (tutti gli ETF senza leva), senza obbligazionari, P/E 3-150
  let terPeer = { src: null, m: new Map(), pe: null };
  const idxKey = (r) => String(r.underlyingIndex || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  function terPeers() {
    const src = etfC && etfC.rows, bucket = Math.floor(Date.now() / 3000), ver = VALX.ver;
    // P/E live e confronti esterni: i terzili scadono entro 3 s, senza riscorrere l'universo a ogni cella.
    if (terPeer.src === src && terPeer.bucket === bucket && terPeer.ver === ver) return terPeer;
    const m = new Map(), pes = [];
    for (const r of src || []) {
      if (isLev(r)) continue;
      const pe = SN(r, 'peRatio');
      if (pe >= 3 && pe <= 150 && !isBondEtf(r)) pes.push(pe);
      const k = idxKey(r), t = SN(r, 'ter');
      if (!k || !(t > 0)) continue;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push({ i: String(r.isin || r.id), t: t * 100, a: SN(r, 'aum') || 0 });
    }
    for (const v of m.values()) v.sort((x, y) => y.a - x.a);
    terPeer = { src, m, pe: terz(pes), bucket, ver };
    return terPeer;
  }
  function terAvgPeers(r) {
    const g = terPeers().m.get(idxKey(r));
    if (!g) return null;
    const me = String(r.isin || r.id), c = g.filter((x) => x.i !== me).slice(0, 5);
    return c.length >= 3 ? { avg: c.reduce((s, x) => s + x.t, 0) / c.length, n: c.length } : null;
  }
  // prezzo e range 52 settimane: ultimo prezzo TR (ticker) con massimo/minimo 52S della stessa risposta; se manca o
  // differisce di oltre il 15% dal prezzo dello screener (valuta diversa o dato vecchio) le colonne dello screener
  function convPx(r, etf) {
    const p = perf[String(r.isin || r.id || '')];
    const sp = etf ? SN(r, 'price') : PX(r);
    const lv = modelLiveQuote(r);
    const rg = rngDi(String(r.isin || r.id || ''), r), daG = rg && rg.da ? ', range 52S ' + (rg.n > 1 ? 'mediano di ' + rg.n + ' ETF gemelli (es. ' + rg.da + ')' : 'dell\'ETF gemello ' + rg.da) + ' (quello Trade Republic di questo ETF è sbagliato)' : '';
    if (lv && rg && p && p.px > 0) { const H = p.px / rg.nh; return { P: lv.px, H, L: H / rg.rng, src: 'prezzo TR delle ' + oraTxt(lv.tt || lv.t) + daG, t: lv.t }; }
    const H = etf ? SN(r, 'week52High') : SN(r, 'technical.highPrice52w'), L = etf ? SN(r, 'week52Low') : SN(r, 'technical.lowPrice52w');
    const P = lv ? lv.px : sp;
    const c = p && !p.f && p.px > 0 && rg && Date.now() - p.t < 864e5 && (!(sp > 0) || Math.abs(p.px / sp - 1) <= 0.15) ? p : null;
    if (!(H > 0 && L > 0) && c) { const h2 = c.px / rg.nh; return { P: lv ? lv.px : c.px, H: h2, L: h2 / rg.rng, src: 'dati TR delle ' + oraTxt(c.t) + daG, t: c.t }; }
    return { P: P > 0 ? P : null, H: H > 0 ? H : null, L: L > 0 ? L : null, src: lv ? 'prezzo TR delle ' + oraTxt(lv.t) + ', range 52S dello screener' : 'colonne dello screener', t: lv ? lv.t : 0 };
  }
  const pts3 = (v, two, one) => (v === null || v === undefined || !isFinite(v) ? null : two(v) ? 2 : one(v) ? 1 : 0);
  const terPts = (pe, t) => (pe === null ? null : pe <= 0 ? 0 : !t ? null : pe < t[0] ? 2 : pe < t[1] ? 1 : 0);
  // pesi % per orizzonte [6 mesi-1 anno, 3 anni, 5 anni] (tabella utente "Parametri classificati per impatto sul guadagno netto")
  const CONV_W = {"s":{"att":[40,40,40],"val":[24,18,12],"eps":[12,18,21],"vol":[12,9,6],"qual":[6,9,12],"div":[6,6,9]},"e":{"att":[40,40,40],"val":[21,21,21],"trend":[18,15,12],"vol":[15,12,9],"ter":[6,12,18]}};
  // elementi: { n, d: 'su'|'giu', f: formula con i valori, v: valore, pt: 2/1/0/null (null = dato mancante, escluso),
  //   s4: parametro della scala a punti (sezione 4), g: parametro della tabella d'impatto (null = peso 0) }
  const oraFmt = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
  const oraTxt = (t) => oraFmt.format(t);
  function convParams(r, soloPrezzo) {
    if (!r) return null;
    const etf = isEtfRow(r), isin = String(r.isin || r.id || '');
    const btp = convMan.btp, fx = (x) => (x === null || x === undefined || !isFinite(x) ? 'n.d.' : String(r2(x)).replace('.', ','));
    const L = [];
    const bad = (v) => v === null || v === undefined || !isFinite(v);
    const add = (n, d, f, v, pt, g, s4) => L.push({ n, d, f, v: v === null || v === undefined || !isFinite(v) ? null : r2(v), pt, g: g || null, s4: !!s4 });
    const rule = (v, fav) => (bad(v) ? null : fav ? 2 : 0); // regola di lettura: favorevole 2, sfavorevole 0
    const bond = etf && isBondEtf(r);
    const pe = etf ? SN(r, 'peRatio') : SN(r, 'fundamental.peRatio');
    const X = convPx(r, etf);
    // --- valutazione ---
    if (bond) add('P/E (terzili)', 'giu', 'P/E non significativo per un ETF obbligazionario', null, null, 'val', true);
    else {
      const t = etf ? terPeers().pe : peTerS;
      const pf = etf ? peFix(r) : undefined;
      add('P/E (terzili)', 'giu', 'P/E ' + fx(pe) + (pe !== null && pe <= 0 ? ' negativo' : '') + (pf ? ' (' + pf.why + ')' : '') + (t ? ' - terzili ' + fx(t[0]) + ' / ' + fx(t[1]) + ' su ' + t[2] + (etf ? ' ETF confrontati' : ' azioni confrontate') : ' - terzili non ancora calcolati'), pe, terPts(pe, t), 'val', true);
    }
    if (bond) add('Scarto di valutazione', 'giu', 'P/E non significativo per un ETF obbligazionario', null, null, 'val');
    else if (pe !== null && pe <= 0) add('Scarto di valutazione', 'giu', 'P/E ' + fx(pe) + ': utili negativi', null, 0, 'val');
    else {
      const norm = etf ? 16 : secPE[r[SECK]] || 16, src = etf ? 'P/E storico indice (16)' : secPE[r[SECK]] ? 'P/E normale (mediana settore TR)' : 'P/E normale (16)';
      const v = pe > 0 ? pe - norm : null;
      add('Scarto di valutazione', 'giu', 'P/E ' + fx(pe) + ' - ' + src + ' ' + fx(norm), v, rule(v, v <= 0.1 * norm), 'val');
    }
    if (bond) add('Premio per il rischio', 'su', 'P/E non significativo per un ETF obbligazionario', null, null, 'val');
    else { const v = pe !== null && pe !== 0 ? 100 / pe - btp : null; add('Premio per il rischio', 'su', '(100 / P/E ' + fx(pe) + ') - titoli di Stato ' + fx(btp), v, rule(v, v > 0), 'val'); }
    if (etf) {
      const t = SN(r, 'ter'), pa = terAvgPeers(r);
      const v = t !== null && t >= 0 && pa ? t * 100 - pa.avg : null;
      add('Costo extra', 'giu', 'TER ' + fx(t === null ? null : t * 100) + ' - TER medio ' + (pa ? pa.n + ' ETF con lo stesso indice ' + fx(pa.avg) : 'ETF simili n.d.'), v, rule(v, v <= 0.05), 'ter');
    } else {
      // upside: prezzo obiettivo e prezzo dello screener (stessa fonte e valuta), altrimenti prezzo TR
      const px = PX(r) || X.P, tg = SN(r, 'fundamental.targetPrice');
      let v = SP(tg, px);
      // oltre +200% o sotto -90% il dato e rotto o in altra valuta; fra quelle soglie e ±80 vale ±80 (stessi punti)
      if (v !== null) v = v > 200 || v < -90 ? null : clamp(v, -80, 80);
      add('Margine verso il prezzo obiettivo (upside)', 'su', '(obiettivo ' + fx(tg) + ' - prezzo ' + fx(px) + ') / prezzo x 100', v, pts3(v, (x) => x > 15, (x) => x >= 0), null, true);
    }
    // --- prezzo nel range 52 settimane e tendenza ---
    const P = X.P, H = X.H, Lo = X.L, rng = P && H && Lo && H > Lo;
    const dMin = rng ? (P - Lo) / P * 100 : null, dMax = rng ? (H - P) / P * 100 : null;
    const pos = rng ? clamp((P - Lo) / (H - Lo) * 100, 0, 100) : null;
    add('Distanza dal minimo 52 settimane', 'giu', '(prezzo ' + fx(P) + ' - minimo ' + fx(Lo) + ') / prezzo x 100', dMin, etf ? rule(dMin, dMin <= 10) : null, etf ? 'trend' : null);
    add('Distanza dal massimo 52 settimane', 'su', '(massimo ' + fx(H) + ' - prezzo ' + fx(P) + ') / prezzo x 100', dMax, rule(dMax, dMax > 0), etf ? 'trend' : null);
    add('Posizione nel range 52 settimane', etf ? 'su' : 'giu', '(prezzo - minimo) / (massimo - minimo) x 100', pos,
      etf ? pts3(pos, (x) => x > 50, (x) => x >= 25) : pts3(pos, (x) => x < 40, (x) => x <= 70), etf ? 'trend' : null, true);
    let sma = null;
    if (etf) { const h = etfH[isin]; sma = h && !h.f && h.sma > 0 ? h.sma : null; } else sma = SN(r, 'technical.smaPrice200d');
    // azioni: SMA 200G dello screener con il prezzo dello screener (stessa valuta); ETF: SMA dello storico TR con il prezzo TR
    const pS = etf ? P : PX(r) || P;
    const dev = SP(pS, sma);
    add('Distanza dalla SMA 200G', 'su', '(prezzo ' + fx(pS) + ' - SMA 200G ' + fx(sma) + ') / SMA 200G x 100', dev,
      etf ? pts3(dev, (x) => x > 5, (x) => x >= 0) : rule(dev, dev > 0), etf ? 'trend' : null, false);
    if (!etf) {
      // --- crescita, qualita, dividendo ---
      const g = S100(r, 'fundamental.annualEpsGrowthLatest');
      add('Crescita EPS annuale attuale', 'su', 'colonna dello screener ' + fx(g) + '%', g, pts3(g, (x) => x > 8, (x) => x >= 0), 'eps', true);
      const vr = g === null ? null : g - convMan.infl;
      add('Crescita reale', 'su', 'crescita EPS ' + fx(g) + '% - inflazione ' + fx(convMan.infl) + '%', vr, rule(vr, vr > 0), 'eps');
      const pf = SN(r, 'fundamental.priceToFreeCashFlow');
      const v8 = pf !== null && pf !== 0 ? 100 / pf - btp : null;
      add('Rendimento da cassa extra', 'su', '(100 / Price/FCF ' + fx(pf) + ') - titoli di Stato ' + fx(btp), v8, rule(v8, v8 > 0), 'qual');
      const dv = r['fundamental.dividendYield'] === undefined ? null : (S100(r, 'fundamental.dividendYield') || 0);
      add('Rendimento da dividendo', 'su', 'rendimento da dividendo %', dv, rule(dv, dv > 0), 'div');
    }
    if (soloPrezzo) return L;
    { const e = raStima(r), tot = e && e.Tot !== null ? e.Tot : null, [lo, hi] = RA.pt[etf ? 'e' : 's'];
      add('Rialzo atteso 12 mesi', 'su', 'prezzo + dividendo ' + fx(tot) + '%', tot, tot === null ? null : r2(2 * clamp((tot - lo) / (hi - lo), 0, 1)), 'att', etf); }
    // --- premio netto (regola "evitare") e scenario sfavorevole: rendimento netto atteso a 1 anno del modello ---
    const m = m2Net(r, 1), net = m && m.net !== null && m.net !== undefined ? m.net : null;
    const v9 = net === null ? null : net - btp * 0.875;
    add('Premio netto', 'su', 'netto atteso 1 anno ' + fx(net) + '% - (titoli di Stato ' + fx(btp) + ' x 0,875)', v9, rule(v9, v9 > 0), null);
    // volatilita annua dall'ADR % 20G (Parkinson: sigma giornaliera ~ 0,6 x escursione, x radice(252)); senza ADR quella del modello
    let adr = etf ? (etfH[isin] && !etfH[isin].f ? etfH[isin].adr : null) : SN(r, 'technical.adrPct20d');
    if (adr !== null && !etf && adr < 1) adr *= 100;
    const sg = adr > 0 ? adr * 0.6 * Math.sqrt(252) : m && m.sig > 0 ? m.sig * 100 : null;
    const v10 = net === null || sg === null ? null : net - sg;
    add('Scenario sfavorevole', 'su', 'formula del documento: netto atteso 1 anno ' + fx(net) + '% - volatilita ' + fx(sg) + '%' + (adr > 0 ? ' (ADR 20G ' + fx(adr) + '%)' : ' (modello)'), v10, v10 === null ? null : r2(2 * clamp(0.5 + v10 / 40, 0, 1)), 'vol');
    L.src = X.src;
    L.sp = (() => { const p = modelLiveQuote(r); return p && Number.isFinite(p.sp) ? p.sp * 100 : null; })();
    return L;
  }
  const CONV_J = { s: [[7, 'molto conveniente', '#0a6b2f'], [5, 'conveniente', '#138a43'], [3, 'nella media', '#b86e00'], [-1, 'caro', '#d32f2f']],
    e: [[5, 'molto conveniente', '#0a6b2f'], [3, 'conveniente', '#138a43'], [-1, 'caro', '#d32f2f']] };
  // % degli ETF: [punti da, punti a, % da, % a] per ogni giudizio della scala
  const ETF_FASCE = [[5, 6, 75, 100], [3, 5, 40, 75], [0, 3, 0, 40]];
  const etfPct = (sc, marg) => { const f = ETF_FASCE.find((x) => sc >= x[0]); return Math.round((f[2] + (f[3] - f[2]) * (Math.min(1, (sc - f[0]) / (f[1] - f[0])) + marg) / 2) * 100) / 100; };
  // somma della scala a punti: parametri con il dato; per le azioni prezzo obiettivo e range mancanti valgono 0 punti
  function tabSomma(L, etf) {
    const s4 = L.filter((x) => x.s4 && x.pt !== null), full = etf ? 6 : 8;
    const manca = etf ? 0 : L.filter((x) => x.s4 && x.pt === null && (x.n === 'Margine verso il prezzo obiettivo (upside)' || x.n === 'Posizione nel range 52 settimane')).length;
    const pts = s4.reduce((a, x) => a + x.pt, 0), maxA = (s4.length + manca) * 2;
    return { full, pts, maxA, sc: s4.length >= (etf ? 2 : 3) ? Math.round(pts / maxA * full * 10) / 10 : null };
  }
  // { L, sc: punteggio della scala (riportato sul massimo), full, pts, maxA, giud, col, wpct: % (azioni: la tabella in %; ETF: fascia, punti e margine), marg, evita, key }
  function convScore(r, orizz) {
    const L = convParams(r);
    if (!L) return null;
    const etf = isEtfRow(r), { full, pts, maxA, sc } = tabSomma(L, etf);
    const j = sc === null ? null : CONV_J[etf ? 'e' : 's'].find((x) => sc >= x[0]);
    // ETF (utente 8/12/2026, «SOLO PER ETF»): la convenienza si stabilisce con i 3 parametri della scala e basta (P/E a
    // terzili, range 52 settimane, rialzo atteso 12 mesi). La % sta nella fascia del giudizio (caro 0-40, conveniente 40-75,
    // molto conveniente 75-100); dentro la fascia salgono i punti e il margine, in parti uguali. Il margine va da 0 (rialzo
    // atteso -10% o meno) a 1 (+30% o piu), cosi a parita di punti chi ha piu spazio per salire ha la % piu alta
    const att = etf ? L.find((x) => x.n === 'Rialzo atteso 12 mesi') : null;
    const marg = att && att.v !== null ? clamp((att.v + 10) / 40, 0, 1) : null;
    const wpct = !etf ? (sc === null ? null : Math.round(pts / maxA * 1000) / 10)
      : sc === null || marg === null ? null : etfPct(sc, marg);
    const G = [];
    // senza almeno 2 dei 3 parametri anche l'ETF resta n.d. (nel punteggio la parte senza dati vale la meta)
    if (etf && sc === null && !perf[String(r.isin || r.id)]) return null; // dati non ancora arrivati: «…», non «n.d.»
    const pn = L.find((x) => x.n === 'Premio netto');
    const evita = !etf && !!pn && pn.v !== null && pn.v < 0;
    // ordine: azioni per punti e poi %; ETF per la % (100% = 6.000), chi non ha la % sta sotto tutti quelli che l'hanno
    const key = etf ? (wpct !== null ? wpct * 60 : sc === null ? 0 : sc - 10) : (sc === null ? -1 : sc) * 1000 + (wpct === null ? 0 : wpct) - (evita ? 1e6 : 0);
    // quota dei parametri con il dato (obbligazionari: il P/E non si applica) e premio netto: servono al punteggio
    const bondE = etf && isBondEtf(r);
    const porta = etf ? null : azPorta(r);
    return { L, sc, full, pts, maxA, giud: j ? j[1] : null, col: j ? j[2] : '', wpct, marg, G, evita, etf, key, pct: key, porta,
      cov: Math.min(1, maxA / (bondE ? 4 : full)), prem: pn && pn.v !== null ? pn.v : null };
  }
  // valore della colonna (ordinamento): azioni punti e poi %, "evitare" sotto tutti; ETF la %
  const convCalc = (c) => !!c && (c.sc !== null || c.wpct !== null || c.evita);
  const convSortKey = (r) => { const c = convScore(r); return c ? (convCalc(c) ? c.key : null) : (r && perf[String(r.isin || r.id)] ? null : undefined); };
  // Public numeric value is the percentage actually displayed; composite ordering remains separate.
  const convPct = (r) => { const c = convScore(r); return c ? c.wpct : (r && perf[String(r.isin || r.id)] ? null : undefined); };
  window.__trsortConv = (r) => ({ s: convScore(r), man: convMan, peTerS, peTerE: terPeers().pe });
  const convNum = (x) => String(r2(x)).replace('.', ',');
  const convTxt = (cs) => (cs.sc === null ? 'n.d.' : convNum(cs.sc) + '/' + cs.full + ' ' + cs.giud) + (cs.wpct === null ? '' : ' · ' + convNum(cs.wpct) + '%') + (cs.evita ? ' · evitare' : '');
  // riquadro in forma breve (Chrome taglia oltre 1024 caratteri): per ogni parametro valore e punti, senza le formule
  const CONV_BR = { 'Rialzo atteso 12 mesi': 'rialzo atteso 12M %', 'Scarto di valutazione': 'scarto P/E', 'Premio per il rischio': 'premio rischio', 'Costo extra': 'costo extra',
    'Margine verso il prezzo obiettivo (upside)': 'upside obiettivo %', 'Distanza dal minimo 52 settimane': 'sopra il minimo 52S %',
    'Distanza dal massimo 52 settimane': 'sotto il massimo 52S %', 'Posizione nel range 52 settimane': 'posizione nel range 52S %',
    'Distanza dalla SMA 200G': 'sopra la media 200G %', 'Crescita EPS annuale attuale': 'crescita EPS %', 'Crescita reale': 'crescita reale %',
    'Rendimento da cassa extra': 'cassa extra', 'Rendimento da dividendo': 'dividendo %', 'Premio netto': 'premio netto',
    'Scenario sfavorevole': 'scenario sfavorevole (formula del documento)', 'P/E (terzili)': 'P/E' };
  const convBreve = (x) => (x.d === 'su' ? '↑' : '↓') + (CONV_BR[x.n] || x.n) + ' ' + (x.v === null ? 'n.d.' : (x.v > 0 && !/P\/E|Posizione/.test(x.n) ? '+' : '') + convNum(x.v)) + (x.pt === null ? '' : ' →' + convNum(x.pt));
  function convTitle(cs) {
    const L = cs.L, o = [];
    o.push('Convenienza prezzo: ' + convTxt(cs));
    if (cs.porta && !cs.porta.ok) o.push('NON ad alto rendimento: ' + cs.porta.no.join(', '));
    if (cs.evita) o.push('EVITARE: premio netto negativo, rende meno di un titolo di Stato dopo le tasse (sezione 5).');
    o.push('(↑ meglio alto, ↓ meglio basso, → punti da 0 a 2)');
    o.push((cs.etf ? 'PREZZO LIVE, 3 parametri: ' : 'SCALA DEL PREZZO (sezione 4): ') + (cs.sc === null ? 'n.d. (dati insufficienti)' : convNum(cs.pts) + ' su ' + cs.maxA + (cs.maxA !== cs.full ? ', cioè ' + convNum(cs.sc) + ' su ' + cs.full : '')));
    for (const x of L) if (x.s4) o.push(' ' + (x.n === 'P/E (terzili)' ? '↓' + x.f.replace(' ETF confrontati', ' ETF').replace(' azioni confrontate', ' azioni') + (x.pt === null ? '' : ' →' + x.pt) : convBreve(x)));
    if (cs.etf) {
      o.push('5-6 molto conveniente, 3-4 conveniente, sotto 3 caro.');
      if (cs.wpct === null) o.push(cs.sc === null ? 'n.d.: servono almeno 2 dei 3 parametri.' : 'Percentuale n.d.: rialzo atteso non calcolabile.');
      else {
        o.push('PERCENTUALE ' + convNum(cs.wpct) + '%: fascia del giudizio (caro 0-40, conveniente 40-75, molto conveniente 75-100).');
        o.push('Dentro la fascia contano i punti e il margine ' + convNum(cs.marg) + ' (rialzo atteso 12 mesi: 0 se -10% o meno, 1 se +30% o più).');
        o.push('A parità di punti, più spazio per salire = % più alta.');
      }
      if (cs.prem !== null && cs.prem < 0) o.push('Netto a 1 anno sotto un titolo di Stato: nel Punteggio la convenienza pesa poco o nulla.');
    } else {
      const oth = L.filter((x) => !x.s4);
      if (oth.length) o.push('Altri dati (fuori dalla tabella): ' + oth.map(convBreve).join(', '));
    }
    o.push('Spread ' + (L.sp === null ? 'n.d.' : convNum(L.sp) + '%') + ' · titoli di Stato ' + convNum(convMan.btp) + '% · inflazione ' + convNum(convMan.infl) + '% (clic destro per cambiarli)');
    o.push(L.src + ' · soglie indicative, non garanzie');
    // oltre 1020 si tolgono le parti ripetute, mai la riga con fonte e ora del prezzo
    let t = o.join('\n');
    for (const [a, b] of [['EVITARE: premio netto negativo, ', 'EVITARE: '], ['(↑ meglio alto, ↓ meglio basso, → punti da 0 a 2)\n', ''], ['scenario sfavorevole (formula del documento)', 'scenario sfavorevole'], [', range 52S dello screener', ', range screener'], [' (clic destro per cambiarli)', ''], [' · soglie indicative, non garanzie', ' · indicativo']]) if (t.length > 1020) t = t.replace(a, b);
    return entro(t);
  }
  // NETTO ATTESO (vademecum utente, 7/12/2026): azioni F5 = dividendo % + crescita EPS media (F3, max 15%) +
  // effetto rivalutazione F4 = ((P/E settore, o 16) / P/E)^(1/N) - 1 con N = anni dell'orizzonte (minimo 1);
  // ETF F7 lordo = 100 / P/E indice + 1,5 - TER %. Rendimento annuo composto per l'orizzonte, poi x 0,74 (imposta
  // 26% sul guadagno). Senza P/E (o senza crescita EPS per le azioni) il dato non c'e: "-".
  function expected(row, h) {
    // 7/12/2026 sera (richiesta utente): UN SOLO netto atteso, quello che si ricalcola con prezzo live, andamento e tutti
    // i parametri (m2Net), uguale in tutte le schede
    return row ? m2Val(row, h) : undefined;
  }
  /* ---------- NETTO ATTESO (rifatto l'8/12/2026 sul RIALZO ATTESO, richiesta utente) ----------
     Anno k = fondamentali prudenti (dividendo + crescita utili che rallenta + rivalutazione del P/E - TER - cassa e
     debito, schiacciati verso il 6% con lambda) + segnale degli analisti (obiettivo rispetto alla mediana del mercato,
     solo il 1° anno: il prezzo obiettivo e a 12 mesi) + convenienza del prezzo live (da -3 a +3 punti, 1° anno intero) - correzione per
     il rischio piccola e con tetto - bollo. La CRESCITA REALE del prezzo (raCrescita) e la voce che pesa di piu: utente
     8/12/2026 «la crescita del prezzo significa crescita guadagni», chi sta crescendo deve stare in cima.
     La volatilita non guida la classifica: la correzione e al massimo 2,5 punti (azioni) o 1 (ETF).
     ETF obbligazionari: rendimento cedolare - TER. Scenario imposte: 26% sul guadagno senza quota white-list verificata, dividendi tassati
     ogni anno (26%, azioni estere ~37%) e reinvestiti; spread e commissioni una volta. Stima, non una previsione certa. */
  const M2_IDS = ['m2_6m', 'm2_1y', 'm2_3y', 'm2_5y'];
  const M2_CRIT = [{ pe: 26, ter: 0.6, dev: 0, pos: 50 }, { pe: 20, ter: 0.3, dev: -10, pos: 25 }];
  const M2_STYLE = /income|yield|dividend|value|quality|momentum|min(imum)? ?vol|equal ?weight|factor|aristocrat/i; // ETF di stile: P/E diverso dal mercato per costruzione
  const M2_MIN = 3; // criteri della tabella da rispettare (su 4)
  // media crescita EPS (attuale, FY-1, FY-2, FY-3) in %, ogni anno limitato a -50 / +100 (valori estremi = dati anomali)
  function epsMean(r) {
    const v = ['fundamental.annualEpsGrowthLatest', 'fundamental.annualEpsGrowth1y', 'fundamental.annualEpsGrowth2y', 'fundamental.annualEpsGrowth3y'].map((k) => S100(r, k)).filter((x) => x !== null).map((x) => clamp(x, -50, 100));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  }
  let etfSecPE = {}, etfSecN = -1;
  function m2EtfSec(rows) {
    if (!rows || rows.length === etfSecN) return;
    etfSecN = rows.length;
    const by = {};
    for (const r of rows) { if (!etfStatic(r)) continue; const pe = SN(r, 'peRatio'); if (pe >= 3 && pe <= 150 && !isBondEtf(r)) (by[r.sector || '?'] = by[r.sector || '?'] || []).push(pe); }
    const m = {};
    for (const k in by) { const v = by[k].sort((a, b) => a - b); if (v.length >= 5) m[k] = v[Math.floor(v.length / 2)]; }
    if (JSON.stringify(m) !== JSON.stringify(etfSecPE)) { etfSecPE = m; m2Bump++; }
  }
  // memoria dei calcoli del modello v2 (velocita, 7/12/2026: all'apertura ~0,4 s per ogni ricalcolo della lista ETF):
  // Ogni nuova quotazione o spread invalida solo la riga interessata; scadenza massima di 3 s.
  // La vista si riordina dopo circa 1,5 s per PG (8 s legacy); settori e taratura usano m2Bump.
  let m2Bump = 0;
  const m2Memo = new WeakMap();
  function m2QuoteFingerprint(r) {
    try {
      const i = String(r.isin || r.id || ''), p = perf[i] || {}, q = liveTk.get(i) || {};
      const finite = (v) => Number.isFinite(v) ? v : '-';
      return [p.f ? 1 : 0, p.t, p.tt, p.px, p.sp, q.t, q.tt, q.px, q.sp,
        SN0(r, 'price'), SN0(r, 'technical.quoteLastPriceToday')].map(finite).join('|');
    } catch (e) { return 'pending'; }
  }
  function m2Cached(r, k, f) {
    if (!r || typeof r !== 'object') return f();
    const v = m2Bump + '|' + Math.floor(Date.now() / 3000) + '|' + m2QuoteFingerprint(r);
    let e = m2Memo.get(r);
    if (!e || e.v !== v) { e = { v, m: new Map() }; m2Memo.set(r, e); }
    if (e.m.has(k)) return e.m.get(k);
    const x = f();
    e.m.set(k, x);
    return x;
  }
  // convenienza del prezzo live 0..1 per il netto atteso: le voci di valutazione del documento (P/E a terzili, scarto di
  // valutazione, premio per il rischio) e, per le azioni, la posizione nel range 52S (scelta dell'utente: resta). L'upside
  // e il rialzo atteso sono gia nel modello; SMA 200G e range degli ETF premiano l'andamento passato e dal netto sono usciti
  function convPrezzo(r) {
    return m2Cached(r, 'cp', () => {
      const L = convParams(r, true), az = !isEtfRow(r);
      const el = L ? L.filter((x) => x.pt !== null && (/^(P\/E|Scarto di valutazione|Premio per il rischio)/.test(x.n) || (az && /^Posizione nel range/.test(x.n)))) : [];
      return el.length >= 2 ? el.reduce((a, x) => a + x.pt, 0) / (2 * el.length) : null;
    });
  }
  // massimo ribasso (%) su tutta la storia disponibile in Trade Republic (al massimo 5 anni). Con meno di circa 5 anni
  // vale il piu grande fra quello visto e la stima k x volatilita: un fondo giovane non ha ancora visto un calo.
  // k misurato l'8/12/2026 sugli ETF con 5 anni di storia (ribasso / volatilita 1 anno): azioni 1,35; obbligazioni 3,5
  // (al massimo 25%); monetari e scadenze brevissime 1,9; scadenze lunghe 5
  const BOND_BREVE_RE = /overnight|money market|fed funds|t-bil{1,2}\b|treasury bill|\b0-3 ?m(onth)?\b|\b1-3 ?month|\b0-1 ?(y|yr|year)s?\b|\bcash\b(?! ?flow)|ultra[- ]?short|\b0-1\b|\b0-[36] ?m(onths?)?\b/i;
  const BOND_LUNGO_RE = /\b(10|15|20|25|30)\s?(y|yr|year)?s?\s?\+|\b(10|15)\s?-\s?(15|20|25|30)(?!\d)|\b(15|20|25|30)\s?-?\s?(y|yr|year)s?\b|long[- ](term|dated|duration)/i;
  function mddOf(r, sig, bond) {
    const e = trC[String(r.isin || r.id || '')];
    const viste = e ? [e.y5, e.y3, e.y].filter((c) => c && c.dd !== undefined).map((c) => Math.abs(c.dd)) : [];
    if (e && typeof e.dda === 'number') viste.push(Math.abs(e.dda));
    const oss = viste.length ? Math.max(...viste) : 0, storico = viste.length > 0 && e.span >= 330;
    if (storico && e.span >= 1750) return { v: oss, stima: false, storico };
    const lungo = bond && BOND_LUNGO_RE.test(String(r.name || ''));
    const breve = bond && !lungo && BOND_BREVE_RE.test(String(r.name || '') + ' ' + String(r.underlyingIndex || ''));
    const est = !bond ? clamp(135 * sig, 3, 60) : lungo ? clamp(500 * sig, 3, 60) : clamp((breve ? 190 : 350) * sig, 3, 25);
    return oss >= est ? { v: oss, stima: false, storico } : { v: est, stima: true, storico };
  }
  function m2In(r) { return m2Cached(r, 'in', () => m2InRaw(r)); }
  function m2Net(r, h) { return m2Cached(r, h, () => m2NetRaw(r, h)); }
  function m2InRaw(r) {
    const etf = isEtfR(r), isin = String(r.isin || r.id || '');
    const bond = etf && isBondEtf(r);
    const peRaw = etf || r['fundamental.peRatio'] === undefined ? SN(r, 'peRatio') : SN(r, 'fundamental.peRatio');
    const pe = peRaw !== null && peRaw >= 3 && peRaw <= 150 ? peRaw : null;
    const yieldInfo = etf ? etfYieldInfo(r) : null;
    const dy = etf ? yieldInfo.pct : S100(r, 'fundamental.dividendYield');
    const t = etf ? SN(r, 'ter') : null;
    const ter = t === null || t < 0 ? null : t * 100;
    const dev = priceDev(r);
    const pos = etf ? etfRangePos(r) : S100(r, 'technical.highLowFraction52w');
    let sig = trC[isin] && trC[isin].sig > 0 ? trC[isin].sig : null, sigSrc = 'storico 1 anno';
    if (sig === null) {
      let adr = etf ? (etfH[isin] && !etfH[isin].f ? etfH[isin].adr : null) : SN(r, 'technical.adrPct20d');
      if (adr !== null && !etf && adr < 1) adr *= 100;
      if (adr > 0) { sig = clamp(adr / 100 * 0.6 * Math.sqrt(252), 0.03, 0.9); sigSrc = 'escursione giornaliera 20G'; }
    }
    if (sig === null) { sig = bond ? 0.06 : etf ? [0.25, 0.19, 0.15][etfKind(r)] : 0.35; sigSrc = 'valore tipico della categoria'; }
    let bad = yieldInfo && yieldInfo.unit === null ? yieldInfo.basis : null;
    if (!bond && peRaw !== null && peRaw > 0 && pe === null) bad = 'P/E ' + r2(peRaw) + ' fuori scala';
    if (dy !== null && dy > 15) bad = 'dividendo ' + r2(dy) + '% fuori scala';
    return { etf, bond, pe, peRaw, dy, dyUnit: etf ? yieldInfo.unit : 'fraction converted to percentage points', dyUnitBasis: etf ? yieldInfo.basis : 'fundamental.dividendYield', ter, dev, pos, sig, sigSrc, bad };
  }
  // criteri tabella utente per gli ETF: { ok, L: [[nome, valore, soglia, esito]] }; dato non ancora caricato = attesa (passa)
  function m2Crit(r, hi) {
    const x = m2In(r), c = M2_CRIT[hi < 1 ? 0 : 1], L = []; // criteri lungo termine da 1 anno in poi (utente 7/12/2026); breve solo 6 mesi
    const chk = (n, v, s, f, na) => L.push([n, v, s, na ? 'n.a.' : v === null || v === undefined ? (f === 'w' ? 'in caricamento' : 'manca') : f(v) ? 'ok' : 'no']);
    chk('P/E indice', x.pe, '< ' + c.pe, (v) => v < c.pe, x.bond);
    chk('TER %', x.ter, '< ' + c.ter, (v) => v < c.ter);
    chk('Prezzo vs SMA 200G %', x.dev, '> ' + c.dev, (v) => v > c.dev);
    chk('Posizione range 52S %', x.pos, '> ' + c.pos, (v) => v > c.pos);
    if (x.dev === null) L[2][3] = 'in caricamento';
    if (x.pos === null) L[3][3] = 'in caricamento';
    const pass = L.filter((z) => z[3] === 'ok' || z[3] === 'n.a.' || z[3] === 'in caricamento').length;
    return { ok: pass >= M2_MIN, pass, L, x };
  }
  // tutti gli ETF senza leva/short (utente 8/12/2026: «fai entrare tutti gli etf, allarga maglie filtri, fai entrare quelli
  // alta crescita»). I 4 criteri della tabella contano nel punteggio, non escludono; netto non calcolabile = n.d. in fondo
  function m2EtfOk(r) {
    return etfStatic(r);
  }
  /* ===== RIALZO ATTESO (richiesta utente 8/12/2026): motore di netto, convenienza e punteggio. Solo dati Trade Republic.
     Strati senza ricorsione: dati -> raStima (pura) -> netto -> convenienza -> punteggio. Percentuali annue. ===== */
  const RA = {
    w0: 0.9,        // peso massimo del segnale analisti (azioni)
    L: 30,          // saturazione dello scarto di upside dalla mediana (punti)
    sref: 0.40,     // oltre questa volatilita l'obiettivo e ritenuto meno affidabile
    nK: 4, qnDef: 0.65, qdDef: 0.9, d0: 0.6, dK: 1,
    tap: 35, comp: 0.1, // oltre +35% di upside ogni punto in piu vale 0,1 (sempre crescente: un obiettivo alzato non abbassa mai)
    anom: 65,       // da +65% il dato e sospetto: sfuma fino a zero a +80% (nessuno scalino al filtro di anomalia)
    umDef: 12, umMin: 100,
    wLt: 0.45, covMin: 0.25, covFull: 0.6, // look-through ETF
    phi: [1, 0, 0, 0, 0],                    // analisti solo il 1° anno: l'obiettivo e a 12 mesi, dopo non ci sono prove
    pen: { s: { s0: 20, ks: 0.06, d0: 0, kd: 0, cap: 2.5 }, e: { s0: 15, ks: 0.03, d0: 35, kd: 0.015, cap: 1 } },
    pt: { s: [0, 16], e: [2, 11] },       // Tot che vale 0 e 2 punti di convenienza
    sc: [-5, 25],                         // Tot che vale 0 e 1 nel 15% del punteggio
    sm: 0.15                              // volatilita di un indice mondiale: sopra, dal 2° anno, riduce il rendimento composto
  };
  const leggi = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; } };
  let fwdC = leggi('trsort.fwd');  // isin -> { t, n, D, tp }  analisti (stockDetails)
  let etfLtC = leggi('trsort.lt'); // isin -> { t, u, cov, n, px }  obiettivi dei titoli contenuti (etfDetails)
  let tgC = leggi('trsort.tg');    // isin azione -> [upside % verso il prezzo obiettivo, ora]
  for (const c of [fwdC, etfLtC]) for (const k of Object.keys(c)) if (!c[k] || Date.now() - (c[k].t || 0) > 14 * 86400e3) delete c[k];
  for (const k of Object.keys(tgC)) if (!tgC[k] || Date.now() - tgC[k][1] > 7 * 86400e3) delete tgC[k];
  // mediana dell'upside nell'universo azioni: toglie l'ottimismo medio degli analisti
  let raUm = (() => { const v = parseFloat(localStorage.getItem('trsort.raum')); return isFinite(v) ? v : null; })();
  // riferimento degli ETF: upside mediano dei fondi con i titoli noti (non la mediana delle azioni: un ETF senza dati
  // non deve risultare ne premiato ne punito rispetto a quelli che li hanno)
  let raUmE = (() => { const v = parseFloat(localStorage.getItem('trsort.raume')); return isFinite(v) ? v : null; })();
  // obiettivi di tutte le azioni di una lista APPENA ARRIVATA (servono al calcolo degli ETF dai titoli che contengono):
  // l'ora salvata e quella del dato, non va mai chiamata ricalcolando una lista vecchia
  function raTargets(items) {
    const t = Date.now();
    let n = 0, cambi = 0;
    for (const r of items) {
      const i = String(r.isin || '');
      if (!i) continue;
      const tp = SN(r, 'fundamental.targetPrice'), u0 = SP(tp, PX(r)), old = tgC[i];
      if (u0 === null || u0 <= -95) {
        // obiettivo sparito o dato rotto: non si tiene quello di prima
        if (old && (u0 !== null || ('fundamental.targetPrice' in r && !(tp > 0)))) { delete tgC[i]; cambi++; }
        continue;
      }
      const u = clamp(u0, -80, 80);
      if (!old || Math.abs(old[0] - u) >= 0.5) cambi++;
      tgC[i] = [r2(u), t]; n++;
    }
    if (cambi) raTgNuovi = true;
    if (cambi || (n && t - raTgScritti > 5 * 60e3)) { raTgScritti = t; try { localStorage.setItem('trsort.tg', JSON.stringify(tgC)); } catch (e) { /* spazio pieno */ } }
    return n;
  }
  let raTgNuovi = false, raTgScritti = 0;
  // solo per liste senza filtri dell'utente: con un filtro la mediana sarebbe quella del sottoinsieme
  function raUniverse(items) {
    raTargets(items);
    estItems = items; try { estUniverso(); } catch (e) { /* al prossimo giro */ }
    const v = [];
    for (const r of items) { const u = m2Up(r); if (u !== null) v.push(u); }
    if (v.length < RA.umMin) return;
    v.sort((a, b) => a - b);
    const um = Math.round(v[Math.floor(v.length / 2)] * 2) / 2; // passo 0,5: niente ricalcoli per variazioni minime
    if (um !== raUm) { raUm = um; m2Bump++; perfDirty = true; try { localStorage.setItem('trsort.raum', String(um)); } catch (e) { /* spazio pieno */ } }
  }
  const raTanh = (x) => RA.L * Math.tanh(x / RA.L);
  // segnale analisti in punti di rialzo a 12 mesi: scarto dalla mediana, saturato, pesato per l'affidabilita
  function raAnalisti(r, sig) {
    // un obiettivo molto sotto il prezzo non va ignorato (il titolo risalirebbe): vale -80; oltre -95 e un dato rotto
    const u0 = SP(SN(r, 'fundamental.targetPrice'), PX(r)), up = u0 !== null && u0 < -80 && u0 > -95 ? -80 : m2Up(r);
    if (up === null) return { A: 0, up: null };
    const um = raUm === null ? RA.umDef : raUm, f = fwdC[String(r.isin || r.id || '')] || {};
    let S = raTanh((up > RA.tap ? RA.tap + RA.comp * (up - RA.tap) : up) - um);
    if (S > 0 && up > RA.anom) S *= clamp((80 - up) / (80 - RA.anom), 0, 1);
    const qn = f.n > 0 ? f.n / (f.n + RA.nK) : RA.qnDef;
    const dx = Math.max(0, (f.D || 0) - RA.d0) / RA.dK; // solo il disaccordo oltre il normale
    const noto = typeof f.D === 'number' && f.D >= 0, qd = noto ? 1 / (1 + dx * dx) : RA.qdDef;
    const w = RA.w0 * qn * qd * Math.min(1, RA.sref / sig);
    return { A: w * S, up, um, w, n: f.n > 0 ? f.n : null, D: noto ? f.D : null };
  }
  // CRESCITA REALE DEL PREZZO, dalle performance Trade Republic (aggiornate col mercato).
  // G1 = punti di rialzo per il 1° anno: ritmo dell'ultima settimana, del resto del mese, del resto dei 3 mesi e del resto
  //      dell'anno (ogni periodo conta una volta sola), ognuno saturato (un boom non va proiettato per intero). G2 = punti per ciascuno degli anni dopo (si riducono ogni anno): ritmo di 1, 3 e 5 anni.
  // Chi sta scendendo di recente (anche solo a 3 mesi) non riceve la spinta del lungo periodo.
  const CR = { L: 60, k1: 0.45, k2: 0.22, molt: [8, 5, 3, 4 / 3], pesi: [0.2, 0.3, 0.3, 0.2] };
  const crSat = (v) => CR.L * Math.tanh(v / CR.L);
  function raCrescita(isin) {
    const p = perf[isin];
    if (!p || p.f) return null;
    const n = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
    const st = trC[isin], span = st && st.span > 0 ? st.span : null, giovane = p.y3 === p.y5;
    // meno di un anno di storia: anche «1 anno» di Trade Republic e il rendimento dalla prima quotazione, non un anno vero
    const w = n(p.w), m = n(p.m), m3 = n(p.m3), y = (span !== null ? span < 330 : giovane && p.y === p.y3) ? null : n(p.y);
    // salto da raggruppamento di azioni o dato errato: un rialzo non puo superare il rapporto massimo/minimo dell'anno
    const impossibile = (v) => v !== null && p.rng > 1 && 1 + v / 100 > p.rng * 1.15;
    if (w > 150 || m > 400 || m3 > 900 || [w, m, m3].some(impossibile)) return null;
    const fra = (a, b) => (a === null || b === null || b <= -99 ? null : ((1 + a / 100) / (1 + b / 100) - 1) * 100);
    let s = 0, wt = 0;
    [w, fra(m, w), fra(m3, m), fra(y, m3)].forEach((v, i) => { if (v !== null) { s += CR.pesi[i] * crSat(v * CR.molt[i]); wt += CR.pesi[i]; } });
    if (wt < 0.45) return null;
    const G1 = CR.k1 * s / wt;
    // A chi non ha tanta storia Trade Republic mette in «3 anni» e «5 anni» il rendimento dalla prima quotazione (a volte
    // assurdo, +3000%): non sono 3 o 5 anni veri. Uguali fra loro = storia sotto i 3 anni; poi decide la durata dello storico.
    const y3 = giovane || historyQuarantine(isin, 'y3', p, st) ? null : p.y3, y5 = giovane || historyQuarantine(isin, 'y5', p, st) ? null : p.y5;
    const lunghi = [[y, 1], [y3, 3], [y5, 5]].filter(([v]) => n(v) !== null).map(([v, a]) => crSat((Math.pow(1 + Math.max(v, -99) / 100, 1 / a) - 1) * 100));
    let G2 = lunghi.length ? CR.k2 * lunghi.reduce((a, b) => a + b, 0) / lunghi.length : 0;
    if (G1 < 0 && G2 > 0) G2 *= clamp(1 + G1 / 8, 0, 1);
    if (m3 < 0 && G2 > 0) G2 *= clamp(1 + m3 / 20, 0, 1);
    return { G1, G2 };
  }
  /* ===== DATI ESTERNI (utente 8/12/2026 sera: «i rialzi attesi li devi prendere anche esternamente a Trade Republic ...
     notizie da più fonti riproducibili e validate»). Li scarica il PC (tr-esterni.mjs) e li passa l'host locale; ogni giorno
     una fotografia (esterni-storico) rende il calcolo riproducibile. Fonti: Yahoo Finance (obiettivi, giudizi, REVISIONI
     delle stime, utile atteso, trimestrali), Nasdaq (secondo obiettivo, USA), notizie Yahoo Finance + Google News + SEC EDGAR:
     un fatto conta solo se lo riportano 2 testate diverse o un documento ufficiale SEC.
     Segnali delle azioni (studi: le revisioni delle stime e il momentum 12-1 anticipano i rendimenti a 1-12 mesi; il livello
     dell'obiettivo da solo no, gli analisti sono ottimisti di ~12 punti; dopo un forte rialzo di giorni o settimane il prezzo
     di solito ritraccia; la bassa volatilita rende meglio): ognuno in percentile nell'universo delle azioni TR -> punteggio
     normale z. C = somma pesata degli z / norma dei pesi (un dato mancante vale 0 e riduce C); rialzo = 2,5 punti per
     deviazione, al massimo ±8. Fatto negativo confermato negli ultimi 10 giorni: -3 punti. ===== */
  const EST = { k: 2.5, cap: 8, w: { rev: 0.35, mom: 0.25, rec: 0.15, tp: 0.10, vol: 0.15 }, bias: 12, tpAcc: 15, eta: 4 * 86400e3, neg: 3, ogni: 30 * 60e3, pezzo: 300 };
  // scala tipica dei segnali (centro, ampiezza) quando le distribuzioni dell'universo non ci sono ancora
  const EST_REF = { rev: [0, 2.5], mom: [10, 35], rec: [0, 0.3], tp: [0, 15], vol: [-0.32, 0.12] };
  const EST_NORM = Math.sqrt(Object.values(EST.w).reduce((a, w) => a + w * w, 0));
  let estC = {}, estUni = null, estItems = null, estStato = null, estT = 0;
  VALX.c = estC;
  const estN = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  function estRec(isin) { const e = estC[isin]; return e && !e.err && e.td && Date.now() - e.td < EST.eta ? e : null; }
  // obiettivo validato: upside di Yahoo, Nasdaq (stessa valuta di Yahoo) e Trade Republic; serve l'accordo di almeno 2 entro 15 punti
  function estTp(r, e) {
    const u = [];
    if (e && e.px > 0 && e.tg) {
      if (e.tg.y && e.tg.y.mean > 0) u.push(['Yahoo Finance', (e.tg.y.mean / e.px - 1) * 100, e.tg.y.n]);
      if (e.tg.nq && e.tg.nq.mean > 0) u.push(['Nasdaq', (e.tg.nq.mean / e.px - 1) * 100, (e.tg.nq.buy || 0) + (e.tg.nq.hold || 0) + (e.tg.nq.sell || 0)]);
    }
    // come raAnalisti: fra -95% e -80% l'obiettivo vale -80 (un obiettivo peggiore non fa mai risalire); oltre -95 e un dato rotto
    const u0 = SP(SN(r, 'fundamental.targetPrice'), PX(r)), t = u0 !== null && u0 < -80 && u0 > -95 ? -80 : m2Up(r);
    if (t !== null) u.push(['Trade Republic', t, null]);
    if (!u.length) return null;
    const v = u.map((z) => z[1]).sort((a, b) => a - b);
    const med = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
    const ok = u.filter((z) => Math.abs(z[1] - med) <= EST.tpAcc / 2 + 1e-9);
    const disp = e && e.tg && e.tg.y && e.tg.y.mean > 0 && e.tg.y.hi > 0 && e.tg.y.lo > 0 ? (e.tg.y.hi - e.tg.y.lo) / e.tg.y.mean : null;
    return { up: ok.length >= 2 ? ok.reduce((a, z) => a + z[1], 0) / ok.length : null, fonti: u, valido: ok.length >= 2, disp };
  }
  // segnali grezzi di un'azione (null = dato mancante)
  function estSeg(r) {
    return m2Cached(r, 'est', () => {
      const isin = String(r.isin || r.id || ''), e = estRec(isin), p = perf[isin], o = { e };
      const y = e && e.eps ? [e.eps.y1, e.eps.y0].find((z) => z && estN(z.now) !== null && estN(z.d90) !== null && Math.abs(z.d90) > 1e-6) : null;
      if (y) {
        // 9/12: % sul valore piu grande fra stima vecchia e nuova; con una perdita attesa la % non conta (resta il saldo degli analisti)
        const pc = (a, b) => (estN(b) !== null && Math.max(Math.abs(a), Math.abs(b)) > 1e-6 ? clamp((a - b) / Math.max(Math.abs(a), Math.abs(b)) * 100, -60, 60) : null);
        o.perdita = y.now <= 0 || y.d90 <= 0; // in perdita adesso o 90 giorni fa: la % non misura nulla
        o.r90 = o.perdita ? null : pc(y.now, y.d90);
        o.r30 = o.perdita ? null : pc(y.now, y.d30);
        o.up30 = y.up30 || 0; o.dn30 = y.dn30 || 0;
        o.nAn = estN(y.n);
        o.rev = ((o.r90 === null ? 0 : o.r90 / 10) + 2 * (o.up30 - o.dn30) / (o.up30 + o.dn30 + 2)) * (o.nAn !== null && o.nAn > 0 ? o.nAn / (o.nAn + 2) : 1); // 9/12: pochi analisti = segnale debole
      }
      const tr = e && e.rec && Array.isArray(e.rec.tr) ? e.rec.tr : [];
      const sc = (t) => { const n = t[1] + t[2] + t[3] + t[4] + t[5]; return n >= 3 ? (2 * t[1] + t[2] - t[4] - 2 * t[5]) / n : null; };
      if (tr.length >= 2) { const a = sc(tr[0]), b = sc(tr[tr.length - 1]); if (a !== null && b !== null) { o.rec = a - b; o.recMesi = tr.length - 1; } }
      const tp = estTp(r, e);
      o.tpi = tp;
      // validato = almeno 2 fonti d'accordo; senza dati esterni per il titolo vale il solo Trade Republic, a meta peso
      if (tp && tp.valido) o.tp = tp.up - EST.bias;
      else if (tp && !e && tp.fonti.length === 1) { o.tp = tp.fonti[0][1] - EST.bias; o.tpMeta = true; }
      // momentum 12-1: l'ultimo anno senza l'ultimo mese (l'ultimo mese tende a ritracciare)
      if (p && !p.f && estN(p.y) !== null && estN(p.m) !== null && p.y > -99 && p.m > -99) {
        const st = trC[isin], giovane = p.y3 === p.y5 && p.y === p.y3;
        if (!(st && st.span > 0 ? st.span < 330 : giovane)) o.mom = clamp(((1 + p.y / 100) / (1 + p.m / 100) - 1) * 100, -95, 400);
      }
      o.vol = -m2In(r).sig;
      // fatti confermati (2 testate o documento SEC) degli ultimi 10 giorni e prossima trimestrale
      const da = Date.now() - 10 * 864e5;
      o.neg = e && Array.isArray(e.fatti) ? e.fatti.filter((f) => f.tipo === 'neg' && f.t >= da) : [];
      o.pos = e && Array.isArray(e.fatti) ? e.fatti.filter((f) => f.tipo === 'pos' && f.t >= da) : [];
      o.ern = e && e.ern > Date.now() - 864e5 ? e.ern : null;
      o.unaTantum = !!(e && e.eps && e.eps.trail > 0 && e.eps.fwd > 0 && e.eps.trail > 1.5 * e.eps.fwd);
      return o;
    });
  }
  const estProbit = (p) => { // inversa della normale (Abramowitz-Stegun 26.2.23)
    const q = p < 0.5 ? p : 1 - p, t = Math.sqrt(-2 * Math.log(q));
    const z = t - (2.515517 + 0.802853 * t + 0.010328 * t * t) / (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t * t * t);
    return p < 0.5 ? -z : z;
  };
  function estZ(v, arr) {
    if (v === null || v === undefined || !arr || arr.length < 50) return null;
    let lo = 0, hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; }
    let eq = lo; while (eq < arr.length && arr[eq] === v) eq++;
    return estProbit(clamp((lo + (eq - lo) / 2 + 0.5) / (arr.length + 1), 0.005, 0.995));
  }
  // distribuzioni nell'universo delle azioni (lista intera della scheda, senza filtri dell'utente)
  function estUniverso() {
    if (!estItems || estItems.length < 100) return;
    const d = { rev: [], mom: [], rec: [], tp: [], vol: [], disp: [] };
    for (const r of estItems) {
      if (isEtfR(r)) continue;
      const s = estSeg(r);
      for (const k of ['rev', 'mom', 'rec', 'tp', 'vol']) if (estN(s[k]) !== null) d[k].push(s[k]);
      if (s.tpi && estN(s.tpi.disp) !== null) d.disp.push(s.tpi.disp);
    }
    for (const k of Object.keys(d)) d[k].sort((a, b) => a - b);
    d.dispMed = d.disp.length >= 30 ? d.disp[Math.floor(d.disp.length / 2)] : null;
    d.n = estItems.length; d.t = Date.now();
    const firma = JSON.stringify([d.rev.length, d.mom.length, d.rec.length, d.tp.length, d.dispMed, d.rev[d.rev.length >> 1], d.mom[d.mom.length >> 1]]);
    if (!estUni || estUni.firma !== firma) { d.firma = firma; estUni = d; m2Bump++; perfDirty = true; }
    try { estAmAggiorna(); } catch (e) { /* al prossimo giro */ }
  }
  const EST_NOMI = { rev: 'Revisioni utile', mom: 'Andamento 12-1 mesi', rec: 'Giudizi analisti', tp: 'Obiettivo analisti -12', vol: 'Volatilita' };
  // rialzo atteso dai segnali: { A, C, z, voci, testo }
  function estComp(r) {
    return m2Cached(r, 'estc', () => {
      const s = estSeg(r), u = estUni, z = {}, voci = [];
      let somma = 0, n = 0;
      for (const k of Object.keys(EST.w)) {
        let x = s[k];
        // obiettivo solo se gli analisti sono d'accordo fra loro (con molto disaccordo un obiettivo alto anticipa cali)
        if (k === 'tp' && x !== null && x !== undefined && u && u.dispMed !== null && s.tpi && s.tpi.disp !== null && s.tpi.disp > u.dispMed) x = null;
        let zz = u ? estZ(estN(x), u[k]) : null;
        if (zz === null && estN(x) !== null && !(u && u[k] && u[k].length >= 50)) zz = clamp((x - EST_REF[k][0]) / EST_REF[k][1], -2.5, 2.5); // universo non ancora caricato: scala tipica
        if (zz !== null && k === 'tp' && s.tpMeta) zz *= 0.5;
        // obiettivo sospetto (oltre +65%): il segnale positivo sfuma fino a zero a +80% senza scalino
        if (zz !== null && zz > 0 && k === 'tp') { const u9 = s.tpi.valido ? s.tpi.up : s.tpi.fonti[0][1]; if (u9 > RA.anom) zz *= clamp((80 - u9) / (80 - RA.anom), 0, 1); }
        z[k] = zz;
        if (zz === null) continue;
        n++;
        const c = EST.k * EST.w[k] * zz / EST_NORM;
        somma += c;
        voci.push([EST_NOMI[k] + ': ' + estDesc(k, s) + (k === 'tp' && s.tpMeta ? ' (solo TR, meta peso)' : ''), c]);
      }
      let A = clamp(somma, -EST.cap, EST.cap);
      if (A !== somma) voci.push(['Limite ±' + EST.cap + ' punti', A - somma]);
      if (s.neg.length) { A -= EST.neg; voci.push(['Fatto negativo confermato: ' + s.neg.map((f) => f.cat).join(', '), -EST.neg]); }
      return { A, C: n ? somma / EST.k : null, z, n, voci, s, testo: estTesto(s) };
    });
  }
  function estDesc(k, s) {
    if (k === 'rev') return (s.r90 === null ? 'stima in perdita (o lo era 90 g fa)' : fmtN(s.r90) + '% in 90 g') + ', ' + s.up30 + ' su / ' + s.dn30 + ' giu in 30 g' + (s.nAn ? ', ' + s.nAn + ' analisti' : '');
    if (k === 'mom') return fmtN(s.mom) + '%';
    if (k === 'rec') return (s.rec >= 0 ? '+' : '') + virg(r2(s.rec)) + ' in ' + s.recMesi + ' mesi (scala -2..+2)';
    if (k === 'tp') return s.tpi.valido ? fmtN(s.tpi.up) + '% (' + s.tpi.fonti.length + ' fonti)' : s.tpi.fonti.map((f) => (f[0] === 'Trade Republic' ? 'TR' : f[0]) + ' ' + fmtN(f[1]) + '%').join(', ');
    if (k === 'vol') return Math.round(-s.vol * 100) + '%';
    return '';
  }
  function estTesto(s) {
    const e = s.e, o = [];
    if (!e) return estC && Object.keys(estC).length ? 'Fonti esterne: dati non ancora scaricati per questo titolo' : 'Fonti esterne: non collegate (servono l\'app sul PC e l\'host locale)';
    o.push('Fonti esterne (' + (e.fonti || []).join(', ') + '; ' + e.s + ', dati del ' + new Date(e.td).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + ')');
    if (s.tpi) o.push('Obiettivo: ' + s.tpi.fonti.map((f) => f[0] + ' ' + fmtN(f[1]) + '%' + (f[2] ? ' (' + f[2] + ' analisti)' : '')).join(' · ') + (s.tpi.valido ? ' → validato ' + fmtN(s.tpi.up) + '%' : ' → fonti discordanti o una sola: non usato'));
    if (s.unaTantum) o.push('Utile passato ' + virg(e.eps.trail) + ' contro ' + virg(e.eps.fwd) + ' atteso: voci una tantum, PMA calcolato sull\'utile atteso');
    if (s.ern) o.push('Prossima trimestrale: ' + new Date(s.ern).toLocaleDateString('it-IT'));
    for (const f of s.neg.concat(s.pos)) o.push((f.tipo === 'neg' ? '⚠ ' : '✓ ') + f.cat + ' (' + f.fonti.join(', ') + ', ' + new Date(f.t).toLocaleDateString('it-IT') + '): ' + String(f.titoli[0] || '').slice(0, 110));
    const gr = Array.isArray(e.gr) ? e.gr.filter((g) => /down|up/i.test(g[4]) || /Lowers|Raises/.test(g[5])).slice(0, 3) : [];
    for (const g of gr) o.push('• ' + new Date(g[0]).toLocaleDateString('it-IT') + ' ' + g[1] + ': ' + (g[4] === 'down' ? 'declassato' : g[4] === 'up' ? 'promosso' : 'giudizio') + (g[2] || g[3] ? ' ' + (g[2] || '?') + ' → ' + (g[3] || '?') : '') + (g[5] ? ', obiettivo ' + (g[5] === 'Lowers' ? 'abbassato' : g[5] === 'Raises' ? 'alzato' : 'confermato') + (g[6] ? ' a ' + g[6] + ' ' + (e.cur || '') : '') : ''));
    return o.join('\n');
  }
  // collegamento con il PC: pagina -> bridge -> bg -> host locale (esterni.json); sull'iPhone non c'e e si va avanti senza
  let estReq = 0;
  const estAttese = new Map();
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data && ev.data.__trsortEsterniR;
    if (!d || typeof d !== 'object') return;
    const f = estAttese.get(d.id);
    if (f) { estAttese.delete(d.id); f(d.r || null); }
  });
  function estHost(o) {
    return new Promise((res) => {
      const id = ++estReq;
      estAttese.set(id, res);
      window.postMessage({ __trsortEsterni: Object.assign({ id }, o) }, location.origin);
      setTimeout(() => { if (estAttese.has(id)) { estAttese.delete(id); res(null); } }, 60e3);
    });
  }
  let estBusy = false;
  async function estAggiorna() {
    if (estBusy || /iPhone|iPad|Android/i.test(navigator.userAgent)) return;
    estBusy = true;
    try {
      const az = new Map();
      for (const e of selUniM.values()) for (const r of (e && e.items) || []) if (r && r.isin && !isEtfR(r)) az.set(String(r.isin), r);
      if (estItems) for (const r of estItems) if (r && r.isin && !isEtfR(r)) az.set(String(r.isin), r);
      const et = new Map();
      if (etfC && Array.isArray(etfC.rows)) for (const r of etfC.rows) if (r && r.isin && /^equit/i.test(String(r.etfType || '')) && !isLev(r)) et.set(String(r.isin), r);
      if (!az.size && !et.size) return;
      const sc = m2Sc && m2Sc.m ? [...m2Sc.m].sort((a, b) => b[1].s - a[1].s).slice(0, 200).map((x) => x[0]) : [];
      const top = new Set(sc);
      const chiedi = [...az].map(([i, r]) => [i, String(r.name || r['core.shortName'] || '').slice(0, 60), top.has(i) ? 2 : 1]).concat([...et].map(([i, r]) => [i, String(r.name || '').slice(0, 60), 1, 'E']));
      const r0 = await estHost({ chiedi, leggi: [] });
      if (!r0 || !r0.ok) { estStato = { t: Date.now(), err: r0 ? r0.err || 'risposta vuota' : 'host locale non raggiungibile' }; return; }
      const tutti = [...az.keys(), ...et.keys()];
      let nuovi = 0;
      for (let i = 0; i < tutti.length; i += EST.pezzo) {
        const r = await estHost({ leggi: tutti.slice(i, i + EST.pezzo) });
        if (!r || !r.ok || !r.dati) continue;
        for (const [k, v] of Object.entries(r.dati)) { const old = estC[k]; if (!old || old.td !== v.td || old.tn !== v.tn || old.err !== v.err) nuovi++; estC[k] = v; }
        estStato = r.stato || estStato;
      }
      estT = Date.now();
      if (nuovi) { VALX.ver++; VALX.memo.clear(); terPeer.src = null; etfSecN = -1; m2Bump++; estUniverso(); perfDirty = true; }
    } finally { estBusy = false; }
  }
  setTimeout(() => { estAggiorna().catch(() => { estBusy = false; }); }, 20e3);
  setInterval(() => { estAggiorna().catch(() => { estBusy = false; }); }, 10 * 60e3);
  window.__trsortEst = () => ({ stato: estStato, t: estT, n: Object.keys(estC).length, uni: estUni && { n: estUni.n, rev: estUni.rev.length, mom: estUni.mom.length, rec: estUni.rec.length, tp: estUni.tp.length, dispMed: estUni.dispMed } });
  window.__trsortEstComp = (r) => estComp(r);
  // ETF: media dei segnali esterni (estComp) dei primi titoli del fondo, pesata per il loro peso; la parte del fondo senza
  // segnale vale zero (fino al 50% coperto il segnale si riduce in proporzione)
  let lxSym = { v: -1, m: new Map() };
  // segnali A delle azioni (isin -> [simbolo, nome, A, t]): calcolati con la scheda Azioni aperta, tenuti 4 giorni nel browser
  let estAm = (() => { try { const o = JSON.parse(localStorage.getItem('trsort.esta') || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } })(), estAmVer = 0;
  function estAmAggiorna() {
    if (!estItems || !estUni) return;
    // elenchi ridotti (obiettivi ogni 15 minuti: isin, nome, prezzo, obiettivo) non bastano per il segnale: si salta
    if (!estItems.some((r) => r && Object.keys(r).length >= 12)) return;
    const ora = Date.now(), nuovo = {};
    for (const [i, x] of Object.entries(estAm)) if (Array.isArray(x) && ora - x[3] < EST.eta) nuovo[i] = x;
    let n = 0;
    for (const r of estItems) {
      if (!r || !r.isin || isEtfR(r)) continue;
      const i = String(r.isin), e = estRec(i);
      if (!e) continue;
      const c = estComp(r);
      if (!c || typeof c.A !== 'number') continue;
      nuovo[i] = [e.s || '', String(e.nome || r.name || r['core.shortName'] || '').slice(0, 60), r2(c.A), ora];
      n++;
    }
    if (!n) return;
    estAm = nuovo; estAmVer++; m2Bump++; perfDirty = true;
    try { localStorage.setItem('trsort.esta', JSON.stringify(estAm)); } catch (e) { /* spazio pieno: resta in memoria */ }
  }
  function estAmDaStore(val) { // un'altra finestra ha salvato segnali nuovi: si tiene il piu recente per ogni titolo
    let o = null; try { o = JSON.parse(val || '{}'); } catch (e) { o = null; }
    if (!o || typeof o !== 'object') return;
    let n = 0;
    for (const [i, x] of Object.entries(o)) if (Array.isArray(x) && (!estAm[i] || estAm[i][3] < x[3])) { estAm[i] = x; n++; }
    if (n) { estAmVer++; m2Bump++; perfDirty = true; }
  }
  function lxMappe() {
    const v = VALX.ver + '|' + estAmVer + '|' + Math.floor(Date.now() / 3600e3); // ogni ora: via i segnali scaduti
    if (lxSym.v === v) return lxSym;
    const m = new Map(), ora = Date.now(), doppi = new Set();
    for (const [i, x] of Object.entries(estAm)) {
      if (!Array.isArray(x) || ora - x[3] >= EST.eta || typeof x[2] !== 'number') continue;
      if (x[0]) m.set(x[0], i);
      const nk = lxNome(x[1]);
      if (nk) { if (m.has('n:' + nk) && m.get('n:' + nk) !== i) doppi.add(nk); else m.set('n:' + nk, i); }
    }
    for (const nk of doppi) m.delete('n:' + nk); // nome di piu societa (es. «bank of»): non si aggancia per nome
    lxSym = { v, m };
    return lxSym;
  }
  // nome normalizzato (prime 2 parole senza forma societaria): aggancia i titoli quotati altrove (es. APC.DE = AAPL)
  // (almeno 2 parole significative: «bank of», «american», «general» da sole non distinguono una societa)
  const lxNome = (t) => {
    const w = String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((z) => z && !/^(inc|corp|corporation|co|ltd|plc|ag|sa|nv|se|the|class|a|b|c|h|holdings?|group|company|limited|spa|asa|ab|oyj|as|adr|reg|shs|ordinary|shares|of|and|de|del|la|le)$/.test(z)).slice(0, 2);
    return w.length === 2 && !w.every((z) => /^(bank|banco|american|general|international|national|first|united|global|new|china|japan)$/.test(z)) ? w.join(' ') : '';
  };
  function etfLook(r) {
    const e = estC[String(r.isin || r.id || '')];
    if (!e || !e.etf || e.err || !Array.isArray(e.hold) || !e.hold.length) return null;
    return m2Cached(r, 'lx', () => {
      const M = lxMappe(); let sw0 = 0, sa = 0; const usati = [];
      for (const [sym, nome, w] of e.hold) {
        const i2 = M.m.get(sym) || M.m.get('n:' + lxNome(nome)); if (!i2 || !(w > 0)) continue;
        const x9 = estAm[i2], A9 = x9 && Date.now() - x9[3] < EST.eta ? x9[2] : null; if (typeof A9 !== 'number') continue;
        sw0 += w; sa += w * A9; usati.push([String(nome || sym).slice(0, 24), w, A9]);
      }
      if (sw0 < 0.08) return null;
      usati.sort((a, b) => b[1] - a[1]);
      const Am = sa / sw0;
      return { A: Am * Math.min(1, sw0 / 0.5), Am, cov: sw0, usati };
    });
  }
  // AZIONI AD ALTO RENDIMENTO (utente 8/12/2026): devono rispettare ENTRAMBI - prezzo non sopra l'obiettivo degli analisti
  // e vicino al minimo di 52 settimane (soglie della sua tabella: margine >= 0, posizione nel range 52S sotto il 40%). Chi non li
  // rispetta, o non ha il dato, ha il rendimento annuo atteso schiacciato sotto l'11% (mai «forte rialzo»), senza pareggi.
  const AZ_PORTA = { up: 0, pos: 40, tetto: 8, coda: 3, L: 20 };
  const azLim = (v) => (v <= AZ_PORTA.tetto ? v : AZ_PORTA.tetto + AZ_PORTA.coda * Math.tanh((v - AZ_PORTA.tetto) / AZ_PORTA.L));
  function azPorta(r) {
    return m2Cached(r, 'porta', () => {
      const L = convParams(r, true) || [], v = (n) => { const x = L.find((z) => z.n === n); return x ? x.v : null; };
      const up = v('Margine verso il prezzo obiettivo (upside)'), pos = v('Posizione nel range 52 settimane'), no = [];
      if (up === null) no.push('prezzo obiettivo non disponibile'); else if (up < AZ_PORTA.up) no.push('sopra il prezzo obiettivo');
      if (pos === null) no.push('range di 52 settimane non disponibile'); else if (!(pos < AZ_PORTA.pos)) no.push('lontano dal minimo di 52 settimane');
      return { ok: !no.length, no, up, pos };
    });
  }
  function raStima(r) { return m2Cached(r, 'ra', () => raRaw(r)); }
  // { P: rialzo di prezzo atteso a 12 mesi %, Tot: P + dividendo/cedola pagati, A, dpaid, T(k): totale dell'anno k senza
  //   analisti, voci, why }  -  P null = non calcolabile (mai zero)
  function raRaw(r) {
    if (!r) return undefined;
    const name = String(F(r, 'name', 'core.shortName') || '');
    if (isEtfR(r) && isLev(r)) return { P: null, Tot: null, leva: true, why: 'Leva/short: modello non applicabile' };
    const x = m2In(r), no = (why) => ({ P: null, Tot: null, why });
    const dist = /distrib/i.test(String(r.distribution || ''));
    if (x.bond) {
      const y = x.dy;
      if (y === null || !(y > 0 && y <= 9)) return no('rendimento cedolare non disponibile');
      if (y > 6.5 && !/high yield|\bhy\b|emerging|\bem\b|frontier/i.test(name + ' ' + String(r.underlyingIndex || ''))) return no('dato Trade Republic dubbio: rendimento cedolare ' + r2(y) + '% per obbligazioni non high yield');
      const ter = x.ter === null ? 0.35 : x.ter, dpaid = dist ? y : 0, T = () => y - ter;
      return { P: y - ter - dpaid, Tot: y - ter, A: 0, dpaid, T, src: 'cedola', govt: GOV_RE.test(name + ' ' + String(r.underlyingIndex || '')),
        voci: [['Rendimento cedolare', y], ['TER' + (x.ter === null ? ' (stimato)' : ''), -ter]] };
    }
    const cr = raCrescita(String(r.isin || r.id || ''));
    const pfx = x.etf ? peFix(r) : undefined;
    const senza = x.bad ? 'dato Trade Republic dubbio: ' + x.bad : x.pe === null ? pfx && pfx.pe === null ? pfx.why : (x.peRaw !== null && x.peRaw <= 0 ? 'utili negativi (P/E < 0)' : 'P/E non disponibile') : null;
    if (senza) {
      if (x.bad) return no(senza); // dati fuori scala/unità ambigue non diventano una previsione positiva di ripiego
      // ETF senza P/E o con un dato fuori scala: se il prezzo si conosce, si stima dalla crescita reale (base prudente 3%)
      if (!x.etf || !cr) return no(senza);
      const ter = x.ter === null ? 0.35 : x.ter, dpaid = 0, T = () => 3 - ter;
      return { P: 3 - ter, Tot: 3 - ter, A: 0, G1: 0, G2: cr.G2, dpaid, T, src: 'base prudente (' + senza + ')', govt: false,
        voci: [['Base senza P/E', 3], ['TER' + (x.ter === null ? ' (stimato)' : ''), -ter]] };
    }
    const pe = x.pe;
    const pb = x.etf ? SN(r, 'pbRatio') : SN(r, 'fundamental.pbRatio');
    const dy = x.dy !== null ? clamp(Math.min(x.dy, 90 / pe), 0, 8) : x.etf ? clamp(45 / pe, 0, 6) : 0;
    const payout = clamp(dy * pe / 100, 0, 1);
    let roe = null;
    if (x.etf) roe = pb > 0 ? pb / pe : null;
    else { const q2 = SN(r, 'fundamental.returnOnEquity'); roe = q2 === null ? (pb > 0 ? pb / pe : null) : q2; }
    let roeBad = false;
    if (roe !== null && (roe > 0.4 || roe < -0.4)) { roe = null; roeBad = true; }
    let g0 = roe !== null ? clamp(0.5 * roe * (1 - payout) * 100 + 2, -3, 9) : null;
    if (!x.etf) { const e = epsMean(r); if (e !== null) g0 = g0 === null ? clamp(e, -3, 9) : (g0 + clamp(e, -3, 9)) / 2; }
    if (g0 === null) g0 = 4;
    let fair;
    if (x.etf) {
      fair = clamp(Math.sqrt(18 * (etfSecPE[r.sector || '?'] || 18)), 12, 28);
      if (etfKind(r) < 2 || M2_STYLE.test(String(r.name || '') + ' ' + String(r.underlyingIndex || ''))) fair = Math.sqrt(fair * pe);
    } else fair = clamp(Math.sqrt(16 * (secPE[r[SECK]] || 16)), 10, 30);
    const v = (Math.pow(1 + 0.5 * (clamp(fair / pe, 0.67, 1.5) - 1), 0.1) - 1) * 100;
    const ter = x.etf ? (x.ter === null ? 0.35 : x.ter) : 0;
    let Q = 0; const qv = [];
    if (!x.etf) {
      const fcf = SN(r, 'fundamental.annualFreeCashFlowLatest');
      if (fcf !== null && fcf < 0) { Q += 1.5; qv.push(['Free cash flow negativo', -1.5]); }
      const de = SN(r, 'fundamental.annualDebtToEbitda');
      if (de !== null && !BANK_RE.test(String(r[SECK] || '')) && de > 4) { const p = de > 6 ? 2 : 1; Q += p; qv.push(['Debito/EBITDA ' + r2(de), -p]); }
    }
    const lam = m2Lam(x.etf ? 'etf' : 'azioni');
    const g = (k) => 4 + (g0 - 4) * Math.pow(0.8, k);
    const raw = (k) => dy + g(k) + v - ter - Q;
    const T = (k) => 6 + lam * (raw(k) - 6);
    let an = { A: 0, up: null }, src = 'solo fondamentali';
    if (!x.etf) { an = raAnalisti(r, x.sig); if (an.up !== null) src = 'analisti + fondamentali'; }
    else {
      const isin = String(r.isin || r.id || ''), lt = etfLtC[isin];
      if (lt && lt.cov >= RA.covMin && typeof lt.u === 'number' && raUmE !== null) {
        const p = modelLiveQuote(r), ora = p ? p.px : null;
        // dall'ultima lettura il prezzo dell'ETF si e mosso: l'upside si riporta al prezzo di adesso
        const up = lt.px > 0 && ora ? clamp(((1 + lt.u / 100) * lt.px / ora - 1) * 100, -50, 80) : lt.u;
        const um = raUmE, w = RA.wLt * Math.min(1, lt.cov / RA.covFull);
        an = { A: w * raTanh(up - um), up, um, w, cov: lt.cov };
        src = 'titoli contenuti (' + Math.round(lt.cov * 100) + '% del fondo) + fondamentali';
      }
      // 9/12: segnali esterni validati dei primi titoli del fondo (Yahoo), al posto dei soli obiettivi TR
      const lx = etfLook(r);
      if (lx && an.up !== null && an.cov > 0) {
        an = Object.assign({}, an, { A: (an.cov * an.A + lx.cov * lx.A) / (an.cov + lx.cov), Alt: an.A, ext: lx });
        src = 'titoli contenuti: obiettivi TR (' + Math.round(an.cov * 100) + '% del fondo) e segnali esterni validati (' + Math.round(lx.cov * 100) + '%), media pesata + fondamentali';
      } else if (lx) { an = { A: lx.A, up: null, ext: lx }; src = 'titoli contenuti: segnali esterni validati (' + Math.round(lx.cov * 100) + '% del fondo) + fondamentali'; }
    }
    // azioni (8/12 sera): rialzo dai segnali esterni validati e dal momentum 12-1; la crescita recente del prezzo (che
    // premiava i picchi dell'ultima settimana) resta solo per gli ETF
    const es = x.etf ? null : estComp(r);
    // 9/12 (utente: «i rialzi attesi erano tutti sballati»): anche per gli ETF niente proiezione dell'andamento recente
    // (energia +54% in un anno diventava +17,7% atteso)
    // (la salita recente resta solo per attenuare un segnale analisti negativo: obiettivi rimasti indietro)
    const G1 = 0, G1m = x.etf && cr ? cr.G1 : 0, G2 = cr ? cr.G2 : 0;
    // dopo una forte salita gli obiettivi degli analisti restano indietro: il loro segnale negativo pesa meno
    let ridotto = false;
    if (G1m > 0 && an.A < 0) { an.A *= clamp(1 - G1m / 12, 0, 1); ridotto = true; }
    const dpaid = x.etf ? (dist ? dy : 0) : dy;
    const A0 = es ? es.A : an.A;
    let P = T(1) - dpaid + A0 + G1;
    const voci = [['Dividendo' + (x.dy !== null ? '' : x.etf ? ' (stimato)' : ' (nessuno)'), dy], ['Crescita utili' + (!x.etf && epsMean(r) !== null ? ' (EPS medio ' + fmtN(epsMean(r)) + '%)' : '') + (!roeBad ? '' : x.etf ? ' - P/B incoerente, usato 4%' : epsMean(r) === null ? ' - ROE fuori scala, usato 4%' : ' - ROE fuori scala: solo EPS'), g(1)], ['P/E ' + r2(pe) + (pfx ? ' (ETF fisici sullo stesso indice)' : '') + ' verso equo ' + r2(fair), v]];
    if (x.etf) voci.push(['TER' + (x.ter === null ? ' (stimato)' : ''), -ter]);
    voci.push(...qv, ['Prudenza (lambda ' + String(lam).replace('.', ',') + ' verso 6%)', T(1) - raw(1)]);
    if (es) voci.push(...es.voci);
    else if (an.ext) voci.push([(an.up !== null && an.up !== undefined ? 'Titoli contenuti: obiettivi TR ' + fmtN(an.up) + '% (' + Math.round(an.cov * 100) + '% del fondo, ' + fmtN(an.Alt) + ' punti) e segnali esterni validati (' + Math.round(an.ext.cov * 100) + '%, ' + fmtN(an.ext.A) + ' punti), media pesata: ' : 'Titoli contenuti (' + Math.round(an.ext.cov * 100) + '% del fondo, segnali esterni validati): ') + an.ext.usati.slice(0, 3).map((u) => u[0] + ' ' + fmtN(u[2])).join(', ') + (ridotto ? ' (ridotto: prezzo in salita)' : ''), an.A]);
    else if (an.up !== null) voci.push([(x.etf ? 'Titoli contenuti: ' : 'Analisti' + (an.n ? ' (' + an.n + ')' : '') + ': ') + 'obiettivo ' + fmtN(an.up) + '% (' + (x.etf ? 'ETF tipico ' : 'mediana ') + fmtN(an.um) + '%), peso ' + virg(r2(an.w)) + (ridotto ? ' (ridotto: prezzo in salita)' : ''), an.A]);
    const porta = x.etf ? null : azPorta(r);
    if (porta && !porta.ok) {
      const tot = P + dpaid, lim = azLim(tot);
      voci.push(['Limite: ' + porta.no.join(', '), lim - tot]);
      P = lim - dpaid;
    }
    return { porta, P, Tot: P + dpaid, A: A0, an, es, G1, G2, dpaid, T, src: es ? 'segnali osservati (revisioni, andamento 12 mesi, giudizi, obiettivo, volatilita' + (es.s.e ? ', fonti esterne' : '') + ') + fondamentali Trade Republic' : src + (cr ? ' + crescita del prezzo dal 2° anno' : ''), govt: false, voci, g0, v };
  }
  // rialzo di PREZZO atteso a h anni (lordo): colonne ra1w, ra1m, ra3m, ra1y
  function raVal(r, h) {
    const e = raStima(r);
    return e === undefined ? undefined : e.P === null ? null : r2((Math.pow(1 + e.P / 100, h) - 1) * 100);
  }
  // TARGET PRICE (utente 8/12/2026). Azioni: media degli obiettivi degli analisti, data da Trade Republic. ETF: Trade
  // Republic non la da - prezzo TR x (1 + rialzo di PREZZO atteso a 12 mesi del modello). Il target resta fermo, il prezzo
  // live si muove: margine e differenza seguono il prezzo. undefined = in caricamento, { t: null, why } = non calcolabile.
  const TP_SEC = 20e3;
  const liveTk = new Map(); // isin -> { px, t }: ultimo prezzo TR chiesto per le righe a schermo con queste colonne
  function tpDati(r) {
    if (!r) return undefined;
    const etf = isEtfRow(r), isin = String(r.isin || r.id || ''), X = convPx(r, etf), k = liveTk.get(isin), p = perf[isin];
    const base = SN0(r, etf ? 'price' : 'technical.quoteLastPriceToday');
    // prezzo live = prezzo Trade Republic in euro (anche se quello della riga dello screener e vecchio o diverso)
    const tr = p && !p.f && p.px > 0 && p.t > LIVE_T0 ? p : null;
    const fresco = k && (!tr || k.t >= tr.t) ? k : null;
    const px = fresco ? fresco.px : tr ? tr.px : X.P, ora = fresco ? fresco.tt || fresco.t : tr ? tr.t : X.t;
    const no = (why) => ({ t: null, why, etf, px, ora });
    let t = null, e = null, n = null;
    if (etf) {
      e = raStima(r);
      if (!e || (!perf[isin] && e.P === null)) return undefined;
      if (e.P === null) return no(e.why);
      // il target parte dal prezzo con cui e fatta la stima, non da ogni singolo tick: resta fermo, il prezzo si muove
      const rif = tr ? tr.px : X.P > 0 ? X.P : px;
      if (!(rif > 0)) return perf[isin] ? no('prezzo Trade Republic non disponibile') : undefined;
      t = rif * (1 + e.P / 100);
    } else {
      const tg = SN(r, 'fundamental.targetPrice');
      if (!(tg > 0)) return 'fundamental.targetPrice' in r ? no('Trade Republic non ha un prezzo obiettivo degli analisti per questa azione') : perf[isin] ? no('dati dello strumento incompleti in Trade Republic') : undefined;
      if (!(px > 0)) return no('prezzo Trade Republic non disponibile');
      // prezzo della riga molto diverso da quello TR (ne oggi ne alla chiusura di ieri): altra valuta, obiettivo in proporzione
      const ieri = tr && typeof tr.d === 'number' && tr.d > -90 ? tr.px / (1 + tr.d / 100) : null;
      const hS = SN0(r, 'technical.highPrice52w'), lS = SN0(r, 'technical.lowPrice52w');
      const hT = tr && tr.nh > 0 ? tr.px / tr.nh : null, lT = hT && tr.rng >= 1 ? hT / tr.rng : null;
      const stessaScala = (hT && hS > 0 && Math.abs(hT / hS - 1) <= 0.1) || (lT && lS > 0 && Math.abs(lT / lS - 1) <= 0.1);
      const altra = base > 0 && Math.abs(px / base - 1) > 0.15 && !(ieri && Math.abs(ieri / base - 1) <= 0.05) && !stessaScala;
      t = altra ? px * tg / base : tg;
      const f = fwdC[isin];
      n = f && f.n > 0 ? f.n : null;
    }
    if (!(px > 0)) return no('prezzo Trade Republic non disponibile');
    const marg = (t / px - 1) * 100;
    if (!etf && (marg > 200 || marg < -90)) return no('obiettivo non coerente col prezzo (dato rotto o in altra valuta)');
    return { t, px, ora, etf, e, n, marg: r2(marg), diff: px - t, rif: etf ? t / (1 + e.P / 100) : null };
  }
  const tpFmt2 = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const tpFmt4 = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', minimumFractionDigits: 4, maximumFractionDigits: 4 });
  const tpGiorno = new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const tpEur = (v) => (Math.abs(v) < 1 ? tpFmt4 : tpFmt2).format(v);
  const tpVal = (r, segno) => { const z = tpDati(r); return z === undefined ? undefined : z.t === null ? null : r2(segno * z.marg); };
  function paintTp(c, pc, row) {
    const z = tpDati(row);
    let s = c.querySelector('.trsort-pv');
    if (!s) { s = document.createElement('span'); s.className = 'trsort-pv'; c.appendChild(s); }
    let txt = '…', col = '', tip = '';
    if (z && z.t === null) { txt = 'n.d.'; tip = 'Target price non disponibile: ' + z.why; }
    else if (z) {
      const quando = z.ora ? ' (' + (new Date(z.ora).toDateString() === new Date().toDateString() ? 'alle ' + oraTxt(z.ora) : 'ultimo prezzo: ' + tpGiorno.format(z.ora)) + ')' : '';
      col = z.marg > 0 ? '#138a43' : z.marg < 0 ? '#d32f2f' : '';
      if (pc.diff) {
        txt = (z.diff > 0 ? '+' : '') + tpEur(z.diff) + ' · ' + fmtN(-z.marg) + '%';
        tip = 'Prezzo live ' + tpEur(z.px) + quando + ' − target price ' + tpEur(z.t) + ' = ' + (z.diff > 0 ? '+' : '') + tpEur(z.diff) +
          '\nIn percentuale sul prezzo live: ' + fmtN(-z.marg) + '%' +
          '\nNegativo (verde): il prezzo è sotto il target. Positivo (rosso): lo ha già superato.' +
          (z.etf ? '\nPer gli ETF il target è una stima del modello, non un dato di mercato.' : '') +
          '\nOrdinando e filtrando si usa la percentuale.';
      } else {
        txt = tpEur(z.t) + ' · ' + fmtN(z.marg) + '%' + (z.etf ? ' stima' : '');
        const an = z.e && z.e.an;
        tip = (z.etf
          ? 'Target price a 12 mesi: ' + tpEur(z.t) + ' = STIMA DEL MODELLO (Trade Republic non dà un target price per gli ETF)' +
            '\nCalcolo: prezzo TR ' + tpEur(z.rif) + ' × (1 + rialzo di prezzo atteso ' + fmtN(z.e.P) + '%) = ' + tpEur(z.t) + '. Dividendi esclusi.' +
            (Math.abs(z.rif / z.px - 1) > 1e-6 ? ' Il target resta fermo; il prezzo live si muove.' : '') +
            '\nFonte della stima: ' + z.e.src +
            (an && an.up !== null && an.up !== undefined && an.cov ? '\nPer confronto, obiettivi degli analisti sui titoli contenuti: ' + fmtN(an.up) + '% (coprono il ' + Math.round(an.cov * 100) + '% del fondo)' : '')
          : 'Target price degli analisti (media, dato Trade Republic): ' + tpEur(z.t) + (z.n ? ' · ' + z.n + ' giudizi' : '')) +
          '\nPrezzo live: ' + tpEur(z.px) + quando +
          '\nDa qui al target: ' + fmtN(z.marg) + '%' +
          '\nOrdinando e filtrando si usa questa percentuale.' +
          '\nNon è una garanzia e non è un consiglio.';
      }
    }
    if (s.textContent !== txt) s.textContent = txt;
    if (s.style.color !== col) s.style.color = col;
    tip = entro(tip);
    if (c.title !== tip) c.title = tip;
  }
  // INDICATORI DELL'UTENTE (8/12/2026). Rapporto guadagno/perdita a 52 settimane = (massimo - prezzo) / (prezzo - minimo).
  // Al minimo la divisione non esiste (spazio verso l'alto, niente sotto): vale 999 e si scrive «al minimo».
  function gp52(r) {
    if (!r) return undefined;
    const etf = isEtfRow(r), isin = String(r.isin || r.id || ''), X = convPx(r, etf), k = liveTk.get(isin);
    const no = (why) => ({ v: null, why });
    if (!(X.P > 0 && X.H > 0 && X.L > 0)) return perf[isin] ? no('prezzo, massimo o minimo a 52 settimane non disponibili') : undefined;
    let P = X.P, H = X.H, L = X.L, src = X.src;
    if (k && X.t && k.t > X.t && Math.abs(k.px / P - 1) <= 0.15) { P = k.px; src = String(X.src).replace(/^(prezzo|dati) TR delle \d{1,2}:\d{2}/, 'prezzo TR delle ' + oraTxt(k.tt || k.t)); }
    H = Math.max(H, P); L = Math.min(L, P);
    if (!(H > L)) return no('massimo e minimo a 52 settimane uguali');
    // dato rotto di Trade Republic: oggi risulterebbe sotto il massimo molto piu di quanto sia mai sceso in un anno
    const e = trC[isin], dd = e && e.y && e.y.dd !== undefined ? Math.abs(e.y.dd) : null;
    if (H / L > 30 || (dd !== null && (1 - P / H) * 100 > dd + 25)) return no('massimo o minimo a 52 settimane di Trade Republic non coerenti con lo storico');
    const su = Math.max(0, H - P), giu = Math.max(0, P - L), alMin = giu <= P * 0.001;
    return { v: r2(alMin ? 999 : Math.min(999, su / giu)), P, H, L, su, giu, alMin, src };
  }
  const gp52Val = (r) => { const z = gp52(r); return z === undefined ? undefined : z.v; };
  const gp52DisplayVal = (r) => { const z = gp52(r); return z === undefined ? undefined : z.alMin ? null : z.v; };
  // ---- VADEMECUM PARAMETRI (utente 8/12/2026 sera): prezzo vs SMA 200G e calo dal massimo 52S, punti 2/1/0 dalle tabelle ----
  const SMA_TAB = { az: { lo: -15, id: 5, hi: 40 }, etf: { lo: -10, id: 5, hi: 25 } };
  function smaVad(r) {
    if (!r) return undefined;
    const etf = isEtfRow(r), isin = String(r.isin || r.id || ''), p = perf[isin], k = liveTk.get(isin);
    let P = null, sma = null, src = '';
    if (etf) {
      const h = etfH[isin];
      if (!h) return p ? undefined : undefined;
      if (h.f || !(h.sma > 0)) return { v: null, why: 'media a 200 giorni non disponibile (storico dei prezzi Trade Republic troppo corto o assente)' };
      sma = h.sma;
      const fresco = k && k.px > 0 && (!p || !(p.t > k.t)) ? k : null;
      P = fresco ? fresco.px : p && !p.f && p.px > 0 ? p.px : null;
      if (P !== null && Math.abs(P / sma - 1) > 3) P = null; // prezzo di un'altra borsa/valuta
      src = 'SMA 200G dallo storico giornaliero Trade Republic; prezzo ' + (fresco ? 'live (ticker) delle ' + oraTxt(fresco.tt || fresco.t) : p && p.t ? 'Trade Republic delle ' + oraTxt(p.t) : '');
    } else {
      sma = SN(r, 'technical.smaPrice200d');
      const pS = PX(r);
      if (!(sma > 0) || !(pS > 0)) return 'technical.smaPrice200d' in r || perf[isin] ? { v: null, why: 'media a 200 giorni o prezzo non forniti da Trade Republic per questa azione' } : undefined;
      // prezzo live TR se nella stessa valuta della media (entro il 15% dal prezzo dello screener)
      const live = k && k.px > 0 ? k.px : p && !p.f && p.px > 0 ? p.px : null;
      P = live && Math.abs(live / pS - 1) <= 0.15 ? live : pS;
      src = 'SMA 200G dello screener Trade Republic; prezzo ' + (P === pS ? 'dello screener' : 'live Trade Republic');
    }
    if (!(P > 0)) return p ? { v: null, why: 'prezzo Trade Republic non disponibile' } : undefined;
    const v = r2((P / sma - 1) * 100), t = SMA_TAB[etf ? 'etf' : 'az'];
    const [pt, giud] = v > t.hi ? [0, 'troppo alto (rischio di calo dopo una salita forte)'] : v >= t.id ? [2, 'valore ideale'] : v >= t.lo ? [1, 'accettabile'] : [0, 'da evitare'];
    return { v, pt, giud, P, sma, etf, t, src };
  }
  function caloVad(r) {
    const z = gp52(r);
    if (z === undefined) return undefined;
    if (z.v === null) return { v: null, why: z.why };
    const v = r2((z.P - z.H) / z.H * 100);
    const [pt, giud, ori] = v > -5 ? [1, 'vicino ai massimi: trend forte, ma poco spazio di recupero', '—'] : v >= -20 ? [2, 'correzione: spazio di recupero e prezzo più conveniente', '↓ più basso, più conveniente'] : [0, 'mercato in forte calo: il recupero non è garantito', 'rischio alto'];
    return { v, pt, giud, ori, P: z.P, H: z.H, src: z.src, rec: r2((z.H / z.P - 1) * 100) };
  }
  function ptVad(r) {
    const a = smaVad(r), b = caloVad(r);
    if (a === undefined || b === undefined) return undefined;
    if (a.v === null || b.v === null) return { v: null, why: a.v === null ? 'prezzo vs SMA 200G: ' + a.why : 'calo dal massimo: ' + b.why };
    return { v: a.pt + b.pt, a, b };
  }
  const vadVal = (f) => (r) => { const z = f(r); return z === undefined ? undefined : z.v; };
  // ---- PMA (utente 8/12/2026 sera): Differenza dal PMA % = (Prezzo − PMA) ÷ PMA × 100 ----
  // ETF: PMA = Prezzo × P/E storico dell'indice ÷ P/E attuale dell'indice. Azioni: PMA = EPS × P/E mediano del settore TR.
  // P/E storico (unico dato esterno approvato): s = storico e a = attuale della stessa fonte all'8/12/2026. La fonte calcola
  // il P/E in modo diverso da TR, quindi lo storico passa alla scala TR: s × P/E TR dell'indice all'8/12/2026 ÷ a.
  const PMA_FAM = {"usa":{"s":16.9,"a":22.1,"p":"media 20 anni","f":"World PE Ratio, ETF SPY (S&P 500)"},"nasdaq100":{"s":22.68,"a":24.56,"p":"media 20 anni","f":"World PE Ratio, ETF QQQ (Nasdaq 100)"},"russell2000":{"s":16.18,"a":14.04,"p":"media 20 anni","f":"World PE Ratio, ETF IWM (Russell 2000)"},"world":{"s":16.18,"a":20.5,"p":"media 20 anni","f":"World PE Ratio, ETF URTH (MSCI World)"},"acwi":{"s":15.16,"a":20.41,"p":"media 20 anni","f":"World PE Ratio, ETF VT (FTSE Global All Cap, simile a MSCI ACWI)"},"worldexusa":{"s":13.85,"a":16.68,"p":"media 20 anni","f":"World PE Ratio, ETF EFA (MSCI EAFE)"},"europe":{"s":12.8,"a":17.51,"p":"media 20 anni","f":"World PE Ratio, ETF VGK (FTSE Developed Europe)"},"emu":{"s":13.2,"a":16.6,"p":"media 20 anni","f":"World PE Ratio, media ponderata MSCI EMU dei paesi (EWQ, EWG, EWN, EWP, EWI, EWK)"},"uk":{"s":12.5,"a":12.96,"p":"media 20 anni","f":"World PE Ratio, ETF EWU (MSCI United Kingdom)"},"germany":{"s":12.65,"a":18.07,"p":"media 20 anni","f":"World PE Ratio, ETF EWG (MSCI Germany)"},"france":{"s":13.65,"a":16.41,"p":"media 20 anni","f":"World PE Ratio, ETF EWQ (MSCI France)"},"italy":{"s":11.22,"a":13.47,"p":"media 20 anni","f":"World PE Ratio, ETF EWI (MSCI Italy)"},"spain":{"s":11.65,"a":14.23,"p":"media 20 anni","f":"World PE Ratio, ETF EWP (MSCI Spain)"},"nordic":{"s":15.1,"a":15.6,"p":"media 20 anni","f":"World PE Ratio, media ponderata di Svezia, Danimarca e Norvegia"},"china":{"s":10.89,"a":9.58,"p":"media 20 anni","f":"World PE Ratio, ETF FXI (FTSE China 50)"},"india":{"s":21.13,"a":23.07,"p":"media 10 anni (l'ETF esiste dal 2012)","f":"World PE Ratio, ETF INDA (MSCI India)"},"japan":{"s":14.43,"a":16.63,"p":"media 20 anni","f":"World PE Ratio, ETF EWJ (MSCI Japan)"},"taiwan":{"s":14.39,"a":20.69,"p":"media 20 anni","f":"World PE Ratio, ETF EWT (MSCI Taiwan)"},"australia":{"s":15.12,"a":19.91,"p":"media 20 anni","f":"World PE Ratio, ETF EWA (MSCI Australia)"},"canada":{"s":14.59,"a":18.53,"p":"media 20 anni","f":"World PE Ratio, ETF EWC (MSCI Canada)"},"latam":{"s":11.63,"a":9.76,"p":"media 20 anni","f":"World PE Ratio, ETF FLLA (America latina)"},"tech":{"s":19.83,"a":24.75,"p":"media 20 anni","f":"World PE Ratio, ETF XLK (S&P 500 Information Technology)"},"healthcare":{"s":18.28,"a":31.37,"p":"media 20 anni","f":"World PE Ratio, ETF XLV (S&P 500 Health Care)"},"financials":{"s":13.21,"a":16.04,"p":"media 20 anni","f":"World PE Ratio, ETF XLF (S&P 500 Financials)"},"energy":{"s":15.11,"a":13.66,"p":"media 20 anni","f":"World PE Ratio, ETF XLE (S&P 500 Energy)"},"utilities":{"s":16.83,"a":17.83,"p":"media 20 anni","f":"World PE Ratio, ETF XLU (S&P 500 Utilities)"},"staples":{"s":18.59,"a":25.99,"p":"media 20 anni","f":"World PE Ratio, ETF XLP (S&P 500 Consumer Staples)"},"discretionary":{"s":20.45,"a":24.5,"p":"media 20 anni","f":"World PE Ratio, ETF XLY (S&P 500 Consumer Discretionary)"},"industrials":{"s":17.34,"a":25.61,"p":"media 20 anni","f":"World PE Ratio, ETF XLI (S&P 500 Industrials)"},"materials":{"s":16.58,"a":22.77,"p":"media 20 anni","f":"World PE Ratio, ETF XLB (S&P 500 Materials)"},"communication":{"s":16.06,"a":16.34,"p":"media 20 anni (prima del 2018 solo telecomunicazioni)","f":"World PE Ratio, ETF XLC (S&P 500 Communication Services)"},"realestate":{"s":36.99,"a":30.25,"p":"media 20 anni (ETF dal 2015)","f":"World PE Ratio, ETF XLRE (S&P 500 Real Estate)"}};
  const PMA_KEYS = {"s&p 500":"usa","msci usa":"usa","msci usa 100":"usa","s&p 500 100 eurhedged":"usa","nasdaq 100":"nasdaq100","nasdaq 100 notional":"nasdaq100","russell 2000":"russell2000","msci world":"world","msci world 100 to":"world","ftse developed":"world","msci ac world":"acwi","msci all country world":"acwi","ftse all world":"acwi","ftse global all cap":"acwi","msci world ex usa":"worldexusa","msci world ex us":"worldexusa","msci eafe":"worldexusa","msci europe":"europe","stoxx europe 600":"europe","ftse developed europe":"europe","msci emu":"emu","euro stoxx 50":"emu","euro stoxx":"emu","ftse 100":"uk","msci united kingdom":"uk","msci developed united kingdom in":"uk","msci uk":"uk","ftse all share":"uk","dax":"germany","msci germany":"germany","ftse germany":"germany","cac 40":"france","msci france":"france","msci developed france returns in":"france","ftse mib":"italy","ftse mib close":"italy","msci italy":"italy","ibex 35":"spain","msci spain":"spain","msci nordic countries":"nordic","msci nordic":"nordic","ftse china 50":"china","ftse china 50 usd div":"china","msci china":"china","msci india":"india","nifty 50":"india","msci japan":"japan","msci japan 100":"japan","msci japan 100 to":"japan","msci japan to":"japan","msci japan hedge":"japan","topix":"japan","ftse japan":"japan","msci taiwan":"taiwan","msci taiwan 20 35":"taiwan","msci taiwan capped":"taiwan","msci australia":"australia","s&p asx 200 aud":"australia","s&p asx 200":"australia","msci canada":"canada","msci canada cad":"canada","msci developed canada in":"canada","s&p tsx 60":"canada","msci em latin america":"latam","msci latin america 10 40":"latam","s&p 500 capped 35 20 information technology":"tech","s&p technology select sector cap 35 20":"tech","s&p select sector capped 20 technology":"tech","msci usa information technology 20 35 custom":"tech","msci usa information technology":"tech","s&p 500 capped 35 20 healthcare":"healthcare","s&p healthcare select sector cap 35 20":"healthcare","s&p select sector capped 20 healthcare":"healthcare","msci usa healthcare":"healthcare","s&p 500 capped 35 20 financials":"financials","s&p financials select sector cap 35 20":"financials","s&p select sector capped 20 financials":"financials","msci usa financials":"financials","s&p 500 capped 35 20 energy":"energy","s&p energy select sector capped 35 20":"energy","s&p select sector capped 20 energy":"energy","msci usa energy 20 35 custom":"energy","s&p 500 capped 35 20 utilities":"utilities","s&p utilities select sector cap 35 20":"utilities","s&p select sector capped 20 utilities":"utilities","msci usa utilities":"utilities","s&p 500 capped 35 20 consumer staples":"staples","s&p consumer staples sel sector dly cap 35 20":"staples","s&p select sector capped 20 consumer staples":"staples","msci usa consumer staples":"staples","s&p 500 capped 35 20 consumer discretionary":"discretionary","s&p consumer discretionary sel sec dl cap 35 20":"discretionary","s&p select sector capped 20 cons discretionary":"discretionary","msci usa consumer discretionary 20 35 custom":"discretionary","s&p 500 capped 35 20 industrials":"industrials","s&p industrials select sector cap 35 20":"industrials","s&p select sector capped 20 industrials":"industrials","msci usa industrials":"industrials","s&p 500 capped 35 20 materials":"materials","s&p materials select sector cap 35 20":"materials","s&p select sector capped 20 materials":"materials","msci usa materials":"materials","s&p 500 capped 35 20 communication services":"communication","s&p communication services sel sec cap 35 20":"communication","s&p select sector capped 20 comm services":"communication","msci usa communication services 20 35 custom":"communication","s&p 500 capped 35 20 real estate":"realestate","msci usa real estate":"realestate"};
  // P/E Trade Republic di ogni indice all'8/12/2026 19:43 (mediana degli ETF sull'indice, P/E degli swap corretto): [P/E, ETF]
  const PMA_CAL = {"msci world":[28.01,45],"ftse all world":[26.9,8],"s&p 500":[29.47,47],"stoxx europe 600":[21.74,10],"s&p 500 capped 35 20 information technology":[31.68,2],"msci all country world":[23.81,3],"nasdaq 100":[33.32,10],"msci europe":[23.21,16],"ftse global all cap":[27.85,2],"dax":[21.99,6],"msci ac world":[27.17,3],"msci world ex usa":[23.77,5],"msci india":[23.72,7],"nasdaq 100 notional":[32.68,9],"msci china":[15.79,7],"euro stoxx 50":[23.3,15],"ftse developed":[28.24,3],"ftse developed europe":[23.74,2],"msci japan":[21.01,12],"s&p 500 capped 35 20 healthcare":[31.57,2],"s&p select sector capped 20 technology":[37.12,1],"msci world ex us":[19.37,1],"msci emu":[23.52,15],"s&p 500 capped 35 20 energy":[24.33,1],"msci latin america 10 40":[11.79,1],"msci usa":[29.19,19],"ftse germany":[23.28,1],"russell 2000":[26.37,6],"s&p asx 200 aud":[26.82,2],"msci usa information technology 20 35 custom":[34.11,1],"msci nordic countries":[22.78,3],"msci developed canada in":[20.55,1],"msci world 100 to":[24.85,1],"cac 40":[20.12,3],"s&p technology select sector cap 35 20":[31.54,1],"ftse mib close":[15.79,2],"s&p 500 capped 35 20 consumer staples":[31.38,1],"ftse japan":[22.11,4],"ftse 100":[19.28,11],"s&p 500 capped 35 20 financials":[19.47,2],"ibex 35":[24.28,1],"msci australia":[21.07,1],"s&p 500 100 eurhedged":[27.68,1],"msci taiwan 20 35":[31.09,2],"s&p 500 capped 35 20 industrials":[30.18,1],"s&p energy select sector capped 35 20":[15.5,1],"msci canada cad":[24.95,1],"s&p 500 capped 35 20 utilities":[21.69,1],"msci usa healthcare":[37.84,1],"s&p 500 capped 35 20 communication services":[17.3,2],"s&p 500 capped 35 20 consumer discretionary":[33.17,2],"msci usa consumer discretionary 20 35 custom":[31.62,1],"msci usa energy 20 35 custom":[18.78,1],"s&p 500 capped 35 20 materials":[28.62,1],"topix":[20.11,7],"msci usa consumer staples":[33.03,1],"ftse china 50 usd div":[10.89,2],"s&p utilities select sector cap 35 20":[19.24,1],"msci japan hedge":[20.97,1],"msci usa financials":[19.57,1],"ftse mib":[18.73,3],"msci canada":[24.95,1],"s&p financials select sector cap 35 20":[20.01,1],"s&p industrials select sector cap 35 20":[29.09,1],"s&p healthcare select sector cap 35 20":[37.71,1],"msci japan 100":[18.74,1],"msci usa 100":[30.29,2],"msci developed united kingdom in":[18.38,1],"msci taiwan capped":[26.94,1],"msci developed france returns in":[18.74,1],"msci usa communication services 20 35 custom":[17.25,1],"s&p select sector capped 20 healthcare":[34.76,1],"msci japan to":[20.98,2],"msci united kingdom":[19.32,1],"msci japan 100 to":[18.67,1],"s&p consumer staples sel sector dly cap 35 20":[34.24,1],"ftse all share":[19.11,2],"s&p consumer discretionary sel sec dl cap 35 20":[31.07,1],"s&p communication services sel sec cap 35 20":[17.96,1],"msci usa industrials":[29.73,1],"s&p select sector capped 20 comm services":[19.33,1],"s&p materials select sector cap 35 20":[29.68,1],"s&p select sector capped 20 cons discretionary":[31.38,1],"s&p select sector capped 20 utilities":[19.26,1],"s&p select sector capped 20 industrials":[32.25,1],"s&p select sector capped 20 financials":[18.68,1]};
  // nomi di ETF su varianti dell'indice principale (P/E diverso da quello dell'indice): n.d.
  const PMA_VAR = /esg|\bsri\b|\bctb\b|\bpab\b|paris|climate|carbon|fossil|screened|value|growth|momentum|quality|dividend|yield|income|min(imum)?[- ]?vol|low[- ]?vol|equal|factor|small[- ]?cap|(?<!large ?& ?)mid[- ]?cap|\bimi\b|investable|covered|buffer|option|leaders|enhanced|islamic|sustainab|transition|tilt|responsible|universal|reduced|filtered|scored|guarded|buyback|garp/i;
  // P/E dell'ETF come lo usa l'app (swap corretti dai fisici gemelli), senza la variazione di oggi
  const pmaPeBase = (r) => { const fx = peFix(r); const p = fx ? fx.pe : SN0(r, 'peRatio'); return p >= 3 && p <= 150 ? p : null; };
  function pmaEtfOk(r) {
    if (isLev(r)) return 'ETF a leva o short';
    if (isBondEtf(r) || !/^(equit|azion)/i.test(String(r.etfType || ''))) return 'ETF non azionario';
    if (PMA_VAR.test(String(r.name || '') + ' ' + String(r.underlyingIndex || ''))) return 'ETF su una variante dell\'indice principale (ESG, value, dividendi, pesi diversi...): il P/E storico dell\'indice principale non vale';
    return '';
  }
  // P/E attuale dell'indice = mediana del P/E TR degli ETF sullo stesso indice (stessa misura della calibrazione)
  let pmaMedC = { src: undefined, m: new Map() };
  function pmaMed() {
    const src = etfC && etfC.rows;
    if (pmaMedC.src === src) return pmaMedC.m;
    const by = new Map();
    for (const r of src || []) {
      const k = idxNorm(r);
      if (!PMA_KEYS[k] || pmaEtfOk(r)) continue;
      const p = pmaPeBase(r);
      if (p === null) continue;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(p);
    }
    const m = new Map();
    for (const [k, v] of by) m.set(k, { pe: medi(v), n: v.length });
    pmaMedC = { src, m };
    return m;
  }
  // formula dell'utente: PMA = prezzo × P/E di riferimento ÷ P/E attuale; differenza = (prezzo − PMA) ÷ PMA × 100
  const pmaCalc = (P, peRif, peAtt) => { const pma = P * peRif / peAtt; return { pma, diff: (P - pma) / pma * 100 }; };
  // prezzo TR per il PMA: ultimo (ticker a schermo o performance) e chiusura precedente dello screener
  function pmaPx(r) {
    const quote = modelLiveQuote(r);
    // Prezzo e base del P/E provengono dallo stesso selettore usato dalle altre colonne.
    return { P: quote ? quote.px : null, base: quote ? quote.base : SN0(r, 'price'),
      live: !!quote, f: quote ? quote.px / quote.base : 1, ora: quote ? quote.tt || quote.t : 0 };
  }
  // calcolo diretto: ETF su un indice con P/E storico pubblico calibrato sulla scala TR
  function pmaEtfDir(r) {
    const no = (why) => ({ v: null, why });
    const key = idxNorm(r), fam = PMA_FAM[PMA_KEYS[key]], cal = PMA_CAL[key];
    if (!fam) return no('P/E storico non disponibile per l\'indice «' + String(r.underlyingIndex || '?') + '»: nessuna fonte pubblica con P/E storico e attuale confrontabili');
    if (!cal) return no('indice «' + String(r.underlyingIndex || '?') + '» non presente nei dati Trade Republic dell\'8/12/2026: P/E storico non riportabile alla scala TR');
    const fx = peFix(r);
    if (fx && fx.pe === null) return no(fx.why);
    const mm = pmaMed().get(key), own = pmaPeBase(r);
    const med = mm ? mm.pe : own, n = mm ? mm.n : 1;
    if (!(med > 0)) return no('P/E attuale dell\'indice non disponibile in Trade Republic');
    const x = pmaPx(r), { P, live, f } = x;
    const peAtt = med * f, peSt = fam.s * cal[0] / fam.a;
    const diff = (peAtt / peSt - 1) * 100;
    const z = live ? pmaCalc(P, peSt, peAtt) : null;
    return { v: r2(diff), etf: true, P: z ? P : null, pma: z ? z.pma : null, peAtt, peSt, med, n, f, live, fam, cal, key, idx: String(r.underlyingIndex || ''),
      src: z ? 'prezzo Trade Republic delle ' + oraTxt(x.ora) : 'prezzo live compatibile non disponibile: P/E dello screener' };
  }
  // STIMA (utente 8/12/2026 notte: «popolala»): ETF azionari senza P/E storico proprio = stessa valutazione del mercato di
  // riferimento (settore, poi paese o regione), cioe la mediana della differenza dal PMA degli ETF calibrati di quel mercato
  const PMA_NOMI = { usa: 'Stati Uniti (S&P 500)', nasdaq100: 'Nasdaq 100', russell2000: 'small cap USA (Russell 2000)', world: 'mondo sviluppato (MSCI World)', acwi: 'mondo (MSCI ACWI / FTSE All-World)', worldexusa: 'mondo sviluppato senza USA', europe: 'Europa', emu: 'area euro', uk: 'Regno Unito', germany: 'Germania', france: 'Francia', italy: 'Italia', spain: 'Spagna', nordic: 'Paesi nordici', china: 'Cina', india: 'India', japan: 'Giappone', taiwan: 'Taiwan', australia: 'Australia', canada: 'Canada', latam: 'America latina', em: 'mercati emergenti', tech: 'settore tecnologia', healthcare: 'settore salute', financials: 'settore finanza', energy: 'settore energia', utilities: 'settore servizi pubblici', staples: 'settore beni di prima necessita', discretionary: 'settore consumi discrezionali', industrials: 'settore industria', materials: 'settore materiali', communication: 'settore comunicazioni', realestate: 'settore immobiliare' };
  const PMA_SETT = [
    [/real estate|\breit|epra|nareit|propert|immobil/i, 'realestate'],
    [/health|\bbio|pharma|medic|sanit|salute|genomic/i, 'healthcare'],
    [/semicond|technolog|tecnolog|software|cyber|digital|internet|cloud|artificial|\bai\b|robot|automation|big data|fintech|blockchain|\btech\b|information tech|stablecoin|tokeni|crypto/i, 'tech'],
    [/\bbank|financ|insur|banche|assicura/i, 'financials'],
    [/clean energy|renewable|solar|hydrogen|new energy|\bwind\b|rinnovabil|utilit|\bwater\b|smart grid|nuclear/i, 'utilities'],
    [/material|mining|\bminer|metals|basic resources|timber|forestry|chemical|materiali|gold|silver|rare earth|uranium|steel/i, 'materials'],
    [/\boil\b|\bgas\b|energy|energia|petrol/i, 'energy'],
    [/staples|\bfood|beverage|prima necessit|alimentar|agribusiness|agricolt/i, 'staples'],
    [/luxury|discretionary|consumer|retail|automobil|\bauto\b|discrezional|vehicle|veicol|turismo|hotel|airline|travel|cruise/i, 'discretionary'],
    [/defen[cs]e|aerospace|industr|infrastructure|transport|infrastruttur|difesa|drone|\bspace\b/i, 'industrials'],
    [/telecom|communication|\bmedia\b|comunicazion|\b5g\b|nextg/i, 'communication']
  ];
  const PMA_REG = [
    [/emerging ?(market|mkt|europe|asia|eur\b|usd\b)|\bem\b|frontier market|eastern europe|africa|gcc|emergent|korea|corea|asia ex japan|ac asia|all country asia|far east ex japan|asia ex-japan|saudi|indonesia|south africa|mexico|turkey|poland|vietnam|thailand|malaysia|philippin|chile|medio oriente/i, 'em'],
    [/china|chinese|\bcsi\b|chinext|hang seng|hong kong|\bcina\b/i, 'china'],
    [/india|nifty/i, 'india'],
    [/(?<!ex[- ]?)japan|nikkei|topix|\bjpx\b|giappone/i, 'japan'],
    [/taiwan/i, 'taiwan'],
    [/brazil|latin|america latina/i, 'latam'],
    [/australia|\basx\b|pacific ex japan|pacifico/i, 'australia'],
    [/canada|\btsx\b/i, 'canada'],
    [/united kingdom|(?<!ex[- ]?)\buk\b|ftse 100|ftse 250|ftse all share|britain|gran bretagna/i, 'uk'],
    [/german|\bdax\b|mdax|sdax|divdax|f\.a\.z|germania/i, 'germany'],
    [/france|cac 40|francia/i, 'france'],
    [/\bital|ftse mib/i, 'italy'],
    [/spain|ibex|spagna/i, 'spain'],
    [/nordic|sweden|denmark|norway|finland|\bomx|svezia/i, 'nordic'],
    [/euro ?stoxx|eurozone|\bemu\b|euro area|area euro|\beuro\b(?![- ]?hedged)|\baex\b|netherlands|belgi|austria|portugal|ireland/i, 'emu'],
    [/(?<!ex[- ]?)europe|stoxx europe|(?<!ex[- ]?)europa|switzerland|swiss|svizzera/i, 'europe'],
    [/ex[- ]usa|ex[- ]us\b|eafe|asia.?pacific|pacific|pacifico/i, 'worldexusa'],
    [/all country|acwi|all world|all-world|global all cap|globale|global/i, 'acwi'],
    [/world|developed|mondo/i, 'world'],
    [/russell 2000|us small/i, 'russell2000'],
    [/nasdaq/i, 'nasdaq100'],
    [/s&p|\busa?\b|u\.s\.|united states|america|nord america|dow jones|russell|msci us/i, 'usa']
  ];
  // mercati emergenti: nessuna fonte affidabile oggi (World PE Ratio da EEM a 4,34): media pesata dei paesi principali
  const PMA_EM = [['china', 28], ['taiwan', 20], ['india', 17], ['latam', 6]];
  const PMA_NO = /preferred|put premium|option income/i;
  function pmaProxyFam(r) {
    const testo = String(r.name || '') + ' ' + String(r.underlyingIndex || ''), cerca = (L9, t) => { for (const [re, f] of L9) if (re.test(t)) return f; return null; };
    if (PMA_NO.test(testo)) return [];
    const c = [], add = (fam, da) => { if (fam && !c.some((x) => x.fam === fam)) c.push({ fam, da }); };
    // i settori hanno P/E storici solo per gli USA: valgono per ETF settoriali USA o mondiali; per un'altra area conta l'area
    const s9 = cerca(PMA_SETT, testo + ' ' + String(r.sector || '').replace(/Tra i diversi settori/i, '')), g9 = cerca(PMA_REG, String(r.name || '')) || cerca(PMA_REG, String(r.underlyingIndex || '')), g8 = cerca(PMA_REG, String(r.region || ''));
    const area = g9 || g8, globale = !area || ['usa', 'nasdaq100', 'russell2000', 'world', 'acwi'].includes(area);
    if (globale) add(s9, 'settore riconosciuto nel nome o nei dati TR');
    add(g9, 'paese o regione nel nome o nell\'indice');
    add(g8, 'regione indicata da Trade Republic (' + String(r.region) + ')');
    add(s9, 'settore riconosciuto nel nome o nei dati TR');
    add('acwi', 'nessun paese o settore riconosciuto: mercato mondiale');
    return c;
  }
  let pmaFdC = { t: 0, src: null, m: null };
  function pmaFamDiff(fam) {
    const src = etfC && etfC.rows;
    if (!src) return undefined;
    if (pmaFdC.src !== src || Date.now() - pmaFdC.t > 60e3) {
      const by = {};
      for (const r of src) {
        const f = PMA_KEYS[idxNorm(r)];
        if (!f || pmaEtfOk(r)) continue;
        const d = pmaEtfDir(r);
        if (d && d.v !== null) (by[f] = by[f] || []).push(d.v);
      }
      const m = {};
      for (const f in by) m[f] = { v: medi(by[f]), n: by[f].length };
      let w = 0, s = 0, n = 0;
      const parti = [];
      for (const [f, p] of PMA_EM) if (m[f]) { w += p; s += m[f].v * p; n += m[f].n; parti.push(PMA_NOMI[f] + ' ' + p + '%'); }
      if (w >= 40) m.em = { v: s / w, n, parti: parti.join(', ') };
      pmaFdC = { t: Date.now(), src, m };
    }
    return pmaFdC.m[fam] || null;
  }
  function pmaStima(r, why) {
    const no = (w) => ({ v: null, why: w });
    const C = pmaProxyFam(r);
    if (!C.length) return no(why + '; prodotto a opzioni o azioni privilegiate: nessuna stima dal mercato');
    let pf = null, fd = null;
    for (const c of C) { const d = pmaFamDiff(c.fam); if (d === undefined) return undefined; if (d) { pf = c; fd = d; break; } }
    if (!fd) return no(why + '; valutazione del mercato di riferimento non ancora disponibile');
    if (pf !== C[0]) pf = { fam: pf.fam, da: pf.da + ' (' + PMA_NOMI[C[0].fam] + ': nessun ETF calibrato)' };
    const x = pmaPx(r), P = x.P || (x.base > 0 ? x.base : null);
    return { v: r2(fd.v), etf: true, stima: true, P, pma: P ? P / (1 + fd.v / 100) : null, pf, nome: PMA_NOMI[pf.fam], fd, motivo: why,
      src: x.P ? 'Prezzo Trade Republic delle ' + oraTxt(x.ora) : 'Prezzo di chiusura dello screener' };
  }
  // undefined = in caricamento; { v: null, why } = non calcolabile; { v: differenza %, ... }
  function pmaDati(r) {
    if (!r) return undefined;
    const isin = String(r.isin || r.id || ''), p = perf[isin], k = liveTk.get(isin);
    const no = (why) => ({ v: null, why });
    if (isEtfRow(r)) {
      const bad = pmaEtfOk(r);
      if (bad === 'ETF a leva o short' || bad === 'ETF non azionario') return no(bad);
      const d = bad ? no(bad) : pmaEtfDir(r);
      if (d === undefined || d.v !== null) return d;
      return pmaStima(r, d.why);
    }
    const pe = SN(r, 'fundamental.peRatio'), P = PX(r);
    let ref = secPE[r[SECK]], mkt = false;
    if (!(ref > 0) && peMedS > 0) { ref = peMedS; mkt = true; }
    if (pe === null) return 'fundamental.peRatio' in r || p ? no('P/E non fornito da Trade Republic') : undefined;
    if (!(pe > 0)) return no('P/E ' + virg(r2(pe)) + ': utili negativi, nessun PMA');
    if (!(ref > 0)) return no('P/E mediano del settore «' + String(r[SECK] || '?') + '» non disponibile (servono almeno 5 azioni del settore con P/E positivo)');
    // utile passato gonfiato da voci una tantum (es. EchoStar 8/12: 27,58 contro 9,42 atteso): si usa l'utile atteso
    const s9 = estSeg(r), e9 = s9.e;
    if (s9.unaTantum && P > 0) {
      const eps = P / pe * e9.eps.fwd / e9.eps.trail, pma = eps * ref;
      return { v: r2((P / pma - 1) * 100), etf: false, stima: mkt, P, pma, eps, pe: P / eps, ref, sec: String(r[SECK] || ''), fwd: { trail: e9.eps.trail, fwd: e9.eps.fwd } };
    }
    const z = P > 0 ? pmaCalc(P, ref, pe) : null;
    return { v: r2((pe / ref - 1) * 100), etf: false, stima: mkt, P: z ? P : null, pma: z ? z.pma : null, eps: z ? P / pe : null, pe, ref, sec: String(r[SECK] || '') };
  }
  const pmaVal = (r) => { const z = pmaDati(r); return z === undefined ? undefined : z.v; };
  // CAGR del netto atteso (utente 8/12/2026 notte, al posto di netto − ADR 20G): crescita composta annua che,
  // ripetuta per N anni, da il netto atteso di N anni: (1 + netto)^(1/N) − 1. Con 1 anno coincide col netto.
  function sfUt(r, h) {
    if (!r) return undefined;
    const net = m2Val(r, h);
    if (net === undefined) return undefined;
    if (net === null) return { v: null, net, why: 'netto atteso non calcolabile per questo strumento' };
    const v = net <= -100 ? -100 : r2((Math.pow(1 + net / 100, 1 / h) - 1) * 100);
    return { v, net, h };
  }
  const sfUtVal = (r, h) => { const x = sfUt(r, h); return x === undefined ? undefined : x.v; };
  /* GUADAGNO NETTO ATTESO: media degli esiti dopo imposte e costi sul capitale scelto.
     La probabilita di guadagno e calcolata dalla STESSA distribuzione e resta una colonna
     informativa: la media non si moltiplica nuovamente per tale probabilita.
     Si conservano fondamentali, PMA, dividendi e bollo; la legge PG e centrata sulla
     crescita media, senza aggiungere rendimento dalla volatilita. Ipotesi lognormale e incertezza del modello dichiarata, non validazione predittiva.
     Spread e commissioni vengono applicati una sola volta sul capitale PG_CAP corrente.
     Gli altri indicatori conservano il loro modello e capitale originali. */
  // A fixed prior or a price-only fallback is not evidence for a probability ranking.
  function pgForecastReason(r) {
    const e = r && raStima(r), src = e && String(e.src || '');
    if (!e || !src || !Number.isFinite(e.P)) return e && e.why || 'Base della previsione non verificabile';
    if (/base prudente|andamento del prezzo/i.test(src)) return 'Ipotesi di ripiego (' + src + '): esclusa da stime e classifiche probabilistiche';
    return '';
  }
  const PG_H = [[1 / 52, '1 settimana'], [1 / 12, '1 mese'], [0.25, '3 mesi'], [1, '1 anno'], [3, '3 anni'], [5, '5 anni']], pgErr = (s) => clamp(0.25 * s, 0.005, 0.03);
  /* Conditional lognormal net-payoff arithmetic. This does not estimate a forecast
   * or validate predictive skill. grossMedian and taxBasis come explicitly from
   * the existing model, after its dividend/annual-cost assumptions but BEFORE
   * trading costs. sigma is the total log standard deviation for this horizon.
   * Tax is applied to positive gains in EACH outcome before taking the mean.
   * Capital includes the purchase commission; sale commission is paid at exit.
   * Non-deductible cash costs use postTaxCost after excluding them from gross forecasts; no duplicate charge or tax shield.
   */
  function pgNormalCdf(z) {
    if (z === 0) return 0.5;
    if (z === Infinity) return 1;
    if (z === -Infinity) return 0;
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const p = 0.3989422804014327 * Math.exp(-z * z / 2) * t *
      (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return Math.max(0, Math.min(1, z > 0 ? 1 - p : p));
  }

  function pgNetDistribution({ grossMedian, taxBasis, sigma, capital = 5000,
    taxRate = 0.26, spread = 0, buyFee = 1, sellFee = 1, deductibleFees = false, postTaxCost = 0 } = {}) {
    if (![grossMedian, taxBasis, sigma, capital, taxRate, spread, buyFee, sellFee, postTaxCost].every(Number.isFinite) ||
        !(grossMedian > 0) || !(taxBasis > 0) || sigma < 0 || !(capital > buyFee) ||
        buyFee < 0 || sellFee < 0 || postTaxCost < 0 || taxRate < 0 || taxRate > 1 || spread < 0 || spread >= 1) return null;
    const invested = 1 - buyFee / capital;
    const medianFinal = grossMedian * invested * (1 - spread);
    const basis = taxBasis * invested + (deductibleFees ? (buyFee + sellFee) / capital : 0);
    const exitCost = sellFee / capital;
    const lnMedian = Math.log(medianFinal);
    const meanFinal = Math.exp(lnMedian + sigma * sigma / 2);
    // postTaxCost is a fraction of initial capital, charged AFTER tax, never deductible.
    const netAt = (value) => value - 1 - exitCost - postTaxCost - taxRate * Math.max(0, value - basis);
    let expectedTax, probabilityProfit, breakEven;
    if (sigma === 0) {
      expectedTax = taxRate * Math.max(0, medianFinal - basis);
      probabilityProfit = netAt(medianFinal) > 0 ? 1 : 0;
    } else {
      const d2 = (lnMedian - Math.log(basis)) / sigma;
      expectedTax = taxRate * Math.max(0, meanFinal * pgNormalCdf(d2 + sigma) - basis * pgNormalCdf(d2));
      if (1 + exitCost + postTaxCost <= basis) breakEven = 1 + exitCost + postTaxCost;
      else if (taxRate === 1) breakEven = Infinity;
      else breakEven = (1 + exitCost + postTaxCost - taxRate * basis) / (1 - taxRate);
      probabilityProfit = breakEven === Infinity ? 0 : pgNormalCdf((lnMedian - Math.log(breakEven)) / sigma);
    }
    const meanNet = meanFinal - 1 - exitCost - postTaxCost - expectedTax;
    const medianNet = netAt(medianFinal);
    const p10Net = netAt(Math.exp(lnMedian - 1.2815515655446004 * sigma));
    const p90Net = netAt(Math.exp(lnMedian + 1.2815515655446004 * sigma));
    if (![meanFinal, expectedTax, meanNet, medianNet, p10Net, p90Net, probabilityProfit].every(Number.isFinite)) return null;
    return { meanNet, medianNet, p10Net, p90Net, probabilityProfit, expectedTax,
      meanNetEur: meanNet * capital, medianNetEur: medianNet * capital,
      capital, medianFinal, meanFinal, taxBasis: basis, exitCost, postTaxCost, spread, sigma,
      assumptions: 'Lognormal distribution conditional on existing median forecast; predictive skill not established' };
  }

  function pgSourceText(r) {
    const isin = String(r.isin || r.id || ''), p = perf[isin], q = modelLiveQuote(r);
    const fmt = (t) => new Date(t).toLocaleString('it-IT', { timeZone: 'Europe/Rome' }) + ' (Roma)';
    const quote = q ? 'Quotazione TR (' + q.source + '): ' + fmt(q.tt || q.t) +
      (q.tt ? '' : ' (acquisizione; ora scambio non disponibile)') : 'Prezzo screener: ora non verificata';
    return quote + (q && q.spreadTime ? '; spread rilevato: ' + fmt(q.spreadTime) : '') +
      (p && Number.isFinite(p.t) ? '; raccolta performance: ' + fmt(p.t) : '') + (qualityText(r) ? '; ' + qualityText(r) : '');
  }
  function probGuad(r, h) {
    if (!r) return undefined;
    const basisReason = pgForecastReason(r);
    if (basisReason) return { v: null, why: basisReason };
    if (fieldQuarantine(r, 'pbRatio') || fieldQuarantine(r, 'yield')) return { v: null, why: qualityText(r), quality: qualityFlags(r) };
    if (isEtfR(r) && r.pbRatio != null) {
      SNb(r, 'pbRatio');
      const pb = VALX.stato.get(dataQualityId(r) + '|pb');
      if (pb && pb.stato === 'discorde, escluso') return {v: null, why: 'P/B discordante tra fonti per questo ETF: classificazione sospesa'};
    }
    return m2Cached(r, 'pgmean-posttax-v2|' + h + '|' + PG_CAP, () => {
      const n = m2Net(r, h);
      if (n === undefined) return undefined;
      if (!n || !Number.isFinite(n.net)) return { v: null, why: (n && n.why) || 'netto del modello non calcolabile' };
      const x = m2In(r);
      if (!x || x.sigSrc === 'valore tipico della categoria') return { v: null, why: 'volatilita osservata non disponibile: la media della categoria non dimostra una probabilita per questo strumento' };
      const s = sigScen(r, n.sig, h);
      if (!Number.isFinite(h) || !(h > 0) || !Number.isFinite(s) || s < 0) return { v: null, why: 'orizzonte o volatilita non disponibili' };
      const e9 = pgErr(s), den = Math.sqrt(s * s * h + e9 * e9 * h * h);
      // Il bollo e un costo economico non deducibile: stessa sottrazione in media, quantili e soglia di profitto.
      // Stima deterministica sui valori attesi alle scadenze annuali/finali, pagata a parte (nessuna vendita simulata).
      const postTaxCost = n.pgStampCost * (1 - 1 / PG_CAP);
      const z = pgNetDistribution({ grossMedian: n.pgGrossMean * Math.exp(-den * den / 2), taxBasis: n.pgMeanTaxBasis,
        sigma: den, capital: PG_CAP, taxRate: n.tGain, spread: n.pgSpread,
        buyFee: 1, sellFee: 1, deductibleFees: !x.etf, postTaxCost });
      if (!z) return { v: null, why: 'dati del modello o capitale non validi: nessun valore sostituito con zero' };
      const net = z.meanNet * 100;
      return { v: z.probabilityProfit * 100, g: net, net, median: z.medianNet * 100,
        p10: z.p10Net * 100, p90: z.p90Net * 100, V: z.medianFinal, B: z.taxBasis,
        s, e: e9, den, h, capital: PG_CAP, spread: n.pgSpread,
        spreadObserved: n.pgSpreadObserved, quotedSpread: n.pgQuotedSpread, postTaxCost, taxScenario: n.pgTaxScenario, expectedTax: z.expectedTax * 100 };
    });
  }
  // Ordinamento per la media netta NON arrotondata, senza moltiplicarla per P(guadagno).
  const pgVal = (r, h) => { const x = probGuad(r, h); return x === undefined ? undefined : x.v === null ? null : x.g; };
  // euro su 5.000 investiti (utente 9/12/2026: «se investo ora 5.000 euro ...»); il resto dell'app resta su 10.000
  const PG_CAP_KEY = 'trsort.capital';
  const pgCapitalOk = (v) => Number.isFinite(v) && v >= 10 && v <= 1e9;
  let PG_CAP = (() => { try { const v = Number(localStorage.getItem(PG_CAP_KEY)); return pgCapitalOk(v) ? v : 5000; } catch (e) { return 5000; } })();
  function setPgCapital(value, persist = true) {
    const v = Number(value);
    if (!pgCapitalOk(v)) return false;
    if (v === PG_CAP) return true;
    PG_CAP = v;
    if(typeof algScheduleRanking==='function') algScheduleRanking();
    if (persist) { try { localStorage.setItem(PG_CAP_KEY, String(v)); } catch (e) { /* resta in memoria */ } }
    m2Bump++;
    perfDirty = true;
    for (const ast of astCache) {
      const st = state.get(ast);
      if (!st) continue;
      st.box = null;
      applyView(ast, true);
      mark(ast, st);
    }
    paintPerf();
    refreshCount();
    selBar();
    return true;
  }
  window.__trsortNetUi = { version: 'netmean-live-quality-5.4.7', capital: () => PG_CAP };
  const pgEur = (pct) => { const e = Math.round(pct * PG_CAP / 100); return (e > 0 ? '+' : e < 0 ? '-' : '') + String(Math.abs(e)).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' €'; };
  // Cella: media netta in % ed euro, probabilita sullo stesso payoff e mediana distinta.
  const pgNetText = (z) => fmtN(z.g) + '% · ' + pgEur(z.g);
  const pgTxt = (z) => pgNetText(z) + ' · prob. ' + fmtN(z.v).replace('+', '') + '% · mediana ' + fmtN(z.median) + '%';
  function paintInd(c, pc, row) {
    let pgSummary = '';
    let s = c.querySelector('.trsort-pv');
    if (!s) { s = document.createElement('span'); s.className = 'trsort-pv'; c.appendChild(s); }
    let txt = '…', col = '', tip = '';
    const due = (n) => n.toFixed(2).replace('.', ',');
    if (pc.fmt === 'marg') {
      const z = tpDati(row);
      if (z && z.t === null) { txt = 'n.d.'; tip = 'Margine non calcolabile: ' + z.why; }
      else if (z) {
        txt = fmtN(z.marg) + '%';
        col = z.marg > 0 ? '#138a43' : z.marg < 0 ? '#d32f2f' : '';
        tip = 'Margine verso il prezzo obiettivo = (obiettivo − prezzo) ÷ prezzo × 100' +
          '\n(' + tpEur(z.t) + ' − ' + tpEur(z.px) + ') ÷ ' + tpEur(z.px) + ' × 100 = ' + fmtN(z.marg) + '%' +
          (z.etf ? '\nPer gli ETF il prezzo obiettivo è la STIMA DEL MODELLO: Trade Republic non lo dà.' : '\nPrezzo obiettivo = media degli analisti (Trade Republic).') +
          '\nPiù alto = meglio.';
      }
    } else if (pc.fmt === 'gp') {
      const z = gp52(row);
      if (z && z.v === null) { txt = 'n.d.'; tip = 'Rapporto non calcolabile: ' + z.why; }
      else if (z) {
        txt = z.alMin ? 'al minimo' : z.v > 99 ? '> 99' : due(z.v);
        col = z.v >= 1 ? '#138a43' : '#d32f2f';
        tip = 'Rapporto guadagno/perdita a 52 settimane = (massimo − prezzo) ÷ (prezzo − minimo)' +
          '\nMassimo ' + tpEur(z.H) + ' · prezzo ' + tpEur(z.P) + ' · minimo ' + tpEur(z.L) +
          '\n' + tpEur(z.su) + ' ÷ ' + tpEur(z.giu) + (z.alMin ? ' (prezzo al minimo: in testa alla colonna)' : ' = ' + due(z.v)) +
          '\nPiù alto = più vicino al minimo dell\'anno. Sopra 1: fino al massimo c\'è più strada che fino al minimo.' +
          '\nAttenzione: in cima finiscono gli strumenti che sono scesi. Non è una previsione di risalita.' +
          '\nFonte: ' + z.src + '.';
      }
    } else if (pc.fmt === 'modelNetRisk') {
      const z = probGuad(row, pc.h);
      const value = z && z[pc.field];
      if (Number.isFinite(value)) {
        txt = (pc.field === 'v' ? fmtN(value).replace('+', '') : fmtN(value)) + '%';
        tip = (pc.field === 'v' ? 'Probabilità che il risultato netto superi zero' : 'P10 netto: il 10% degli esiti del modello è inferiore a questo rendimento') +
          ' a ' + pc.lbl + ' su ' + tpEur(PG_CAP) + '. Distribuzione del modello standard dopo costi e imposte. Probabilità non calibrate.';
      } else { txt = 'n.d.'; tip = z && z.why || 'Dati insufficienti per la stima netta del periodo.'; }
    } else if (pc.fmt === 'pg') {
      const z = probGuad(row, pc.h);
      if (z && z.v === null) { txt = 'n.d.'; tip = 'Guadagno netto atteso non calcolabile: ' + z.why; }
      else if (z) {
        pgSummary = pgNetText(z);
        txt = pgTxt(z);
        col = z.g > 0 ? '#138a43' : z.g < 0 ? '#d32f2f' : '';
        const es = raStima(row), pTxt9 = fmtN(z.v).replace('+', '') + '%';
        tip = entro('Stima del modello su ' + tpEur(PG_CAP) + ', guadagno netto atteso in ' + pc.lbl + ': ' + fmtN(z.g) + '% = ' + pgEur(z.g) +
          '\nSTIMA NON CALIBRATA: media lognormale dopo imposte e costi, non moltiplicata per la probabilità.' +
          '\n' + pgSourceText(row) +
          '\nOrdinamento: guadagno netto atteso decrescente. Probabilità di guadagno sugli stessi esiti netti: ' + pTxt9 + '.' +
          '\nMediana ' + fmtN(z.median) + '%; intervallo del modello 10°–90° percentile: ' + fmtN(z.p10) + '% / ' + fmtN(z.p90) + '%.' +
          '\nCommissioni 1 € acquisto + 1 € vendita sul capitale scelto; costo spread andata/ritorno ' + (z.spreadObserved ? 'da bid/ask osservati ' : 'ipotizzato ') + virg(r2(z.spread * 100)) + '%' + (z.spreadObserved ? ' (spread quotato sul prezzo medio ' + virg(r2(z.quotedSpread * 100)) + '%)' : '') + '.' +
          '\nBollo stimato ' + tpEur(z.postTaxCost * PG_CAP) + ', sottratto dopo le imposte senza deduzione fiscale: 0,2% annuo sui valori attesi alle scadenze annuali/finali, frazioni anno proporzionali; pagato a parte, senza disinvestimenti simulati.' +
          '\n' + (z.taxScenario ? z.taxScenario.note : 'Fiscalita: scenario non verificato') + '\nDividendi reinvestiti: base fiscale deterministica del percorso medio.' +
          '\nLognormale centrata sul rendimento medio fondamentale; volatilità ' + Math.round(z.s * 100) + '%, più incertezza ipotizzata ' + virg(r2(z.e * 100)) + '% annua.' +
          '\nStime condizionate al modello, non probabilità validate né garanzia di guadagno. Fonte stima: ' + (es ? es.src : 'non disponibile') + '.' +
          '\n' + valTxt(row));
      }
    } else if (pc.fmt === 'pma') {
      const z = pmaDati(row);
      if (z && z.v === null) { txt = /^ETF non azionario/.test(z.why) ? 'non azionario' : /^ETF a leva/.test(z.why) ? 'leva/short' : 'n.d.'; tip = 'Differenza dal PMA non calcolabile: ' + z.why + (/^ETF non azionario/.test(z.why) ? ' (obbligazioni, materie prime e monetari non hanno P/E)' : ''); }
      else if (z) {
        txt = (z.stima ? '≈ ' : '') + fmtN(z.v) + '% · PMA teorico ' + (z.pma ? tpEur(z.pma) : 'n.d.');
        col = z.v <= 0 ? '#138a43' : '#d32f2f';
        const d2 = (n) => virg(r2(n).toFixed(2));
        tip = 'PMA teorico: valutazione da multipli, non costo medio di acquisto.\nDifferenza = (prezzo − PMA) ÷ PMA × 100' + (z.stima ? ' — STIMA (≈)' : '') +
          (z.etf && z.stima
            ? '\nQuesto ETF non ha un P/E storico proprio: ' + z.motivo.replace(/:.*$/, '') + '.' +
              '\nStima: stessa valutazione del mercato di riferimento, ' + z.nome + ' = ' + fmtN(z.v) + '%' +
              (z.fd.parti ? ' (media pesata di ' + z.fd.parti + ')' : ' (mediana di ' + z.fd.n + ' ETF calibrati su quel mercato)') +
              '\nMercato scelto da: ' + z.pf.da + '.' +
              (z.pma ? '\nPMA = prezzo ÷ (1 + differenza) = ' + tpEur(z.P) + ' ÷ ' + virg((1 + z.v / 100).toFixed(4)) + ' = ' + tpEur(z.pma) : '') +
              '\nLe stime non fanno partire gli avvisi «sotto il PMA». ' + z.src + '.'
            : z.etf
            ? '\nPMA = prezzo × P/E storico dell\'indice ÷ P/E attuale dell\'indice' +
              (z.pma ? '\n' + tpEur(z.P) + ' × ' + d2(z.peSt) + ' ÷ ' + d2(z.peAtt) + ' = ' + tpEur(z.pma) + '\n(' + tpEur(z.P) + ' − ' + tpEur(z.pma) + ') ÷ ' + tpEur(z.pma) + ' × 100 = ' + fmtN(z.v) + '%'
                : '\nPrezzo live non ancora arrivato: differenza = P/E attuale ÷ P/E storico − 1 = ' + d2(z.peAtt) + ' ÷ ' + d2(z.peSt) + ' − 1 = ' + fmtN(z.v) + '%') +
              '\nP/E attuale dell\'indice ' + d2(z.peAtt) + ' = mediana del P/E Trade Republic di ' + z.n + (z.n === 1 ? ' ETF' : ' ETF') + ' su «' + z.idx + '» (' + d2(z.med) + ')' + (z.live ? ' × variazione di oggi (' + fmtN((z.f - 1) * 100) + '%)' : '') +
              '\nP/E storico dell\'indice ' + d2(z.peSt) + ' = ' + virg(z.fam.s) + ' (' + z.fam.p + ', ' + z.fam.f + ') × ' + d2(z.cal[0]) + ' ÷ ' + virg(z.fam.a) +
              '\n  la fonte calcola il P/E in modo diverso da Trade Republic: ' + d2(z.cal[0]) + ' = P/E TR dell\'indice l\'8/12/2026, ' + virg(z.fam.a) + ' = P/E della fonte alla stessa data' +
              (z.key === 'euro stoxx 50' ? '\n  EURO STOXX 50: rapporto storico/attuale dell\'area euro (MSCI EMU), stima' : '') +
              '\nFonte esterna approvata (unico dato non Trade Republic): ' + z.fam.f + '. ' + z.src + '.'
            : '\nPMA = EPS × P/E mediano del settore; EPS = prezzo ÷ P/E' +
              (z.fwd ? '\nUtile passato ' + virg(z.fwd.trail) + ' contro ' + virg(z.fwd.fwd) + ' atteso (Yahoo Finance): voci una tantum, EPS riportato all\'utile atteso' : '') +
              (z.pma ? '\nEPS = ' + tpEur(z.P) + ' ÷ ' + d2(z.pe) + ' = ' + tpEur(z.eps) + '\nPMA = ' + tpEur(z.eps) + ' × ' + d2(z.ref) + ' = ' + tpEur(z.pma) + '\n(' + tpEur(z.P) + ' − ' + tpEur(z.pma) + ') ÷ ' + tpEur(z.pma) + ' × 100 = ' + fmtN(z.v) + '%'
                : '\nPrezzo non disponibile: differenza = P/E ÷ P/E del settore − 1 = ' + d2(z.pe) + ' ÷ ' + d2(z.ref) + ' − 1 = ' + fmtN(z.v) + '%') +
              (z.stima ? '\nP/E di riferimento ' + d2(z.ref) + ' = mediana di tutte le azioni confrontate: il settore «' + (z.sec || '?') + '» ha meno di 5 azioni con P/E positivo (stima)'
                : '\nP/E mediano del settore «' + z.sec + '»: ' + d2(z.ref) + ' (azioni confrontate, dati Trade Republic)')) +
          '\nSotto 0% (verde) = prezzo sotto il PMA. Dato di valutazione, non un consiglio di acquisto o vendita.';
      }
    } else if (/^vad/.test(pc.fmt)) {
      const colPt = (n) => (n >= 2 ? '#138a43' : n === 1 ? '#b86e00' : '#d32f2f');
      const ptTxt = (n) => n + (n === 1 ? ' punto' : ' punti');
      const z = pc.fmt === 'vadS' ? smaVad(row) : pc.fmt === 'vadC' ? caloVad(row) : ptVad(row);
      if (z && z.v === null) { txt = 'n.d.'; tip = 'Non calcolabile: ' + z.why; }
      else if (z && pc.fmt === 'vadS') {
        txt = fmtN(z.v) + '% · ' + ptTxt(z.pt); col = colPt(z.pt);
        const t = z.t, f = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n) + '%';
        tip = 'Prezzo vs SMA 200G = (prezzo − SMA 200G) ÷ SMA 200G × 100' +
          '\n(' + tpEur(z.P) + ' − ' + tpEur(z.sma) + ') ÷ ' + tpEur(z.sma) + ' × 100 = ' + fmtN(z.v) + '%' +
          '\nGiudizio: ' + z.giud + ' → ' + ptTxt(z.pt) +
          '\nTabella ' + (z.etf ? 'ETF' : 'azioni') + ': ideale da ' + f(t.id) + ' a ' + f(t.hi) + ' (2) · accettabile da ' + f(t.lo) + ' a ' + f(t.id) + ' (1) · da evitare sotto ' + f(t.lo) + ' (0) · troppo alto oltre ' + f(t.hi) + ' (0)' +
          '\nFonte: ' + z.src + '.';
      } else if (z && pc.fmt === 'vadC') {
        txt = fmtN(z.v) + '% · ' + ptTxt(z.pt); col = colPt(z.pt);
        tip = 'Calo dal massimo 52 settimane = (prezzo − massimo 52S) ÷ massimo 52S × 100' +
          '\n(' + tpEur(z.P) + ' − ' + tpEur(z.H) + ') ÷ ' + tpEur(z.H) + ' × 100 = ' + fmtN(z.v) + '%' +
          '\nPer tornare al massimo serve ' + fmtN(z.rec) + '%.' +
          '\nGiudizio: ' + z.giud + ' (' + z.ori + ') → ' + ptTxt(z.pt) +
          '\nTabella: oltre −5% vicino ai massimi (1) · da −5% a −20% correzione (2) · sotto −20% rischio alto (0)' +
          (isEtfRow(row) ? '' : '\nPer le azioni si usa la stessa tabella degli ETF (non ne è stata data una per le azioni).') +
          '\nFonte: ' + z.src + '.';
      } else if (z) {
        txt = z.v + ' su 4'; col = z.v >= 3 ? '#138a43' : z.v === 2 ? '#b86e00' : '#d32f2f';
        tip = 'Punti dalle tue tabelle: prezzo vs SMA 200G ' + ptTxt(z.a.pt) + ' (' + fmtN(z.a.v) + '%, ' + z.a.giud + ') + calo dal massimo 52S ' + ptTxt(z.b.pt) + ' (' + fmtN(z.b.v) + '%, ' + z.b.giud.split(':')[0] + ') = ' + z.v + ' su 4' +
          '\nNon cambia il Punteggio né la Convenienza: è un indicatore a parte. Dato del passato, non un consiglio.';
      }
    } else {
      const x = sfUt(row, pc.hs);
      if (x && x.v === null) { txt = 'n.d.'; tip = 'Non calcolabile: ' + x.why; }
      else if (x) {
        const uno = (n) => (n > 0 ? '+' : '') + n.toFixed(1).replace('.', ',');
        txt = uno(x.v) + '% · ' + euroTxt(x.v) + '/anno';
        col = x.v >= 0 ? '#138a43' : '#d32f2f';
        tip = 'CAGR netto atteso, ' + anniTxt(pc.hs) + ' (crescita composta annua)' +
          '\n(1 + netto atteso ' + fmtN(x.net) + '%)^(1/' + pc.hs + ') − 1 = ' + fmtN(x.v) + '% all\'anno' +
          '\nIn euro su 10.000 €: ' + euroTxt(x.v) + ' all\'anno (primo anno); ' + euroTxt(x.net) + ' in totale in ' + anniTxt(pc.hs) + ', dopo tasse e costi' +
          (pc.hs === 1 ? '\nCon 1 anno coincide con il netto atteso.' : '\nOgni anno il guadagno si somma al capitale: per questo il totale è più di ' + pc.hs + ' volte il primo anno.') +
          '\nPiù alto = meglio.' +
          '\nIl netto atteso è lo stesso della colonna «Netto atteso ' + anniTxt(pc.hs) + '» (prezzo live compreso).' +
          '\nStima, non garanzia: si può perdere di più.';
      }
    }
    if (s.textContent !== txt) {
      s.textContent = pgSummary || txt;
      if (pgSummary) {
        const detail = document.createElement('span');
        detail.className = 'trsort-net-detail';
        detail.textContent = txt.slice(pgSummary.length);
        s.appendChild(detail);
      }
    }
    if (s.style.color !== col) s.style.color = col;
    tip = entro(tip);
    if (c.title !== tip) c.title = tip;
  }
  // RIALZO ULTIMI 15 / 30 / 60 MINUTI (utente 8/12/2026) = variazione giornaliera attuale - variazione giornaliera di N
  // minuti prima = (prezzo attuale - prezzo di N minuti prima) / chiusura di ieri x 100, in punti percentuali.
  // Prezzi della giornata: grafico «1 giorno» di Trade Republic, chiesto solo per le righe a schermo con queste colonne
  // (ogni minuto a mercato aperto, ogni 15 minuti a mercato chiuso). Prezzo attuale e prezzo di N minuti prima: entrambi dal grafico (stessa borsa).
  const intraG = new Map(), intraKo = new Map(), intraEx = new Map(); // isin -> { a: [{ x, c }], step, t, ex }; ultimo tentativo vuoto; borsa del grafico
  let intraBusy = false;
  // Rolling price returns. Only real last trades and completed native chart bars
  // have comparable timestamps. Keep the clock on the observation, not the download.
  const observedTicks = new Map();
  const observedMidpoints = new Map();
  const OBS_WINDOW_AGE = 120000;
  const OBS_LAST_AGE = 4 * 86400000;
  const OBS_RETENTION = 725 * 60000;
  const observedDayHistory = new Map(), observedHistory = new Map(), observedHistoryTried = new Map();
  const pendingDayCharts = new Map();
  let observedPrunedAt = 0;
  // Intraday closes from each instrument's identified EUR listing. The broker's
  // live observations stay independent of these published exchange bar pairs.
  const recentFeedBase = 'https://cdn.jsdelivr.net/gh/valfredalf-crypto/d-4-38@';
  const recentFeedPin = '084738aa5046716e0e3f8840c997325dc858ad63';
  const recentFeedStable = recentFeedBase + 'algsto-intraday/v1/';
  const recentFeedInitial = recentFeedBase + recentFeedPin + '/v1/';
  const recentFeedMaxAge = 4 * 86400000;
  const recentSlotMs = 30 * 60000;
  const recentSlotGraceMs = 3 * 60000;
  const recentFailedSlots = new Set();
  function recentSlotFile(slot) {
    return 'slots/'+new Date(slot).toISOString().slice(0,16).replace(/[-:]/g,'')+'Z.json';
  }
  let recentFeedRows = null, recentFeedAsOf = 0, recentFeedHash = '';
  let recentFeedPending = false, recentFeedNext = 0, recentFeedRestored = false;

  function recentFileDescriptor(index, now) {
    if (!index || index.schema !== 1 || typeof index.asOf !== 'string' ||
        !/^[0-9a-f]{64}$/.test(index.sha256 || '') ||
        index.file !== 'recent-' + index.sha256.slice(0,12) + '.json' ||
        !Number.isSafeInteger(index.size) || index.size <= 0 || index.size > 16 * 1024 * 1024 ||
        !Number.isSafeInteger(index.count) || index.count < 1 || index.count > 40000) return false;
    const when = Date.parse(index.asOf);
    return Number.isFinite(when) && when <= now && now - when <= recentFeedMaxAge;
  }
  async function recentReadBuffer(bytes, index) {
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== index.size) throw Error('dimensione storico intraday');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    const hash = [...digest].map(n=>n.toString(16).padStart(2,'0')).join('');
    if(hash!==index.sha256) throw Error('impronta storico intraday');
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if(data.schema!==1 || data.asOf!==index.asOf || !['completed_bar_close','per_row'].includes(data.basis) ||
       !data.rows || Object.keys(data.rows).length!==index.count) throw Error('schema storico intraday');
    return data.rows;
  }
  function recentAdopt(index, rows) {
    const at = Date.parse(index.asOf);
    if(at<recentFeedAsOf || index.sha256===recentFeedHash) return;
    recentFeedRows=rows; recentFeedAsOf=at; recentFeedHash=index.sha256;
    observedColumnsChanged();
  }
  async function recentReadVersion(base, now, slot = null) {
    // A cached 404 for an unpublished path may outlive that collection. Retry under a fresh
    // minute key; the publisher also purges the canonical pointer once the Git tree is visible.
    const accessor = slot == null ? 'index.json' : recentSlotFile(slot) +
      (recentFailedSlots.has(slot) ? '?retry='+Math.floor(now/60000) : '');
    const index=await algReadAsset(base+accessor,null,null,16384);
    if(!recentFileDescriptor(index,now)) throw Error('indice intraday scaduto o non valido');
    const at = Date.parse(index.asOf);
    if(slot!==null && Math.floor(at/recentSlotMs)*recentSlotMs!==slot) throw Error('indice intraday di altra mezz’ora');
    if(at<recentFeedAsOf || index.sha256===recentFeedHash) return;
    const res=await fetch(base+index.file,{credentials:'omit',referrerPolicy:'no-referrer'});
    if(!res.ok) throw Error('HTTP '+res.status);
    const limit=Math.ceil(index.size*1.5)+512;
    const wire=res.body?await algReadLimited(res.body,limit):await res.arrayBuffer();
    if(wire.byteLength>limit)throw Error('dimensione intraday');
    const canonical=await algCanonicalShard(wire,index.size);
    const rows=await recentReadBuffer(canonical,index);
    recentAdopt(index,rows);
    if(recentFeedHash===index.sha256)await algStore('observed-market.latest',{index,bytes:canonical});
  }
  async function recentFeedRefresh() {
    const now=Date.now();
    if(document.hidden || !algBoardVisible() ||
       recentFeedPending || now<recentFeedNext) return;
    recentFeedPending=true;
    recentFeedNext=now+5*60000;
    try {
      if(!recentFeedRestored) {
        recentFeedRestored=true;
        const saved=await algStore('observed-market.latest');
        if(saved && recentFileDescriptor(saved.index,now)) {
          try {recentAdopt(saved.index,await recentReadBuffer(saved.bytes,saved.index));}
          catch { /* Re-fetch this snapshot if local cache verification fails. */ }
        }
      }
      const current = Math.floor(now/recentSlotMs)*recentSlotMs, previous = current-recentSlotMs;
      for(const slot of recentFailedSlots) if(slot < previous) recentFailedSlots.delete(slot);
      const ready = now-current >= recentSlotGraceMs;
      const candidates = ready ? [current,previous] : [previous];
      let foundCurrent = false;
      for(const slot of candidates) {
        if(slot===previous && recentFeedAsOf>=previous) continue;
        try {
          await recentReadVersion(recentFeedStable,now,slot);
          recentFailedSlots.delete(slot);
          foundCurrent = slot===current;
          break;
        } catch { recentFailedSlots.add(slot); }
      }
      if(!foundCurrent) {
        recentFeedNext = Math.min(now+60000, ready ? now+60000 : current+recentSlotGraceMs);
        try { await recentReadVersion(recentFeedStable,now); }
        catch { /* Older verified data remains visible while the channel catches up. */ }
      }
      const releaseAt=Date.parse('2026-12-09T18:39:09.516Z');
      if(!recentFeedRows || now>=releaseAt && now-releaseAt<=recentFeedMaxAge && recentFeedAsOf<releaseAt) {
        try { await recentReadVersion(recentFeedInitial,now); }
        catch { recentFeedNext=Math.min(recentFeedNext,now+60000); }
      }
    } catch {recentFeedNext=now+60000;} finally {recentFeedPending=false;}
  }
  function recentExchangeSample(row, minutes, now) {
    if(!recentFeedRows || now<recentFeedAsOf || now-recentFeedAsOf>recentFeedMaxAge) return null;
    const id=String(row && (row.isin || row.id) || ''), ref=recentFeedRows[id];
    if(!ref || ref.currency!=='EUR' || !['stock','etf'].includes(ref.kind)) return null;
    const pair=ref.observed?.[minutes];
    if(!pair)return null;
    const source=pair.source ?? ref.source, exchange=pair.exchange ?? ref.exchange;
    const step=pair.resolutionMs ?? ref.resolutionMs, latest=pair.latestBarAt ?? ref.latestBarAt;
    const basis=pair.basis ?? ref.basis ?? 'completed_bar_close';
    const isBar=source==='Yahoo Finance' && (exchange==='XFRA'||exchange==='XETR') && basis==='completed_bar_close';
    const isMid=source==='LS Exchange' && exchange==='LSX' && basis==='mid';
    if(!(isBar||isMid) || (pair.currency??ref.currency)!=='EUR' || !(isMid ? step===60000 : [60000,300000].includes(step)) ||
       !Number.isSafeInteger(pair.toAt) || !Number.isSafeInteger(pair.fromAt) || !Number.isSafeInteger(latest) ||
       latest>recentFeedAsOf || pair.toAt>latest || latest-pair.toAt>30*60000 ||
       now<pair.toAt || now-pair.toAt>recentFeedMaxAge || pair.toAt-pair.fromAt!==minutes*60000 ||
       (isBar && (pair.fromAt%step || pair.toAt%step)) ||
       !Number.isFinite(pair.fromPrice) || !(pair.fromPrice>0) ||
       !Number.isFinite(pair.toPrice) || !(pair.toPrice>0) || !Number.isFinite(pair.changePct))return null;
    const v=(pair.toPrice/pair.fromPrice-1)*100;
    if(!Number.isFinite(v) || Math.abs(v-pair.changePct)>0.00001)return null;
    return {v,pNow:pair.toPrice,pThen:pair.fromPrice,tNow:pair.toAt,tThen:pair.fromAt,ex:exchange,currency:ref.currency,
      source:isBar ? source+' · chiusure barre '+step/60000+' min' : source+' · prezzo medio denaro/lettera',sourceStepMs:step,
      status:'last_verified',expiresAt:pair.toAt+recentFeedMaxAge,maxAgeMs:recentFeedMaxAge};
  }
  function pruneObserved(now) {
    if (now - observedPrunedAt < 300000) return;
    observedPrunedAt = now;
    for (const cache of [observedDayHistory, observedHistory, observedTicks, observedMidpoints]) {
      const retention = cache === observedDayHistory || cache === observedHistory ? OBS_LAST_AGE + OBS_RETENTION : OBS_RETENTION;
      for (const [id, series] of cache) if (now - series.times[series.times.length - 1] > retention) cache.delete(id);
    }
    for (const [id, at] of observedHistoryTried) if (now - at > 7200000) observedHistoryTried.delete(id);
    for (const [id, chart] of pendingDayCharts) if (now - chart.at > 300000) pendingDayCharts.delete(id);
  }

  function observedPayloadMatches(isin, exchange, payload) {
    if (!payload || !cryptoResponseExchange(payload, exchange)) return false;
    return [payload.isin, payload.instrumentId].every(value =>
      value == null || value === isin || value === isin + '.' + exchange);
  }

  function observedHome(isin, exchange, now) {
    const meta = pgQuoteMetadata.get(isin);
    return meta && meta.payload && meta.payload.exchangeId === exchange &&
      meta.t <= now && now - meta.t <= 6 * 3600000 ? meta.payload : null;
  }

  // Only actual TR ticker.last observations enter this store. The legacy price
  // register can contain receipt-time prices and chart data and is never imported.
  const observedPending = new Map();
  let observedStorageEnabled = false, observedDb = null, observedWriteTimer = null, observedWriteActive = false, observedLastPurge = 0;
  const observedBucket = time => Math.floor(time / 30000);
  function validObservedTrade(r, now) {
    return !!r && r.source === 'Trade Republic ticker.last' && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(r.isin) &&
      typeof r.ex === 'string' && /^[A-Za-z0-9._-]{1,24}$/.test(r.ex) && /^[A-Z]{3}$/.test(r.currency) &&
      Number.isFinite(r.price) && r.price > 0 && Number.isSafeInteger(r.time) && r.time >= now - OBS_RETENTION &&
      Number.isSafeInteger(r.receivedAt) && r.time <= r.receivedAt && r.receivedAt <= now &&
      r.receivedAt - r.time <= OBS_WINDOW_AGE && r.bucket === observedBucket(r.time);
  }
  function mergeObservedSeries(isin, saved) {
    const live = observedTicks.get(isin);
    if (!live || live.ex !== saved.ex || live.currency !== saved.currency) {
      if (!live || saved.times.at(-1) > live.times.at(-1)) observedTicks.set(isin, saved);
      return;
    }
    // The snapshots may overlap or the first live tick may beat the async restore.
    let i = 0, j = 0;
    const times = [], prices = [], receivedTimes = [];
    while (i < live.times.length || j < saved.times.length) {
      const a = i < live.times.length ? observedBucket(live.times[i]) : Infinity;
      const b = j < saved.times.length ? observedBucket(saved.times[j]) : Infinity;
      const current = a < b || (a === b && live.times[i] >= saved.times[j]);
      times.push(current ? live.times[i] : saved.times[j]);
      prices.push(current ? live.prices[i] : saved.prices[j]);
      receivedTimes.push(current ? live.receivedTimes?.[i] ?? null : saved.receivedTimes?.[j] ?? null);
      if (a <= b) i++;
      if (b <= a) j++;
    }
    live.times = times; live.prices = prices; live.receivedTimes = receivedTimes;
  }
  function restoreObservedTrades(db) {
    const now = Date.now(), tx = db.transaction('lastTrades', 'readonly'), store = tx.objectStore('lastTrades');
    const bySeries = new Map(), lower = IDBKeyRange.lowerBound([observedBucket(now - OBS_RETENTION)]);
    function page(range) {
      const request = store.getAll(range, 512);
      request.onsuccess = () => {
        const rows = request.result;
        for (const r of rows) {
          if (!validObservedTrade(r, now)) continue;
          const key = r.isin + '|' + r.ex + '|' + r.currency;
          let series = bySeries.get(key);
          if (!series) {
            series = {isin:r.isin, ex:r.ex, currency:r.currency, kind:'ultimo scambio TR', times:[], prices:[], receivedTimes:[]};
            bySeries.set(key, series);
          }
          series.times.push(r.time); series.prices.push(r.price); series.receivedTimes.push(r.receivedAt);
        }
        if (rows.length === 512) {
          const r = rows[rows.length - 1];
          page(IDBKeyRange.lowerBound([r.bucket,r.isin,r.ex,r.currency], true));
        }
      };
    }
    tx.oncomplete = () => {
      for (const series of bySeries.values()) mergeObservedSeries(series.isin, series);
      if (bySeries.size) observedColumnsChanged();
    };
    page(lower);
  }
  function flushObservedTrades() {
    if (observedWriteTimer !== null) clearTimeout(observedWriteTimer);
    observedWriteTimer = null;
    if (!observedDb || observedWriteActive) return;
    const now = Date.now(), purge = now - observedLastPurge >= 300000;
    if (!observedPending.size && !purge) return;
    try {
      const tx = observedDb.transaction('lastTrades', 'readwrite'), store = tx.objectStore('lastTrades');
      const batch = [...observedPending.values()]; observedPending.clear(); observedWriteActive = true;
      tx.oncomplete = () => { observedWriteActive = false; if (purge) observedLastPurge = now; if (observedPending.size) scheduleObservedWrite(); };
      tx.onabort = () => { observedWriteActive = false; }; // in-memory prices remain usable even on quota failure
      if (purge) store.delete(IDBKeyRange.upperBound([observedBucket(now - OBS_RETENTION)]));
      for (const r of batch) {
        if (!validObservedTrade(r, now)) continue;
        const req = store.get([r.bucket,r.isin,r.ex,r.currency]);
        req.onsuccess = () => {
          const old = req.result;
          if (!validObservedTrade(old, now) || r.time > old.time || r.time === old.time && r.receivedAt >= old.receivedAt) store.put(r);
        };
      }
    } catch (e) { observedWriteActive = false; }
  }
  function scheduleObservedWrite() {
    if (observedDb && observedWriteTimer === null) observedWriteTimer = setTimeout(flushObservedTrades, 3000);
  }
  function rememberObservedTrade(isin, ex, currency, time, price, receivedAt) {
    if (!observedStorageEnabled) return;
    const bucket = observedBucket(time), key = [bucket,isin,ex,currency].join('|');
    if (observedPending.size >= 4096 && !observedPending.has(key)) observedPending.delete(observedPending.keys().next().value);
    observedPending.set(key, {bucket,isin,ex,currency,time,price,receivedAt,source:'Trade Republic ticker.last'});
    scheduleObservedWrite();
  }
  function startObservedStore() {
    try {
      const req = indexedDB.open('trsort-observed-trades', 1);
      observedStorageEnabled = true;
      req.onerror = () => { observedStorageEnabled = false; observedPending.clear(); };
      req.onupgradeneeded = () => req.result.createObjectStore('lastTrades', {keyPath:['bucket','isin','ex','currency']});
      req.onsuccess = () => {
        const db = req.result; observedDb = db;
        db.onversionchange = () => { db.close(); observedDb = null; };
        try { restoreObservedTrades(db); flushObservedTrades(); } catch (e) { /* opaque or unavailable storage */ }
      };
      window.addEventListener('pagehide', flushObservedTrades);
      document.addEventListener('visibilitychange', () => { if (document.hidden) flushObservedTrades(); });
    } catch (e) { /* private browsing can deny this database; the stream stays live */ }
  }
  if (typeof window !== 'undefined' && typeof document !== 'undefined') startObservedStore();

  function recordObservedTick(isin, ticker, exchange, now) {
    if (!ticker?.last || !observedPayloadMatches(isin, exchange, ticker) || !observedPayloadMatches(isin, exchange, ticker.last)) return;
    const time = Number(ticker.last.time), price = Number(ticker.last.price);
    if (!Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(time) ||
        time > now || now - time > OBS_WINDOW_AGE) return;
    const unit = cryptoCurrencyEvidence([['last', ticker.last], ['ticker', ticker], ['home', observedHome(isin, exchange, now)]]);
    if (!unit.currency) return;
    let s = observedTicks.get(isin);
    if (s && time < s.times[s.times.length - 1]) return;
    if (!s || s.ex !== exchange || s.currency !== unit.currency) {
      s = { times: [], prices: [], receivedTimes: [], ex: exchange, currency: unit.currency, kind: 'ultimo scambio TR' };
      observedTicks.set(isin, s);
    }
    const last = s.times.length - 1;
    if (!Array.isArray(s.receivedTimes)) s.receivedTimes = s.times.map(() => null);
    if (last >= 0 && s.times[last] === time && s.prices[last] === price) return;
    // At most one actual timestamp per 30 s, with time kept for all twelve elapsed hours.
    if (last >= 0 && Math.floor(s.times[last] / 30000) === Math.floor(time / 30000)) {
      s.times[last] = time;
      s.prices[last] = price; s.receivedTimes[last] = now;
    } else {
      s.times.push(time);
      s.prices.push(price); s.receivedTimes.push(now);
      const old = regCerca(s.times, time - OBS_RETENTION);
      if (old >= 0) { s.times.splice(0, old + 1); s.prices.splice(0, old + 1); s.receivedTimes.splice(0, old + 1); }
    }
    rememberObservedTrade(isin, exchange, unit.currency, time, price, now);
    observedColumnsChanged();
  }

  function recordObservedMid(isin, ticker, exchange, currency, bid, ask, bidAt, askAt, now) {
    if (!currency || !(bid > 0 && ask >= bid) || !Number.isSafeInteger(bidAt) || !Number.isSafeInteger(askAt) ||
        !observedPayloadMatches(isin, exchange, ticker) || !observedPayloadMatches(isin, exchange, ticker.bid) || !observedPayloadMatches(isin, exchange, ticker.ask) ||
        Math.abs(bidAt - askAt) > 2000 || Math.max(bidAt, askAt) > now || now - Math.min(bidAt, askAt) > OBS_WINDOW_AGE) return;
    const time = Math.max(bidAt, askAt), price = (bid + ask) / 2;
    let series = observedMidpoints.get(isin);
    if (series && time < series.times.at(-1)) return;
    if (!series || series.ex !== exchange || series.currency !== currency) {
      series = {times:[], prices:[], kind:'punto medio denaro/lettera TR', ex:exchange, currency};
      observedMidpoints.set(isin, series);
    }
    const last = series.times.length - 1;
    if (last >= 0 && observedBucket(time) === observedBucket(series.times[last])) {
      if (time === series.times[last] && price === series.prices[last]) return;
      series.times[last] = time; series.prices[last] = price;
    } else {
      series.times.push(time); series.prices.push(price);
      const old = regCerca(series.times, time - OBS_RETENTION);
      if (old >= 0) { series.times.splice(0, old + 1); series.prices.splice(0, old + 1); }
    }
    observedColumnsChanged();
  }

  function observedBarSeries(bars, step, retrievedAt, exchange, unit, maxStep = 900000) {
    if (!(step >= 1000 && step <= maxStep) || !exchange || !unit || !unit.currency || unit.conflict) return null;
    const s = { times: [], prices: [], ex: exchange, currency: unit.currency, kind: 'chiusura barra TR', step };
    for (const bar of bars) {
      const t = bar.x + step;
      if (!Number.isSafeInteger(t) || t > retrievedAt || retrievedAt - t > OBS_LAST_AGE + OBS_RETENTION ||
          !Number.isFinite(bar.c) || !(bar.c > 0) || bar.empty || bar.incomplete || (exchange === 'TIB' && !regAperto(t - 1))) continue;
      const last = s.times.length - 1;
      if (s.times[last] === t) s.prices[last] = bar.c;
      else { s.times.push(t); s.prices.push(bar.c); }
    }
    return s.times.length ? s : null;
  }

  function observedWindow(end, minutes, now, history = end, maxAge = OBS_WINDOW_AGE, index = -1) {
    if (!end || !end.times.length) return null;
    const n = index < 0 ? end.times.length - 1 : index, tNow = end.times[n];
    if (now < tNow || now - tNow > maxAge) return null;
    if (!history || history.kind !== end.kind || history.ex !== end.ex || history.currency !== end.currency) return null;
    const target = tNow - minutes * 60000, j = regCerca(history.times, target);
    if (j < 0 || target - history.times[j] > OBS_WINDOW_AGE) return null;
    if (minutes !== 720 && berGiorno(history.times[j]) !== berGiorno(tNow)) return null;
    const pNow = end.prices[n], pThen = history.prices[j];
    const v = (pNow / pThen - 1) * 100;
    if (!Number.isFinite(v)) return null;
    return { v, pNow, tNow, pThen, tThen: history.times[j], ex: end.ex, currency: end.currency,
      source: end.kind, expiresAt: tNow + maxAge + 1 };
  }

  const observedBarPairs = new WeakMap();
  function lastVerifiedBar(series, minutes, now) {
    // Completed chart arrays are immutable after ingestion. Repeated sorts use the same pair.
    let pairs = observedBarPairs.get(series);
    if (!pairs) { pairs = new Map(); observedBarPairs.set(series, pairs); }
    if (!pairs.has(minutes)) {
      let result = null;
      if (Number.isFinite(series.step) && series.step <= minutes * 60000) {
        for (let i = series.times.length - 1; i > 0; i--) {
          const close = observedWindow(series, minutes, now, series, OBS_LAST_AGE, i);
          if (close && close.tNow - close.tThen === minutes * 60000) { result = close; break; }
        }
      }
      pairs.set(minutes, result);
    }
    const result = pairs.get(minutes);
    return result && result.tNow <= now && now < result.expiresAt ? result : null;
  }

  function observedIntraday(row, minutes, now = Date.now()) {
    const native=observedIntradayNative(row,minutes,now);
    if(Number.isFinite(native.v) || typeof recentExchangeSample !== 'function') return native;
    const external=recentExchangeSample(row,minutes,now);
    const local=native.delayed || native.lastVerified;
    if(!external || (local && local.tNow>=external.tNow)) return native;
    return {v:null,why:native.why,lastVerified:external};
  }

  function observedIntradayNative(row, minutes, now) {
    const isin = String(row && (row.isin || row.id) || '');
    const g = intraG.get(isin), bar = g && g.observed, tick = observedTicks.get(isin);
    const pending = pendingDayCharts.get(isin);
    if (pending && now - pending.at > 300000) pendingDayCharts.delete(isin);
    else if (pending && cryptoCurrencyEvidence([['home', observedHome(isin, pending.exchange, now)]]).currency) {
      pendingDayCharts.delete(isin);
      storeObservedHistory(isin, pending.exchange, pending.response, pending.at, observedDayHistory, now, true);
    }
    const daily = observedDayHistory.get(isin), archived = observedHistory.get(isin), midpoint = observedMidpoints.get(isin);
    if (!tick && !midpoint && !bar && !daily && !archived) return {v:null, why:'Ultimo prezzo con orario, valuta e sede verificabili assente o più vecchio di 2 minuti'};
    const last = s => s.times[s.times.length - 1];
    const charts = [bar, daily, archived].filter(Boolean).sort((a,b) => last(b) - last(a));
    const recent = [tick, midpoint, ...charts].filter(s => s && last(s) <= now && now - last(s) <= OBS_WINDOW_AGE).sort((a,b) => last(b) - last(a));
    for (const series of recent) {
      const same = observedWindow(series, minutes, now);
      if (same) return same;
      if (series === tick || series === midpoint) continue;
      for (const history of charts) {
        if (history === series) continue;
        const bridged = observedWindow(series, minutes, now, history);
        if (bridged) return bridged;
      }
    }
    const why = !recent.length ? 'Ultimo prezzo con orario, valuta e sede verificabili assente o più vecchio di 2 minuti' :
      'Prezzo comparabile assente nei 2 minuti precedenti il riferimento di ' + minutes + ' minuti' + (minutes === 720 ? ' di calendario; una chiusura lontana non è un prezzo a 12 ore' : '');
    if ([15,20,30,60,90,120,720].includes(minutes)) {
      for (const end of charts) {
        const age = now - last(end);
        const limit = end.step + OBS_WINDOW_AGE;
        if (!(end.step >= 1000 && end.step <= 900000) || age <= OBS_WINDOW_AGE || age > limit) continue;
        for (const history of charts) {
          const close = observedWindow(end, minutes, now, history, limit);
          if (close && close.tNow - close.tThen === minutes * 60000)
            return {v: null, why, delayed: {...close, sourceStepMs:end.step, maxAgeMs:limit, status:'delayed_closed_bar'}};
        }
      }
    }
    // Timestamped historical pairs also remain useful after the feed or venue closes.
    // The rank for live observations only reads the top-level v.
    let best = null;
    for (const end of [tick, midpoint, ...charts].filter(Boolean)) {
      if (now < last(end) || now - last(end) > OBS_LAST_AGE) continue;
      const pair = end === tick || end === midpoint ? observedWindow(end, minutes, now, end, OBS_LAST_AGE) : lastVerifiedBar(end, minutes, now);
      if (pair && pair.tNow - pair.tThen === minutes * 60000 && (!best || pair.tNow > best.tNow))
        best = {...pair, status:'last_verified', sourceStepMs:end.step || null, maxAgeMs:OBS_LAST_AGE};
    }
    if (best) return {v:null, why, lastVerified:best};
    return {v: null, why};
  }

  // Prezzo attuale e prezzo di N minuti prima vengono dallo STESSO grafico (stessa borsa, stessa serie): mescolare ticker e
  // grafico dava differenze finte (borse o valute diverse, grafico vecchio con ticker nuovo).
  function intraDati(r, min) {
    if (!r) return undefined;
    const isin = String(r.isin || r.id || ''), g = intraG.get(isin), k = liveTk.get(isin), p = perf[isin];
    if (!g) return intraKo.has(isin) ? { v: null, why: 'grafico della giornata non ricevuto da Trade Republic (nuovo tentativo fra qualche minuto)' } : undefined;
    const A = g.a, step = g.step, fine = (z) => z.x + step; // ogni punto chiude alla fine del suo intervallo
    if (!A.length) return { v: null, why: 'nessuno scambio oggi' };
    // l'ultimo intervallo puo essere ancora in corso: il suo prezzo vale all'ora in cui e stato scaricato il grafico
    const ult = A[A.length - 1], P = ult.c;
    if (g.ap && new Date(ult.x).toDateString() !== new Date(g.t).toDateString()) return { v: null, why: 'nessuno scambio oggi (la borsa del grafico non ha ancora aperto)' };
    const ora = g.ap ? Math.max(g.t, Math.min(fine(ult), g.t)) : Math.min(fine(ult), g.t);
    // chiusura di ieri: quella del ticker TR se il ticker e della stessa borsa del grafico; altrimenti dalla variazione del
    // giorno di Trade Republic (sul prezzo del grafico, cosi la valuta e quella del grafico)
    const stessa = (tkEx.get(isin) || 'TIB') === (g.ex || 'TIB');
    const dTR = p && !p.f && typeof p.d === 'number' && p.d > -90 ? p.d : null;
    const pre = k && k.pre > 0 && stessa && Math.abs(k.pre / P - 1) <= 0.5 ? k.pre
      : dTR !== null ? ((g.ex || 'TIB') === 'TIB' && p.px > 0 && Math.abs(p.px / P - 1) <= 0.15 ? p.px : P) / (1 + dTR / 100) : null;
    if (!(pre > 0)) return { v: null, why: 'chiusura di ieri non disponibile' };
    const lim = ora - min * 60e3;
    // apertura: prima barra con un prezzo diverso dopo un tratto fermo iniziale (prima dell'apertura il prezzo TR resta
    // quello di ieri: 9/12, 08:00-08:50 tutte 39,85, poi 40,27 alle 09:00)
    // riconosciuto sulla giornata intera quando arriva il grafico (qui le barre sono solo delle ultime 2 ore)
    const sal = g.sal !== undefined ? g.sal : intraSalto(A), ap = sal ? sal.t : null;
    let rif = fine(ult) <= lim + step / 2 ? { c: ult.c, t: lim, ult: true } : null; // nessuno scambio negli ultimi N minuti: prezzo fermo
    if (!rif) {
      // prezzi noti a un'ora precisa: chiusura a fine barra; apertura a inizio barra (se c'e); sulla prima barra dopo il
      // tratto fermo il salto e all'apertura del mercato, quindi la sua chiusura vale gia dal suo inizio
      const S = [];
      for (let j = 0; j < A.length; j++) {
        const z = A[j];
        // il prezzo prima del salto vale fino all'istante del salto (escluso), quello dopo da li in poi
        if (j < A.length - 1 || fine(z) <= ora - step) S.push({ t: ap !== null && fine(z) === ap ? ap - 1 : fine(z), tv: fine(z), c: z.c, ord: 2 * j + 1 });
        if (ap !== null && z.x === ap) S.push({ t: z.x, tv: z.x, c: z.c, ord: 2 * j, salto: true }); // apertura TR di questa barra non usata
        else if (z.o > 0) S.push({ t: z.x, tv: z.x, c: z.o, ord: 2 * j });
      }
      // l'ultimo prezzo noto a N minuti fa; a pari distanza il piu recente; mai oltre mezzo passo dopo e mai il prezzo attuale
      for (const s of S) {
        if (s.t > lim + step / 2 || s.t > ora - step / 2) continue;
        const dz = Math.abs(s.t - lim), dr = rif ? Math.abs(rif.t - lim) : Infinity;
        if (!rif || dz < dr || (dz === dr && s.ord > rif.ord)) rif = s;
      }
    }
    if (!rif) return { v: null, why: 'meno di ' + min + ' minuti di scambi oggi' };
    if (!rif.ult && lim - rif.t > Math.max(30 * 60e3, min * 60e3)) return { v: null, why: 'nessuno scambio intorno a ' + min + ' minuti prima' };
    const dOra = (P / pre - 1) * 100, dPrima = (rif.c / pre - 1) * 100;
    const salto = ap !== null && rif.t < ap && ap <= ora ? { t: ap, da: sal.da } : null; // la finestra comprende il salto d'apertura
    return { v: r2(r2(dOra) - r2(dPrima)), P, ora, rif, tRif: rif.ult ? rif.t : rif.tv, fermo: rif.ult ? Math.min(fine(ult), g.t) : null, salto, pre, dOra, dPrima, preTk: !!(k && k.pre > 0 && stessa), ex: g.ex || 'TIB', scaricato: g.t };
  }
  // salto d'apertura: una barra che inizia all'apertura del mercato di riferimento (09:00-09:05 Europa, 15:30-15:35 USA,
  // ora italiana) si muove di almeno lo 0,2% dopo almeno 30 minuti di prezzo quasi fermo (entro lo 0,15%).
  // Dati del 9/12: 08:00-08:50 fermo a 39,85, 09:00 40,27. Una salita a meta giornata dopo un tratto calmo non e un'apertura.
  function intraSalto(D) {
    if (!D || D.length < 3) return null;
    for (let j = 1; j < D.length; j++) {
      const d = new Date(D[j].x), m = d.getHours() * 60 + d.getMinutes();
      if (!((m >= 540 && m <= 545) || (m >= 930 && m <= 935))) continue;
      if (Math.abs(D[j].c / D[j - 1].c - 1) < 2e-3) continue;
      const ref = D[j - 1].c; let i = j - 1;
      while (i > 0 && Math.abs(D[i - 1].c / ref - 1) < 1.5e-3) i--;
      if (D[j].x - D[i].x >= 30 * 60e3) return { t: D[j].x, da: ref };
    }
    return null;
  }
  const intraVal = (r, min) => { const z = intraDati(r, min); return z === undefined ? undefined : z.v; };
  function observedNativeBars(data) {
    const numeric = v => typeof v === 'number' || typeof v === 'string' && v.trim() ? Number(v) : NaN;
    return (Array.isArray(data.aggregates) ? data.aggregates : []).filter(Boolean).map(bar => {
      const x = numeric(bar.time), c = numeric(bar.close), o = numeric(bar.open);
      const hi = numeric(bar.high), lo = numeric(bar.low);
      const hasRange = hi > lo && lo > 0 && c >= lo && c <= hi && (!Number.isFinite(o) || o >= lo && o <= hi);
      const hasMove = o > 0 && o !== c && !Number.isFinite(hi) && !Number.isFinite(lo);
      const counts = [bar.tradeCount, bar.numberOfTrades].map(numeric);
      // A native quote bar can move even on feeds where the volume field is always zero.
      // An unchanged zero-volume bar has no independent evidence of an observation.
      const step = numeric(data.resolution), watermark = numeric(data.lastAggregateEndTime);
      const incomplete = step > 0 && watermark > 0 && x + step > watermark;
      const empty = bar.isSynthetic === true || bar.isCarryForward === true || counts.some(n => n === 0) ||
        (numeric(bar.volume) === 0 && !counts.some(n => n > 0) && !hasRange && !hasMove);
      return {x, c, o, empty, incomplete};
    }).filter(bar => Number.isSafeInteger(bar.x) && bar.x > 0 && Number.isFinite(bar.c) && bar.c > 0).sort((a,b) => a.x - b.x);
  }
  // Un campione recente per classe, solo campi pubblici dei prezzi ricevuti.
  const observedMarketSamples = new Map();
  function observeChartSample(isin, exchange, response, at, unit) {
    const row = rowByIsin.get(isin);
    if (!row || !Array.isArray(response.aggregates) || !response.aggregates.length) return;
    const type = isEtfR(row) ? 'ETF' : 'azione', prior = observedMarketSamples.get(type);
    if (prior && at - prior.retrievedAt < 60000) return;
    const value = v => (typeof v === 'number' || typeof v === 'string' && v.trim()) && Number.isFinite(Number(v)) ? Number(v) : null;
    const bars = response.aggregates.filter(Boolean);
    let zeroVolume = 0, zeroVolumeWithPriceRange = 0, zeroTrades = 0, markedSynthetic = 0;
    for (const bar of bars) {
      if (value(bar.volume) === 0) {
        zeroVolume++;
        const hi = value(bar.high), lo = value(bar.low), o = value(bar.open), c = value(bar.close);
        if (hi !== null && lo !== null && hi > lo || o !== null && c !== null && o !== c) zeroVolumeWithPriceRange++;
      }
      if (value(bar.tradeCount) === 0 || value(bar.numberOfTrades) === 0) zeroTrades++;
      if (bar.isSynthetic === true || bar.isCarryForward === true) markedSynthetic++;
    }
    observedMarketSamples.set(type,{isin,type,exchange,range:'1d',currency:unit.currency,currencyConflict:unit.conflict,
      resolution:value(response.resolution),retrievedAt:at,barCount:bars.length,zeroVolume,zeroVolumeWithPriceRange,zeroTrades,markedSynthetic,
      recentBars:bars.slice(-8).map(bar=>({time:value(bar.time),open:value(bar.open),close:value(bar.close),high:value(bar.high),low:value(bar.low),
        volume:value(bar.volume),tradeCount:value(bar.tradeCount),numberOfTrades:value(bar.numberOfTrades),
        isSynthetic:bar.isSynthetic === true,isCarryForward:bar.isCarryForward === true}))});
  }
  function storeObservedHistory(isin, exchange, response, at, store = observedHistory, metadataTime = at, retry = false) {
    if (!observedPayloadMatches(isin, exchange, response)) return;
    const unit = cryptoCurrencyEvidence([['grafico', response], ['home', observedHome(isin, exchange, metadataTime)]]);
    if (store === observedDayHistory && !retry) observeChartSample(isin, exchange, response, at, unit);
    if (!unit.currency || unit.conflict) {
      if (!unit.conflict && store === observedDayHistory && !retry && Array.isArray(response.aggregates) && response.aggregates.length) {
        if (pendingDayCharts.size >= 128 && !pendingDayCharts.has(isin)) pendingDayCharts.delete(pendingDayCharts.keys().next().value);
        const prior = pendingDayCharts.get(isin);
        if (!prior || at >= prior.at) pendingDayCharts.set(isin, {exchange, response, at});
      }
      return;
    }
    if (store === observedDayHistory && (pendingDayCharts.get(isin)?.at || 0) <= at) pendingDayCharts.delete(isin);
    const bars = observedNativeBars(response), step = Number(response.resolution);
    // Prefer documented resolution. In its absence a repeated native cadence is also observable.
    const gaps = bars.slice(1).map((b,i) => b.x - bars[i].x).filter(n => n > 0 && n <= 900000).sort((a,b) => a - b);
    const cadence = gaps.length >= 2 ? gaps[gaps.length >> 1] : 0;
    const series = observedBarSeries(bars, response.resolution == null ? cadence : step, at, exchange, unit, store === observedHistory ? 3600000 : 900000);
    if (!series) return;
    const previous = store.get(isin);
    if (!previous || series.times.at(-1) >= previous.times.at(-1)) store.set(isin, series);
  }
  // grafico 1 giorno; la borsa usata si ricorda (prima: 3 richieste a ogni giro per chi non ha il grafico su TIB)
  async function intraAggr(isin) {
    const one = (e) => q({ type: 'aggregateHistoryLight', range: '1d', id: isin + '.' + e }, 10000);
    const now = Date.now(), cached = pgQuoteMetadata.get(isin);
    let home = cached && cached.payload && observedHome(isin, cached.payload.exchangeId, now);
    let ex = home?.exchangeId || intraEx.get(isin) || 'TIB';
    let a = await one(ex), fetched = Date.now();
    const evidence = (chart, venue) => observedPayloadMatches(isin, venue, chart) &&
      cryptoCurrencyEvidence([['grafico', chart], ['home', home && home.exchangeId === venue ? home : null]]);
    let unit = evidence(a, ex);
    if ((!unit?.currency || !a?.aggregates?.length) && !home) {
      const response = await q({type:'homeInstrumentExchange', id:isin}, 4000);
      if (response && typeof response.exchangeId === 'string' && response.exchangeId) {
        home = {exchangeId:response.exchangeId, currencyId:response.currencyId, currency:response.currency};
        pgQuoteMetadata.set(isin, {t:Date.now(), payload:home});
        unit = evidence(a, ex);
      }
    }
    const alternative = home && home.exchangeId !== ex ? home.exchangeId : ex !== 'TIB' ? 'TIB' : null;
    if ((!unit?.currency || !a?.aggregates?.length) && alternative) {
      const candidate = await one(alternative), candidateUnit = evidence(candidate, alternative);
      if (candidate?.aggregates?.length && (candidateUnit?.currency || !a?.aggregates?.length)) {
        a = candidate; ex = alternative; unit = candidateUnit; fetched = Date.now();
      }
    }
    if (!a) return null;
    if (unit?.currency && a.aggregates?.length) intraEx.set(isin, ex);
    const out = observedNativeBars(a);
    out.ex = ex;
    out.observedUnit = unit;
    storeObservedHistory(isin, ex, a, fetched, observedDayHistory, Date.now());
    const day = observedDayHistory.get(isin);
    const target = (day?.times.at(-1) || fetched) - 720 * 60000, past = observedHistory.get(isin);
    if (unit && unit.currency && out.length && (!day || day.times[0] > target) &&
        (!past || past.ex !== ex || past.currency !== unit.currency || past.times[0] > target) &&
        fetched - (observedHistoryTried.get(isin) || 0) > 7200000) {
      observedHistoryTried.set(isin, fetched);
      const chart = await q({type: 'aggregateHistoryLight', range: '5d', id: isin + '.' + ex}, 6000);
      storeObservedHistory(isin, ex, chart, Date.now());
    }
    const resolution = Number(a.resolution);
    out.observedStep = a.resolution == null ? null : resolution;
    return out;
  }
  const usaIntra = (st) => !!st && (/^dIn/.test(st.key || '') || activeFilters(st).some(([id]) => /^dIn/.test(id)));
  // Le schede Rialzi possono essere le sole aperte. Gli stessi candidati alimentano
  // gli storici e i fondamentali, con un gruppo a rotazione per ogni singola scheda.
  const riaInputRotation = new WeakMap();
  function riaForecastRows(ast, now) {
    const rows = baseRows(ast);
    if (ast.isUnmounted || !rows.length) return [];
    const size = Math.min(12, rows.length);
    let cursor = riaInputRotation.get(ast);
    if (!cursor || now - cursor.at >= 60000) {
      cursor = { start: cursor ? (cursor.start + cursor.size) % rows.length : 0, size, at: now };
      riaInputRotation.set(ast, cursor);
    }
    const streamed = [], visible = [], rotating = [];
    for (const r of rows) {
      const id = String(r.isin || r.id || '');
      if (pgStreamIds.has(id)) streamed.push(r);
      else if (hot.has(id) && visible.length < 60) visible.push(r);
    }
    for (let j = 0; j < size; j++) rotating.push(rows[(cursor.start + j) % rows.length]);
    return [...new Set([...streamed, ...visible, ...rotating])].filter((r) =>
      ISIN_RE.test(String(r.isin || r.id || '')) && riaOk(ast, r));
  }
  const riaGraphCursor = new WeakMap();
  function riaGraphDiscovery(serve) {
    const found = new Set();
    for (const ast of riaAperte()) {
      if (found.size >= 8) break;
      const rows = baseRows(ast) || [];
      if (!rows.length) continue;
      let cursor = (riaGraphCursor.get(ast) || 0) % rows.length, accepted = 0;
      const limit = Math.min(rows.length, 64);
      for (let scanned = 0; scanned < limit && accepted < 4 && found.size < 8; scanned++) {
        const r = rows[cursor]; cursor = (cursor + 1) % rows.length;
        const id = String(r && (r.isin || r.id) || '');
        if (!ISIN_RE.test(id) || !riaOk(ast, r) || found.has(id) || !serve(id)) continue;
        found.add(id); accepted++;
      }
      riaGraphCursor.set(ast, cursor);
    }
    return [...found];
  }
  async function intraGiro() {
    if (intraBusy || !ws || ws.readyState !== 1 || document.hidden) return 0;
    const now = Date.now(), eta = marketOpen(now) ? 60e3 : 900e3, voglio = new Set(), fuori = new Set();
    const aperto = eta === 60e3, visti = new Set();
    pruneObserved(now);
    const serve = (i, ogni) => {
      visti.add(i);
      const g = intraG.get(i), ko = intraKo.get(i);
      if (g && g.fin && !aperto) return false; // grafico finale della sessione: non cambia fino alla riapertura
      return !(g && now - g.t < ogni) && !(ko && now - ko < Math.max(ogni, 180e3));
    };
    document.querySelectorAll('[role="gridcell"][data-column-id^="dIn"], [role="gridcell"][data-column-id^="rz"], [role="gridcell"][data-column-id^="pgObsRet"]').forEach((c) => {
      const r = c.closest('[data-row-id]'), i = r && r.getAttribute('data-row-id');
      if (i && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(i) && serve(i, eta)) voglio.add(i);
    });
    if (typeof algstoVisibleObservedIds === 'function')
      for (const isin of algstoVisibleObservedIds()) if (serve(isin,eta)) voglio.add(isin);
    for (const i of regChart) if (!voglio.has(i) && serve(i, eta)) voglio.add(i); // primi dell'elenco «Rialzi recenti»
    // tabelle ordinate o filtrate per queste colonne: servono anche le righe fuori schermo (aggiornate ogni 15 minuti)
    for (const ast of astCache) if (usaIntra(state.get(ast))) for (const r of baseRows(ast)) {
      const i = String(r.isin || r.id || '');
      if (!voglio.has(i) && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(i) && serve(i, Math.max(eta, 900e3))) fuori.add(i);
    }
    // memoria: via i grafici non piu guardati da mezz'ora
    for (const [i, g] of intraG) if (now - g.t > 1800e3 && !visti.has(i)) intraG.delete(i);
    for (const [i, t] of intraKo) if (now - t > 900e3) intraKo.delete(i);
    // Reserve capacity for unranked RIA candidates, independently of visible rows.
    const probes = riaGraphDiscovery(i => serve(i, aperto ? 900000 : 3600000));
    const lista = [...new Set([...probes, ...voglio, ...fuori])].slice(0, 40);
    if (!lista.length) return 0;
    intraBusy = true;
    let k = 0, presi = 0;
    const uno = async () => {
      while (k < lista.length && ws && ws.readyState === 1) {
        const i = lista[k++], A = await intraAggr(i).catch(() => null);
        if (A && A.length) {
          const d = []; for (let j = 1; j < A.length; j++) d.push(A[j].x - A[j - 1].x);
          d.sort((x, y) => x - y);
          const step = d.length ? d[d.length >> 1] : 60e3;
          // solo gli scambi della giornata dell'ultimo punto (il grafico 1 giorno puo iniziare dalla sera prima), ultime 2 ore
          const ultimo = new Date(A[A.length - 1].x).toDateString(), da = A[A.length - 1].x - 2 * 3600e3, D = A.filter((z) => new Date(z.x).toDateString() === ultimo);
          const fetched = Date.now();
          const observedStep = A.observedStep ?? (d.length >= 2 ? step : null);
          const observed = observedBarSeries(A, observedStep, fetched, A.ex, A.observedUnit);
          intraG.set(i, { observed, a: D.filter((z) => z.x >= da), sal: intraSalto(D), step: step > 0 && step <= 900e3 ? step : 60e3, t: Date.now(), ex: A.ex, ap: marketOpen(Date.now()), fin: !marketOpen(Date.now()) && !marketOpen(Date.now() - 600e3) });
          intraKo.delete(i); presi++;
          try { regSerie(i, D, step > 0 && step <= 900e3 ? step : 60e3, A.ex, Date.now()); } catch (e) { /* registro */ }
        } else if (A) { intraG.set(i, { a: [], step: 60e3, t: Date.now(), ex: A.ex, ap: marketOpen(Date.now()), fin: false }); presi++; }
        else if (ws && ws.readyState === 1) intraKo.set(i, Date.now()); // collegamento caduto: resta «…» e si riprova al giro dopo
      }
    };
    try { await Promise.all([uno(), uno(), uno()]); } finally { intraBusy = false; }
    if (presi) { perfDirty = true; paintPerf(); observedColumnsChanged(); }
    return presi;
  }
  setInterval(() => { intraGiro().catch(() => { intraBusy = false; }); }, 10e3);
  /* REGISTRO PREZZI E RIALZI RECENTI (utente 9/12/2026: «Registra variazioni giornaliere e salvale in memoria, crea quindi
     elenco nuovo ETF e azioni classificate per maggior rialzo ultimi 15, 30, 60, 90 min, 3 h, 6 h, 9 h, 12 h, 18 h»).
     Solo prezzi Trade Republic. Ogni prezzo TR che l'app riceve (ticker, performance, grafico della giornata) si registra
     con l'ora in cui era valido, una serie per strumento e borsa (borse diverse non si mescolano). A mercato aperto la
     finestra guida chiede ogni 15 minuti il prezzo di tutti gli ETF e delle azioni degli elenchi; la storia mancante
     (oggi e giorni prima, per le 18 ore) si riempie una volta al giorno dal grafico TR (giorni passati: un punto ogni
     15 minuti). Memoria: IndexedDB della pagina (4 giorni) e, sul PC, un file al giorno in TR-Screener-Autorun\prezzi
     (i prezzi visti dal vivo; solo sul PC).
     Rialzo ultimi N = ultimo prezzo contro il prezzo noto piu vicino a N prima (la finestra parte dall'ora dell'ultimo
     prezzo). Nella stessa giornata come le colonne dell'8/12: variazione giornaliera attuale − variazione giornaliera
     di N fa (punti %, sulla chiusura di ieri); a cavallo di una chiusura: variazione % del prezzo. A mercato chiuso le
     finestre finiscono all'ultima chiusura (23:00). Giorni di chiusura della borsa (calendario LS/Amburgo): 1/1,
     Venerdi Santo, Lunedi dell'Angelo, 1/5, 24, 25, 26 e 31/12.
     Revisione del 9/12/2026: se «N prima» cade a mercato chiuso vale la chiusura precedente di Trade Republic (la stessa
     della variazione giornaliera), uguale per tutti gli strumenti; la storia mancante si decide dai buchi delle ultime
     19 ore; dopo le 23:00 un giro di chiusura registra il prezzo finale di ogni strumento. */
  const REG = { ogni: 15 * 60e3, pezzo: 120, conserva: 4 * 86400e3, fresco: 20 * 60e3,
    H: RIA_H };
  const regS = new Map(); // 'ISIN.BORSA' -> { t: [...], p: [...] } in ordine di tempo
  const regExs = new Map(); // isin -> borse con una serie
  const regPre = new Map(); // 'ISIN.BORSA' -> { giorno di borsa: chiusura del giorno prima }
  const regDirty = new Set(), regKo = new Map(), regRiempito = new Map(), regKoC = new Map();
  let regKoCF = 0; // chiusura a cui si riferiscono i tentativi falliti del giro di chiusura
  let regNuovi = [], regBusy = false, regRBusy = false, regUni = { t: 0, m: new Map() }, regGiri = { t: 0, n: 0 }, regNo5d = 0, regSi5d = 0;
  let regChart = new Set(); // strumenti in cima all'elenco con orizzonte corto: grafico TR della giornata (come le colonne)
  const regK = (isin, ex) => isin + '.' + (ex || 'TIB');
  let regAz = null; // { k: '__az', l: [[isin, nome]], t0 }: azioni da seguire, salvate in IndexedDB
  function regAzScrivi() {
    const v = regAz;
    regDb().then((db) => { try { const tx = db.transaction('s', 'readwrite'); tx.objectStore('s').put(v); tx.oncomplete = () => db.close(); tx.onerror = () => db.close(); tx.onabort = () => db.close(); } catch (e) { db.close(); } }).catch(() => { /* senza memoria */ });
  }
  const regCerca = (T, lim) => { let lo = 0, hi = T.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (T[m] <= lim) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
  const regMin = (t) => Math.floor(t / 60e3);
  const regHa = (S, t) => { const j = regCerca(S.t, t), m = regMin(t); return (j >= 0 && regMin(S.t[j]) === m) || (j + 1 < S.t.length && regMin(S.t[j + 1]) === m); };
  // inserisce un prezzo; restituisce true se e un punto nuovo o un prezzo diverso (solo quelli vanno nel file sul PC)
  function regInserisci(k, t, p, quieto) {
    let S = regS.get(k);
    if (!S) {
      S = { t: [], p: [] }; regS.set(k, S);
      const pt = k.lastIndexOf('.'), isin = k.slice(0, pt);
      if (!regExs.has(isin)) regExs.set(isin, new Set());
      regExs.get(isin).add(k.slice(pt + 1));
    }
    const T = S.t;
    let j = T.length, cambia = true;
    while (j > 0 && T[j - 1] > t) j--;
    // un punto per minuto d'orologio: vale l'ultimo prezzo del minuto (letture a meno di 60 secondi in minuti diversi restano due punti)
    if (j > 0 && regMin(T[j - 1]) === regMin(t)) { cambia = S.p[j - 1] !== p; T[j - 1] = t; S.p[j - 1] = p; }
    else if (j < T.length && regMin(T[j]) === regMin(t)) cambia = false; // nello stesso minuto c'e gia un prezzo piu recente
    else { T.splice(j, 0, t); S.p.splice(j, 0, p); }
    // via i dati di oltre 4 giorni, tenendo l'ultimo prima del limite (fine settimana)
    const lim = Date.now() - REG.conserva;
    let c = 0; while (c + 1 < T.length && T[c + 1] < lim) c++;
    if (c) { T.splice(0, c); S.p.splice(0, c); }
    if (!quieto && cambia) regDirty.add(k);
    return cambia;
  }
  // ora di Berlino (borsa TR 07:30-23:00, lunedi-venerdi, festivi esclusi) senza Intl a ogni chiamata: scarto orario per giorno
  const berOffC = new Map();
  let berFmt = null;
  function berOff(t) {
    const g = Math.floor(t / 864e5);
    if (berOffC.has(g)) return berOffC.get(g);
    let off = 3600e3;
    try {
      if (!berFmt) berFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
      const p = Object.fromEntries(berFmt.formatToParts(new Date(g * 864e5 + 12 * 3600e3)).map((x) => [x.type, x.value]));
      off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - (g * 864e5 + 12 * 3600e3);
    } catch (e) { /* CET */ }
    berOffC.set(g, off);
    return off;
  }
  const berGiorno = (t) => Math.floor((t + berOff(t)) / 864e5);
  // giorno di borsa aperta (g = giorni dal 1970 a Berlino): lunedi-venerdi, esclusi i giorni di chiusura
  const pasquaC = new Map();
  function borsaAperta(g) {
    const d = new Date(g * 864e5), wd = d.getUTCDay();
    if (wd < 1 || wd > 5) return false;
    const y = d.getUTCFullYear(), md = (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    if (md === 101 || md === 501 || md === 1224 || md === 1225 || md === 1226 || md === 1231) return false;
    if (!pasquaC.has(y)) { // Pasqua (calendario gregoriano)
      const a = y % 19, b = Math.floor(y / 100), c = y % 100, dd = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), gg = Math.floor((b - f + 1) / 3), h = (19 * a + b - dd - gg + 15) % 30,
        i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mese = Math.floor((h + l - 7 * m + 114) / 31), giorno = ((h + l - 7 * m + 114) % 31) + 1;
      pasquaC.set(y, Math.floor(Date.UTC(y, mese - 1, giorno) / 864e5));
    }
    const pq = pasquaC.get(y);
    return g !== pq - 2 && g !== pq + 1;
  }
  const regAperto = (t) => { const A = t + berOff(t), g = Math.floor(A / 864e5), m = (A - g * 864e5) / 60e3; return borsaAperta(g) && m >= 450 && m < 1380; };
  // tempo di mercato aperto (ms) fra a e b
  function apertoMs(a, b) {
    if (!(b > a)) return 0;
    const A = a + berOff(a), B = b + berOff(b);
    let tot = 0;
    for (let g = Math.floor(A / 864e5); g <= Math.floor(B / 864e5); g++) {
      if (!borsaAperta(g)) continue;
      const os = g * 864e5 + 450 * 60e3, oe = g * 864e5 + 1380 * 60e3;
      tot += Math.max(0, Math.min(B, oe) - Math.max(A, os));
    }
    return tot;
  }
  const apertoTra = (a, b) => apertoMs(a, b) > 0;
  // fine dell'ultima sessione (a mercato chiuso le finestre finiscono li)
  function ultimaChiusura(ora) {
    const A = ora + berOff(ora);
    for (let g = Math.floor(A / 864e5); g > Math.floor(A / 864e5) - 12; g--) {
      if (!borsaAperta(g)) continue;
      const oe = g * 864e5 + 1380 * 60e3;
      if (oe <= A) return oe - berOff(oe);
    }
    return ora;
  }
  // un prezzo TR appena ricevuto: a mercato aperto vale adesso; a mercato chiuso e il prezzo dell'ultima chiusura
  const regPrePota = (o) => { const gg = Object.keys(o); if (gg.length > 6) for (const x of gg.map(Number).sort((a, b) => a - b).slice(0, gg.length - 6)) delete o[x]; };
  function regPrezzo(isin, px, ex, pre, t) {
    if (!ISIN_RE.test(String(isin || '')) || !(px > 0) || /^XF000/.test(isin)) return;
    const ora = Date.now(), tt = t > 0 && t <= ora + 6e4 ? t : regAperto(ora) ? ora : ultimaChiusura(ora), k = regK(isin, ex);
    const nuovo = regInserisci(k, tt, px);
    if (pre > 0) { // chiusura di ieri della stessa borsa, per giorno di borsa (al massimo gli ultimi 6)
      let o = regPre.get(k); if (!o) { o = {}; regPre.set(k, o); }
      const g = berGiorno(tt);
      // a mercato chiuso non si sostituisce la chiusura di ieri letta durante la sessione
      if (o[g] !== pre && (regAperto(ora) || !(o[g] > 0))) { o[g] = pre; regDirty.add(k); regPrePota(o); }
    }
    if (nuovo && regNuovi.length < 60000) regNuovi.push([k, tt, px]);
  }
  const regPreDi = (isin, ex, g) => { const o = regPre.get(regK(isin, ex)); return o && o[g] > 0 ? o[g] : null; };
  // barre di un grafico TR: la chiusura vale alla fine della barra; l'ultima (in corso) all'ora dello scaricamento.
  // rado = storia dei giorni passati: un punto ogni 15 minuti (l'ultima chiusura del quarto d'ora), non va nel file sul PC
  function regSerie(isin, bars, step, ex, tScar, rado) {
    if (!ISIN_RE.test(String(isin || '')) || !Array.isArray(bars) || /^XF000/.test(isin)) return;
    const k = regK(isin, ex), oggi = berGiorno(tScar);
    for (let j = 0; j < bars.length; j++) {
      const z = bars[j]; if (!(z.c > 0) || !(z.x > 0)) continue;
      const fine = z.x + step, t = j === bars.length - 1 ? Math.min(fine, tScar) : fine;
      if (t > tScar + 6e4) continue;
      if (rado && berGiorno(t) !== oggi && j < bars.length - 1 && Math.floor((bars[j + 1].x + step - 1) / 900e3) === Math.floor((fine - 1) / 900e3)) continue;
      const nuovo = regInserisci(k, t, z.c);
      if (nuovo && !rado && regNuovi.length < 60000) {
        // la barra in corso si rilegge a ogni scaricamento: nel file sul PC va solo se il prezzo e cambiato
        if (j === bars.length - 1) { const S9 = regS.get(k), q9 = S9 ? regCerca(S9.t, t) : -1; if (q9 > 0 && S9.p[q9 - 1] === z.c) continue; }
        regNuovi.push([k, t, z.c]);
      }
    }
  }
  // serie di uno strumento, la piu aggiornata per prima (stessa borsa per adesso e per N fa)
  function regSerieTutte(isin) {
    const E = regExs.get(isin);
    if (!E) return [];
    const o = [];
    for (const ex of E) { const S = regS.get(regK(isin, ex)); if (S && S.t.length) o.push({ S, ex }); }
    if (o.length > 1) o.sort((a, b) => b.S.t[b.S.t.length - 1] - a.S.t[a.S.t.length - 1]);
    return o;
  }
  const regSerieDi = (isin) => regSerieTutte(isin)[0] || null;
  const REG_ND = { v: null };
  // breve = senza il testo del motivo (classifiche: serve solo il valore)
  function regRialzo(isin, min, ora, breve) {
    if (RIA_OBSERVED.has(min)) {
      const observation = observedIntraday({isin}, min, ora);
      return observation.v === null ? observation : { ...observation, modo: 'rendimento_osservato', fonte: observation.source };
    }
    const nd = (f) => (breve ? REG_ND : { v: null, why: f() });
    const aperto = regAperto(ora), fine = aperto ? ora : ultimaChiusura(ora);
    // orizzonti fino a 90 minuti con un grafico TR della giornata appena scaricato: lo stesso calcolo delle colonne
    const g = min <= 90 ? intraG.get(isin) : null;
    if (g && (aperto ? ora - g.t < 3 * 60e3 : g.t >= fine)) {
      const z = intraDati(rowByIsin.get(isin) || { isin }, min);
      if (z && z.v !== null && z.v !== undefined && z.ora <= fine + 60e3 && fine - z.ora <= (aperto ? 3 * 60e3 : REG.fresco))
        return { v: z.v, pNow: z.P, tNow: z.ora, pThen: z.rif.c, tThen: z.tRif, modo: 'punti', fonte: 'grafico TR della giornata', ex: z.ex, salto: !!z.salto };
    }
    const L = regSerieTutte(isin);
    if (!L.length) return nd(() => 'nessun prezzo registrato');
    let primo = null;
    for (const { S, ex } of L) {
      const r = regRialzoSerie(isin, S, ex, min, ora, aperto, fine, breve);
      if (r.v !== null && !r.senzaPre) return r; // senza la chiusura di ieri di questa borsa si prova la serie successiva
      if (!primo || (primo.v === null && r.v !== null)) primo = r;
    }
    return primo;
  }
  function regRialzoSerie(isin, S, ex, min, ora, aperto, fine, breve) {
    const nd = (f) => (breve ? REG_ND : { v: null, why: f() });
    const iN = regCerca(S.t, fine);
    if (iN < 0) return nd(() => 'nessun prezzo registrato prima delle ' + oraTxt(fine));
    const tNow = S.t[iN], pNow = S.p[iN], W = min * 60e3;
    if (aperto && ora - tNow > REG.fresco) return nd(() => 'ultimo prezzo delle ' + oraTxt(tNow) + ' (in aggiornamento)');
    if (!aperto && apertoTra(tNow + REG.fresco, fine)) return nd(() => 'nessun prezzo registrato alla chiusura');
    // la finestra parte dall'ora dell'ultimo prezzo; il lato si decide una volta sola dall'istante nominale «N prima»,
    // uguale per tutti gli strumenti (revisione 9/12/2026):
    //  - N prima a mercato chiuso (notte, fine settimana): vale la chiusura precedente, cioe la chiusura di ieri di Trade
    //    Republic (la stessa della variazione giornaliera); senza quella, l'ultimo prezzo registrato prima della chiusura;
    //  - N prima a mercato aperto: il prezzo registrato piu vicino della stessa sessione (prima, oppure subito dopo se la
    //    finestra resta almeno il 60% di N). Oltre la tolleranza: n.d.
    const lim = tNow - W, tol = Math.max(10 * 60e3, W * 0.25), gN = berGiorno(tNow), preN = regPreDi(isin, ex, gN), preOk = preN > 0 && Math.abs(preN / pNow - 1) <= 0.5;
    let i0 = regCerca(S.t, lim);
    if (i0 >= iN) i0 = iN - 1;
    if (!regAperto(lim)) {
      const uc = ultimaChiusura(lim);
      if (preOk && uc < tNow && apertoMs(lim, gN * 864e5 - berOff(tNow)) === 0) return { v: r2((pNow / preN - 1) * 100), pNow, tNow, pThen: preN, tThen: uc, modo: 'chiusura', fonte: 'prezzi TR registrati e chiusura precedente di Trade Republic', ex, pre: preN };
      if (i0 >= 0 && apertoMs(S.t[i0], lim) <= tol) return { v: r2((pNow / S.p[i0] - 1) * 100), pNow, tNow, pThen: S.p[i0], tThen: S.t[i0], modo: '%', fonte: 'prezzi TR registrati', ex, cavallo: true };
      return nd(() => 'chiusura precedente non ancora registrata');
    }
    const gL = berGiorno(lim);
    const dP = i0 >= 0 && berGiorno(S.t[i0]) === gL ? lim - S.t[i0] : Infinity, prima = dP <= tol ? i0 : -1;
    const dopo = i0 + 1 < iN && S.t[i0 + 1] - lim <= Math.min(tol, W * 0.4) ? i0 + 1 : -1;
    const iT = prima >= 0 && dopo >= 0 ? (S.t[dopo] - lim < dP ? dopo : prima) : prima >= 0 ? prima : dopo;
    if (iT < 0) return nd(() => (i0 < 0 ? 'prezzi registrati solo da ' + tpGiorno.format(S.t[0]) : 'nessun prezzo registrato intorno a ' + REG.H.find((h) => h[0] === min)[1] + ' prima'));
    const tThen = S.t[iT], pThen = S.p[iT];
    // sessioni diverse: variazione % del prezzo; stessa giornata di borsa: punti % sulla chiusura di ieri (come le colonne)
    if (berGiorno(tThen) !== gN) return { v: r2((pNow / pThen - 1) * 100), pNow, tNow, pThen, tThen, modo: '%', fonte: 'prezzi TR registrati', ex, cavallo: true };
    if (preOk) return { v: r2(r2((pNow / preN - 1) * 100) - r2((pThen / preN - 1) * 100)), pNow, tNow, pThen, tThen, modo: 'punti', fonte: 'prezzi TR registrati', ex, pre: preN };
    return { v: r2((pNow / pThen - 1) * 100), pNow, tNow, pThen, tThen, modo: '%', fonte: 'prezzi TR registrati', ex, senzaPre: true };
  }
  // strumenti seguiti: tutti gli ETF di Trade Republic e le azioni degli elenchi caricati
  function regUniverso(ora) {
    if (ora - regUni.t < 5 * 60e3 && regUni.m.size) return regUni.m;
    const m = new Map();
    if (etfC && Array.isArray(etfC.rows)) for (const r of etfC.rows) { const i = String(r.isin || r.id || ''); if (ISIN_RE.test(i)) m.set(i, { n: String(r.name || i), tipo: 'E', lev: isLev(r) }); }
    const az = (r) => { const i = String((r && (r.isin || r.id)) || ''); if (ISIN_RE.test(i) && !isEtfR(r) && !m.has(i)) m.set(i, { n: String(r.name || r['core.shortName'] || i), tipo: 'A', lev: false }); };
    // elenchi completi delle sole schede «rialzi recenti» (uno screener senza filtri porterebbe migliaia di titoli fermi)
    for (const [k9, e] of fullC) if (isRiaId(k9.split('|')[0])) for (const r of (e && e.items) || []) az(r);
    for (const e of selUniM.values()) for (const r of (e && e.items) || []) az(r);
    for (const r of estItems || []) az(r);
    // le azioni viste restano seguite per 7 giorni anche con la scheda azioni chiusa (elenco nella memoria del browser)
    const az9 = [];
    for (const [i, u] of m) if (u.tipo === 'A') az9.push([i, String(u.n).slice(0, 40)]);
    if (az9.length >= 100 && (!regAz || ora - regAz.t0 > 6 * 3600e3 || Math.abs(az9.length - regAz.l.length) > 0.05 * regAz.l.length)) { regAz = { k: '__az', l: az9, t0: ora }; regAzScrivi(); }
    if (regAz && ora - regAz.t0 < 7 * 86400e3) for (const [i, n] of regAz.l) if (ISIN_RE.test(String(i)) && !m.has(i)) m.set(i, { n: String(n || i), tipo: 'A', lev: false });
    if (m.size) regUni = { t: ora, m };
    return regUni.m;
  }
  // giro della finestra guida: prezzo TR di chi non ne ha uno da 15 minuti (i piu vecchi prima)
  async function regGiro() {
    const ora = Date.now();
    if (regBusy || !isLeader || /iPhone|iPad|Android/i.test(navigator.userAgent) || /^\/login/.test(location.pathname) || !ws || ws.readyState !== 1) return;
    const aperto = regAperto(ora), fine = aperto ? ora : ultimaChiusura(ora);
    if (!aperto && regKoCF !== fine) { regKoC.clear(); regKoCF = fine; }
    const U = regUniverso(ora), scad = [];
    for (const i of U.keys()) {
      const x = regSerieDi(i), ult = x ? x.S.t[x.S.t.length - 1] : 0;
      if (ora - (regKo.get(i) || 0) < 5 * 60e3) continue;
      if (aperto) { if (ora - ult >= REG.ogni - 30e3) scad.push([ult, i]); }
      // mercato chiuso: giro di chiusura, finche ogni strumento ha il prezzo dell'ultima chiusura (al massimo 3 tentativi a testa)
      else if (ult < fine && (regKoC.get(i) || 0) < 3) scad.push([ult, i]);
    }
    if (!scad.length) return;
    scad.sort((a, b) => a[0] - b[0]);
    // capienza del giro secondo la coda: tutti gli strumenti seguiti entro i 15 minuti
    const pezzo = Math.min(400, Math.max(REG.pezzo, Math.ceil(U.size / 40))), nW = pezzo > 200 ? 8 : 5;
    // la chiusura di ieri letta a mercato chiuso vale solo la sera stessa (dopo mezzanotte il ticker puo gia riferirsi al giorno nuovo)
    const preVale = aperto || berGiorno(ora) === berGiorno(fine);
    const lista = scad.slice(0, pezzo).map((z) => z[1]);
    regBusy = true;
    let k = 0, presi = 0;
    const uno = async () => {
      while (k < lista.length && ws && ws.readyState === 1) {
        const i = lista[k++];
        let ex = pgStreamVenue(i, ora), tk = await q({ type: 'ticker', id: i + '.' + ex }, 4000);
        if (!tk && !tkEx.has(i)) {
          const he = await q({ type: 'homeInstrumentExchange', id: i }, 4000), e2 = he && he.exchangeId;
          if (e2) { tkEx.set(i, e2); if (e2 !== 'TIB') { ex = e2; tk = await q({ type: 'ticker', id: i + '.' + e2 }, 4000); } }
        }
        if (tk && tk.last) recordObservedTick(i, tk, ex, Date.now());
        if (tk?.bid && tk.ask && cryptoResponseExchange(tk, ex)) {
          const receivedAt = Date.now(), home = observedHome(i, ex, receivedAt);
          const unit = cryptoCurrencyEvidence([['bid',tk.bid], ['ask',tk.ask], ['ticker',tk], ['home',home]]);
          if (unit.currency) recordObservedMid(i, tk, ex, unit.currency, Number(tk.bid.price), Number(tk.ask.price),
            Number(tk.bid.time), Number(tk.ask.time), receivedAt);
        }
        const px = tk && tk.last ? parseFloat(tk.last.price) : NaN, pre = tk && tk.pre ? parseFloat(tk.pre.price) : NaN;
        if (px > 0) { regPrezzo(i, px, ex, pre > 0 && preVale ? pre : null); presi++; regKo.delete(i); }
        else { regKo.set(i, Date.now()); if (!aperto) regKoC.set(i, (regKoC.get(i) || 0) + 1); }
      }
    };
    try { await Promise.all(Array.from({ length: nW }, uno)); } finally { regBusy = false; }
    regGiri = { t: Date.now(), n: presi, chiesti: lista.length, coda: scad.length };
  }
  setInterval(() => { regGiro().catch(() => { regBusy = false; }); }, 20e3);
  // storia mancante dal grafico TR (una volta al giorno per strumento): 5 giorni se Trade Republic li da, altrimenti oggi
  // buchi di mercato aperto senza prezzi nelle ultime 19 ore: 1 = oggi (oltre 35 minuti; grafico della giornata),
  // 2 = giorni prima (oltre 70 minuti; grafico dei 5 giorni), 3 = tutti e due
  function regBuchi(S, ora) {
    const fine = regAperto(ora) ? ora : ultimaChiusura(ora), da = fine - 19 * 3600e3, T = S.t, inizioOggi = berGiorno(fine) * 864e5 - berOff(fine);
    const j = regCerca(T, da);
    let prev = j >= 0 ? Math.max(T[j], da) : da, b = 0;
    for (let k = j + 1; k <= T.length && b !== 3; k++) {
      const next = k < T.length ? Math.min(T[k], fine) : fine;
      if (next > prev) {
        if (apertoMs(Math.max(prev, inizioOggi), next) > 35 * 60e3) b |= 1;
        if (apertoMs(prev, Math.min(next, inizioOggi)) > 70 * 60e3) b |= 2;
      }
      if (next >= fine) break;
      prev = next;
    }
    return b;
  }
  async function regRiempi() {
    const ora = Date.now();
    if (regRBusy || regBusy || !isLeader || /iPhone|iPad|Android/i.test(navigator.userAgent) || /^\/login/.test(location.pathname) || !ws || ws.readyState !== 1) return;
    const U = regUniverso(ora), lista = [];
    for (const i of U.keys()) {
      // gia guardato: si riguarda dopo 2 ore (dopo 10 minuti se Trade Republic non aveva risposto)
      const f = regRiempito.get(i);
      if (f && ora - f.t < (f.ko ? 10 * 60e3 : 2 * 3600e3) && ora >= f.t) continue;
      const x = regSerieDi(i), b = x ? regBuchi(x.S, ora) : 3;
      if (!b) { regRiempito.set(i, { t: ora }); continue; }
      lista.push([i, b]);
      if (lista.length >= 20) break;
    }
    if (!lista.length) return;
    regRBusy = true;
    let k = 0;
    const ok = (z) => !!z && Array.isArray(z.aggregates) && z.aggregates.length >= 4;
    const metti = (i, ex, a) => {
      const B = a.aggregates.map((z) => ({ x: Number(z.time), c: parseFloat(z.close) })).filter((z) => z.c > 0 && z.x > 0).sort((u, w) => u.x - w.x);
      const d = []; for (let j = 1; j < B.length; j++) d.push(B[j].x - B[j - 1].x);
      d.sort((u, w) => u - w);
      const step = d.length ? d[d.length >> 1] : 60e3, n = Date.now();
      // l'ultima barra di una sessione finita vale alla sua fine, non all'ora dello scaricamento
      regSerie(i, B, step > 0 && step <= 3600e3 ? step : 60e3, ex, regAperto(n) ? n : ultimaChiusura(n), true);
    };
    const uno = async () => {
      while (k < lista.length && ws && ws.readyState === 1) {
        const [i, b] = lista[k++], metadata = pgQuoteMetadata.get(i);
        const home = metadata?.payload && observedHome(i, metadata.payload.exchangeId, ora);
        const ex = home?.exchangeId || intraEx.get(i) || tkEx.get(i) || 'TIB';
        let risposta = false, preso = false;
        if ((b & 2) && (regNo5d < 8 || regSi5d > 0)) {
          const a = await q({ type: 'aggregateHistoryLight', range: '5d', id: i + '.' + ex }, 10000);
          if (a) risposta = true;
          if (ok(a)) { regSi5d++; metti(i, ex, a); storeObservedHistory(i, ex, a, Date.now()); preso = true; } else if (a) regNo5d++;
        }
        if ((b & 1) || !preso) {
          const a = await q({ type: 'aggregateHistoryLight', range: '1d', id: i + '.' + ex }, 10000);
          if (a) risposta = true;
          if (ok(a)) {
            metti(i, ex, a);
            storeObservedHistory(i, ex, a, Date.now(), observedDayHistory);
          }
        }
        regRiempito.set(i, risposta ? { t: Date.now() } : { t: Date.now(), ko: true });
      }
    };
    try { await Promise.all([uno(), uno()]); } finally { regRBusy = false; }
  }
  setInterval(() => { regRiempi().catch(() => { regRBusy = false; }); }, 15e3);
  // memoria del browser (IndexedDB): carica all'avvio, salva ogni minuto unendo con quel che c'e (altre finestre)
  function regDb() {
    return new Promise((res, rej) => {
      const o = indexedDB.open('trsort-prezzi', 1);
      o.onupgradeneeded = () => { o.result.createObjectStore('s', { keyPath: 'k' }); };
      o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error);
    });
  }
  const regPreUnisci = (k, pr) => {
    if (!pr || typeof pr !== 'object') return;
    if ('g' in pr || 'pre' in pr) return; // formato della prima versione (per ISIN, non per borsa): si rilegge dal ticker
    let o = regPre.get(k);
    for (const g of Object.keys(pr)) if (pr[g] > 0 && /^\d+$/.test(g)) { if (!o) { o = {}; regPre.set(k, o); } if (!(o[g] > 0)) o[g] = pr[g]; }
    if (o) regPrePota(o);
  };
  // carica (e unisce) la memoria del browser: all'avvio e, nelle finestre che non guidano, ogni 2 minuti col pannello aperto
  async function regCarica() {
    try {
      const db = await regDb();
      await new Promise((res) => {
        const c = db.transaction('s').objectStore('s').openCursor();
        c.onsuccess = () => {
          const cur = c.result; if (!cur) return res();
          const v = cur.value;
          if (v && v.k === '__az') { if (Array.isArray(v.l) && v.t0 > 0 && (!regAz || v.t0 > regAz.t0)) { regAz = { k: '__az', l: v.l.filter((x) => Array.isArray(x) && typeof x[0] === 'string').slice(0, 6000), t0: v.t0 }; regUni.t = 0; } }
          else if (v && typeof v.k === 'string' && Array.isArray(v.t) && Array.isArray(v.p)) { const S = regS.get(v.k); for (let j = 0; j < v.t.length; j++) if (v.p[j] > 0 && (!S || !regHa(S, v.t[j]))) regInserisci(v.k, v.t[j], v.p[j], true); regPreUnisci(v.k, v.pre); }
          cur.continue();
        };
        c.onerror = () => res();
      });
      db.close();
    } catch (e) { /* senza memoria: si registra da adesso */ }
  }
  let regPronto = false, regCaricaT = 0, regEraGuida = false;
  const regCarica1 = () => { regCaricaT = Date.now(); return regCarica().then(() => { regPronto = true; }, () => { regPronto = true; }); };
  regCarica1();
  setInterval(() => {
    if (isLeader && !regEraGuida && Date.now() - regCaricaT > 60e3) { regPronto = false; regCarica1(); }
    regEraGuida = isLeader;
  }, 5e3);
  setInterval(() => { if (!isLeader && riaAperte().length) regCarica().catch(() => { /* al prossimo giro */ }); }, 120e3);
  async function regSalva() {
    if (!regDirty.size) return;
    const chiavi = [...regDirty]; regDirty.clear();
    try {
      const db = await regDb();
      await new Promise((res) => {
        const tx = db.transaction('s', 'readwrite'), st = tx.objectStore('s');
        for (const k of chiavi) {
          const g = st.get(k);
          g.onsuccess = () => {
            const v = g.result, S = regS.get(k);
            if (!S) return;
            if (v && Array.isArray(v.t)) for (let j = 0; j < v.t.length; j++) if (v.p[j] > 0 && !regHa(S, v.t[j])) regInserisci(k, v.t[j], v.p[j], true);
            if (v) regPreUnisci(k, v.pre);
            st.put({ k, t: S.t.slice(), p: S.p.slice(), pre: regPre.get(k) || null });
          };
        }
        tx.oncomplete = () => res(); tx.onerror = () => res(); tx.onabort = () => res();
      });
      db.close();
    } catch (e) { for (const k of chiavi) regDirty.add(k); }
  }
  setInterval(() => { regSalva().catch(() => { /* al prossimo giro */ }); }, 60e3);
  addEventListener('pagehide', () => { regSalva().catch(() => { /* niente */ }); });
  // classifiche (ETF, azioni) per ogni orizzonte
  function regClassifica(tipo, min, ora, lev, quanti) {
    const U = regUniverso(ora), o = [];
    let calcolati = 0, nd = 0;
    for (const [i, u] of U) {
      if (u.tipo !== tipo || (tipo === 'E' && u.lev && !lev)) continue;
      const z = regRialzo(i, min, ora, true);
      if (z.v === null || z.v === undefined) { nd++; continue; }
      calcolati++;
      o.push([z.v, i, u, z]);
    }
    o.sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    return { righe: o.slice(0, quanti || 30), calcolati, nd };
  }
  // file sul PC (ogni 2 minuti): prezzi nuovi di ogni finestra; variazioni giornaliere e classifiche solo dalla finestra guida
  let regPcT = 0, regPcBusy = false;
  async function regAlPc() {
    const ora = Date.now();
    if (regPcBusy || /iPhone|iPad|Android/i.test(navigator.userAgent) || /^\/login/.test(location.pathname) || (ora - regPcT < 120e3 && regNuovi.length < 30000) || (isLeader && !regPronto)) return;
    regPcT = ora;
    const c = regNuovi.slice(0, 40000); regNuovi = regNuovi.slice(40000);
    if (!isLeader) { if (c.length) { try { window.postMessage({ __trsortPrezzi: { t: ora, c } }, location.origin); } catch (e) { /* pagina chiusa */ } } return; }
    regPcBusy = true;
    try {
      const classifiche = {};
      for (const tipo of ['E', 'A']) for (const [min, lab] of REG.H) {
        const x = regClassifica(tipo, min, ora, false, 30);
        classifiche[(tipo === 'E' ? 'ETF' : 'Azioni') + ' ' + lab] = { calcolati: x.calcolati, nd: x.nd, prime: x.righe.map(([v, i, u, z]) => [i, String(u.n).slice(0, 40), v, z.pNow, z.tNow, z.pThen, z.tThen, z.modo, z.ex]) };
        await respiro();
      }
      // variazione giornaliera TR dell'ultima giornata di borsa: prezzo, chiusura del giorno prima, ora, borsa
      const vg = {}, gS = berGiorno(regAperto(ora) ? ora : ultimaChiusura(ora));
      for (const i of regUniverso(ora).keys()) {
        const x = regSerieDi(i); if (!x) continue;
        const n = x.S.t.length - 1, pre = berGiorno(x.S.t[n]) === gS ? regPreDi(i, x.ex, gS) : null;
        if (pre > 0) vg[i] = [x.S.p[n], pre, x.S.t[n], x.ex];
      }
      try { window.postMessage({ __trsortPrezzi: { t: ora, c, vg, classifiche, aperto: regAperto(ora) } }, location.origin); } catch (e) { /* pagina chiusa */ }
    } finally { regPcBusy = false; }
  }
  setInterval(() => { regAlPc().catch(() => { regPcBusy = false; }); }, 30e3);
  window.__trsortRialzi = (tipo, min) => regClassifica(tipo || 'E', min || 60, Date.now(), false, 30);

  // volatilita annua dello strumento: la stessa che usa il netto atteso (storico 1 anno di Trade Republic quando c'e)
  const volAnnua = (r) => { if (!r) return undefined; const x = m2In(r); return x && x.sig > 0 ? r2(x.sig * 100) : null; };
  function paintVol(c, pc, row) {
    let s = c.querySelector('.trsort-pv');
    if (!s) { s = document.createElement('span'); s.className = 'trsort-pv'; c.appendChild(s); }
    const x = row ? m2In(row) : null, v = x && x.sig > 0 ? x.sig * 100 : null, tipica = !!x && x.sigSrc === 'valore tipico della categoria';
    const txt = !row ? '…' : v === null ? 'n.d.' : (tipica ? '≈ ' : '') + String(Math.round(v * 10) / 10).replace('.', ',') + '%';
    let tip = !row ? 'Volatilità: in caricamento' : v === null ? 'Volatilità non disponibile' :
      'Volatilità annua del prezzo: ' + String(Math.round(v * 10) / 10).replace('.', ',') + '% (' + x.sigSrc + ')' +
      '\nIn un giorno tipico il prezzo si muove di circa ±' + String(Math.round(v / Math.sqrt(252) * 100) / 100).replace('.', ',') + '%, cioè ' + euroTxt(v / Math.sqrt(252)).replace(/^[+−-]\s*/, '± ') + ' su 10.000 €.' +
      (tipica ? '\n≈ = lo storico di Trade Republic di questo strumento non è ancora stato scaricato: valore tipico della categoria (si aggiorna da solo).' : '') +
      '\nPiù è alta, più il rialzo recente può essere un movimento normale e non un segnale.' +
      '\nMisura il passato, non è una previsione.';
    if (s.textContent !== txt) s.textContent = txt;
    const col = v === null ? '' : v >= 40 ? '#d32f2f' : v >= 25 ? '#b86e00' : '';
    if (s.style.color !== col) s.style.color = col;
    tip = entro(tip);
    if (c.title !== tip) c.title = tip;
  }
  // rialzo dell'orizzonte per le schede «rialzi recenti»: memoria di 15 secondi (ordinamento e celle chiedono lo stesso valore)
  const riaMemo = new Map();
  let riaMemoT = 0;
  function riaZ(r, min) {
    const i = String((r && (r.isin || r.id)) || '');
    if (!i) return undefined;
    const ora = Date.now();
    if (ora - riaMemoT > 15e3 || ora < riaMemoT) { riaMemo.clear(); riaMemoT = ora; }
    if (RIA_OBSERVED.has(min)) return observedIntraday(r, min, ora);
    const k = i + '|' + min;
    let z = riaMemo.get(k);
    if (z === undefined) { z = regRialzo(i, min, ora); riaMemo.set(k, z); }
    return z;
  }
  const riaVal = (r, min) => {
    const z = riaZ(r, min);
    if (z && z.expiresAt) trackObservedExpiry(z.expiresAt);
    return z ? (z.v === undefined ? null : z.v) : undefined;
  };
  const riaRankVal = (r, min, mode = riaObservationMode) => {
    if (!RIA_OBSERVED.has(min) || mode === 'live') return riaVal(r, min);
    const result = riaZ(r, min);
    const sample = Number.isFinite(result?.v) ? result : result?.delayed || result?.lastVerified;
    if (sample?.expiresAt) trackObservedExpiry(sample.expiresAt);
    return Number.isFinite(sample?.v) ? sample.v : null;
  };
  const observedPriceFormat = new Intl.NumberFormat('it-IT', { maximumSignificantDigits: 9 });
  const observedTimeFormat = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const observedDateTimeFormat = new Intl.DateTimeFormat('it-IT', {timeZone:'Europe/Rome', day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit'});
  function paintObservedReturn(cell, row, minutes, rankMode) {
    const liveReturn = observedIntraday(row, minutes);
    const live = Number.isFinite(liveReturn.v);
    const delayed = !live && rankMode !== 'live' && liveReturn.delayed;
    const verified = !live && rankMode !== 'live' && !delayed && liveReturn.lastVerified;
    const observation = delayed || verified || liveReturn;
    let span = cell.querySelector('.trsort-pv');
    if (!span) {
      span = document.createElement('span');
      span.className = 'trsort-pv';
      cell.replaceChildren(span);
    }
    const available = Number.isFinite(observation.v);
    const pct = available ? fmtN(observation.v) + '%' : 'n.d.';
    const text = verified ? pct + ' · ult. ' + observedDateTimeFormat.format(observation.tNow).replace(/\/\d{4}/, '').slice(0,-3) :
      delayed ? pct + ' · rit. ' + observedTimeFormat.format(observation.tNow).slice(0,5) :
      live && rankMode === 'verified' ? pct + ' · ' + observedTimeFormat.format(observation.tNow).slice(0,5) : pct;
    const color = !available || observation.v === 0 ? '' : observation.v > 0 ? '#138a43' : '#d32f2f';
    let title = observation.why || 'Prezzi insufficienti per questo intervallo.';
    if (available) {
      trackObservedExpiry(observation.expiresAt);
      const price = (p) => observedPriceFormat.format(p) + (observation.currency ? ' ' + observation.currency : '');
      const clock = minutes === 720 || verified ? observedDateTimeFormat : observedTimeFormat;
      const timed = (t, p) => clock.format(t) + ' · ' + price(p);
      title = 'Variazione di prezzo osservata ' + (minutes === 720 ? 'nelle ultime 12 ore di calendario' : 'negli ultimi ' + minutes + ' minuti') +
        '\nDal prezzo delle ' + timed(observation.tThen, observation.pThen) +
        '\nal prezzo delle ' + timed(observation.tNow, observation.pNow) +
        '\nIntervallo effettivo ' + ((observation.tNow - observation.tThen) / 60000).toFixed(2).replace('.', ',') + ' min su ' + minutes + ' richiesti.' +
        '\n(prezzo finale / prezzo iniziale − 1) × 100 = ' + pct +
        (delayed ? '\nUltima barra chiusa in ritardo. Esclusa da classifica e filtri live.' :
         verified ? '\nUltima osservazione verificata. Esclusa dalla classifica live.' : '') +
        '\n' + observation.source + ' · ' + observation.ex + ' · ora italiana';
    }
    if (span.textContent !== text) span.textContent = text;
    if (span.style.color !== color) span.style.color = color;
    if (cell.title !== title) cell.title = title;
  }

  function paintRia(c, pc, row) {
    let s = c.querySelector('.trsort-pv');
    if (!s) { s = document.createElement('span'); s.className = 'trsort-pv'; c.appendChild(s); }
    const z = row ? riaZ(row, pc.min) : undefined, lab = pc.lab;
    let txt = '…', col = '', tip = 'Rialzo ultimi ' + lab + ': in caricamento (prezzi Trade Republic registrati)';
    if (z && (z.v === null || z.v === undefined)) { txt = 'n.d.'; tip = 'Rialzo ultimi ' + lab + ' non calcolabile: ' + (z.why || 'prezzi non ancora registrati') + '.\nI prezzi si registrano ogni 15 minuti a mercato aperto; la storia dei giorni prima arriva dal grafico di Trade Republic.'; }
    else if (z) {
      txt = fmtN(z.v) + '%' + (z.salto ? '*' : '');
      col = z.v > 0 ? '#138a43' : z.v < 0 ? '#d32f2f' : '';
      tip = 'Rialzo ultimi ' + lab + ' = ' + (z.modo === 'punti' ? 'variazione giornaliera di adesso − variazione giornaliera di ' + lab + ' prima (punti %)' : z.modo === 'chiusura' ? 'variazione % dalla chiusura precedente: ' + lab + ' prima il mercato era chiuso, vale la chiusura di Trade Republic (la stessa della variazione giornaliera)' : z.cavallo ? 'variazione % del prezzo (a cavallo di una chiusura)' : 'variazione % del prezzo (chiusura di ieri non disponibile per questa borsa)') +
        '\nUltimo prezzo: ' + tpEur(z.pNow) + ' · ' + tpGiorno.format(z.tNow) +
        '\n' + lab + ' prima: ' + tpEur(z.pThen) + ' · ' + tpGiorno.format(z.tThen) +
        (z.modo === 'punti' && z.pre > 0 ? '\nChiusura di ieri ' + tpEur(z.pre) + ': ' + fmtN(r2((z.pNow / z.pre - 1) * 100)) + '% − ' + fmtN(r2((z.pThen / z.pre - 1) * 100)) + '% = ' + fmtN(z.v) + ' punti' : '') +
        '\nFinestra effettiva: ' + Math.round((z.tNow - z.tThen) / 60e3) + ' minuti' + (z.salto ? '\n* Comprende il salto all\'apertura.' : '') +
        '\nFonte: ' + z.fonte + ' (borsa ' + z.ex + ').' +
        (regAperto(Date.now()) ? '' : '\nMercato chiuso: la finestra finisce all\'ultima chiusura.') +
        '\nÈ un dato di quello che è già successo, non una previsione né un consiglio di acquisto o vendita.';
    }
    if (s.textContent !== txt) s.textContent = txt;
    if (s.style.color !== col) s.style.color = col;
    tip = entro(tip);
    if (c.title !== tip) c.title = tip;
  }
  function paintIntra(c, pc, row) {
    let s = c.querySelector('.trsort-pv');
    if (!s) { s = document.createElement('span'); s.className = 'trsort-pv'; c.appendChild(s); }
    const z = intraDati(row, pc.min);
    let txt = '…', col = '', tip = 'Rialzo ultimi ' + pc.min + ' minuti: in caricamento (grafico della giornata di Trade Republic)';
    if (z && z.v === null) { txt = 'n.d.'; tip = 'Rialzo ultimi ' + pc.min + ' minuti non calcolabile: ' + z.why; }
    else if (z) {
      txt = fmtN(z.v) + '%' + (z.salto ? '*' : '');
      col = z.v > 0 ? '#138a43' : z.v < 0 ? '#d32f2f' : '';
      const quando = (t) => (new Date(t).toDateString() === new Date().toDateString() ? oraTxt(t) : tpGiorno.format(t));
      tip = 'Rialzo ultimi ' + pc.min + ' minuti = variazione giornaliera attuale − variazione giornaliera di ' + pc.min + ' minuti prima' +
        '\nAttuale: ' + fmtN(r2(z.dOra)) + '% (prezzo ' + tpEur(z.P) + ' alle ' + quando(z.ora) + ')' +
        '\n' + pc.min + ' minuti prima: ' + fmtN(r2(z.dPrima)) + '% (prezzo ' + tpEur(z.rif.c) + ' alle ' + quando(z.tRif) + ')' +
        '\n' + fmtN(r2(z.dOra)) + ' − ' + fmtN(r2(z.dPrima)) + ' = ' + fmtN(z.v) + ' punti' +
        (z.fermo ? '\nNessuno scambio dalle ' + quando(z.fermo) + ': prezzo invariato negli ultimi ' + pc.min + ' minuti.' : '') +
        (z.salto ? '\n* Comprende il salto all\'apertura delle ' + quando(z.salto.t) + ': prima il prezzo di Trade Republic era fermo a ' + tpEur(z.salto.da) + ' (nessuno scambio).' : '') +
        '\nVariazioni sulla chiusura di ieri ' + tpEur(z.pre) + (z.preTk ? ' (Trade Republic)' : ' (dal prezzo e dalla variazione del giorno di Trade Republic)') + '.' +
        '\nPrezzi dal grafico «1 giorno» di Trade Republic (borsa ' + z.ex + '), scaricato alle ' + oraTxt(z.scaricato) + ': controllabili sul grafico.' +
        (marketOpen(Date.now()) ? '' : '\nMercato chiuso: sono gli ultimi ' + pc.min + ' minuti di scambi.') +
        '\nÈ un dato di quello che è già successo, non una previsione.';
    }
    if (s.textContent !== txt) s.textContent = txt;
    if (s.style.color !== col) s.style.color = col;
    tip = entro(tip);
    if (c.title !== tip) c.title = tip;
  }
  // prezzo live: per le righe a schermo con le colonne Target price si richiede il ticker TR (a mercato chiuso ogni 10 minuti)
  const tkEx = new Map(), tkKo = new Map();
  let tkBusy = false;
  async function tpTicker() {
    if (tkBusy || !ws || ws.readyState !== 1 || document.hidden) return 0;
    const now = Date.now(), eta = marketOpen(now) ? TP_SEC : 600e3, voglio = new Set();
    document.querySelectorAll('[role="gridcell"][data-column-id^="raTgt"], [role="gridcell"][data-column-id^="rz"], [role="gridcell"][data-column-id^="dIn"], [role="gridcell"][data-column-id^="pg"], [role="gridcell"][data-column-id^="m2_"]').forEach((c) => {
      const r = c.closest('[data-row-id]'), i = r && r.getAttribute('data-row-id');
      const lk = liveTk.get(i), soloPre = /^dIn/.test(String((c.getAttribute && c.getAttribute('data-column-id')) || '')) && !!lk && lk.pre > 0 && new Date(lk.t).toDateString() === new Date(now).toDateString();
      if (i && !soloPre && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(i) && !(lk && now - lk.t < eta) && !(tkKo.get(i) && now - tkKo.get(i) < Math.max(eta, 90e3))) voglio.add(i);
    });
    const lista = [...voglio].slice(0, 80);
    if (!lista.length) return 0;
    tkBusy = true;
    let k = 0, presi = 0;
    const uno = async () => {
      while (k < lista.length) {
        const i = lista[k++];
        let tk = await q({ type: 'ticker', id: i + '.' + (tkEx.get(i) || 'TIB') }, 4000);
        if (!tk && !tkEx.has(i)) {
          const he = await q({ type: 'homeInstrumentExchange', id: i }, 4000), ex = he && he.exchangeId;
          if (ex) { tkEx.set(i, ex); if (ex !== 'TIB') tk = await q({ type: 'ticker', id: i + '.' + ex }, 4000); }
        }
        if (tk) {
          const exchange = tkEx.get(i) || 'TIB';
          await pgCaptureExecutable(i, tk, exchange);
          recordObservedTick(i, tk, exchange, Date.now());
        }
        const px = tk && tk.last ? parseFloat(tk.last.price) : NaN;
        const tt = tk && tk.last ? Number(tk.last.time) : NaN;
        if (Number.isFinite(px) && px > 0 && !(Number.isFinite(tt) && tt > Date.now() + 6e4)) {
          const pre = tk && tk.pre ? parseFloat(tk.pre.price) : NaN, previous = liveTk.get(i);
          const quoteTime = tt > 1e12 ? tt : null;
          if (previous && previous.tt && quoteTime && quoteTime < previous.tt) continue; // risposta arrivata fuori ordine
          const bid = tk && tk.bid ? parseFloat(tk.bid.price) : NaN, ask = tk && tk.ask ? parseFloat(tk.ask.price) : NaN;
          const spread = Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid ? (ask - bid) / ((ask + bid) / 2) : null;
          const next = { px, t: Date.now(), tt: quoteTime, pre: Number.isFinite(pre) && pre > 0 ? pre : null,
            sp: spread !== null && spread < 1 ? spread : null };
          liveTk.set(i, next); tkKo.delete(i); presi++;
          if (!previous || previous.px !== next.px || previous.tt !== next.tt || previous.sp !== next.sp) perfDirty = true;
          try { regPrezzo(i, px, tkEx.get(i) || 'TIB', pre > 0 ? pre : null); } catch (e) { /* registro */ } } else tkKo.set(i, Date.now());
      }
    };
    try { await Promise.all([uno(), uno(), uno(), uno()]); } finally { tkBusy = false; }
    if (presi) paintPerf();
    return presi;
  }
  setInterval(() => { tpTicker().catch(() => { tkBusy = false; }); }, 5000);
  const raRiga = (a) => ['1S', '1M', '3M', '1A'].map((n, i) => n + ' ' + fmtN(a[i]) + '%').join(' · ');
  function raTip(r) {
    const e = raStima(r);
    if (!e) return '';
    if (e.P === null) return 'Rialzo atteso non calcolabile: ' + e.why;
    const x = m2In(r), sg = (h) => virg(Math.round(x.sig * Math.sqrt(h) * 1000) / 10);
    const an = e.an;
    const stime = an && an.up !== null && an.up !== undefined
      ? (x.etf ? 'Titoli contenuti: obiettivi degli analisti ' : 'Analisti' + (an.n ? ' (' + an.n + ' giudizi)' : '') + ': obiettivo ') + fmtN(an.up) + '% (' + (x.etf ? 'ETF tipico ' : 'mediana del mercato ') + fmtN(an.um) + '%) → ' + fmtN(an.A) + ' punti' +
        (!x.etf && an.up > RA.anom ? '\nObiettivo oltre +' + RA.anom + '%: pesa poco, spesso non è aggiornato' : '') +
        (an.D > RA.d0 ? '\nStime molto diverse fra loro: ' + Math.round(an.D * 100) + '% fra la più alta e la più bassa' : '') +
        (an.ext ? '\nMedia pesata con i segnali esterni validati (Yahoo Finance) di ' + an.ext.usati.length + ' titoli contenuti, ' + Math.round(an.ext.cov * 100) + '% del fondo' : '')
      : x.bond ? 'Obbligazionario: cedola meno costi'
      : an && an.ext ? 'Titoli contenuti: segnali esterni validati (Yahoo Finance) di ' + an.ext.usati.length + ' titoli, ' + Math.round(an.ext.cov * 100) + '% del fondo: ' + an.ext.usati.slice(0, 5).map((u) => u[0] + ' ' + fmtN(u[2])).join(', ') + ' → ' + fmtN(an.A) + ' punti'
      : String(e.src).startsWith('base prudente') ? 'Base prudente: 3% meno il TER (P/E non disponibile: nessun fondamentale)' : 'Nessuna stima di analisti' + (x.etf ? ' per i titoli contenuti' : '') + ': solo fondamentali (F)';
    return entro('Rialzo atteso del prezzo (stima, non garanzia)\n' + raRiga([1 / 52, 1 / 12, 0.25, 1].map((h) => raVal(r, h))) +
      '\nCon dividendi o cedole, 12 mesi: ' + fmtN(e.Tot) + '%\nFonte: ' + e.src + '\n' + (e.es ? e.es.testo : stime) +
      '\n\nOscillazione normale: 1S ±' + sg(1 / 52) + '% · 1M ±' + sg(1 / 12) + '% · 3M ±' + sg(0.25) + '% · 1A ±' + sg(1) + '%' +
      '\n1S, 1M e 3M sono la stima a 12 mesi riportata al periodo. Se il prezzo cambia direzione, cambia anche la stima.' +
      '\n\nPunti l\'anno:\n' + e.voci.map(([k, val]) => k + ': ' + fmtN(val)).join('\n'));
  }
  // correzione di prudenza per il rischio: secondaria e con tetto (azioni 2,5 punti l'anno, ETF 1)
  function raPen(x, sig, mdd) {
    const c = RA.pen[x.etf ? 'e' : 's'];
    return Math.min(c.cap, c.ks * Math.max(0, sig * 100 - c.s0) + (mdd ? c.kd * Math.max(0, mdd.v - c.d0) : 0));
  }
  // volatilita del solo anno k+1 (k >= 1): stessa regola di sigScen (torna verso il lungo periodo), anno per anno
  function sigAnno(r, sig, k) {
    const sl = sigLunga(r);
    if (sl === null) return sig;
    let s = Math.sqrt(Math.max(0, sl * sl + (sig * sig - sl * sl) * (Math.exp(-k) - Math.exp(-(k + 1)))));
    if (!storiaPiena(r)) s = Math.max(sig, s);
    return isEtfR(r) ? s : Math.max(0.15, s);
  }
  function m2NetRaw(r, h, solo) { // solo = con la sola volatilita dell'ultimo anno (riga di confronto nel riquadro)
  function pgItalianTaxScenario({ etf = false, crypto = false } = {}) {
    if (crypto) return { applicable: false, status: 'separate_crypto_model', reason: 'Crypto: serve il modello con aliquota di scenario esplicita, non la fiscalita azioni/ETF' };
    // Nessuna fonte attuale espone quota white-list, periodo fiscale e documento
    // dell'emittente: nome, indice, domicilio e prefisso ISIN non la dimostrano.
    const tGain = 0.26, foreignWithholding = etf ? null : 0.15;
    const tDiv = etf ? 0.26 : 1 - (1 - foreignWithholding) * (1 - 0.26);
    return { applicable: true, status: 'scenario_not_verified', tGain, tDiv,
      whiteListSharePct: null, whiteListAsOf: null, whiteListSource: null, issuerTaxResidence: null,
      foreignDividendWithholding: foreignWithholding, italianDividendRate: 0.26,
      taxReliefOrRefundModelled: false, lawAssumedUnchanged: true,
      note: etf ? 'Scenario fiscale ETF 26% su guadagni e distribuzioni: quota white-list, data e fonte non verificate; nessun 12,5% dedotto dal nome. Ipotesi prudenziale rispetto alla sola agevolazione white-list, non attestazione del prelievo effettivo.' :
        'Scenario azioni: plusvalenze 26%; dividendi con ritenuta estera IPOTIZZATA 15%, poi Italia 26% sul netto frontiera (totale 37,1%). Residenza fiscale, trattato e ritenuta effettiva non verificati; nessuna inferenza dal prefisso ISIN. Crediti/rimborsi non modellati; il 37,1% non e un massimo garantito.' };
  }
    if (!r) return undefined;
    const e = raStima(r);
    if (e.leva) return null;
    if (e.P === null) return { net: null, why: e.why };
    const x = m2In(r);
    const sig = x.etf ? x.sig : Math.max(0.15, x.sig);
    const mdd = x.etf ? mddOf(r, sig, x.bond) : null;
    const pen = raPen(x, sig, mdd);
    // convenienza del prezzo live (utente 8/12: il netto deve premiare i prezzi convenienti): da -3 a +3 punti, 1° anno
    // intero, 2° 40%, 3° 15% (un prezzo conveniente non e un rendimento che si ripete ogni anno). Chi scende sia
    // a 1 sia a 3 mesi non riceve il premio: costa poco perche sta calando
    const cp = x.bond ? null : convPrezzo(r), pr = perf[String(r.isin || r.id || '')];
    const trend = !!pr && raCrescita(String(r.isin || r.id || '')) !== null && typeof pr.m === 'number' && typeof pr.m3 === 'number' ? Math.max(pr.m, pr.m3) : 0;
    const sfuma = clamp(1 + trend / 5, 0, 1); // 1 se almeno un periodo non scende, 0 con entrambi sotto -5%
    const cpPt = cp === null ? 0 : (cp > 0.5 ? sfuma : 1) * (cp - 0.5) * 6;
    const pgTaxScenario = pgItalianTaxScenario({ etf: x.etf, crypto: ['crypto', 'cryptocurrency'].includes(String(r.assetType || r.type || r.etfType || '').toLowerCase()) });
    if (!pgTaxScenario.applicable) return { net: null, why: pgTaxScenario.reason };
    const { tDiv, tGain } = pgTaxScenario;
    // SCENARI REALISTICI (utente 8/12): a lungo orizzonte la volatilita prevale sulla crescita. Il netto e il caso mediano:
    // chi oscilla piu di un indice mondiale rende, composto negli anni, meta della differenza fra i quadrati in meno.
    // Dal 2° anno (volatilita che torna verso quella di lungo periodo); il 1° anno resta com'era
    const vAnno = (k9) => (solo ? sig : sigAnno(r, sig, k9)), attrito = (k9) => Math.max(0, vAnno(k9) * vAnno(k9) - RA.sm * RA.sm) / 2 * 100;
    const att0 = Math.max(0, sig * sig - RA.sm * RA.sm) / 2 * 100; // azioni (8/12 sera): l'attrito vale anche il 1° anno
    let V = 1, B = 1, left = h, k = 0, b = null, l1 = null;
    // Media PG: stessa crescita fondamentale, senza attrito da varianza duplicato.
    let pgGrossMean = 1, pgPriceOnlyMean = 1, pgMeanTaxBasis = 1, pgStampCost = 0;
    while (left > 1e-9) {
      const dt = Math.min(1, left);
      const lordo = e.T(k + 1) + e.A * RA.phi[Math.min(k, 4)] + (k === 0 ? e.G1 || 0 : (e.G2 || 0) * Math.pow(0.8, k - 1)) + cpPt * [1, 0.4, 0.15, 0, 0][Math.min(k, 4)];
      // azioni che non rispettano i due requisiti: lo stesso limite del rialzo atteso, in ogni anno
      const prezzo = Math.max(-90, (e.porta && !e.porta.ok ? azLim(lordo) : lordo) - e.dpaid - (k === 0 ? (x.etf ? pen : Math.max(pen, att0)) : Math.max(pen, attrito(k))) - 0.2);
      const pgPriceMean = Math.max(-90, (e.porta && !e.porta.ok ? azLim(lordo) : lordo) - e.dpaid - pen);
      pgPriceOnlyMean *= Math.pow(1 + pgPriceMean / 100, dt);
      const pgDividend = pgGrossMean * e.dpaid / 100 * dt * (1 - tDiv);
      pgGrossMean = pgGrossMean * Math.pow(1 + pgPriceMean / 100, dt) + pgDividend;
      pgMeanTaxBasis += pgDividend; // ipotesi fiscale deterministica, non traiettorie di dividendi simulate
      // PG soltanto: bollo fuori dalla base imponibile, sul patrimonio atteso di fine periodo.
      pgStampCost += 0.002 * dt * pgGrossMean;
      if (k === 0) l1 = lordo;
      if (b === null) b = lordo - pen - 0.2 - (e.G1 || 0); // taratura di prudenza: senza la spinta della crescita
      const d = V * e.dpaid / 100 * dt * (1 - tDiv);
      V = V * Math.pow(1 + prezzo / 100, dt) + d; B += d;
      left -= dt; k++;
    }
    // il limite delle azioni vale su tutto, convenienza compresa: la sua voce va in fondo, con il taglio vero del 1° anno
    const P = e.voci.filter((z) => !String(z[0]).startsWith('Limite:'));
    if (h > 1 && e.G2) P.push(['Crescita del prezzo dal 2° anno (andamento passato)', e.G2]);
    if (cp !== null) P.push(['Convenienza prezzo live ' + Math.round(cp * 100) + '% *' + (sfuma < 1 && cp > 0.5 ? ' (in calo)' : ''), cpPt]);
    if (e.porta && !e.porta.ok) P.push(['Limite (ogni anno): ' + e.porta.no.join(', '), azLim(l1) - l1]);
    P.push(['Volatilita ' + Math.round(sig * 100) + '%' + (mdd ? ', ribasso ' + Math.round(mdd.v) + '%' : '') + ' (correzione, max ' + virg(RA.pen[x.etf ? 'e' : 's'].cap) + ')', -pen], ['Bollo', -0.2]);
    if (!x.etf && att0 > pen) P.push(['1° anno: attrito volatilita ' + Math.round(sig * 100) + '%', -(att0 - pen)]);
    if (h > 1 && attrito(1) > pen) P.push(['Dal 2° anno: volatilita ' + Math.round(vAnno(1) * 100) + '%', -attrito(1)]);
    const pe9 = modelLiveQuote(r), spOk = !!pe9 && Number.isFinite(pe9.sp) && pe9.sp >= 0, costo = (spOk ? Math.min(pe9.sp * 100, 5) : 0.2) + 0.02;
    P.push(['Spread ' + (spOk ? '' : '(stimato) ') + 'e commissioni 1 + 1 € (una tantum)', -costo]);
    // PG ricalcola separatamente spread e commissioni sul suo capitale: nessun doppio costo.
    const pgGrossMedian = V, pgTaxBasis = B;
    const pgHasSpread = !!pe9 && pe9.sp !== null && pe9.sp !== undefined;
    const pgSpreadObserved = pgHasSpread && Number.isFinite(pe9.sp) && pe9.sp >= 0 && pe9.sp < 2;
    const pgQuotedSpread = pgHasSpread ? (pgSpreadObserved ? pe9.sp : null) : null;
    // La fonte usa (ask-bid)/mid; il rapporto bid/ask implica una perdita s/(1+s/2).
    const pgSpread = pgHasSpread ? (pgSpreadObserved ? pgQuotedSpread / (1 + pgQuotedSpread / 2) : null) : 0.002;
    V *= 1 - costo / 100;
    const gain = V - B;
    const net = r2((V - (gain > 0 ? gain * tGain : 0) - 1) * 100);
    return { net, b: r2(b), mom: 0, sig, div: r2(e.dpaid), P, band: r2(sigScen(r, sig, h) * Math.sqrt(h) * 100 * (1 - tGain)), tDiv, tGain, pgTaxScenario, V, B, pgGrossMedian, pgTaxBasis, pgSpread, pgSpreadObserved, pgGrossMean, pgPriceOnlyMean, pgMeanTaxBasis, pgStampCost, pgQuotedSpread };
  }
  function m2Up(r) { const u = SP(SN(r, 'fundamental.targetPrice'), PX(r)); return u !== null && Math.abs(u) <= 80 ? u : null; }
  function m2Val(r, h) { const n = m2Net(r, h); return n === undefined ? undefined : n && n.net !== null ? n.net : null; }
  // azioni selezione 2: punteggio = 50% netto atteso dell'orizzonte + 50% media dei 10 parametri della tabella utente,
  // ognuno come percentile (0-100) nell'universo TR, nel verso indicato (piu alto o piu basso e meglio)
  let m2Sc = { hi: -1, m: new Map() }, m2ScItems = null, m2ScLive = 0;
  const M2_SP = [
    ['P/E', -1, (r) => { const v = SN(r, 'fundamental.peRatio'); return v === null ? null : v > 0 ? v : 1e6; }],
    ['PEG (crescita EPS media)', -1, (r) => { const pe = SN(r, 'fundamental.peRatio'), g = epsMean(r); return pe === null || g === null ? null : pe > 0 && g > 0 ? pe / g : 1e6; }],
    ['Rialzo atteso 12 mesi %', 1, (r) => { const e = raStima(r); return e && e.Tot !== null ? e.Tot : null; }],
    ['Posizione range 52S % (bassa = meglio)', -1, (r) => S100(r, 'technical.highLowFraction52w')],
    ['Crescita EPS media (attuale + 3 anni) %', 1, (r) => epsMean(r)],
    ['Rendimento dividendo %', 1, (r) => (r['fundamental.dividendYield'] === undefined ? null : S100(r, 'fundamental.dividendYield') || 0)],
    ['Free cash flow / capitalizzazione %', 1, (r) => { const f = SN(r, 'fundamental.annualFreeCashFlowLatest'), m = SN(r, 'fundamental.marketCap'); return f === null ? null : m > 0 ? f / m * 100 : (f > 0 ? 0.01 : -0.01); }],
    ['Debito netto / EBITDA', -1, (r) => (BANK_RE.test(String(r[SECK] || '')) ? null : SN(r, 'fundamental.annualDebtToEbitda'))],
    ['Prezzo vs SMA 200G %', 1, (r) => SP(PX(r), SN(r, 'technical.smaPrice200d'))]
  ];
  function m2Rank(items, f, dir) {
    const v = items.map((r, i) => [f(r), i]).filter((z) => z[0] !== null && isFinite(z[0])).sort((a, b) => (a[0] - b[0]) * dir);
    const out = new Map(), n = v.length;
    // valori uguali = stesso percentile (prima decideva l'ordine della lista)
    for (let a = 0; a < n;) {
      let b = a;
      while (b + 1 < n && v[b + 1][0] === v[a][0]) b++;
      for (let k = a; k <= b; k++) out.set(v[k][1], n > 1 ? (a + b) / 2 / (n - 1) * 100 : 50);
      a = b + 1;
    }
    return out;
  }
  function m2StockList(items, hi) {
    m2ScItems = items;
    const h = SEL_Y[hi];
    const nets = items.map((r) => { const n = m2Net(r, h); return n && n.net !== null ? n.net : null; });
    const ranks = M2_SP.map(([, dir, f]) => m2Rank(items, f, dir));
    // i criteri entrano nel punteggio a 3 anni: il netto usato qui e sempre quello a 3 anni, non l'orizzonte scelto
    const nets3 = items.map((r) => { const v = m2Val(r, SEL_Y[PUNT_H]); return typeof v === 'number' ? v : null; });
    const nr = m2Rank(items.map((r, i) => ({ v: nets3[i] })), (o) => o.v, 1);
    const m = new Map();
    items.forEach((r, i) => {
      if (nets[i] === null) return;
      const ps = M2_SP.map(([n, , f], k) => [n, f(r), ranks[k].has(i) ? ranks[k].get(i) : null]);
      const av = ps.filter((z) => z[2] !== null);
      const pm = av.length ? av.reduce((a, z) => a + z[2], 0) / av.length : 50;
      const pn = nr.has(i) ? nr.get(i) : 50;
      m.set(String(r.isin), { s: Math.round((0.5 * pn + 0.5 * pm) * 10) / 10, ps, nr: pn, pm });
    });
    m2Sc = { hi, m };
    if (m2LogDue('azioni')) m2Log('azioni', items.filter((r, i) => nets[i] !== null && (SN(r, 'technical.trAvgDailyValueTraded5d') || 0) >= 1e4));
    const out = items.filter((r, i) => nets[i] !== null && (SN(r, 'technical.trAvgDailyValueTraded5d') || 0) >= 1e4);
    if (isLeader && items.length >= 500 && pfDue('azioni')) { try { pfAlerts('azioni', items, out); } catch (e) { /* al prossimo giro */ } }
    return out;
  }
  /* PUNTEGGIO 1-10 (utente 7/12/2026, orizzonte 3 anni; in ordine di importanza):
     1) rendimento netto annuo atteso 45% (0% o meno = zero, 15% annuo o piu = tutto; al netto di tasse, spread e
     correzione per il rischio)  2) convenienza del prezzo 30% (ETF: punti e margine; azioni: la tabella; premio netto negativo = zero)
     3) rialzo ATTESO a 12 mesi 15% (prezzo + dividendi: -5% = zero, +25% = tutto)  4) altri criteri della scheda 10%.
     1 + 9 x somma. */
  const PUNT_H = 2, ANNUO_MAX = 15; // indice orizzonte "3 anni"; rendimento annuo che vale il massimo
  // netto atteso a 3 anni riportato a un anno (composto): null = non calcolabile
  function annuo3(r) {
    const n = m2Val(r, 3);
    return typeof n === 'number' && isFinite(n) && n > -100 ? (Math.pow(1 + n / 100, 1 / 3) - 1) * 100 : null;
  }
  function punteggio(r, hi, base) {
    if (!r) return undefined;
    const e = perf[String(r.isin || r.id || '')];
    if (!e || e.f) return undefined; // dati Trade Republic non ancora arrivati
    return m2Cached(r, 'pt' + hi + ':' + base, () => {
      const cs = convScore(r, hi), an = annuo3(r);
      const es = raStima(r), R = es && es.Tot !== null ? clamp((es.Tot - RA.sc[0]) / (RA.sc[1] - RA.sc[0]), 0, 1) : 0;
      const A = an === null ? 0 : clamp(an / ANNUO_MAX, 0, 1);
      // convenienza: la parte di peso senza dati vale la meta (prima chi non aveva dati veniva premiato);
      // premio netto negativo ("evitare") = zero, con un passaggio graduale di un punto attorno alla soglia
      let C = !cs ? 0.5 : cs.wpct !== null ? cs.wpct / 100 * cs.cov + 0.5 * (1 - cs.cov) : cs.sc !== null ? cs.sc / cs.full : cs.etf ? 0.5 : cs.maxA ? cs.pts / cs.maxA * cs.cov + 0.5 * (1 - cs.cov) : 0.5;
      const n1 = cs ? null : m2Val(r, 1), prem = cs ? cs.prem : typeof n1 === 'number' ? n1 - convMan.btp * 0.875 : null;
      if (prem !== null) C *= clamp(prem + 0.5, 0, 1);
      if (!es || es.Tot === null) C = 0; // rialzo non calcolabile: non deve superare chi ha un netto calcolato
      return { score: Math.round((1 + 9 * (0.45 * A + 0.3 * C + 0.15 * R + 0.1 * base)) * 10) / 10, cs, an, tot: es ? es.Tot : null,
        ra: es && es.P !== null ? [1 / 52, 1 / 12, 0.25, 1].map((h) => raVal(r, h)) : null };
    });
  }
  /* SCHEDA nel riquadro del Punteggio (utente 8/12/2026). Moderato = netto atteso del modello (meta dei casi meglio,
     meta peggio). Sfavorevole = solo 1 caso su 10 va peggio (10° percentile: valore x exp(-1,2816 x volatilita x radice
     degli anni), tasse solo sul guadagno). Trend 1-7 = media dei punteggi di trend breve, medio e lungo. */
  const Z10 = 1.2816;
  const NOTA_SCEN = 'Su 10.000 €. Sfavorevole: in media 1 caso su 10 va peggio (di più negli anni di crollo). Stime, non garanzie.';
  const NOTA_BREVE = 'Sfavorevole: in media 1 caso su 10 va peggio. Stime, non garanzie.';
  // Chrome taglia i riquadri oltre 1024 caratteri: si accorcia a fine riga
  const entro = (t) => (t.length <= 1020 ? t : t.slice(0, t.lastIndexOf('\n', 1018)) + '\n…');
  // La volatilita dell'ultimo anno non resta uguale per anni: dopo un anno agitato (o calmo) torna verso quella di lungo
  // periodo. Peso dell'ultimo anno sull'orizzonte: 79% a 6 mesi, 63% a 1 anno, 32% a 3, 20% a 5. Senza storico: ultimo anno
  const sigLunga = (r) => { const e = trC[String(r.isin || r.id || '')]; return e && e.sigL > 0 ? e.sigL : null; };
  const storiaPiena = (r) => { const e = trC[String(r.isin || r.id || '')]; return !!e && e.span >= 1650; };
  function sigScen(r, sig, h) {
    const sl = sigLunga(r);
    if (sl === null) return sig;
    const w = (1 - Math.exp(-h)) / h;
    let s = Math.sqrt(sl * sl + (sig * sig - sl * sl) * w);
    // con meno di circa 5 anni il "lungo periodo" non contiene abbastanza anni diversi: puo solo alzare il rischio
    if (!storiaPiena(r)) s = Math.max(sig, s);
    return isEtfR(r) ? s : Math.max(0.15, s);
  }
  function scenari(r, h) {
    const n = m2Net(r, h);
    if (!n || n.net === null) return null;
    const con = (s, m = n) => { const v = m.V * Math.exp(-Z10 * s * Math.sqrt(h)); return r2((v - (v > m.B ? (v - m.B) * m.tGain : 0) - 1) * 100); };
    const s = sigScen(r, n.sig, h);
    const x = m2In(r);
    return { mod: n.net, sfav: con(s), sig: s, sig1: n.sig, sigL: sigLunga(r), sfav1: con(n.sig, h > 1 ? m2Cached(r, 'u' + h, () => m2NetRaw(r, h, true)) : n), vera: x.sig, fonte: x.sigSrc, breve: !storiaPiena(r) };
  }
  const volTxt = (z) => 'Volatilità usata: ' + Math.round(z.sig * 100) + '% (' + (z.fonte === 'storico 1 anno' ? 'ultimo anno' : z.fonte) + ' ' + Math.round(z.vera * 100) +
    '%, lungo periodo ' + (z.sigL === null ? 'n.d.' : Math.round(z.sigL * 100) + '%' + (z.breve ? ' su storia breve' : '')) + (z.sig1 > z.vera + 1e-9 ? ', minimo 15% azioni' : '') + ')' +
    (Math.abs(z.sfav1 - z.sfav) >= 1 ? '; col solo ultimo anno: ' + fmtN(z.sfav1) + '%' : '');
  // Rapporto scenari (utente 8/12/2026): netto sfavorevole / netto moderato x 100, col segno (-22,0 e 44,5 -> -49,4%).
  // Piu alto = meglio. Moderato <= 0: non calcolabile (il rapporto di due perdite sembrerebbe il migliore).
  // undefined = in caricamento; null = non c'e
  const rapScen = (r, h) => {
    if (!r || m2Net(r, h) === undefined) return undefined;
    const z = scenari(r, h);
    return z && z.mod > 0 ? r2(z.sfav / z.mod * 100) : null;
  };
  // undefined = in caricamento; null = storia troppo corta
  function trendTot(r) {
    const L = [['breve', trendScore(r, 'rec')], ['medio', trendScore(r, 'int')], ['lungo', trendScore(r, 'lun')]];
    if (L.some((z) => z[1] === undefined)) return undefined;
    const ok = L.filter((z) => z[1]);
    if (!ok.length) return null;
    const media = ok.reduce((a, z) => a + z[1].score, 0) / ok.length;
    return { score: Math.round((1 + (media - 1) * 2 / 3) * 10) / 10, L };
  }
  const virg = (v) => String(v).replace('.', ',');
  function ribassoTxt(r, x) {
    const e = trC[String(r.isin || r.id || '')];
    const viste = e ? [e.y5, e.y3, e.y].filter((c) => c && c.dd !== undefined).map((c) => Math.abs(c.dd)) : [];
    if (e && typeof e.dda === 'number') viste.push(Math.abs(e.dda));
    const oss = viste.length ? Math.max(...viste) : null;
    const anni = e && e.span >= 330 ? Math.round(Math.min(e.span, 1826) / 365.25 * 10) / 10 : null;
    const durata = anni === null ? 'meno di 1 anno' : virg(anni) + (anni === 1 ? ' anno' : ' anni');
    const giu = (v) => (Math.round(v) > 0 ? '-' + Math.round(v) + '%' : v > 0 ? 'meno di 1%' : '0%');
    if (x.etf) {
      const m = mddOf(r, x.sig, x.bond);
      return giu(m.v) + (m.stima ? ' (stimato; visto finora ' + (oss === null ? 'n.d.' : giu(oss) + ' in ' + durata) + ')' : ' (visto in ' + durata + ')');
    }
    return oss === null ? (e && e.span !== undefined ? 'n.d.' : 'in caricamento') : giu(oss) + ' (visto in ' + durata + ')';
  }
  // utile per azione = prezzo / P/E (Trade Republic non lo fornisce direttamente); per un ETF: utili dell'indice per quota
  function epsTxt(r, x) {
    if (x.bond) return 'non esiste per un fondo obbligazionario';
    const p = x.etf ? SN(r, 'price') || (perf[String(r.isin || r.id || '')] || {}).px : PX(r);
    let cresc = '';
    if (!x.etf) {
      const g = S100(r, 'fundamental.annualEpsGrowthLatest'), gm = epsMean(r);
      const na = ['fundamental.annualEpsGrowthLatest', 'fundamental.annualEpsGrowth1y', 'fundamental.annualEpsGrowth2y', 'fundamental.annualEpsGrowth3y'].filter((k) => S100(r, k) !== null).length;
      cresc = ' · crescita ultimo anno ' + (g === null ? 'n.d.' : fmtN(g) + '%') + (na > 1 ? ', media ' + na + ' anni ' + fmtN(gm) + '%' : '');
    }
    if (x.peRaw !== null && x.peRaw < 0) return 'negativo (società in perdita)' + cresc;
    if (!(x.peRaw > 0) || !(p > 0)) return 'n.d.' + cresc;
    if (x.peRaw < 3 || x.peRaw > 150) return 'n.d. (P/E ' + virg(r2(x.peRaw)) + ' fuori scala)' + cresc;
    return (p / x.peRaw < 0.005 ? 'meno di 0,01' : virg(r2(p / x.peRaw))) + ' € per ' + (x.etf ? 'quota (utili dell\'indice' : 'azione (prezzo / P/E') + (x.etf ? ', P/E ' : ' ') + virg(r2(x.peRaw)) + ')' + cresc;
  }
  // netto a 1 e 3 anni nei due scenari, in % e in euro su 10.000 (riquadro del Punteggio e del netto atteso)
  function scenariRighe(r) { // sotto: NOTA_SCEN spiega cos'e lo sfavorevole
    const righe = [], val = (v) => fmtN(v) + '% = ' + euroTxt(v);
    for (const [h, nome] of [[1, '1 anno'], [3, '3 anni']]) {
      const s = scenari(r, h);
      righe.push('Netto ' + nome + ', scenario sfavorevole: ' + (s ? val(s.sfav) : 'n.d.'), 'Netto ' + nome + ', scenario moderato: ' + (s ? val(s.mod) : 'n.d.'));
    }
    return righe;
  }
  // riquadro del netto troppo lungo: prima si accorciano i testi fissi, poi (ultima risorsa) si taglia il fondo
  function stringi(t) {
    for (const [a, b] of [[NOTA_SCEN, NOTA_BREVE], ['Come si calcola (punti l\'anno; analisti solo 1° anno, * sfuma):', 'Punti l\'anno:'],
      [/ \(scarto tipico \+\/- [^)]*\)/, ''], ['\n\nNetto ', '\nNetto '], ['\n\nPunti', '\nPunti'], [/Limite \(ogni anno\): [^:\n]*:/, 'Limite requisiti:']]) if (t.length > 1020) t = t.replace(a, b);
    return entro(t);
  }
  function schedaTip(r) {
    const x = m2In(r), t = trendTot(r);
    const n1 = m2Net(r, 1), sg = n1 && n1.net !== null ? n1.sig : x.sig;
    const righe = [
      'Volatilità annua: ' + Math.round(sg * 100) + '% (' + (sg > x.sig + 1e-9 ? 'minimo usato per le azioni; ' + x.sigSrc + ' ' + Math.round(x.sig * 100) + '%' : x.sigSrc) + (sigLunga(r) === null ? '' : '; lungo periodo ' + Math.round(sigLunga(r) * 100) + '%') + ')',
      'Massimo ribasso: ' + ribassoTxt(r, x)
    ];
    righe.push(...scenariRighe(r));
    righe.push('Trend totale: ' + (t === undefined ? 'in caricamento' : t === null ? 'n.d. (storia troppo corta)' : virg(t.score) + '/7 (' +
      t.L.map((z) => z[0] + ' ' + (z[1] ? virg(z[1].score) + '/10' : 'n.d.')).join(' · ') + ')'));
    righe.push('EPS: ' + epsTxt(r, x));
    righe.push(NOTA_SCEN);
    return righe.join('\n');
  }
  const puntTip = (x, criteri, r) => {
    // se non ci sta si accorciano nota e intestazione; i criteri non si tolgono mai
    let t = puntTesto(x, criteri, r);
    for (const [da, con] of [[NOTA_SCEN, NOTA_BREVE], [' (3 anni, tolti rischio, tasse, spread)', ' (3 anni)'], ['\n' + NOTA_BREVE, '']]) if (t.length > 1020) t = t.replace(da, con);
    return entro(t);
  };
  const puntTesto = (x, criteri, r) => 'Punteggio ' + String(x.score).replace('.', ',') + '/10\n' +
    (r ? '\n' + schedaTip(r) + '\n\nCome si forma il punteggio:\n' : '') +
    '1) 45% Netto annuo atteso (3 anni, tolti rischio, tasse, spread): ' + (x.an === null ? 'n.d.' : fmtN(x.an) + '% = ' + euroTxt(x.an) + ' l\'anno su 10.000 €') + '\n' +
    '2) 30% Convenienza prezzo: ' + (x.cs ? convTxt(x.cs) + (x.cs.etf && x.cs.prem !== null && x.cs.prem < 0 ? ' (qui ridotta: rende meno di un titolo di Stato)' : '') : 'n.d.') + '\n' +
    '3) 15% Rialzo atteso: ' + (x.ra ? raRiga(x.ra) + ' (12 mesi con dividendi ' + fmtN(x.tot) + '%)' : 'n.d.') + '\n4) 10% ' + criteri;
  // base della selezione 2 (0..1): ETF criteri della tabella, azioni percentile dei parametri; null = non valutabile
  function baseM2(r) {
    if (isEtfR(r)) return m2Crit(r, PUNT_H).L.filter((q2) => q2[3] === 'ok' || q2[3] === 'n.a.').length / 4; // criteri di lungo termine
    const e = m2Sc.m.get(String(r.isin || r.id));
    return e ? e.s / 100 : null;
  }
  function m2ScoreVal(r) {
    if (!r) return undefined;
    const b = baseM2(r);
    if (b === null) return null;
    const x = punteggio(r, PUNT_H, b);
    return x ? x.score : undefined;
  }
  function vadScoreVal(r, hi) { // punteggio delle schede "selezionati"
    if (!r) return undefined;
    const v = vad(r, hi);
    if (!v || v.excl) return null;
    const x = punteggio(r, hi, v.pct / 100);
    return x ? x.score : undefined;
  }
  const fmtN = (v) => (v === null || v === undefined || !isFinite(v) ? 'n.d.' : (v > 0 ? '+' : '') + r2(v).toFixed(2).replace('.', ','));
  // guadagno netto in euro su 10.000 investiti (utente 7/12/2026), arrotondato all'euro
  const CAPITALE = 10000;
  const euroTxt = (net) => {
    const e = Math.round(net * CAPITALE / 100);
    return (e > 0 ? '+' : e < 0 ? '-' : '') + String(Math.abs(e)).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' €';
  };
  // i riquadri lunghi costano (scenari, trend, criteri): si rifanno solo se la cella cambia strumento o valore, o dopo 5 s
  const tipVecchio = (c, k) => { const n = Date.now(); if (c.trK === k && n - c.trT < 5000) return false; c.trK = k; c.trT = n; return true; };
  function paintM2(c, pc, row) {
    let s = c.querySelector('.trsort-pv');
    if (!s) { s = document.createElement('span'); s.className = 'trsort-pv'; c.appendChild(s); }
    let txt = '…', col = '', tip = '', lungo = false;
    if (row && pc.fmt === 'm2') {
      const n = m2Net(row, pc.h);
      if (n === null) { txt = '-'; tip = 'Leva/short: modello non applicabile'; }
      else if (n && n.net === null) { txt = '-'; tip = n.why; }
      else if (n) {
        txt = fmtN(n.net) + '% · ' + euroTxt(n.net);
        col = n.net >= 0 ? '#138a43' : '#d32f2f';
        lungo = true;
        if (!tipVecchio(c, String(row.isin || row.id) + pc.lbl + txt)) tip = c.title;
        else {
        const breve = (k) => k.replace('e commissioni 1 + 1 € (una tantum)', 'e commissioni (una volta)');
        const voci = n.P.map(([k, v]) => breve(k) + ': ' + fmtN(v) + '%').join('\n');
        tip = stringi(scenariRighe(row).join('\n') + '\n' + NOTA_SCEN +
          '\n\nNetto ' + pc.lbl + ': ' + fmtN(n.net) + '% = ' + euroTxt(n.net) + ' (scarto tipico +/- ' + String(n.band).replace('.', ',') + '%)' +
          '\n' + (n.pgTaxScenario ? n.pgTaxScenario.note : 'Fiscalita: scenario non verificato') + '\nAliquote di scenario: plusvalenza ' + virg(Math.round(n.tGain * 1000) / 10) + '%' + (n.tDiv ? ', dividendi ' + virg(Math.round(n.tDiv * 1000) / 10) + '%' : '') +
          '\n\nCome si calcola (punti l\'anno; analisti solo 1° anno, * sfuma):\n' + voci);
        }
      }
    } else if (row && pc.fmt === 'm2s') {
      const base = baseM2(row), x = base === null ? null : punteggio(row, PUNT_H, base);
      if (x === null) { txt = '-'; tip = 'Non valutabile: mancano i dati per i criteri'; }
      else if (x) {
        txt = String(x.score).replace('.', ',') + '/10';
        col = x.score >= 7 ? '#138a43' : x.score >= 5 ? '#b86e00' : '#d32f2f';
        let criteri;
        if (isEtfR(row)) {
          const z = m2Crit(row, PUNT_H);
          criteri = 'Criteri di lungo termine:\n' +
            z.L.map(([, v, t, st], i) => (i % 2 ? ' · ' : i ? '\n' : '') + ['P/E', 'TER', 'SMA200', 'range'][i] + ' ' + (v === null || v === undefined ? '-' : virg(r2(v))) + ' (' + t + ') ' + st).join('');
        } else {
          const e = m2Sc.m.get(String(row.isin || row.id));
          criteri = 'Criteri: percentile ' + Math.round(e.s) + '% nell\'universo azioni TR\n' +
            e.ps.map(([, v, p], i) => (i % 4 ? ' · ' : i ? '\n' : '') + ['P/E', 'PEG', 'rialzo', 'range', 'EPS', 'div', 'FCF', 'debito', 'SMA'][i] + ' ' + (v === null ? 'n.d.' : v >= 1e6 ? 'neg.' : virg(r2(v))) + '→' + (p === null ? '-' : Math.round(p))).join('');
        }
        lungo = true;
        tip = tipVecchio(c, String(row.isin || row.id) + pc.id + txt) ? puntTip(x, criteri, row) : c.title;
      }
    }
    if (s.textContent !== txt) { s.textContent = txt; s.style.color = col; }
    if (!lungo) c.trK = null;
    if (c.title !== tip) c.title = tip;
  }
  // Ultimo prezzo / NAV in %: ETF = prezzo live TR / valore patrimoniale netto ufficiale per quota (fundInfo.netAssetValue
  // dell'instrument TR, in EUR, del giorno precedente; <100 sconto, >100 premio). Azioni = prezzo / patrimonio netto
  // per azione (rapporto P/B di TR x 100).
  let navC = {};
  try { navC = JSON.parse(localStorage.getItem('trsort.nav') || '{}') || {}; } catch (e) { navC = {}; }
  const NAV_TTL = 6 * 3600e3;
  let navChg = false;
  const navTry = new Map();
  const isEtfRow = isEtfR;
  function pxNav(r) {
    if (!r) return undefined;
    const isin = String(r.isin || r.id || '');
    if (isEtfRow(r)) {
      const n = navC[isin], p = perf[isin];
      if (!n || !p) return undefined;
      if (!(n.v > 0) || p.f) return null;
      const px = p.px > 0 ? p.px : null;
      return px === null ? undefined : Math.round(px / n.v * 1e4) / 100;
    }
    const pb = N(F(r, 'fundamental.pbRatio', 'pbRatio'));
    return pb === null ? null : pb > 0 ? Math.round(pb * 1e4) / 100 : null;
  }
  async function fetchNav(isin) {
    const ins = await q({ type: 'instrument', id: isin }, 8000);
    if (!ins) return;
    const fi = ins.fundInfo || {};
    const v = parseFloat(fi.netAssetValue);
    navC[isin] = { t: Date.now(), v: v > 0 ? v : null, d: fi.netAssetValueDate || null };
    navChg = true;
  }
  function saveNav() {
    try {
      const disk = JSON.parse(localStorage.getItem('trsort.nav') || '{}') || {};
      for (const k in disk) { const d = disk[k], m = navC[k]; if (d && d.t && (!m || d.t > m.t)) { navC[k] = d; perfDirty = true; } }
      if (navChg) { navChg = false; localStorage.setItem('trsort.nav', JSON.stringify(navC)); }
    } catch (e) { /* spazio pieno */ }
  }
  // ANDAMENTO (richiesta utente): tanto piu alto quanto piu ripida e la salita della curva dei prezzi e quanto piu
  // piccole sono le flessioni verso il basso. Per ogni periodo, sui prezzi TR (aggregateHistoryLight):
  //   G  = crescita della retta di tendenza (regressione sul logaritmo del prezzo) nell'intero periodo, in %
  //   UI = flessione media dai massimi (Ulcer index, radice della media dei quadrati), in %
  //   DD = flessione massima dal massimo precedente, in %
  //   Andamento = G - UI - DD/2 -> curva in discesa o con flessioni grandi = valore negativo
  let trC = {};
  try { trC = JSON.parse(localStorage.getItem('trsort.trend') || '{}') || {}; } catch (e) { trC = {}; }
  const TR_LONG = 12 * 3600e3;
  const senzaMd = (c) => !!c && typeof c === 'object' && c.md === undefined;
  const trStale = (e) => { if (e.tl && (e.span === undefined || (e.span < 1750 && e.dda === undefined) || e.pv !== e.tl || senzaMd(e.y) || senzaMd(e.y3))) e.tl = Math.min(e.tl, Date.now() - TR_LONG - 1); };
  for (const k of Object.keys(trC)) if (!trC[k] || !/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(k) || Date.now() - (trC[k].tl || 0) > 3 * 86400e3) delete trC[k];
  for (const k of Object.keys(trC)) { const e = trC[k]; trStale(e); if (e.d === null || e.w === null) e.retry = 1; }
  let trChg = false, trBusy = false;
  function trendOf(pts, minN) {
    if (!pts) return null;
    pts = pts.filter((p) => p.c > 0 && isFinite(p.x));
    if (pts.length < (minN || 8)) return null;
    const x0 = pts[0].x, span = pts[pts.length - 1].x - x0;
    if (!(span > 0)) return null;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of pts) { const x = (p.x - x0) / span, y = Math.log(p.c); sx += x; sy += y; sxx += x * x; sxy += x * y; }
    const n = pts.length, b = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    const G = (Math.exp(b) - 1) * 100;
    let pk = 0, dd = 0, s2 = 0;
    const ds = [];
    for (const p of pts) { pk = Math.max(pk, p.c); const d = 1 - p.c / pk; dd = Math.max(dd, d); s2 += d * d; ds.push(d); }
    const UI = Math.sqrt(s2 / n) * 100, DD = dd * 100;
    // ribasso mediano: mediana della distanza dal massimo precedente su tutti i punti del periodo
    ds.sort((x, y) => x - y);
    const MD = (ds.length % 2 ? ds[(ds.length - 1) / 2] : (ds[ds.length / 2 - 1] + ds[ds.length / 2]) / 2) * 100;
    return { v: Math.round((G - UI - DD / 2) * 100) / 100, g: Math.round(G * 100) / 100, ui: Math.round(UI * 100) / 100, dd: Math.round(DD * 100) / 100, md: Math.round(MD * 100) / 100 };
  }
  async function aggr(isin, range) {
    const one = (ex) => q({ type: 'aggregateHistoryLight', range, id: isin + '.' + ex }, 10000);
    let a = await one('TIB');
    if (!a || !Array.isArray(a.aggregates) || a.aggregates.length < 8) {
      const he = await q({ type: 'homeInstrumentExchange', id: isin }, 5000);
      const ex = he && he.exchangeId;
      if (ex && ex !== 'TIB') { const b = await one(ex); if (b && Array.isArray(b.aggregates) && (!a || !Array.isArray(a.aggregates) || b.aggregates.length > a.aggregates.length)) a = b; }
    }
    if (!a) return null;
    return ((a && a.aggregates) || []).map((x) => ({ x: Number(x.time), c: parseFloat(x.close) })).filter((x) => x.c > 0 && x.x > 0).sort((p, q2) => p.x - q2.x);
  }
  // Punti anomali nello storico TR: un salto grande che rientra con un salto uguale e contrario (es. +20% e ritorno su un
  // titolo di Stato a 1-3 anni) non e un movimento vero e gonfiava volatilita e ribassi. Si tolgono solo i blocchi in cui
  // uscita e rientro sono salti singoli speculari e in mezzo il prezzo resta sul livello sbagliato: crolli e rimbalzi veri,
  // che si muovono per gradi, restano. Soglia: 10 volte il passo mediano dello strumento, almeno 4% (5% settimanale)
  function pulisci(a) {
    if (!a || a.length < 10) return a;
    const passi = [];
    for (let i = 1; i < a.length; i++) passi.push(Math.abs(Math.log(a[i].c / a[i - 1].c)));
    const m = passi.sort((p, q2) => p - q2)[Math.floor(passi.length / 2)];
    const settimanale = (a[a.length - 1].x - a[0].x) / (a.length - 1) > 4 * 864e5;
    const soglia = Math.max(settimanale ? 0.05 : 0.04, 10 * m);
    const salto = (x, y) => Math.log(x.c / y.c);
    let out = [a[0]];
    for (let i = 1; i < a.length; i++) {
      const base = out[out.length - 1], J = salto(a[i], base);
      if (Math.abs(J) > soglia) {
        // i primi punti sbagliati: il livello nuovo resta, quello iniziale era l'errore
        if (out.length <= 3 && a.length > i + 8 && a.slice(i + 1, i + 9).every((p) => Math.abs(salto(p, a[i])) < soglia / 2)) { out = [a[i]]; continue; }
        let rientro = 0;
        for (let j = i + 1; j < a.length && j <= i + 40; j++) {
          const R = salto(a[j], a[j - 1]);
          if (R * J < 0 && Math.abs(R) > 0.75 * Math.abs(J) && Math.abs(salto(a[j], base)) < Math.max(0.15 * Math.abs(J), Math.min(0.35 * Math.abs(J), 2 * m * Math.sqrt(j - i + 1)))) { rientro = j; break; }
          if (Math.abs(salto(a[j], a[i])) > 0.35 * Math.abs(J)) break;
        }
        if (rientro) { out.push(a[rientro]); i = rientro; continue; }
      }
      out.push(a[i]);
    }
    return out;
  }
  // volatilita annua di lungo periodo dallo storico a 5 anni: scarti al quadrato divisi per gli anni coperti (vale con
  // punti giornalieri o settimanali). I crolli veri contano; si saltano solo i frazionamenti (rapporto intero) e l'assurdo
  const frazionamento = (lr) => Math.abs(lr) > 1.6 || [2, 3, 4, 5, 8, 10, 20].some((k) => Math.abs(Math.exp(Math.abs(lr)) / k - 1) < 0.02);
  function sigLungo(a, anni, punti) {
    if (!a || a.length < (punti || 50)) return null;
    const anno = 365.25 * 864e5, T = (a[a.length - 1].x - a[0].x) / anno;
    if (!(T >= (anni || 2.5))) return null;
    const passi = [];
    let somma = 0, t = 0;
    for (let j = 1; j < a.length; j++) {
      const lr = Math.log(a[j].c / a[j - 1].c), dt = (a[j].x - a[j - 1].x) / anno;
      if (!frazionamento(lr)) { passi.push([lr, dt]); somma += lr; t += dt; }
    }
    if (!(t > T * 0.8)) return null;
    const mu = somma / t;
    return Math.round(Math.sqrt(passi.reduce((s9, [lr, dt]) => s9 + (lr - mu * dt) * (lr - mu * dt), 0) / t) * 1e4) / 1e4;
  }
  async function fetchTrend(isin, long) {
    const o = Object.assign({}, trC[isin] || {});
    const [d1, d5] = await Promise.all([aggr(isin, '1d'), aggr(isin, '5d')]);
    // richiesta senza risposta (rete o limite): NON si salva "nessun dato", si riprova (prima restava vuoto per 12 ore)
    if (d1) o.d = trendOf(d1, 4);
    if (d5) o.w = trendOf(d5);
    let ok = !!(d1 && d5);
    if (long) {
      const [y1r, y5r] = await Promise.all([aggr(isin, '1y'), aggr(isin, '5y')]);
      const y1 = y1r && pulisci(y1r), y5 = y5r && pulisci(y5r);
      const cut = (a, days) => { if (!a || !a.length) return null; const t = a[a.length - 1].x - days * 864e5; return a.filter((p) => p.x >= t); };
      const y1ok = !!y1 && (y1.length >= 8 || !(o.span >= 60));
      if (y1ok) { o.m1 = trendOf(cut(y1, 31)); o.m3 = trendOf(cut(y1, 91)); o.m6 = trendOf(cut(y1, 183)); }
      // volatilita annua vera (deviazione standard dei rendimenti giornalieri): l'escursione 52 settimane
      // scambiava una salita regolare per volatilita
      if (y1ok && y1.length >= 100) {
        const rr = []; for (let j = 1; j < y1.length; j++) rr.push(Math.log(y1[j].c / y1[j - 1].c));
        const mean = rr.reduce((a, b) => a + b, 0) / rr.length;
        o.sig = Math.round(Math.sqrt(rr.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (rr.length - 1) * 252) * 1e4) / 1e4;
      } else if (y1ok) o.sig = null;
      if (y1ok) o.y = trendOf(y1);
      // 3 anni: serve storia di almeno ~3 anni, altrimenti n.d.
      // risposta monca (meno di 8 punti con una storia lunga gia nota): si tengono i valori di prima
      if (y5 && (y5.length >= 8 || !(o.span >= 60))) {
        const y3 = cut(y5, 1096), tutta = trendOf(y5);
        o.y3 = y3 && y3.length && y5[0].x <= y5[y5.length - 1].x - 1050 * 864e5 ? trendOf(y3) : null;
        o.span = y5.length ? Math.round((y5[y5.length - 1].x - y5[0].x) / 864e5) : 0;
        o.y5 = o.span >= 1750 ? trendOf(y5) : null;
        o.dda = tutta ? tutta.dd : null;
        o.sigL = sigLungo(y5);
      } else if (y5) { if (o.dda === undefined) o.dda = null; if (o.sigL === undefined) o.sigL = null; }
      // se il giornaliero dice ancora un ribasso a 1 anno impossibile (ben oltre quello di tutto il periodo), volatilita e
      // andamenti dell'ultimo anno si leggono dallo storico a 5 anni (settimanale)
      if (y1 && y5) {
        o.pul = y1r.length - y1.length + (y5r.length - y5.length);
        o.sporco = 0;
        if (o.y && typeof o.dda === 'number' && o.y.dd > o.dda * 1.2 + 3) {
          const a = cut(y5, 366), sw = sigLungo(a, 0.8, 40);
          if (sw !== null) { o.sig = sw; o.y = trendOf(a); o.m6 = trendOf(cut(y5, 183)); o.m3 = trendOf(cut(y5, 91)); o.m1 = trendOf(cut(y5, 31), 4); o.sporco = 1; senzaMedie(etfH[isin]); }
        }
        o.tl = Date.now(); o.pv = o.tl;
      } else ok = false;
    }
    if (ok) { o.ts = Date.now(); delete o.retry; delete o.fail; }
    else if ((o.fail = (o.fail || 0) + 1) >= 3) { // tre tentativi a vuoto: per questo strumento il grafico non c'e
      if (!d1 && o.d === undefined) o.d = null;
      if (!d5 && o.w === undefined) o.w = null;
      if (long) { if (o.span === undefined) o.span = 0; if (o.dda === undefined) o.dda = null; if (o.sigL === undefined) o.sigL = null; o.tl = Date.now() - TR_LONG + 1800e3; o.pv = o.tl; } // storico lungo: riprova fra 30 min
      o.ts = Date.now(); delete o.retry; delete o.fail;
    } else o.retry = Date.now() + 120e3;
    trC[isin] = o;
    trChg = true;
    perfDirty = true;
  }
  function saveTrend() {
    try {
      const disk = JSON.parse(localStorage.getItem('trsort.trend') || '{}') || {};
      for (const k in disk) { const d = disk[k], m = trC[k]; if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(k)) { trChg = true; continue; } if (d && (d.ts || 0) > ((m && m.ts) || 0)) { trStale(d); trC[k] = d; perfDirty = true; } }
      if (trChg) { trChg = false; localStorage.setItem('trsort.trend', JSON.stringify(trC)); }
    } catch (e) { /* spazio pieno */ }
  }
  /* PUNTEGGI DI TREND 1-10 (utente 7/12/2026): piu l'andamento e positivo e in crescita, piu alto il punteggio.
     Per ogni periodo: rendimento TR del periodo rapportato a una soglia (oltre la soglia = massimo), meno mezzo
     punto per le flessioni della curva (media + meta della massima, rapportate alla stessa soglia). Media pesata,
     portata su 1-10: 10 = salita forte e regolare, 5,5 = fermo, 1 = discesa forte. */
  const TS_DEF = {
    rec: [['d', '1 giorno', 2, 15, 'd'], ['w', '1 settimana', 4, 20, 'w'], ['m1', '1 mese', 8, 30, 'm'], ['m3', '3 mesi', 15, 35, 'm3']],
    int: [['m3', '3 mesi', 15, 30, 'm3'], ['m6', '6 mesi', 22, 30, null], ['y', '1 anno', 30, 40, 'y']],
    lun: [['y', '1 anno', 30, 30, 'y'], ['y3', '3 anni', 60, 35, 'y3'], ['y5', '5 anni', 100, 35, 'y5']]
  };
  // undefined = in caricamento; null = storia troppo corta; altrimenti { score, parti }
  function trendScore(r, g) {
    if (!r) return undefined;
    const isin = String(r.isin || r.id || ''), t = trC[isin], p = perf[isin];
    if (!t || t.span === undefined) return undefined;
    if ((g === 'int' && t.span < 330) || (g === 'lun' && t.span < 1050)) return null;
    let sum = 0, tot = 0;
    const parti = [];
    for (const [k, nome, soglia, peso, pk] of TS_DEF[g]) {
      if (k === 'y5' && t.span < 1750) continue;
      const c = t[k] || null;
      const ret = pk && p && !p.f && typeof p[pk] === 'number' ? p[pk] : c ? c.g : null;
      if (ret === null) continue;
      const forza = clamp(ret / soglia, -1, 1);
      const flessioni = c ? clamp((c.ui + c.dd / 2) / soglia, 0, 1) : 0;
      sum += clamp(forza - 0.5 * flessioni, -1, 1) * peso;
      tot += peso;
      parti.push([nome, ret, c]);
    }
    if (tot < 60) return null;
    return { score: Math.round((1 + 4.5 * (sum / tot + 1)) * 10) / 10, parti };
  }
  const tsVal = (r, g) => { const x = trendScore(r, g); return x === undefined ? undefined : x ? x.score : null; };
  window.__trsortScore = (r, g) => trendScore(r, g);
  /* CRESCITA DEL RENDIMENTO (utente 8/12/2026): "TR tot" = crescita del rendimento da 1 giorno a 1 anno, "TL tot" = da 1 a
     3 anni. Solo variazioni di prezzo Trade Republic, senza flessioni: per ogni periodo la variazione divisa per una soglia
     (oltre la soglia vale il massimo), media pesata portata su 1-10: 10 = in forte crescita in tutti i periodi,
     5,5 = fermo, 1 = in forte calo. Soglie e pesi non indicati dall'utente. [chiave, nome, soglia %, peso] */
  const CR_DEF = {
    tr: { nome: 'TR tot (da 1 giorno a 1 anno)', giorni: 330, p: [['d', '1 giorno', 2, 5], ['w', '1 settimana', 4, 10], ['m', '1 mese', 8, 20], ['m3', '3 mesi', 15, 25], ['y', '1 anno', 30, 40]] },
    tl: { nome: 'TL tot (da 1 a 3 anni)', giorni: 1050, p: [['y', '1 anno', 30, 40], ['y3', '3 anni', 60, 60]] }
  };
  // undefined = in caricamento; null = storia troppo corta; altrimenti { score, tutto: variazione dell'intero periodo, parti }
  function crescita(r, g) {
    if (!r) return undefined;
    const isin = String(r.isin || r.id || ''), t = trC[isin], p = perf[isin];
    if (!t || t.span === undefined || !p || p.f) return undefined;
    const D = CR_DEF[g], fine = D.p[D.p.length - 1][0];
    if (t.span < D.giorni || typeof p[fine] !== 'number') return null;
    let sum = 0, tot = 0;
    const parti = [];
    for (const [k, nome, soglia, peso] of D.p) {
      if (typeof p[k] !== 'number') continue;
      sum += clamp(p[k] / soglia, -1, 1) * peso;
      tot += peso;
      parti.push([nome, p[k]]);
    }
    return { score: Math.round((1 + 4.5 * (sum / tot + 1)) * 10) / 10, tutto: p[fine], parti };
  }
  const crVal = (r, g) => { const x = crescita(r, g); return x === undefined ? undefined : x ? x.score : null; };
  function trendVal(r, k) {
    if (!r) return undefined;
    const e = trC[String(r.isin || r.id || '')];
    if (!e || !(k in e)) return undefined;
    return e[k] ? e[k].v : null;
  }
  // ANDAMENTO TOTALE (utente 8/12/2026): sugli andamenti a 1 mese, 3 mesi e 1 anno, il piu basso fra la media e il valore
  // centrale: con due periodi negativi e negativo, e un crollo in un solo periodo lo abbassa. Serve almeno 11 mesi di storia,
  // altrimenti "1 anno" sarebbe un periodo piu corto. undefined = in caricamento; null = non calcolabile
  function andTot(r) {
    const v = ['m1', 'm3', 'y'].map((k) => trendVal(r, k));
    if (v.some((z) => z === undefined)) return undefined;
    const e = trC[String(r.isin || r.id || '')];
    if (v.some((z) => z === null) || !(e.span >= 330)) return null;
    return Math.round(Math.min((v[0] + v[1] + v[2]) / 3, v.slice().sort((a, b) => a - b)[1]) * 100) / 100;
  }
  let trCl = 0, trClAt = 0;
  // ultimo momento di mercato aperto (passi di 15 minuti), ricalcolato al massimo ogni 10 minuti
  function trCloseT(now) {
    if (now - trClAt < 600e3) return trCl;
    let t = now;
    for (let i = 0; i < 400 && !marketOpen(t); i++) t -= 900e3;
    trCl = t; trClAt = now;
    return t;
  }
  const usaAndamento = (st) => !!st && (/^(trend|ts)/.test(st.key || '') || activeFilters(st).some(([id]) => /^(trend|ts)/.test(id)));
  // volatilita e massimo ribasso dello storico entrano negli scenari, nel netto atteso e nella convenienza: serve lo storico di tutta la
  // tabella se filtrata su queste colonne (chi e escluso va calcolato lo stesso) o, nelle schede normali, se ordinata
  const usaStorico = (id) => /^(exp|m2|ra)/.test(String(id || '')) || id === 'convLive' || id === 'rzVol';
  const serveStorico = (ast) => { const st = state.get(ast); return !!st && (activeFilters(st).some(([id]) => usaStorico(id)) || (!isSelEtf(ast) && !isSelStockAst(ast) && usaStorico(st.key))); };
  async function trendRun() {
    if (trBusy || !ws || ws.readyState !== 1 || (!isLeader && (document.visibilityState !== 'visible' || performance.now() < 90e3))) return;
    const margine = isLeader ? 0 : 120e3;
    const now = Date.now(), open = marketOpen(now), closeT = open ? 0 : trCloseT(now), want = [], seen = new Set();
    // pri: 2 = riga a schermo, 1 = tabella filtrata o ordinata per andamento, 0 = altre righe delle schede selezionate
    const add = (i, pri, soloLungo) => {
      if (!i || seen.has(i) || !/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(i)) return; // solo ISIN (no righe segnaposto)
      seen.add(i);
      const e = trC[i];
      if (e && e.retry > now) return;
      const long = !e || !e.tl || now - e.tl > TR_LONG + margine;
      const short = !e || !e.ts || e.retry > 0 || (open ? now - e.ts > (pri ? LIVE_TTL : COLD_TTL) + margine : e.ts < closeT - margine);
      if (long || (short && !soloLungo)) want.push([i, long, pri]);
    };
    hot.forEach((i) => add(i, 2));
    // TUTTI gli strumenti della tabella, non solo quelli rimasti dopo il filtro (prima chi non aveva il dato veniva
    // escluso dal filtro e quindi non veniva mai calcolato: lista vuota)
    for (const ast of astCache) if (usaAndamento(state.get(ast))) for (const r of baseRows(ast)) add(String(r.isin || r.id || ''), 1);
    for (const ast of astCache) if (isSelEtf(ast) || isSelStockAst(ast)) for (const r of (state.get(ast) && state.get(ast).view) || baseRows(ast)) add(String(r.isin || r.id || ''), 0);
    // per ultimi e senza ripassare i grafici brevi: serve solo lo storico lungo (ogni 12 ore)
    for (const ast of astCache) if (serveStorico(ast)) for (const r of baseRows(ast)) add(String(r.isin || r.id || ''), 0, true);
    for (const ast of riaAperte()) for (const r of riaForecastRows(ast, now)) add(String(r.isin || r.id || ''), 0, true);
    // dopo la pulizia degli storici si rileggono una volta anche gli strumenti esclusi dai criteri della scheda
    for (const ast of astCache) if (isSelEtf(ast) || isSelStockAst(ast)) for (const r of baseRows(ast)) {
      const i = String(r.isin || r.id || ''), e = trC[i];
      if (e && e.tl && e.pv !== e.tl) add(i, 0, true);
    }
    if (!want.length) return;
    want.sort((a, b) => b[2] - a[2]);
    trBusy = true;
    let k = 0, done = 0;
    // la coda puo durare minuti: le righe arrivate a schermo senza grafici (scorrimento, riordino, cambio scheda) passano davanti
    const presi = new Set();
    const aSchermo = () => {
      for (const el of document.querySelectorAll('[data-row-id]')) {
        const i = el.getAttribute('data-row-id'), e = trC[i];
        if (!presi.has(i) && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(i) && (!e || (e.span === undefined && !(e.retry > Date.now())))) return [i, true];
      }
      return null;
    };
    const worker = async () => {
      while (k < want.length && ws && ws.readyState === 1) {
        const [i, long] = aSchermo() || want[k++];
        if (presi.has(i)) continue;
        presi.add(i);
        try { await fetchTrend(i, long); } catch (e) { /* salta lo strumento */ }
        done++;
        if (done % 20 === 0) { badge('Andamento: grafici ' + done + '/' + want.length + '…', 'trend'); saveTrend(); }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    badge('', 'trend');
    saveTrend();
    trBusy = false;
  }
  window.__trsortTrend = (isin) => trC[isin];
  window.__trsortTrendCalc = trendOf;
  window.__trsortTrendSet = (isin, o) => { trC[isin] = o; perfDirty = true; };
  /* ---------- STIME DI TRADE REPUBLIC per il rialzo atteso (utente 8/12/2026) ----------
     Azioni: stockDetails -> numero di giudizi e distanza fra obiettivo piu alto e piu basso (affidabilita; l'obiettivo
     usato resta quello dello screener, che arriva con la riga). ETF azionari: etfDetails -> titoli contenuti e pesi;
     l'upside del fondo e la media pesata degli upside dei titoli che hanno un obiettivo (look-through).
     Letture con la stessa richiesta della scheda dello strumento nell'app. Formati NON garantiti da TR: ogni lettura e
     prudente, una risposta vuota o inattesa non cancella mai un dato buono, i conteggi finiscono nella verifica. */
  const RA_FRESCO = 6 * 3600e3, RA_NORMALE = 24 * 3600e3, RA_COMP = 7 * 86400e3, RA_VUOTO = 86400e3;
  const raDiag = { az: { chieste: 0, risposte: 0, stime: 0, chiavi: null, rapp: [] }, etf: { chieste: 0, risposte: 0, composizioni: 0, chiavi: null, voce: null }, obiettivi: 0, errore: '' };
  window.__trsortStime = () => ({ diag: raDiag, azioni: Object.keys(fwdC).length, etf: Object.keys(etfLtC).length, obiettivi: Object.keys(tgC).length, composizioni: raComp.size });
  const raNum = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };
  // stockDetails -> { t, n, D, tp } oppure null se non contiene giudizi ne obiettivi
  function raLeggiAzione(v) {
    const a = v && v.analystRating;
    if (!a) return null;
    const rec = a.recommendations || {};
    let n = 0;
    for (const k of ['buy', 'outperform', 'hold', 'underperform', 'sell']) { const x = raNum(rec[k]); if (x > 0) n += x; }
    const tp = a.targetPrice || {}, avg = raNum(tp.average), hi = raNum(tp.high), lo = raNum(tp.low);
    const D = avg > 0 && lo > 0 && lo <= avg && hi >= avg ? Math.round((hi - lo) / avg * 1000) / 1000 : null;
    if (!n && !(avg > 0)) return null;
    return { n: n && n <= 200 ? Math.round(n) : null, D, tp: avg > 0 ? avg : null };
  }
  // etfDetails -> [[isin, peso 0-1], ...] dal peso piu alto; null se il formato non convince
  function raLeggiComposizione(v) {
    const L = v && (Array.isArray(v.composition) ? v.composition : Array.isArray(v.holdings) ? v.holdings : null);
    if (!L || !L.length) return null;
    const out = [], visti = new Set();
    let somma = 0;
    for (const z of L) {
      if (!z) continue;
      const i = String(z.isin || z.instrumentId || '').slice(0, 12), w = raNum(z.holdingPercent !== undefined ? z.holdingPercent : z.percentage !== undefined ? z.percentage : z.weight);
      if (!ISIN_RE.test(i) || !(w > 0) || visti.has(i)) continue;
      visti.add(i);
      out.push([i, w]); somma += w;
    }
    // somma fino a 1,5 = pesi in frazione, altrimenti in percento; oltre il 105% il dato non e un elenco di pesi
    const unita = somma <= 1.5 ? 1 : 100;
    if (!out.length || somma / unita > 1.05) return null;
    return out.sort((a, b) => b[1] - a[1]).slice(0, 150).map(([i, w]) => [i, Math.round(w / unita * 1e6) / 1e6]);
  }
  // stessa prudenza delle azioni sugli obiettivi gonfiati: compressi oltre +35, riportati verso la mediana oltre +65
  function raTit(u) {
    let v = u > RA.tap ? RA.tap + RA.comp * (u - RA.tap) : u;
    const um = raUm === null ? RA.umDef : raUm;
    if (u > RA.anom && v > um) v = um + (v - um) * clamp((80 - u) / (80 - RA.anom), 0, 1);
    return Math.max(-30, v);
  }
  // look-through: media pesata degli upside dei titoli contenuti con un obiettivo di non oltre 24 ore;
  // fr = quota di quel peso con dati degli ultimi 20 minuti
  function raLookThrough(comp) {
    let s = 0, cov = 0, n = 0, fr = 0;
    const now = Date.now();
    for (const [i, w] of comp) {
      const t = tgC[i];
      if (!t || now - t[1] > 86400e3) continue;
      s += w * raTit(t[0]); cov += w; n++;
      if (now - t[1] < 20 * 60e3) fr += w;
    }
    return n >= 5 && cov > 0 ? { u: r2(s / cov), cov: Math.round(Math.min(1, cov) * 1000) / 1000, n, fr: fr / cov } : null;
  }
  const raComp = new Map(); // chiave indice (o isin) -> { t, c }
  let raCompPronte = false, raBusy = false, raSalvate = 0, raCambi = 0, raTgT = 0, raTgBusy = false, raCalcT = 0, raGiro = 0;
  const raProvate = new Map(); // isin -> non richiedere prima di
  // risposte arrivate ma senza dati utili: ricordate anche dopo una ricarica (isin -> non richiedere prima di)
  const raVuoti = leggi('trsort.ravuoti');
  let raVuotiNuovi = false;
  for (const k of Object.keys(raVuoti)) if (!(raVuoti[k] > Date.now())) delete raVuoti[k];
  const raVuoto = (isin, d, valide) => {
    raVuoti[isin] = Date.now() + RA_VUOTO;
    raVuotiNuovi = true;
    // tante risposte e nessuna leggibile: il formato non e quello atteso, si smette per 6 ore
    if (d.risposte >= 60 && !valide && !(d === raDiag.etf ? raComp.size : Object.keys(fwdC).length)) d.fermo = Date.now() + 6 * 3600e3;
  };
  function raDb() {
    return new Promise((res, rej) => {
      const o = indexedDB.open('trsort-lt', 1);
      o.onupgradeneeded = () => { o.result.createObjectStore('comp', { keyPath: 'k' }); };
      o.onsuccess = () => res(o.result);
      o.onerror = () => rej(o.error);
    });
  }
  async function raCompCarica() {
    if (raCompPronte) return;
    raCompPronte = true;
    try {
      const db = await raDb();
      const all = await new Promise((res) => { const g = db.transaction('comp').objectStore('comp').getAll(); g.onsuccess = () => res(g.result || []); g.onerror = () => res([]); });
      db.close();
      for (const x of all) if (x && x.k && Array.isArray(x.c) && Date.now() - x.t < 2 * RA_COMP) raComp.set(x.k, { t: x.t, c: x.c });
    } catch (e) { /* si riscaricano */ }
  }
  // composizione scaricata nel frattempo da un'altra finestra: si legge dal disco invece di richiederla
  async function raCompLeggi(k) {
    try {
      const db = await raDb();
      const x = await new Promise((res) => { const g = db.transaction('comp').objectStore('comp').get(k); g.onsuccess = () => res(g.result); g.onerror = () => res(null); });
      db.close();
      if (x && Array.isArray(x.c) && Date.now() - x.t < RA_COMP) { raComp.set(k, { t: x.t, c: x.c }); return raComp.get(k); }
    } catch (e) { /* si richiede a TR */ }
    return null;
  }
  async function raCompSalva(k, v) {
    raComp.set(k, v);
    try { const db = await raDb(); db.transaction('comp', 'readwrite').objectStore('comp').put({ k, t: v.t, c: v.c }); db.close(); } catch (e) { /* solo in memoria */ }
  }
  const raChiave = (r) => idxKey(r) || String(r.isin || r.id || '');
  // unione con quanto salvato dalle altre finestre: per ogni strumento vince il piu recente
  function raUnisci() {
    let n = false;
    const d = leggi('trsort.fwd'), l = leggi('trsort.lt'), g = leggi('trsort.tg'), now = Date.now();
    // le voci scadute restano sul disco fino alla prossima scrittura: non vanno riprese
    for (const k in d) if (d[k] && now - d[k].t < 14 * 86400e3 && (!fwdC[k] || d[k].t > fwdC[k].t)) { fwdC[k] = d[k]; n = true; }
    for (const k in l) if (l[k] && now - l[k].t < 14 * 86400e3 && (!etfLtC[k] || l[k].t > etfLtC[k].t)) { etfLtC[k] = l[k]; n = true; }
    const vu = leggi('trsort.ravuoti');
    for (const k in vu) if (vu[k] > now && !(raVuoti[k] >= vu[k])) raVuoti[k] = vu[k];
    for (const k in g) if (g[k] && now - g[k][1] < 7 * 86400e3 && (!tgC[k] || g[k][1] > tgC[k][1])) { if (!tgC[k] || tgC[k][0] !== g[k][0]) raTgNuovi = true; tgC[k] = g[k]; }
    return n;
  }
  function raSalva() {
    raSalvate = Date.now();
    try {
      raUnisci();
      localStorage.setItem('trsort.fwd', JSON.stringify(fwdC));
      localStorage.setItem('trsort.lt', JSON.stringify(etfLtC));
      localStorage.setItem('trsort.ravuoti', JSON.stringify(raVuoti));
      raVuotiNuovi = false;
    } catch (e) { /* spazio pieno */ }
    raRiferimento();
    if (raCambi) { raCambi = 0; m2Bump++; perfDirty = true; } // netto, convenienza, filtri e ordine seguono le stime nuove
  }
  // upside del fondo dalla composizione e dagli obiettivi in memoria; px = prezzo dell'ETF all'ora di quegli obiettivi,
  // cosi fra due letture l'upside segue il prezzo live. Se gli obiettivi non sono quasi tutti appena letti, o il prezzo
  // dell'ETF e vecchio, resta il calcolo precedente (coppia obiettivo-prezzo coerente).
  function raFondo(isin, comp) {
    const x = raLookThrough(comp), p = perf[isin], old = etfLtC[isin], now = Date.now();
    if (!x) return;
    const fresco = x.fr >= 0.8;
    const px = fresco && p && !p.f && p.px > 0 && p.t > LIVE_T0 && (now - p.t < 75 * 60e3 || !marketOpen(now)) ? p.px : null;
    if (old && !fresco) return;
    if (old && old.px > 0 && px === null) { old.t = now; return; }
    const uguale = old && Math.abs(old.u - x.u) < 0.3 && Math.abs(old.cov - x.cov) < 0.02 && (px === null || (old.px > 0 && Math.abs(px / old.px - 1) < 0.005));
    if (uguale) { old.t = now; return; }
    raCambi++;
    etfLtC[isin] = { t: now, u: x.u, cov: x.cov, n: x.n, px };
  }
  // upside mediano degli ETF con titoli noti (un valore per composizione: i fondi sullo stesso indice contano una volta)
  function raRiferimento() {
    const m = new Map();
    for (const k in etfLtC) { const x = etfLtC[k]; if (x && x.cov >= RA.covMin && typeof x.u === 'number') m.set(x.u + '|' + x.cov, x.u); }
    if (m.size < 30) return;
    const v = [...m.values()].sort((a, b) => a - b), med = Math.round(v[Math.floor(v.length / 2)] * 2) / 2;
    if (med !== raUmE) { raUmE = med; m2Bump++; perfDirty = true; try { localStorage.setItem('trsort.raume', String(med)); } catch (e) { /* spazio pieno */ } }
  }
  // elenco da leggere, in ordine: righe a schermo (2), lista mostrata nella scheda (1), tutto il resto (0)
  function raDaLeggere() {
    const now = Date.now(), etf = new Map(), az = new Map(), inLista = new Set(), riaLive = new Set();
    let selezione = false;
    for (const ast of astCache) {
      if (ast.isUnmounted) continue;
      const ria = isRiaAst(ast);
      if (!ria && !(isSelEtf(ast) || isSelStockAst(ast))) continue;
      if (!ria) selezione = true;
      const st = state.get(ast);
      for (const r of ((st && st.view) || []).slice(0, 150)) inLista.add(String(r.isin || r.id || ''));
      for (const r of ria ? riaForecastRows(ast, now) : baseRows(ast)) {
        const i = String(r.isin || r.id || '');
        if (ria && pgStreamIds.has(i)) riaLive.add(i);
        if (ISIN_RE.test(i)) (isEtfR(r) ? etf : az).set(i, r);
      }
    }
    if (selezione) for (const r of m2ScItems || []) { const i = String(r.isin || ''); if (ISIN_RE.test(i) && !az.has(i)) az.set(i, r); }
    const out = [], presi = new Set(); // presi: un solo ETF per indice in coda
    const scegli = (m, tipo) => {
      for (const [i, r] of m) {
        if (raProvate.get(i) > now || raVuoti[i] > now || raDiag[tipo].fermo > now) continue;
        const pri = riaLive.has(i) ? 3 : hot.has(i) ? 2 : inLista.has(i) ? 1 : 0;
        if (tipo === 'az') {
          if (fwdC[i] && now - fwdC[i].t < (pri ? RA_FRESCO : RA_NORMALE)) continue;
          if (m2Up(r) === null) continue; // senza obiettivo non c'e nulla da pesare
        } else {
          const k = raChiave(r), c = raComp.get(k);
          // composizione gia nota: l'upside si ricalcola senza richieste
          if (c && now - c.t < RA_COMP) { if (!etfLtC[i]) raFondo(i, c.c); continue; }
          if (presi.has(k) || m2In(r).bond || isLev(r)) continue;
          presi.add(k);
        }
        out.push([tipo, i, r, pri]);
      }
    };
    scegli(etf, 'etf');
    scegli(az, 'az');
    return { want: out.sort((a, b) => b[3] - a[3]), etf };
  }
  async function raFetch(tipo, isin, r) {
    const type = tipo === 'az' ? 'stockDetails' : 'etfDetails', d = raDiag[tipo === 'az' ? 'az' : 'etf'];
    if (d.fermo && d.fermo <= Date.now()) { d.fermo = 0; d.chieste = 0; d.risposte = 0; } // nuovo tentativo dopo la pausa
    d.chieste++;
    const modi = [{ type, id: isin }, { type, id: isin, jurisdiction: 'IT' }];
    if (d.it) modi.reverse(); // prima il modo che ha risposto l'ultima volta
    let v = await q(modi[0], 8000);
    if (!v) { v = await q(modi[1], 8000); if (v) d.it = !d.it; }
    if (!v) {
      raProvate.set(isin, Date.now() + 30 * 60e3);
      if (d.chieste >= 12 && !d.risposte) d.fermo = Date.now() + 3600e3; // mai una risposta: si riprova fra un'ora
      return;
    }
    d.risposte++;
    if (!d.chiavi) d.chiavi = Object.keys(v).slice(0, 25);
    if (tipo === 'az') {
      const x = raLeggiAzione(v);
      if (!x) { raVuoto(isin, d, d.stime); return; }
      d.stime++;
      // controllo di valuta e di formato: obiettivo di stockDetails contro quello dello screener
      const tp0 = SN(r, 'fundamental.targetPrice');
      if (x.tp && tp0 > 0 && d.rapp.length < 200) d.rapp.push(Math.round(x.tp / tp0 * 1000) / 1000);
      const old = fwdC[isin];
      // una risposta parziale non cancella giudizi e distanza gia letti
      if (old) { if (x.n === null) x.n = old.n; if (x.D === null) x.D = old.D; }
      if (!old || old.n !== x.n || old.D !== x.D) raCambi++;
      fwdC[isin] = { t: Date.now(), n: x.n, D: x.D, tp: x.tp };
    } else {
      if (!d.voce) { const L = v.composition || v.holdings; if (Array.isArray(L) && L[0]) d.voce = Object.keys(L[0]).slice(0, 12); }
      const comp = raLeggiComposizione(v);
      if (!comp) { raVuoto(isin, d, d.composizioni); return; }
      d.composizioni++;
      await raCompSalva(raChiave(r), { t: Date.now(), c: comp });
      raFondo(isin, comp);
    }
  }
  // obiettivi di tutte le azioni anche con la sola scheda ETF aperta: stessa richiesta della lista dello screener azioni
  const raScreener = () => { for (const re of [SEL2_RE, SEL_RE]) for (const [id, x] of selList.map) if (x.type === 'SCREENER' && re.test(x.name)) return id; return null; };
  async function raObiettivi() {
    if (raTgBusy || Date.now() - raTgT < 15 * 60e3) return;
    await loadSelList();
    const id = raScreener() || [...selList.map].find(([, x]) => x.type === 'SCREENER' && RIA_RE.test(x.name))?.[0];
    if (!id) return;
    raTgBusy = true; raTgT = Date.now();
    try {
      const hd = new Headers(ultimiHdr || {});
      hd.set('content-type', 'application/json');
      const body = JSON.stringify(await selBaseOps(1e4));
      const cols = ['isin', 'core.shortName', 'technical.quoteLastPriceToday', 'fundamental.targetPrice'].join(',');
      let all = [], cur = null, pages = 0;
      do {
        let u = API + '/' + id + '/items/query?pageSize=1000&sortBy=technical.trAvgDailyValueTraded5d&sortOrder=desc&columns=' + cols;
        if (cur) u += '&cursor=' + encodeURIComponent(cur);
        const r = await nativeFetch.call(window, u, { method: 'POST', credentials: 'include', headers: hd, body });
        if (!r.ok) throw new Error('obiettivi ' + r.status);
        const j = await r.json();
        all = all.concat((j && j.items) || []);
        cur = j && j.cursor;
      } while (cur && ++pages < 12);
      raDiag.obiettivi = all.filter((r) => m2Up(r) !== null).length;
      raUniverse(all);
    } catch (e) { raDiag.errore = String((e && e.message) || e).slice(0, 80); }
    raTgBusy = false;
  }
  async function raRun() {
    // scarica la finestra guida (le altre ricevono i dati dalla memoria condivisa); se da 5 minuti la guida non lo fa
    // perche non ha le schede selezione, ci pensa una finestra visibile che le ha
    if (raBusy || !ws || ws.readyState !== 1) return;
    if (!isLeader && (document.visibilityState !== 'visible' || performance.now() < 120e3 || Date.now() - (+localStorage.getItem('trsort.raguida') || 0) < 5 * 60e3)) return;
    if (!astCache.some((a) => !a.isUnmounted && (isSelEtf(a) || isSelStockAst(a) || isRiaAst(a)))) return;
    const segna = () => { if (isLeader) { try { localStorage.setItem('trsort.raguida', String(Date.now())); } catch (e) { /* spazio pieno */ } } };
    segna();
    raBusy = true;
    try {
      await raCompCarica();
      await raObiettivi(); // obiettivi di tutte le azioni e loro mediana, senza i filtri dell'utente
      const { want, etf } = raDaLeggere();
      // upside dei fondi ricalcolato senza richieste: composizione nota e obiettivi o prezzo aggiornati
      if (etf.size && (raTgNuovi || Date.now() - raCalcT > 15 * 60e3)) {
        raTgNuovi = false; raCalcT = Date.now();
        let pezzo = performance.now();
        for (const [i, r] of etf) {
          const c = raComp.get(raChiave(r));
          if (c) raFondo(i, c.c);
          if (performance.now() - pezzo > 12) { await respiro(); pezzo = performance.now(); } // la pagina resta fluida
        }
        raRiferimento();
      }
      if (want.length) {
        let k = 0, fine = Math.min(want.length, 400); // a blocchi: il resto al giro dopo
        const worker = async () => {
          while (k < fine && ws && ws.readyState === 1) {
            const [tipo, i, r] = want[k++];
            if (raDiag[tipo].fermo > Date.now()) continue;
            if (tipo === 'etf') { let c = raComp.get(raChiave(r)); if (!c || Date.now() - c.t >= RA_COMP) c = await raCompLeggi(raChiave(r)); if (c) { raFondo(i, c.c); continue; } }
            else if (fwdC[i] && Date.now() - fwdC[i].t < RA_FRESCO) continue;
            try { await raFetch(tipo, i, r); } catch (e) { raDiag.errore = String((e && e.message) || e).slice(0, 80); }
            if (k % 20 === 0) { badge('Stime degli analisti: ' + k + '/' + want.length + '…', 'stime'); raSalva(); segna(); }
            await sleep(120);
          }
        };
        await Promise.all(Array.from({ length: 3 }, worker));
        badge('', 'stime');
      }
      if (raCambi || raVuotiNuovi || Date.now() - raSalvate > 10 * 60e3) raSalva();
    } finally { raBusy = false; }
  }
  // NETTO ATTESO − RIBASSO MEDIANO (utente 8/12/2026 sera): «sostituisci massimo ribasso con ribasso mediano a 3 anni;
  // per gli strumenti nuovi usa ribasso mediano a 1 anno». Ribasso mediano = mediana, su tutti i punti della finestra, della
  // distanza del prezzo dal massimo precedente (prezzi TR: 3 anni settimanali, 1 anno giornalieri). Meno di 3 anni di storia:
  // mediana a 1 anno; meno di 1 anno: ETF = mediana dei ribassi mediani a 3 anni dei gemelli (stesso indice, stessa copertura
  // valutaria, senza leva), altrimenti n.d. undefined = in caricamento; null = non calcolabile
  const anniTxt = (n) => (n === 1 ? '1 anno' : n + ' anni');
  function ribassoProprio(isin) {
    const e = trC[isin];
    if (!e || e.span === undefined) return undefined;
    if (e.y3 === undefined || e.y === undefined) return e.span > 0 ? undefined : null;
    if (e.y3) return e.y3.md === undefined ? undefined : { v: e.y3.md, w: 3 };
    if (e.y && e.span >= 330) return e.y.md === undefined ? undefined : { v: e.y.md, w: 1 };
    return null;
  }
  const ribInfo = new Map();
  function ribassoOss(r) {
    if (!r) return undefined;
    const isin = String(r.isin || r.id || ''), z = ribassoProprio(isin);
    if (z === undefined) return undefined;
    if (z !== null) {
      if (z.w === 3) ribInfo.delete(isin); else ribInfo.set(isin, { da: 'anno' });
      return z.v;
    }
    if (isEtfRow(r) && !isLev(r)) {
      const tag = rngTag(r), G = gemelli(), ok = [];
      if (tag !== null) for (const j of G.all.get(idxNorm(r)) || []) {
        const g = G.byI.get(j);
        if (j === isin || !g || isLev(g) || rngTag(g) !== tag) continue;
        const w = ribassoProprio(j);
        if (w && w.w === 3) ok.push([w.v, j]);
      }
      if (ok.length) {
        ribInfo.set(isin, { da: 'gemelli', n: ok.length, es: ok[0][1] });
        return r2(medi(ok.map((x) => x[0])));
      }
    }
    ribInfo.delete(isin);
    return null;
  }
  function menoRibasso(r, h) {
    if (!r) return undefined;
    const d = ribassoOss(r);
    if (d === null) return null;
    const n = m2Val(r, h);
    if (n === null) return null;
    return n === undefined || d === undefined ? undefined : r2(n - d);
  }
  /* RIALZO ATTESO A 2, 3 E 5 ANNI (utente 8/12/2026): non si ripete il 1° anno per N volte (gonfierebbe tutto). Il 1° anno e
     la colonna «1 anno»; dal 2° resta solo cio che dura: fondamentali, crescita del prezzo che rallenta, niente analisti,
     meno l'effetto della volatilita (caso centrale) e lo stesso limite per le azioni fuori requisiti: le ipotesi del netto.
     Per attendibilita: a 2 anni serve almeno 1 anno di prezzi, a 3 e 5 anni almeno 3; accanto al valore la forchetta in cui
     cade in 8 casi su 10. undefined = in caricamento; null = non calcolabile */
  const RA_STORIA = { 2: 330, 3: 1050, 5: 1050 };
  function raAnni(r, n) {
    if (!r) return undefined;
    const e = raStima(r);
    if (e === undefined) return undefined;
    if (e.P === null) return { v: null, why: e.why };
    const t = trC[String(r.isin || r.id || '')];
    if (!t || t.span === undefined) return undefined;
    if (!(t.span > 0)) return { v: null, why: 'Storico dei prezzi non disponibile al momento: nuovo tentativo più tardi' };
    if (!(t.span >= RA_STORIA[n])) return { v: null, why: 'Storia dei prezzi troppo corta per stimare ' + n + ' anni (serve almeno ' + (RA_STORIA[n] > 330 ? '3 anni' : '1 anno') + ')' };
    const x = m2In(r), sig = x.etf ? x.sig : Math.max(0.15, x.sig);
    const anni = [Math.max(-90, e.P)];
    let V = 1 + anni[0] / 100;
    for (let k = 1; k < n; k++) {
      const s = sigAnno(r, sig, k), lordo = e.T(k + 1) + e.A * RA.phi[Math.min(k, 4)] + (e.G2 || 0) * Math.pow(0.8, k - 1);
      const p = Math.max(-90, (e.porta && !e.porta.ok ? azLim(lordo) : lordo) - e.dpaid - Math.max(0, s * s - RA.sm * RA.sm) / 2 * 100);
      anni.push(p);
      V *= 1 + p / 100;
    }
    const sg = sigScen(r, sig, n), largo = Math.exp(Z10 * sg * Math.sqrt(n));
    const tassi = x.bond && BOND_BREVE_RE.test(String(r.name || '') + ' ' + String(r.underlyingIndex || ''));
    return { v: r2((V - 1) * 100), anni, giu: r2((V / largo - 1) * 100), su: r2((V * largo - 1) * 100), sig: sg, tassi };
  }
  const raAnniVal = (r, n) => { const z = raAnni(r, n); return z === undefined ? undefined : z.v; };
  const PERF_COLS = [
    { id: 'pgLiveMargin', calc: pgLiveMargin, fmt: 'liveMargin', sel: 2, size: 420, label: 'Margine netto al prezzo attuale (% · € · probabilità · P10 · ora)' },
    { id: 'pglPrice1w', calc: r => pgLivePrice(r, 7 / 365.25), h: 7 / 365.25, lbl: '1 settimana', fmt: 'livePrice', unit: 'estimated_price_return_pct_from_ask', sel: 2, size: 180, label: 'Performance stimata 1 settimana (%)' },
    ...[[1/12, '1 mese', '1m'], [0.25, '3 mesi', '3m'], [1, '1 anno', '1y'], [3, '3 anni', '3y']].map(([h,lbl,id]) => ({ id: 'pglPrice' + id, calc: r => pgLivePrice(r,h), h, lbl, fmt: 'livePrice', unit: 'estimated_price_return_pct_from_ask', no3: true, size: 180, label: 'Performance stimata ' + lbl + ' (%)' })),
    { id: 'pgObservedVol', calc: r => pgObservedRisk(r).volatility, fmt: 'observedVol', sel: 2, size: 170, label: 'Volatilità storica annua (%)' },
    { id: 'pgObservedMdd', calc: r => pgObservedRisk(r).maxDrawdown, fmt: 'observedMdd', sel: 2, size: 180, label: 'Ribasso massimo storico (%)' },
    { id: 'pgDataQuality', calc: pgDataQuality, fmt: 'dataQuality', sel: 2, size: 260, label: 'Qualità e disponibilità dati' },

    // solo nelle schede «rialzi recenti» (sel 3): un rialzo per orizzonte dal registro prezzi TR
    ...[15, 30, 60, 120, 720].map(min => ({ id: 'pgObsRet' + min, min, fmt: 'ria', sel: 2, unit: 'percent_price_return',
      lab: min === 720 ? '12 h' : min + ' min', size: 130, label: 'Rialzo ' + (min === 720 ? '12 h' : min + ' min') + ' (%)',
      calc: r => riaRankVal(r, min, 'verified') })),
    ...RIA_H.map(([n, l]) => ({ id: 'rz' + n, calc: (r) => riaRankVal(r, n), min: n, lab: l, fmt: 'ria', sel: 3,
      unit: RIA_OBSERVED.has(n) ? 'percent_price_return' : undefined,
      size: 145, label: 'Rialzo ultimi ' + l + (RIA_OBSERVED.has(n) ? ' (%)' : '') })),
    ...RIA_EXPECTED_H.map(period => ({ ...period, fmt: 'riaExpected', sel: 3, size: 165,
      label: 'Rialzo atteso ' + period.lbl + ' (%)', unit: 'estimated_price_return_pct_from_ask',
      calc: r => riaExpectedValue(r, period.h) })),
    { id: 'rzVol', calc: (r) => volAnnua(r), fmt: 'vol', sel: 3, size: 112, label: 'Volatilità annua (%)' }, // utente 9/12/2026
    ...[15, 30, 60].map((n) => ({ id: 'dIn' + n, calc: (r) => intraVal(r, n), min: n, fmt: 'intra', no3: true, size: 130, label: 'Rialzo ultimi ' + n + ' min (punti %)' })),
    { id: 'raTgt', calc: (r) => tpVal(r, 1), fmt: 'tp', size: 200, label: 'Target price (€ · da qui al target %)' },
    { id: 'raTgtD', calc: (r) => tpVal(r, -1), fmt: 'tp', diff: true, size: 200, label: 'Prezzo live − Target price (€ · %)' },
    { id: 'raTgtM', calc: (r) => tpVal(r, 1), fmt: 'marg', size: 170, label: 'Margine verso il prezzo obiettivo (%)' },
    { id: 'raTgtR', calc: gp52DisplayVal, sortCalc: gp52Val, unit: 'gain_to_loss_ratio', fmt: 'gp', size: 190, label: 'Rapporto guadagno/perdita 52 settimane' },
    { id: 'raVadS', calc: vadVal(smaVad), fmt: 'vadS', size: 190, label: 'Prezzo vs SMA 200G (% · punti)' },
    { id: 'raVadC', calc: vadVal(caloVad), fmt: 'vadC', size: 190, label: 'Calo dal massimo 52S (% · punti)' },
    { id: 'raVadP', calc: vadVal(ptVad), fmt: 'vadP', size: 170, label: 'Punti SMA 200G + calo dal massimo (0-4)' },
    { id: 'raPma', calc: pmaVal, fmt: 'pma', size: 200, label: 'Differenza dal PMA teorico (%)' },
    ...[1, 3, 5].map((n) => ({ id: 'raSf' + n, calc: (r) => sfUtVal(r, n), hs: n, fmt: 'sf', size: 210, label: 'CAGR netto atteso ' + (n === 1 ? '1 anno' : n + ' anni') + ' (% e € all\'anno)' })),
    { id: 'ra1w', no3: true, calc: (r) => raVal(r, 1 / 52), fmt: 'ra', size: 176, label: 'Rialzo atteso 1 settimana (%)' },
    { id: 'ra1m', no3: true, calc: (r) => raVal(r, 1 / 12), fmt: 'ra', size: 176, label: 'Rialzo atteso 1 mese (%)' },
    { id: 'ra3m', no3: true, calc: (r) => raVal(r, 0.25), fmt: 'ra', size: 176, label: 'Rialzo atteso 3 mesi (%)' },
    { id: 'ra1y', no3: true, calc: (r) => raVal(r, 1), fmt: 'ra', size: 176, label: 'Rialzo atteso 1 anno (%)' },
    ...PG_H.map(([h, lbl], i) => ({ id: 'pg' + ['1w', '1m', '3m', '1y', '3y', '5y'][i], calc: (r) => pgVal(r, h), h, lbl, fmt: 'pg', size: 390, label: 'Stima netta modello ' + lbl + ' (% · € · probabilità · mediana)', selectionLabel: 'Netto atteso ' + lbl + ' (modello)' })),
    ...PG_H.flatMap(([h, lbl], i) => {
      const id = ['1w', '1m', '3m', '1y', '3y', '5y'][i];
      if (!PG_SORT_KEYS.includes('pg' + id)) return [];
      return [['pgProb', 'v', 'Probabilità di utile netto (modello)'], ['pgP10', 'p10', 'P10 rendimento netto (modello)']].map(([prefix, field, title]) => ({
        id: prefix + id, h, lbl, field, fmt: 'modelNetRisk', sel: 2, size: 170,
        label: title + ' ' + lbl + ' (%)', calc: (r) => {
          const estimate = probGuad(r, h);
          if (estimate === undefined) return undefined;
          return estimate && Number.isFinite(estimate[field]) ? estimate[field] : null;
        }
      }));
    }),
    ...[2, 3, 5].map((n) => ({ id: 'ra' + n + 'y', calc: (r) => raAnniVal(r, n), anni: n, fmt: 'raN', size: 210, label: 'Rialzo atteso ' + n + ' anni (%)' })),
    { id: 'tsTR', calc: (r) => crVal(r, 'tr'), g: 'tr', fmt: 'cresc', size: 130, label: 'TR tot 1g-1a (1-10)' },
    { id: 'tsTL', calc: (r) => crVal(r, 'tl'), g: 'tl', fmt: 'cresc', size: 130, label: 'TL tot 1-3a (1-10)' },
    { id: 'tsRec', calc: (r) => tsVal(r, 'rec'), g: 'rec', fmt: 'ts', size: 96, label: 'Trend recente 1g-3m (1-10)' },
    { id: 'tsInt', calc: (r) => tsVal(r, 'int'), g: 'int', fmt: 'ts', size: 96, label: 'Trend medio 3m-1a (1-10)' },
    { id: 'tsLun', calc: (r) => tsVal(r, 'lun'), g: 'lun', fmt: 'ts', size: 96, label: 'Trend lungo 1-5a (1-10)' },
    { id: 'trend1d', hide: true, calc: (r) => trendVal(r, 'd'), label: 'Andamento 1 giorno (%)' },
    // tutte le colonne "Andamento" nascoste (utente 8/12/2026: "sono poco informative"); restano filtrabili dal pannello
    { id: 'trend1w', hide: true, calc: (r) => trendVal(r, 'w'), label: 'Andamento 1 settimana (%)' },
    { id: 'trend1m', hide: true, calc: (r) => trendVal(r, 'm1'), label: 'Andamento 1 mese (%)' },
    { id: 'trend3m', hide: true, calc: (r) => trendVal(r, 'm3'), label: 'Andamento 3 mesi (%)' },
    { id: 'trend1y', hide: true, calc: (r) => trendVal(r, 'y'), label: 'Andamento 1 anno (%)' },
    { id: 'trendTot', hide: true, calc: (r) => andTot(r), label: 'Andamento totale 1M·3M·1A (%)' },
    { id: 'trend3y', hide: true, calc: (r) => trendVal(r, 'y3'), label: 'Andamento 3 anni (%)' },
    { id: 'exp3m', size: 140, calc: (r) => expected(r, 0.25), label: 'Netto atteso 3 mesi (% e € su 10.000)', no2: true },
    { id: 'exp6m', size: 140, calc: (r) => expected(r, 0.5), label: 'Netto atteso 6 mesi (% e € su 10.000)', no2: true },
    { id: 'exp1y', size: 140, calc: (r) => expected(r, 1), label: 'Netto atteso 1 anno (% e € su 10.000)', no2: true },
    { id: 'exp3y', size: 140, calc: (r) => expected(r, 3), label: 'Netto atteso 3 anni (% e € su 10.000)', no2: true },
    { id: 'exp5y', size: 140, calc: (r) => expected(r, 5), label: 'Netto atteso 5 anni (% e € su 10.000)', no2: true },
    { id: 'm2_6m', size: 140, calc: (r) => m2Val(r, 0.5), h: 0.5, lbl: '6 mesi', label: 'Netto atteso 6 mesi (% e € su 10.000)', sel: 2, fmt: 'm2' },
    { id: 'm2_1y', size: 140, calc: (r) => m2Val(r, 1), h: 1, lbl: '1 anno', label: 'Netto atteso 1 anno (% e € su 10.000)', sel: 2, fmt: 'm2' },
    { id: 'm2_3y', size: 140, calc: (r) => m2Val(r, 3), h: 3, lbl: '3 anni', label: 'Netto atteso 3 anni (% e € su 10.000)', sel: 2, fmt: 'm2' },
    { id: 'm2_5y', size: 140, calc: (r) => m2Val(r, 5), h: 5, lbl: '5 anni', label: 'Netto atteso 5 anni (% e € su 10.000)', sel: 2, fmt: 'm2' },
    { id: 'm2score', calc: (r) => m2ScoreVal(r), label: 'Punteggio 1-10 (3 anni)', sel: 2, fmt: 'm2s' },
    { id: 'expScore6m', calc: (r) => vadScoreVal(r, 0), hi: 0, label: 'Punteggio 6 mesi (1-10)', sel: 1, fmt: 'score' },
    { id: 'expScore1y', calc: (r) => vadScoreVal(r, 1), hi: 1, label: 'Punteggio 1 anno (1-10)', sel: 1, fmt: 'score' },
    { id: 'expScore3y', calc: (r) => vadScoreVal(r, 2), hi: 2, label: 'Punteggio 3 anni (1-10)', sel: 1, fmt: 'score' },
    { id: 'expScore5y', calc: (r) => vadScoreVal(r, 3), hi: 3, label: 'Punteggio 5 anni (1-10)', sel: 1, fmt: 'score' },
    { id: 'expConv', calc: convPct, sortCalc: convSortKey, unit: 'convenience_percent_0_100', size: 210, label: 'Convenienza prezzo (punti · %)', fmt: 'conv' }, // anche in selezione 2 (richiesta utente 7/12 sera)
    { id: 'expDelta1', calc: (r) => rapScen(r, 1), hz: 1, unit: 'adverse_net_divided_by_moderate_net_times_100', size: 180, fmt: 'rap', label: 'Sfavorevole / moderato 1 anno (%)' },
    { id: 'expDelta3', calc: (r) => rapScen(r, 3), hz: 3, unit: 'adverse_net_divided_by_moderate_net_times_100', size: 180, fmt: 'rap', label: 'Sfavorevole / moderato 3 anni (%)' },
    { id: 'expDelta5', calc: (r) => rapScen(r, 5), hz: 5, unit: 'adverse_net_divided_by_moderate_net_times_100', size: 180, fmt: 'rap', label: 'Sfavorevole / moderato 5 anni (%)' },
    // id che iniziano con "exp": si scarica lo storico lungo anche quando si ordina o filtra per queste colonne
    ...[1, 3, 5].map((h) => ({ id: 'expRib' + h + '_3', calc: (r) => menoRibasso(r, h), hn: h, size: 200, fmt: 'rib', label: 'Netto ' + anniTxt(h) + ' − ribasso mediano 3 anni (%)' })),
    { id: 'pxNav', calc: (r) => pxNav(r), label: 'Prezzo / NAV (%)', fmt: 'nav' },
    { id: 'perf1w', key: 'w', label: 'Perf. 1 settimana (%)' },
    { id: 'perf1m', key: 'm', label: 'Perf. 1 mese (%)' },
    { id: 'perf3m', key: 'm3', label: 'Perf. 3 mesi (%)' },
    { id: 'perf1y', key: 'y', label: 'Perf. 1 anno (%)' },
    { id: 'perf3y', key: 'y3', label: 'Perf. 3 anni (%)' },
    { id: 'perf5y', key: 'y5', label: 'Perf. 5 anni (%)' }
  ];
  const PERF_BY_ID = Object.fromEntries(PERF_COLS.map((p) => [p.id, p]));
  const PERF_IDS = new Set(PERF_COLS.map((p) => p.id));
  PERF_COLS.forEach((p) => { LABELS[p.id] = p.label; });
  const PERF_TTL = 6 * 3600e3;
  const LIVE_TTL = 20 * 60e3;
  // Orario di borsa: formattatore creato una sola volta e risultato tenuto 30 s (si chiama per ogni riga:
  // creare un Intl.DateTimeFormat costa ~0,5 ms e con 3.000 ETF bloccava la pagina per secondi).
  let moFmt = null, moT = -1e15, moV = true;
  function marketOpen(now) {
    if (Math.abs(now - moT) < 30e3) return moV;
    let v = true;
    try {
      if (!moFmt) moFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
      const p = Object.fromEntries(moFmt.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
      if (p.weekday === 'Sat' || p.weekday === 'Sun') v = false;
      else { const mins = (Number(p.hour) % 24) * 60 + Number(p.minute); v = mins >= 7 * 60 + 30 && mins < 23 * 60; }
    } catch (e) { v = true; }
    moT = now; moV = v;
    return v;
  }
  window.__trsortMarketOpen = marketOpen;
  const COLD_TTL = 3600e3;
  let hot = new Set();
  const HOT_TTL = 5 * 60e3; // righe visibili a mercato aperto: dati live ogni 5 minuti (indicatori ricalcolati a ogni arrivo)
  function ttlFor(isin, now) {
    if (hot.has(isin) && (/^XF000/.test(isin) || marketOpen(now))) return HOT_TTL;
    const t = /^XF000/.test(isin) || marketOpen(now) ? LIVE_TTL : PERF_TTL;
    return t < COLD_TTL && !hot.has(isin) ? COLD_TTL : t;
  }
  function hotSet() {
    const h = new Set();
    document.querySelectorAll('[data-row-id]').forEach((r) => h.add(r.getAttribute('data-row-id')));
    for (const ast of astCache) {
      const st = state.get(ast);
      const list = st && st.view && ast.props.rows === st.view ? st.view : ast.props.rows;
      for (let j = 0; j < list.length && j < 60; j++) h.add(String(list[j].isin || list[j].id));
    }
    hot = h;
  }
  let perf = {};
  try { perf = JSON.parse(localStorage.getItem('trsort.perf') || '{}') || {}; } catch (e) { perf = {}; }
  for (const k of Object.keys(perf)) { const e = perf[k]; if (!e || (e.w == null && e.m == null && e.m3 == null && e.d == null) || Date.now() - e.t > 3 * 86400e3) delete perf[k]; }
  let perfChg = false, lastLiveSort = Date.now(), ws = null, nid = 900000, perfBusy = false, perfDirty = false, lastPerfApply = 0, perfSaved = 0;
  const pend = new Map();
  const rowByIsin = new Map();
  const dtCache = new WeakMap();

  const attached = new WeakSet();
  let ownWs = null;
  function attachWs(s) {
    ws = s;
    if (s !== ownWs && ownWs) { try { ownWs.close(); } catch (e) { /* gia chiuso */ } ownWs = null; }
    if (attached.has(s)) return;
    attached.add(s);
    attachListener(s);
  }
  // Streams belong only to this page's live selection. Own IDs can be released without
  // touching the app's quotes or orders. The remainder rotates over the source universe.
  const pgStreams = new Map(), pgStreamIds = new Map(), pgStreamBackoff = new Map();
  const pgRankExpiry = new WeakMap();
  let pgRotation = [], pgRotationOffset = 0, pgRotatedAt = 0, pgStreamChecked = 0;
  const pgStreamStats = {tickCount:0, lastTickTime:null, lastRankComputedAt:null};
  const pgRankStats = new WeakMap();
  window.__trsortLiveRanking = () => ({...pgStreamStats, subscriptions:pgStreams.size, pausedUntil:pgStreamPauseUntil || null,
    source:'Trade Republic ticker', metric:pgSortMetric, horizon:pgSortKey, maxQuoteAgeMs:PG_EXECUTABLE_MAX_AGE,
    views:pgActiveRanks().map(([a])=>({name:a.props.screener && a.props.screener.name, ...pgRankStats.get(a)}))});
  let pgStreamPauseUntil = 0, pgRefreshTimer = null;
  const pgActiveRanks = () => [...state].filter(([a, st]) => !a.isUnmounted && st.key === 'pgLiveMargin' &&
    (isSelEtf(a) || isSelStockAst(a)) && selVar(a) === 2);
  function observedRankingViews() {
    return [...state].filter(([ast, st]) => !ast.isUnmounted &&
      (isObservedRiaKey(st.key) || (st.filters && activeFilters(st).some(([id]) => isObservedRiaKey(id)))) && isRiaAst(ast));
  }
  function expectedRankingViews() {
    return [...state].filter(([ast, st]) => !ast.isUnmounted &&
      (isExpectedRiaKey(st.key) || (st.filters && activeFilters(st).some(([id]) => isExpectedRiaKey(id)))) && isRiaAst(ast));
  }
  function selectionTableRoot(ast) {
    const table = ast._dt || ast;
    const el = table.subTree?.el || table.proxy?.$el;
    return el?.nodeType === 1 ? el : el?.parentElement;
  }
  function selection2LiveTables() {
    const views = [];
    const metric = id => id === 'pgLiveMargin' || /^pglPrice(?:1w|1m|3m|1y|3y)$/.test(id) ||
      /^pgObsRet(?:15|30|60|120|720)$/.test(id);
    for (const [ast, st] of state) {
      const root = selectionTableRoot(ast);
      if (ast.isUnmounted || !root?.getClientRects().length) continue;
      if (!(isSelEtf(ast) || isSelStockAst(ast)) || selVar(ast) !== 2) continue;
      const usesRank = metric(st.key) || !!st.filters && activeFilters(st).some(([id]) => metric(id));
      views.push({ast, st, root, usesRank});
    }
    return views;
  }
  let observedExpiryAt = Infinity, observedExpiryTimer = null;
  function trackObservedExpiry(expiresAt) {
    const now = Date.now();
    if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt >= observedExpiryAt) return;
    clearTimeout(observedExpiryTimer);
    observedExpiryAt = expiresAt;
    observedExpiryTimer = setTimeout(() => {
      observedExpiryAt = Infinity;
      observedExpiryTimer = null;
      observedColumnsChanged();
    }, expiresAt - now);
  }
  let pendingMarginRank = false, pendingObserved = false;
  function observedColumnsChanged() { pgQueueRanks(true); }
  function pgQueueRanks(observedOnly = false) {
    if (document.hidden) return;
    if (observedOnly) pendingObserved = true;
    else pendingMarginRank = true;
    if (pgRefreshTimer !== null) return;
    pgRefreshTimer = setTimeout(() => {
      pgRefreshTimer = null;
      const margin = pendingMarginRank, observed = pendingObserved;
      pendingMarginRank = false;
      pendingObserved = false;
      if (document.hidden) return;
      const views = new Set();
      if (margin) for (const [ast] of pgActiveRanks()) views.add(ast);
      if (observed) for (const [ast] of observedRankingViews()) views.add(ast);
      for (const [ast] of expectedRankingViews()) views.add(ast);
      for (const {ast, usesRank} of selection2LiveTables()) if (usesRank) views.add(ast);
      for (const ast of views) applyView(ast, true);
      requestPerfPaint();
    }, 350);
  }
  function pgRankLive(rows, dir, metric, now, scenario = pgLiveScenario) {
    let nextExpiry = Infinity, available=0;
    const horizon = pgSelectedH();
    const scores = rows.map(r => {
      const id = String(r.isin || r.id || '');
      if (scenario === pgLiveScenario && !pgExecutableQuotes.has(id)) return {r,id,primary:null,secondary:null};
      const current = scenario(r, horizon, now);
      if (current.quote && current.quote.ok) nextExpiry = Math.min(nextExpiry, current.quote.quoteAt + PG_EXECUTABLE_MAX_AGE + 1);
      const net = current.available && Number.isFinite(current.meanNetEUR) ? current.meanNetEUR : null;
      const probability = current.available && Number.isFinite(current.probabilityProfitPct) ? current.probabilityProfitPct : null;
      if (net!==null && probability!==null) available++;
      return {r,id,primary:metric === 'probability' ? probability : net,secondary:metric === 'probability' ? net : probability};
    });
    scores.sort((a,b) => cmp(a.primary,b.primary,dir) || cmp(a.secondary,b.secondary,-1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return {rows:scores.map(x=>x.r), nextExpiry,available};
  }
  function pgDecodeTick(previous, code, payload) {
    if (code === 'A') return payload;
    if (code !== 'D' || !previous) throw Error('Snapshot ticker assente');
    let offset = 0, next = '';
    for (const token of payload.split('\t')) {
      const op = token[0], arg = token.slice(1);
      if (op === '+') { next += decodeURIComponent(arg.replace(/\+/g,' ')); continue; }
      if (!['=','-'].includes(op) || !/^\d+$/.test(arg)) throw Error('Delta ticker non valido');
      const end = offset + Number(arg);
      if (end > previous.length) throw Error('Delta ticker fuori intervallo');
      if (op === '=') next += previous.slice(offset,end);
      offset = end;
    }
    if (offset !== previous.length) throw Error('Delta ticker incompleto');
    return next;
  }
  function pgStopStream(sub) {
    pgStreams.delete(sub.id);
    pgStreamIds.delete(sub.isin);
    if (sub.socket.readyState === 1) { try { sub.socket.send('unsub ' + sub.id); } catch (e) { /* closed */ } }
  }
  async function pgConsumeTicks(sub) {
    if (sub.processing) return;
    sub.processing=true;
    try {
      while (sub.pending && pgStreams.get(sub.id)===sub) {
        const {ticker,observed}=sub.pending; sub.pending=null;
        if (!ticker.bid || !ticker.ask || !(Number(ticker.bid.price)>0) || !(Number(ticker.ask.price)>=Number(ticker.bid.price))) {
          if (ticker.last && ticker.pre) await pgCaptureExecutable(sub.isin,ticker,sub.exchange,observed);
          const old=pgExecutableQuotes.get(sub.isin);
          if (old && old.exchange===sub.exchange && old.retrievedAt<=observed) {
            pgExecutableQuotes.delete(sub.isin); perfDirty=true; pgQueueRanks();
            if(typeof algScheduleRanking==='function') algScheduleRanking(sub.isin);
          }
        } else await pgCaptureExecutable(sub.isin,ticker,sub.exchange,observed);
        if (ticker.last) recordObservedTick(sub.isin, ticker, sub.exchange, observed);
      }
    } finally { sub.processing=false; }
  }
  function pgStreamMessage(socket, id, code, payload) {
    const sub = pgStreams.get(id);
    if (!sub || sub.socket !== socket) return false;
    try {
      if (code === 'C' || code === 'E') {
        if (code === 'E' && /limit|too.many|429/i.test(payload)) pgStreamPauseUntil = Date.now()+60000;
        throw Error('Sottoscrizione terminata');
      }
      const raw = pgDecodeTick(sub.previous, code, payload);
      const ticker = JSON.parse(raw);
      sub.previous = raw;
      if (!ticker || typeof ticker !== 'object' || Array.isArray(ticker)) throw Error('Ticker senza dati');
      const observed=Date.now();
      pgStreamStats.tickCount++;pgStreamStats.lastTickTime=observed;
      sub.pending={ticker,observed};
      pgConsumeTicks(sub).catch(()=>{});
    } catch (e) {
      pgStopStream(sub);
      pgStreamBackoff.set(sub.isin, Date.now()+30000);
    }
    return true;
  }
  function pgStreamVenue(isin, now) {
    const meta = pgQuoteMetadata.get(isin);
    return meta?.payload?.exchangeId && meta.t <= now && now - meta.t <= 6 * 3600000
      ? meta.payload.exchangeId : tkEx.get(isin) || 'TIB';
  }
  function pgSyncStreams(now = Date.now()) {
    if (now-pgStreamChecked < 700) return;
    pgStreamChecked = now;
    const ranks = document.hidden ? [] : pgActiveRanks();
    const open = !document.hidden && marketOpen(now);
    const selectionViews = open ? selection2LiveTables() : [];
    const selectionRanks = selectionViews.filter(x => x.usesRank).map(x => [x.ast, x.st]);
    const mountedRanks = ranks.filter(([ast]) => { const root = selectionTableRoot(ast); return !root || root.getClientRects().length; });
    const active = open ? [...new Map([...mountedRanks, ...observedRankingViews(), ...expectedRankingViews(), ...selectionRanks])] : [];
    const visibleOnly = new Set(), groups = [];
    if (open) {
      const instruments = cells => {
        const ids = new Set();
        for (const cell of cells) {
          const id = cell.closest('[data-row-id]')?.getAttribute('data-row-id');
          if (/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(id) && cell.getClientRects().length) ids.add(id);
          if (ids.size >= 24) break;
        }
        return [...ids];
      };
      const recent = '[role="gridcell"][data-column-id^="rzExpected"]' +
        (RIA_OBSERVED.has(riaH) ? ', [role="gridcell"][data-column-id="rz' + riaH + '"]' : '');
      groups.push(instruments(document.querySelectorAll(recent)));
      const liveCells = '[role="gridcell"][data-column-id^="pglPrice"],[role="gridcell"][data-column-id="pgLiveMargin"],' +
        '[role="gridcell"][data-column-id^="pgObsRet"]';
      for (const {root} of selectionViews) groups.push(instruments(root.querySelectorAll(liveCells)));
      if (typeof algstoQuoteIdsForStreams === 'function') groups.unshift(algstoQuoteIdsForStreams(now));
      // Lo stesso tetto serve le righe visibili dei diversi widget a turno.
      for (let i = 0; i < 24 && visibleOnly.size < 24; i++) for (const ids of groups) {
        if (ids[i]) visibleOnly.add(ids[i]);
        if (visibleOnly.size >= 24) break;
      }
    }
    for (const [ast] of ranks) if ((pgRankExpiry.get(ast) || Infinity) <= now || (!open && (pgRankStats.get(ast)?.available || 0)>0)) {pgRankExpiry.delete(ast);pgQueueRanks();}
    if ((!active.length && !visibleOnly.size) || !ws || ws.readyState !== 1 || now < pgStreamPauseUntil) {
      for (const sub of pgStreams.values()) pgStopStream(sub);
      return;
    }
    const ids = new Set();
    for (const [ast] of active) for (const row of baseRows(ast)) {
      const id = String(row.isin || row.id || '');
      if (/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(id)) ids.add(id);
    }
    const wanted = new Set(visibleOnly);
    for (const node of document.querySelectorAll('[data-row-id]')) {
      const id=node.getAttribute('data-row-id');
      if (wanted.size < 24 && ids.has(id) && node.getClientRects().length) wanted.add(id);
    }
    if (!pgRotatedAt || now-pgRotatedAt >= 15000 || pgRotation.some(id=>!ids.has(id))) {
      const ordered=[...ids].sort(); pgRotation=[];
      for(let i=0;i<Math.min(12,ordered.length);i++) pgRotation.push(ordered[(pgRotationOffset+i)%ordered.length]);
      pgRotationOffset=ordered.length ? (pgRotationOffset+pgRotation.length)%ordered.length : 0;
      pgRotatedAt=now;
    }
    for (const id of pgRotation) wanted.add(id);
    for (const sub of pgStreams.values()) if (!wanted.has(sub.isin) || sub.socket!==ws || sub.exchange !== pgStreamVenue(sub.isin,now)) pgStopStream(sub);
    let remaining=4;
    for (const isin of wanted) {
      if (pgStreamIds.has(isin) || (pgStreamBackoff.get(isin)||0)>now) continue;
      pgStreamBackoff.delete(isin);
      if (!remaining--) break;
      const exchange=pgStreamVenue(isin,now), id=nid++, sub={id,isin,exchange,socket:ws,previous:null};
      pgStreams.set(id,sub);pgStreamIds.set(isin,id);
      try { ws.send('sub '+id+' '+JSON.stringify({type:'ticker',id:isin+'.'+exchange})); }
      catch(e) { pgStopStream(sub);pgStreamBackoff.set(isin,now+30000); }
    }
  }

  document.addEventListener('visibilitychange',()=>{
    pgStreamChecked = 0;
    pgSyncStreams();
    if (!document.hidden) observedColumnsChanged();
  });
  window.addEventListener('pagehide',()=>{for(const sub of pgStreams.values()) pgStopStream(sub);});
  function attachListener(s) {
    s.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return;
      const m = ev.data.match(/^(\d+) ([ADCE])(?: ([\s\S]*))?$/);
      if (!m) return;
      const id = Number(m[1]);
      try{algChartDelivery(s,id,m[2],m[3]||'');}catch{}
      if (pgStreamMessage(s,id,m[2],m[3] || '')) return;
      if (m[2] === 'A' && m[3] && pfSubs.has(id)) { try { pfCapture(id, m[3]); } catch (e) { /* formato inatteso */ } }
      const p = pend.get(id);
      if (!p) return;
      pend.delete(id);
      try { s.send('unsub ' + id); } catch (e) { /* socket chiuso */ }
      let v = null;
      if (m[2] === 'A') { try { v = JSON.parse(m[3]); } catch (e) { v = null; } }
      p(v);
    });
  }
  (function hookWs() {
    const os = WebSocket.prototype.send;
    WebSocket.prototype.send = function () {
      if (this.readyState > 1) return; // socket chiuso: il browser scarterebbe comunque il messaggio
      if (this !== ownWs && typeof arguments[0] === 'string' && arguments[0].charCodeAt(0) === 115) { try { pfSniff(arguments[0]); } catch (e) { /* non pertinente */ } }
      if (this !== ws && this !== ownWs && String(this.url || '').indexOf('traderepublic') >= 0) attachWs(this);
      if(typeof arguments[0]==='string' && String(this.url||'').includes('traderepublic')){
        try{algChartSubscription(this,arguments[0]);}catch{}
      }
      return os.apply(this, arguments);
    };
  })();

  // Connessione di riserva: se quella dell'app e chiusa, l'estensione ne apre una propria (dati pubblici dei prezzi).
  function ensureWs() {
    if (ws && ws.readyState === 1) return true;
    if (ownWs && ownWs.readyState <= 1) return false;
    try {
      const s = new WebSocket('wss://api.traderepublic.com/');
      ownWs = s;
      s.addEventListener('open', () => { try { s.send('connect 31 {"locale":"it"}'); } catch (e) { /* chiuso */ } });
      s.addEventListener('message', (ev) => { if (ev.data === 'connected' && ownWs === s) { ws = s; if (!attached.has(s)) { attached.add(s); attachListener(s); } } });
      s.addEventListener('close', () => { if (ownWs === s) ownWs = null; });
    } catch (e) { /* riprova al giro dopo */ }
    return false;
  }

  function q(o, ms) {
    return new Promise((res) => {
      const s = ws;
      if (!s || s.readyState !== 1) return res(null);
      const id = nid++;
      pend.set(id, res);
      try { s.send('sub ' + id + ' ' + JSON.stringify(o)); } catch (e) { pend.delete(id); return res(null); }
      setTimeout(() => {
        if (!pend.has(id)) return;
        pend.delete(id);
        try { s.send('unsub ' + id); } catch (e) { /* socket chiuso */ }
        res(null);
      }, ms || 6000);
    });
  }

  async function fetchPerf(isin) {
    const both = (ex) => Promise.all([q({ type: 'performance', id: isin + '.' + ex }), q({ type: 'ticker', id: isin + '.' + ex })]);
    let [pf, tk] = await both('TIB'), exU = 'TIB';
    if (!pf || !tk) {
      const he = await q({ type: 'homeInstrumentExchange', id: isin }, 5000);
      const ex = he && he.exchangeId;
      if (ex && ex !== 'TIB') { [pf, tk] = await both(ex); exU = ex; }
    }
    if (tk) {
      await pgCaptureExecutable(isin, tk, exU);
      recordObservedTick(isin, tk, exU, Date.now());
    }
    const last = tk && tk.last ? parseFloat(tk.last.price) : NaN;
    const r = (ref) => {
      const b = parseFloat(ref);
      return last > 0 && b > 0 ? Math.round((last / b - 1) * 10000) / 100 : null;
    };
    const old = perf[isin];
    if (old && !old.f && old.px > 0 && (!pf || !(last > 0))) {
      // risposta assente o a meta (rete, riconnessione, PC appena risvegliato): i dati buoni restano e si riprova fra
      // 90 s, al massimo 3 volte (prima venivano cancellati e il titolo in forte rialzo finiva in fondo)
      old.fail = (old.fail || 0) + 1;
      if (old.fail >= 3) { old.tried = Date.now(); delete old.retry; delete old.fail; } else old.retry = Date.now() + 90e3;
      perfChg = true;
      perfDirty = true;
      return;
    }
    if (!pf && !tk) {
      // nessuna risposta: si riprova fra 90 secondi
      perfChg = true;
      perf[isin] = { t: Date.now(), retry: Date.now() + 90e3, f: 1, w: null, m: null, m3: null, y: null, y3: null, y5: null, nh: null, rng: null, sp: null, d: null };
      perfDirty = true;
      return;
    }
    const quoteTime = tk && tk.last ? Number(tk.last.time) : NaN;
    perf[isin] = {
      t: Date.now(),
      tt: Number.isFinite(quoteTime) && quoteTime > 1e12 ? quoteTime : null,
      w: pf ? r(pf.price_5d) : null,
      m: pf ? r(pf.price_1m) : null,
      m3: pf ? r(pf.price_3m) : null,
      y: pf ? r(pf.price_1y) : null,
      y3: pf ? r(pf.price_3y) : null,
      y5: pf ? r(pf.price_5y) : null,
      nh: pf && last > 0 && parseFloat(pf.high_52w) > 0 ? Math.round(last / parseFloat(pf.high_52w) * 10000) / 10000 : null,
      rng: pf && parseFloat(pf.low_52w) > 0 && parseFloat(pf.high_52w) > 0 ? Math.round(parseFloat(pf.high_52w) / parseFloat(pf.low_52w) * 10000) / 10000 : null,
      sp: !marketOpen(Date.now()) ? (old && old.sp > 0 ? old.sp : null) : tk && tk.bid && tk.ask && parseFloat(tk.bid.price) > 0 ? Math.round((parseFloat(tk.ask.price) - parseFloat(tk.bid.price)) / ((parseFloat(tk.ask.price) + parseFloat(tk.bid.price)) / 2) * 1e5) / 1e5 : null,
      d: tk && tk.pre ? r(tk.pre.price) : null,
      px: last > 0 ? last : null
    };
    const daily = dailyTickerRecords.get(isin) || old && old.dailyTicker;
    if (daily) perf[isin].dailyTicker = daily;
    if (last > 0) { try { regPrezzo(isin, last, exU, tk && tk.pre ? parseFloat(tk.pre.price) : null); } catch (e) { /* registro */ } }
    // risposta a meta senza un dato buono precedente: si completa fra 90 s, al massimo 3 volte
    if (!pf || !(last > 0)) { const n = ((old && old.fail) || 0) + 1; if (n < 3) { perf[isin].fail = n; perf[isin].retry = Date.now() + 90e3; } }
    perfChg = true;
    perfDirty = true;
    const nv = navC[isin];
    if (isEtfRow(rowByIsin.get(isin)) && (!nv || Date.now() - nv.t > NAV_TTL)) { try { await fetchNav(isin); } catch (e) { /* al prossimo giro */ } }
  }

  // Salva unendo con la cache delle altre finestre aperte: per ogni strumento vince il dato piu recente.
  function savePerf() {
    perfSaved = Date.now();
    try {
      const disk = JSON.parse(localStorage.getItem('trsort.perf') || '{}') || {};
      for (const k in disk) {
        const d = disk[k], m = perf[k];
        // un segnaposto "nessuna risposta" non sostituisce un dato buono (e viceversa il dato buono sostituisce il segnaposto)
        if (d && d.t && (!m || (m.f && !d.f && d.px > 0) || (d.t > m.t && !(d.f && !m.f)))) { perf[k] = d; perfDirty = true; }
      }
      if (perfChg) { perfChg = false; localStorage.setItem('trsort.perf', JSON.stringify(perf)); }
    } catch (e) { /* spazio pieno */ }
    saveNav();
    saveTrend();
  }


  /* ---------- registro previsioni selezione 2 (richiesta utente 7/12/2026: verifica nel tempo) ----------
     Una volta al giorno si salvano (IndexedDB della pagina, nessun limite pratico di spazio) prezzo e netto atteso
     v2 a 6M/1A/3A/5A degli strumenti in lista. window.__trsortM2Check() confronta le previsioni scadute con i
     prezzi TR attuali (guadagno di prezzo dopo il 26%; per ETF a distribuzione e azioni mancano i dividendi). */
  function m2Db() {
    return new Promise((res, rej) => {
      const o = indexedDB.open('trsort-m2log', 1);
      o.onupgradeneeded = () => { o.result.createObjectStore('snap', { keyPath: 'k' }); };
      o.onsuccess = () => res(o.result);
      o.onerror = () => rej(o.error);
    });
  }
  const dayKey = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  // settimana ISO: il registro salva una fotografia a settimana
  const weekKey = () => {
    const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + 3 - (d.getDay() + 6) % 7);
    const g4 = new Date(d.getFullYear(), 0, 4, 12);
    return d.getFullYear() + '-S' + String(1 + Math.round((Math.round((d - g4) / 864e5) - 3 + (g4.getDay() + 6) % 7) / 7)).padStart(2, '0');
  };
  let m2LogBusy = false, m2CalBusy = false;
  const m2LogDue = (kind) => !m2LogBusy && localStorage.getItem('trsort.m2log' + (kind === 'azioni' ? '7' : '3') + '.' + kind) !== weekKey();
  // TARATURA (rifatta l'8/12/2026): ogni previsione si verifica UNA volta, alla sua scadenza (entro 21 giorni), con il
  // prezzo congelato nel registro; il confronto e fatto dentro la stessa data (rialzi e ribassi di tutto il mercato non
  // contano), con i dividendi stimati e il prezzo rettificato per i frazionamenti. lambda = media fra il valore iniziale
  // (peso 300) e la pendenza osservata (peso 100 per ogni periodo non sovrapposto), fra 0,1 e 1,2.
  const M2_LAM0 = { etf: 0.75, azioni: 0.5 };
  const M2_VER = [[0.5, 'n6m', 182], [1, 'n1y', 365], [3, 'n3y', 1096], [5, 'n5y', 1826]], M2_FINESTRA = 21;
  let m2Cal = {};
  try { m2Cal = JSON.parse(localStorage.getItem('trsort.m2cal') || '{}') || {}; } catch (e) { m2Cal = {}; }
  function m2Lam(k) { const c = m2Cal[k]; return c && c.periodi > 0 ? c.l : M2_LAM0[k]; }
  const m2All = (db) => new Promise((res) => { const t = db.transaction('snap'); const rq = t.objectStore('snap').getAll(); rq.onsuccess = () => res(rq.result || []); rq.onerror = () => res([]); });
  // nella stessa transazione si conservano gli esiti gia congelati da un'altra finestra (vince il primo)
  const m2Put = (db, o) => new Promise((res, rej) => {
    const t = db.transaction('snap', 'readwrite'), st = t.objectStore('snap'), g = st.get(o.k);
    g.onsuccess = () => { const old = g.result; if (old && old.esiti && old.t === o.t) { o.esiti = o.esiti || {}; for (const h in old.esiti) o.esiti[h] = Object.assign({}, o.esiti[h], old.esiti[h]); } st.put(o); };
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
  // prezzo in memoria abbastanza recente da valere come prezzo di adesso
  const m2Fresco = (isin, t) => Date.now() - t <= ttlFor(isin, Date.now()) + 300e3;
  // coppie [previsto % annuo, reale % annuo dopo le imposte, riga] di una fotografia per l'orizzonte h
  function m2Coppie(sn, h, nome) {
    const es = sn.esiti && sn.esiti[h], col = sn.cols.indexOf(nome), cDiv = sn.cols.indexOf('div');
    const out = [];
    if (!es || col < 0) return out;
    for (const row of sn.rows) {
      const x = es[row[0]], p0 = x && (x[2] || row[1]);
      if (!x || row[col] === null || !(p0 > 0)) continue;
      const g = x[0] / p0 - 1, anni = (x[1] - sn.t) / 864e5 / 365;
      if (!(anni > 0) || g > 5) continue;
      const lordo = g * 100 + (cDiv >= 0 ? row[cDiv] || 0 : 0) * anni;
      out.push([row[col] / h, (lordo > 0 ? lordo * 0.74 : lordo) / anni, row]);
    }
    return out;
  }
  // prezzo di verifica: [prezzo, ora, prezzo di partenza rettificato se c'e stato un salto]
  async function m2Esito(isin, px0, t0) {
    const p = perf[isin];
    let px = p && !p.f && p.px > 0 && m2Fresco(isin, p.t) ? p.px : null, ex = 'TIB';
    if (!px) {
      ensureWs();
      let tk = await q({ type: 'ticker', id: isin + '.TIB' }, 5000);
      if (!tk || !tk.last) {
        const he = await q({ type: 'homeInstrumentExchange', id: isin }, 5000);
        if (he && he.exchangeId) { ex = he.exchangeId; tk = await q({ type: 'ticker', id: isin + '.' + ex }, 5000); }
      }
      const v = tk && tk.last ? parseFloat(tk.last.price) : NaN;
      if (v > 0) px = v;
    }
    if (!px) return null;
    if (Math.abs(px / px0 - 1) <= 0.15) return [px, Date.now()];
    // variazione grande: possibile frazionamento. Si usa lo storico TR, che e rettificato
    ensureWs();
    let a = await q({ type: 'aggregateHistoryLight', range: '5y', id: isin + '.' + ex }, 10000);
    if (!a || !a.aggregates || !a.aggregates.length) {
      const he = await q({ type: 'homeInstrumentExchange', id: isin }, 5000);
      if (he && he.exchangeId) a = await q({ type: 'aggregateHistoryLight', range: '5y', id: isin + '.' + he.exchangeId }, 10000);
    }
    let best = null;
    for (const x of (a && a.aggregates) || []) if (x.time <= t0 && (!best || x.time > best.time)) best = x; // settimana che contiene la fotografia
    const c = best && t0 - best.time < 14 * 864e5 ? parseFloat(best.close) : NaN;
    if (!(c > 0)) return Math.abs(px / px0 - 1) <= 0.4 ? [px, Date.now()] : null;
    // frazionamento solo se il prezzo di allora sta fuori dall'intervallo (rettificato) di quella settimana
    const split = px0 > (parseFloat(best.high) || c) * 1.15 || px0 < (parseFloat(best.low) || c) * 0.85;
    return split ? [px, Date.now(), parseFloat(best.adjValue || best.close)] : [px, Date.now()];
  }
  async function m2Calibrate() {
    const day = dayKey();
    if (m2CalBusy || localStorage.getItem('trsort.m2cal.d') === day) return;
    m2CalBusy = true;
    try {
      const db = await m2Db(), all = await m2All(db);
      let chiesti = 0;
      for (const sn of all) {
        const age = (Date.now() - sn.t) / 864e5;
        let cambiato = false;
        for (const [h, nome, days] of M2_VER) {
          const col = sn.cols.indexOf(nome);
          if (col < 0 || age < days || age > days + M2_FINESTRA) continue;
          sn.esiti = sn.esiti || {};
          const es = sn.esiti[h] = sn.esiti[h] || {};
          for (const row of sn.rows) {
            if (es[row[0]] || row[col] === null) continue;
            const p = perf[row[0]];
            // il tetto vale solo per chi richiede la rete; gli usciti dalle liste si chiedono lo stesso (niente solo sopravvissuti)
            if (!(p && !p.f && p.px > 0 && m2Fresco(row[0], p.t))) { if (chiesti >= 800) continue; chiesti++; }
            const e = await m2Esito(row[0], row[1], sn.t);
            if (e) { es[row[0]] = e; cambiato = true; }
          }
        }
        if (cambiato) await m2Put(db, sn);
      }
      db.close();
      const acc = {};
      for (const sn of all) {
        for (const [h, nome, days] of M2_VER.slice(0, 2)) {
          const cb = sn.cols.indexOf('bond');
          if (sn.kind === 'etf' && cb < 0) continue; // senza il tipo non si possono togliere gli obbligazionari
          if (!(sn.ver >= (sn.kind === 'azioni' ? 7 : 5))) continue; // previsioni del modello di prima: non tarano quello nuovo
          const cq = sn.cols.indexOf('req');
          const c = m2Coppie(sn, h, nome).filter((z) => (cb < 0 || !z[2][cb]) && (cq < 0 || z[2][cq] !== 0)); // obbligazionari senza lambda; azioni limitate fuori
          if (c.length < 30) continue;
          const mp = c.reduce((a, z) => a + z[0], 0) / c.length, mr = c.reduce((a, z) => a + z[1], 0) / c.length;
          const a = acc[sn.kind] = acc[sn.kind] || { n: 0, sxx: 0, sxy: 0, sl: 0, tt: [] };
          for (const [x, y] of c) { a.sxx += (x - mp) * (x - mp); a.sxy += (x - mp) * (y - mr); }
          a.n += c.length; a.sl += (sn.lam || M2_LAM0[sn.kind]) * c.length; // lambda con cui fu fatta la previsione
          a.tt.push(sn.t);
        }
      }
      const out = {};
      for (const k of Object.keys(M2_LAM0)) {
        const a = acc[k];
        if (!a || !(a.sxx / a.n > 1e-6)) continue;
        let periodi = 0, ult = -Infinity; // periodi davvero non sovrapposti (almeno 6 mesi fra una fotografia e l'altra)
        for (const t of a.tt.sort((p, q2) => p - q2)) if (t - ult >= 182 * 864e5) { periodi++; ult = t; }
        const slope = a.sxy / a.sxx, l0 = M2_LAM0[k], peso = 100 * periodi;
        const obs = clamp(slope * a.sl / a.n, 0.1, 1.2);
        out[k] = { l: Math.round(clamp((300 * l0 + peso * obs) / (300 + peso), 0.1, 1.2) * 100) / 100, n: a.n, periodi, slope: Math.round(slope * 100) / 100, t: Date.now() };
      }
      if (Object.keys(out).length) { m2Cal = Object.assign({}, m2Cal, out); m2Bump++; try { localStorage.setItem('trsort.m2cal', JSON.stringify(m2Cal)); } catch (e) { /* spazio pieno */ } perfDirty = true; }
      try { localStorage.setItem('trsort.m2cal.d', day); } catch (e) { /* spazio pieno */ }
    } catch (e) { /* al prossimo giro */ }
    m2CalBusy = false;
  }

  // ---- Avvisi portafoglio (richiesta utente 7/12/2026) ----
  // Solo fatti calcolati con i criteri e il modello dell'utente (criteri della tabella, netto atteso v2, posto nella lista):
  // nessuna indicazione di comprare, vendere o quanto. Gli ISIN posseduti si leggono passivamente dai dati che l'app
  // riceve quando mostra il portafoglio (nessuna richiesta in piu, nessun importo salvato). Invio: bridge.js -> bg.js ->
  // host locale it.trsort.push (TR-Screener-Autorun\tr-push-host.mjs) -> push app TR Segnali. Una volta al giorno per tipo.
  const pfSubs = new Map();
  function pfSniff(msg) {
    const m = /^sub (\d+) (\{[\s\S]*\})$/.exec(msg);
    if (!m) return;
    let o = null;
    try { o = JSON.parse(m[2]); } catch (e) { return; }
    if (o && /portfolio/i.test(String(o.type || ''))) pfSubs.set(Number(m[1]), String(o.type));
  }
  function pfCapture(id, txt) {
    let o = null;
    try { o = JSON.parse(txt); } catch (e) { return; }
    pfCaptureObj('ws:' + pfSubs.get(id), o);
  }
  function pfCaptureObj(type, o) {
    const isins = new Set();
    const walk = (v, d) => {
      if (d > 9 || v === null || v === undefined) return;
      if (typeof v === 'string') { const m = /^([A-Z]{2}[A-Z0-9]{9}[0-9])(\.[A-Z]+)?$/.exec(v); if (m) isins.add(m[1]); return; }
      if (Array.isArray(v)) { for (const x of v) walk(x, d + 1); return; }
      if (typeof v === 'object') for (const k of Object.keys(v)) if (typeof v[k] === 'object' || /^(instrumentId|isin|id)$/.test(k)) walk(v[k], d + 1);
    };
    walk(o, 0);
    const senzaPosizioni = !!o && ((Array.isArray(o.positions) && !o.positions.length) || (Array.isArray(o.categories) && o.categories.every((c) => c && Array.isArray(c.positions) && !c.positions.length)));
    if (!isins.size && !senzaPosizioni) return;
    let p = null;
    try { p = JSON.parse(localStorage.getItem('trsort.pf') || 'null'); } catch (e) { p = null; }
    if (!p || !p.byType) p = { byType: {} };
    if (!isins.size && !p.byType[String(type).slice(0, 60)]) return;
    p.byType[String(type).slice(0, 60)] = { t: Date.now(), isins: [...isins].slice(0, 500) };
    try { localStorage.setItem('trsort.pf', JSON.stringify(p)); } catch (e) { /* spazio pieno */ }
  }
  function pfHeld() {
    try {
      const p = JSON.parse(localStorage.getItem('trsort.pf') || 'null');
      if (!p || !p.byType) return null;
      const s = new Set();
      for (const k of Object.keys(p.byType)) { const e = p.byType[k]; if (e && Date.now() - e.t < 14 * 864e5) e.isins.forEach((i) => s.add(i)); }
      return s.size ? s : null;
    } catch (e) { return null; }
  }
  // avvisi portafoglio ogni 30 minuti dalle 8 alle 23 (orari di Trade Republic), per la scheda selezione 2 aperta
  const PF_EVERY = 30 * 60e3;
  function pfDue(kind) {
    const h = new Date().getHours();
    if (h < 8 || h >= 23) return false;
    return Date.now() - (Number(localStorage.getItem('trsort.pfsent.' + kind)) || 0) >= PF_EVERY && !!pfHeld();
  }
  function pfPush(title, body, tag) {
    try { window.postMessage({ __trsortPush: { title: String(title).slice(0, 120), body: String(body).slice(0, 2300), tag: String(tag).slice(0, 60) } }, location.origin); } catch (e) { /* bridge assente (app iOS) */ }
  }
  /* SENTINELLA CALI (utente 8/12/2026): ogni minuto, a mercato aperto, il prezzo live degli strumenti in portafoglio.
     Avviso appena scende dell'1% dal massimo recente (criptovalute 3%), poi ai gradini successivi. Il massimo di
     riferimento riparte quando il prezzo lo supera o risale dell'1,5% dal minimo: ogni nuovo calo viene segnalato. */
  // utente 8/12/2026 sera: avviso appena inizia a calare, anche se oggi e ancora in rialzo: primo gradino −0,5% (cripto −1%)
  const CALO_LIV = [0.5, 1, 1.5, 2, 3, 5, 7, 10, 15, 20, 30, 40, 50];
  function caloPasso(prima, px, pre, ora, crypto) {
    const liv0 = crypto ? 1 : CALO_LIV[0];
    let s = prima && prima.top > 0 && ora - prima.t < 7 * 864e5 ? Object.assign({}, prima) : { top: Math.max(px, pre || 0), topT: ora, min: px, liv: 0 };
    if (px > s.top || (s.liv && px >= s.min * (crypto ? 1.04 : 1.015))) s = { top: px, topT: ora, min: px, liv: 0 };
    s.min = Math.min(s.min, px);
    s.t = ora;
    const giu = (1 - px / s.top) * 100;
    let liv = 0;
    for (const l of CALO_LIV) if (l >= liv0 && giu >= l - 1e-9) liv = l;
    const avviso = liv > s.liv;
    if (avviso) s.liv = liv;
    return { s, avviso, giu };
  }
  const caloOra = (t, adesso) => new Date(t).toLocaleString('it-IT', new Date(t).toDateString() === new Date(adesso).toDateString() ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  let caloBusy = false;
  async function caloControlla() {
    const ora = Date.now();
    if (caloBusy || !isLeader) return;
    const aperto = marketOpen(ora); // le criptovalute si controllano sempre, anche di notte e nel fine settimana
    const held = pfHeld();
    if (!held || !ws || ws.readyState !== 1) return;
    caloBusy = true;
    try {
      let st = {};
      try { st = JSON.parse(localStorage.getItem('trsort.calo') || '{}') || {}; } catch (e) { st = {}; }
      const nst = { attiva: st.attiva || 0 }, avvisi = [], visti = [];
      for (const isin of held) {
        const prima = st[isin];
        if (!aperto && !/^XF000/.test(isin)) { if (prima) nst[isin] = prima; continue; }
        try { await fetchPerf(isin); } catch (e) { /* al prossimo giro */ }
        const p = perf[isin];
        if (!p || p.f || !(p.px > 0) || !(p.t >= ora)) { if (prima) nst[isin] = prima; continue; } // nessun prezzo fresco
        const row = rowByIsin.get(isin);
        let nome = (prima && prima.nome) || (row && (row.name || row['core.shortName'])) || '';
        if (!nome) { const ins = await q({ type: 'instrument', id: isin }, 8000); nome = (ins && (ins.shortName || ins.name)) || ''; }
        const oggi = typeof p.d === 'number' && p.d > -99 ? p.d : null;
        const x = caloPasso(prima, p.px, oggi === null ? null : p.px / (1 + oggi / 100), ora, /^XF000/.test(isin));
        nst[isin] = Object.assign(x.s, { nome });
        const z = { isin, nome: String(nome || isin).slice(0, 40), px: p.px, oggi, giu: x.giu, top: x.s.top, topT: x.s.topT };
        visti.push(z);
        if (x.avviso) avvisi.push(z);
      }
      if (!visti.length) return;
      const quota = (v) => virg(Math.round(v * 1000) / 1000) + ' €';
      const riga = (z) => z.nome + ': ' + fmtN(-z.giu) + '% dal massimo (' + quota(z.top) + ' alle ' + caloOra(z.topT, ora) + ') · ora ' + quota(z.px) + (z.oggi === null ? '' : ' · oggi ' + fmtN(z.oggi) + '%' + (z.oggi > 0 ? ' (ancora in rialzo sulla chiusura di ieri)' : ''));
      const coda = '\nDati Trade Republic. Non è un consiglio di vendita o acquisto.';
      avvisi.sort((a, b) => b.giu - a.giu);
      if (avvisi.length > 2) pfPush('🔻 ' + avvisi.length + ' strumenti in portafoglio in calo', avvisi.map(riga).join('\n') + coda, 'tr-portafoglio-calo-g' + ora);
      else for (const z of avvisi) pfPush((z.oggi > 0 ? '🔻 Inizia a calare: ' : '🔻 In calo: ') + z.nome, riga(z) + '\nSu 10.000 € investiti: ' + euroTxt(-z.giu) + ' dal massimo\nISIN ' + z.isin + coda, 'tr-portafoglio-calo-' + z.isin);
      if (!nst.attiva) {
        nst.attiva = ora;
        if (!avvisi.length) pfPush('🛎 Sentinella cali attiva', visti.length + " strumenti in portafoglio controllati ogni minuto. Avviso appena uno inizia a calare (−0,5% dal massimo recente), anche se oggi è in rialzo.\n" + visti.map((z) => z.nome + (z.oggi === null ? '' : ': oggi ' + fmtN(z.oggi) + '%')).join('\n'), 'tr-portafoglio-calo-on');
      }
      try { localStorage.setItem('trsort.calo', JSON.stringify(nst)); } catch (e) { /* spazio pieno */ }
    } finally { caloBusy = false; }
  }
  setInterval(() => { caloControlla().catch(() => { /* al prossimo giro */ }); }, 30e3);
  setTimeout(() => { caloControlla().catch(() => { /* al prossimo giro */ }); }, 45e3);
  /* NOTIFICHE «BEST PRICE» (utente 8/12/2026 sera): «notifiche immediate quando gli strumenti con variazioni giornaliere
     maggiori del 2% e alto valore di rialzo atteso a breve e lungo termine raggiungono il best price». Scelte dell'utente:
     best price = prezzo sotto il PMA (differenza ≤ 0%); rialzo alto = atteso 3 mesi ≥ +2,75% e 1 anno ≥ +11%.
     Ogni 5 minuti: ETF azionari senza leva e azioni dell'elenco con rialzo alto e prezzo entro il 3% dal PMA (al massimo 60,
     i più vicini). Ogni minuto il prezzo TR di 30 di loro (i più vecchi). Avviso: oggi > +2%, prezzo ≤ PMA, rialzi ancora
     alti; una volta al giorno per strumento. Solo app desktop, borsa aperta. */
  const BEST = { r3m: 2.75, r1y: 11, oggi: 2, vicino: 3, max: 60, giro: 30 }; // oggi: dall'8/12 sera e il rialzo MASSIMO del giorno
  let bestBusy = false, bestU = { t: 0, l: [] }, bestDiag = null;
  // Shared stock selection for the existing best-price alert only. The observed
  // favorites importer below uses the unfiltered stock endpoint instead.
  async function prefAzioni() {
    await loadSelList();
    const id = raScreener(); if (!id) return [];
    const ent = selUniM.get(id);
    const l = ent && ent.items && String(ent.key).endsWith('|[]') && Date.now() - ent.t < 3600e3 ? ent.items : (await selUniverse(id, [...new Set(SEL_COLS)].sort(), [], ultimiHdr, selVarId(id))) || [];
    return l.filter(r => { const v = SN(r, 'technical.trAvgDailyValueTraded5d'); return v === null || v >= 1e4; });
  }
  async function bestUniverso(ora) {
    if (ora - bestU.t < 5 * 60e3 && bestU.l.length) return bestU.l;
    const righe = [];
    if (etfCUso()) for (const r of etfC.rows) if (!pmaEtfOk(r)) righe.push(r);
    try { for (const r of await prefAzioni()) righe.push(r); } catch (e) { /* solo ETF a questo giro */ }
    const l = [];
    let pezzo = performance.now();
    for (const r of righe) {
      try {
        const z = pmaDati(r);
        if (z && z.v !== null && !z.stima && z.v <= BEST.vicino) {
          const a = raVal(r, 0.25), b = raVal(r, 1);
          if (a >= BEST.r3m && b >= BEST.r1y) l.push({ r, isin: String(r.isin || r.id), d: z.v });
        }
      } catch (e) { /* riga senza dati */ }
      if (performance.now() - pezzo > 12) { await respiro(); pezzo = performance.now(); }
    }
    l.sort((x, y) => x.d - y.d);
    bestU = { t: ora, l: l.slice(0, BEST.max), tutti: l.length, righe: righe.length };
    return bestU.l;
  }
  async function bestControlla() {
    const ora = Date.now();
    if (bestBusy || !isLeader || /iPhone|iPad|Android/i.test(navigator.userAgent) || /^\/login/.test(location.pathname)) return;
    if (!marketOpen(ora) || !ws || ws.readyState !== 1) return;
    bestBusy = true;
    try {
      const L = await bestUniverso(ora);
      if (!L.length) { bestDiag = { t: ora, candidati: 0, righe: bestU.righe || 0 }; return; }
      const giro = L.slice().sort((x, y) => ((perf[x.isin] || {}).t || 0) - ((perf[y.isin] || {}).t || 0)).slice(0, BEST.giro);
      for (const c of giro) { try { await fetchPerf(c.isin); } catch (e) { /* al prossimo giro */ } }
      const oggiK = new Date(ora).toDateString();
      let st = {};
      try { st = JSON.parse(localStorage.getItem('trsort.best') || '{}') || {}; } catch (e) { st = {}; }
      for (const i of Object.keys(st)) if (st[i] !== oggiK) delete st[i];
      const avvisi = [];
      for (const c of giro) {
        const p = perf[c.isin];
        if (!p || p.f || !(p.px > 0) || !(p.t >= ora) || st[c.isin]) continue;
        // 8/12 sera: gli avvisi partiti dopo rialzi del giorno di +2..+6% sono subito scesi. Ora: mai dopo un picco
        if (!(typeof p.d === 'number' && p.d <= BEST.oggi && p.d > -60) || (typeof p.w === 'number' && p.w > 6)) continue;
        if (p.sp > 0.004) continue;
        const z = pmaDati(c.r);
        if (!z || z.v === null || z.stima || z.v > 0 || z.v < -50 || !z.pma) continue;
        const a = raVal(c.r, 0.25), b = raVal(c.r, 1);
        if (!(a >= BEST.r3m && b >= BEST.r1y)) continue;
        const n1 = m2Val(c.r, 1), n3 = m2Val(c.r, 3), n5 = m2Val(c.r, 5);
        if (!(n1 > 0 && n3 > 0 && n5 > 0)) continue;
        if (!z.etf) {
          const s = estSeg(c.r);
          if (!s.e || (s.r90 !== undefined && s.r90 < 0) || s.dn30 > s.up30 || s.neg.length || (s.ern && s.ern - ora < 7 * 864e5)) continue;
        }
        avvisi.push({ isin: c.isin, nome: String(c.r.name || c.r['core.shortName'] || c.isin).slice(0, 40), z, a, b, oggi: p.d });
      }
      bestDiag = { t: ora, candidati: L.length, tutti: bestU.tutti, righe: bestU.righe, controllati: giro.length, avvisi: avvisi.map((x) => x.isin) };
      if (!avvisi.length) return;
      const coda = '\nDati Trade Republic; P/E storico degli indici da fonte pubblica. Non è un consiglio di acquisto o vendita.';
      const riga = (x) => x.nome + ': ' + tpEur(x.z.P) + ' · PMA ' + tpEur(x.z.pma) + ' (' + fmtN(x.z.v) + '%) · oggi ' + fmtN(x.oggi) + '% · rialzo atteso 3 mesi ' + fmtN(x.a) + '%, 1 anno ' + fmtN(x.b) + '%';
      const come = (x) => (x.z.etf ? 'PMA = prezzo × P/E storico dell\'indice (' + virg(r2(x.z.peSt)) + ') ÷ P/E attuale (' + virg(r2(x.z.peAtt)) + '); fonte dello storico: ' + x.z.fam.f
        : 'PMA = EPS (' + tpEur(x.z.eps) + ') × P/E mediano del settore (' + virg(r2(x.z.ref)) + ')');
      avvisi.sort((x, y) => x.z.v - y.z.v);
      if (avvisi.length > 3) pfPush('🎯 ' + avvisi.length + ' strumenti sotto il PMA', avvisi.map(riga).join('\n') + coda, 'tr-best-g' + ora);
      else for (const x of avvisi) pfPush('🎯 Sotto il PMA: ' + x.nome, riga(x) + '\n' + come(x) + '\nISIN ' + x.isin + coda, 'tr-best-' + x.isin);
      for (const x of avvisi) st[x.isin] = oggiK;
      try { localStorage.setItem('trsort.best', JSON.stringify(st)); } catch (e) { /* spazio pieno */ }
    } finally { bestBusy = false; }
  }
  setInterval(() => { bestControlla().catch(() => { bestBusy = false; }); }, 60e3);
  setTimeout(() => { bestControlla().catch(() => { bestBusy = false; }); }, 75e3);
  window.__trsortBest = () => ({ diag: bestDiag, candidati: bestU.l.map((c) => [c.isin, c.d]), inviati: (() => { try { return JSON.parse(localStorage.getItem('trsort.best') || 'null'); } catch (e) { return null; } })() });
  window.__trsortCalo = () => { try { return JSON.parse(localStorage.getItem('trsort.calo') || 'null'); } catch (e) { return null; } };
  const pfPct = (v) => (v === null || v === undefined || !isFinite(v) ? 'n.d.' : (v > 0 ? '+' : '') + String(Math.round(v * 10) / 10).replace('.', ',') + '%');
  const pfNet = (v) => (v === null || v === undefined || !isFinite(v) ? 'n.d.' : pfPct(v) + ' (' + euroTxt(v) + ')');
  const pfNum = (v) => (v === null || v === undefined || !isFinite(v) ? 'n.d.' : String(Math.round(v * 10) / 10).replace('.', ','));
  // convenienza del prezzo di ogni strumento in portafoglio, dal giudizio del documento utente (sezione 4) in 3 livelli:
  // azioni: molto conveniente/conveniente = CONVENIENTE, nella media = MEDIAMENTE CONVENIENTE, caro = SCONVENIENTE;
  // ETF: molto conveniente = CONVENIENTE, conveniente = MEDIAMENTE CONVENIENTE, caro = SCONVENIENTE;
  // azioni: premio netto negativo (regola "evitare" del documento) = SCONVENIENTE. ETF: contano solo i 3 parametri.
  const PF_LV = ['SCONVENIENTE', 'MEDIAMENTE CONVENIENTE', 'CONVENIENTE'];
  const PF_EM = ['❌', '🟡', '✅'];
  // motivi in parole semplici: [a favore (punti 2), contro (punti 0)] per ogni parametro del documento
  const PF_WHY = {
    'P/E (terzili)': ['P/E basso rispetto agli altri', 'P/E alto rispetto agli altri'],
    'Scarto di valutazione': ['P/E sotto il suo normale', 'P/E sopra il suo normale'],
    'Premio per il rischio': ['utili/prezzo sopra i BTP', 'utili/prezzo sotto i BTP'],
    'Costo extra': ['costi in linea o sotto i concorrenti', 'costi sopra i concorrenti'],
    'Margine verso il prezzo obiettivo (upside)': ['ben sotto il prezzo obiettivo degli analisti', 'sopra il prezzo obiettivo'],
    'Distanza dal minimo 52 settimane': ['vicino al minimo di 52 settimane', 'lontano dal minimo di 52 settimane'],
    'Distanza dal massimo 52 settimane': ['sotto il massimo di 52 settimane', 'sul massimo di 52 settimane'],
    'Posizione nel range 52 settimane': ['posizione favorevole nel range di 52 settimane', 'posizione sfavorevole nel range di 52 settimane'],
    'Distanza dalla SMA 200G': ['sopra la media a 200 giorni', 'sotto la media a 200 giorni'],
    'Crescita EPS annuale attuale': ['utili in crescita', 'utili in calo'],
    'Crescita reale': ['crescita oltre l’inflazione', 'crescita sotto l’inflazione'],
    'Rendimento da cassa extra': ['genera cassa sopra i BTP', 'genera poca cassa'],
    'Rendimento da dividendo': ['paga dividendo', 'nessun dividendo'],
    'Premio netto': ['netto atteso sopra i BTP dopo le tasse', 'netto atteso sotto i BTP dopo le tasse'],
    'Scenario sfavorevole': ['regge anche lo scenario sfavorevole', 'nello scenario sfavorevole va in perdita'],
    'Rialzo atteso 12 mesi': ['buon rialzo atteso', 'rialzo atteso scarso']
  };
  // punti anche decimali: a favore da 1,5 in su, contro da 0,5 in giu
  const pfWhy = (cs, k) => cs.L.filter((x) => (!cs.etf || x.s4) && x.pt !== null && (k ? x.pt <= 0.5 : x.pt >= 1.5) && PF_WHY[x.n]).sort((a, b) => (a.n === 'Rialzo atteso 12 mesi' ? -1 : b.n === 'Rialzo atteso 12 mesi' ? 1 : 0)).map((x) => (!cs.etf && x.n === 'Posizione nel range 52 settimane' ? ['vicino al minimo di 52 settimane', 'lontano dal minimo di 52 settimane'] : PF_WHY[x.n])[k]);
  function pfConv(r) {
    let cs = null;
    try { cs = convScore(r); } catch (e) { cs = null; }
    if (!cs || cs.sc === null || !cs.giud) return null;
    const g = cs.giud, lv = cs.evita || g === 'caro' ? 0 : g === 'molto conveniente' || (!cs.etf && g === 'conveniente') ? 2 : 1;
    return { lv, p: convNum(cs.sc) + '/' + cs.full + (cs.evita ? ', rende meno di un titolo di Stato' : '') + (cs.porta && !cs.porta.ok ? ', ' + cs.porta.no.join(', ') : ''), t: PF_LV[lv] + ' (' + convNum(cs.sc) + '/' + cs.full + ' ' + g + (cs.evita ? ', premio netto negativo' : '') + ')' };
  }
  const PF_VER = 8; // versione del modello dei netti (8: volatilita dal 2° anno; azioni, requisiti obiettivo e range 52S)
  function pfAlerts(kind, rows, list) {
    const held = pfHeld();
    if (!held || !rows || !rows.length) return;
    const mine = rows.filter((r) => held.has(String(r.isin)));
    const etf = kind === 'etf';
    // finche le performance non sono lette la crescita vale zero e la classifica sarebbe un'altra: si aspetta
    const attese = etf ? rows.filter((r) => m2EtfOk(r, 3) && !isBondEtf(r)) : list || [];
    const letta = (r) => perf[String(r.isin || r.id)];
    if (attese.filter(letta).length < 0.9 * attese.length || attese.filter((r) => letta(r) && !letta(r).f).length < 0.5 * attese.length || attese.some((r) => held.has(String(r.isin)) && !letta(r))) return;
    localStorage.setItem('trsort.pfsent.' + kind, String(Date.now()));
    if (!mine.length) return;
    const nm = (r) => String(r.name || r['core.shortName'] || r.isin).slice(0, 32);
    const v1 = (r) => m2Val(r, 1), v5 = (r) => m2Val(r, 5);
    const byDesc = (f) => (a, b) => { const x = f(a), y = f(b); return (y === null || y === undefined ? -1e9 : y) - (x === null || x === undefined ? -1e9 : x); };
    let lst, sc = null;
    if (etf) lst = rows.filter((r) => m2EtfOk(r, 3)).sort(byDesc(v1)); // lista ETF con i criteri di lungo termine
    else { sc = (r) => { const e = m2Sc.m.get(String(r.isin)); return e ? e.s : null; }; lst = (list || []).slice().sort(byDesc(sc)); }
    const pos = new Map(lst.map((r, i) => [String(r.isin), i + 1]));
    let st = {};
    try { st = JSON.parse(localStorage.getItem('trsort.pfstate.' + kind) || '{}') || {}; } catch (e) { st = {}; }
    const chg = [], cur = [], nst = {}, rinvii = []; // rinvii[i]: riferimento precedente della novita i
    for (const r of mine) {
      const id = String(r.isin), a1 = v1(r), a5 = v5(r), rk = pos.get(id) || null;
      let prev = st[id];
      // an = stima degli analisti presente per questo strumento: se cambia, i riferimenti si ripartono (come per il modello)
      const an = (etf ? etfLtC[id] && raUmE !== null : fwdC[id]) ? 1 : 0;
      if (prev && (prev.v !== PF_VER || prev.an !== an)) prev = Object.assign({}, prev, { n1: null, n5: null, cv: null });
      // cvv 2 = regola ETF a 3 parametri: il livello salvato con la regola vecchia non si confronta (niente avvisi falsi)
      if (etf && prev && prev.cvv !== 2) prev = Object.assign({}, prev, { cv: null });
      const e = { an, v: PF_VER, cvv: 2, n1: a1 === undefined ? null : a1, n5: a5 === undefined ? null : a5, rk };
      const cv = pfConv(r);
      e.cv = cv ? cv.lv : null;
      if (cv && prev && prev.cv !== undefined && prev.cv !== null && prev.cv !== cv.lv) { chg.push(PF_EM[cv.lv] + ' ' + nm(r) + ': da ' + PF_LV[prev.cv].toLowerCase() + ' a ' + PF_LV[cv.lv].toLowerCase()); rinvii.push([id, 'cv', prev.cv]); }
      let crit = '';
      if (etf) {
        const c5 = m2Crit(r, 3); // solo lungo termine (da 1 anno in poi)
        e.ok5 = c5.ok;
        const why = (c) => c.L.filter((z) => z[3] === 'no').map((z) => z[0] + ' ' + pfNum(z[1]) + ' (soglia ' + z[2] + ')').join(', ');
        if (prev && prev.ok5 !== undefined && prev.ok5 !== c5.ok) { chg.push((c5.ok ? '⬆️ ' : '⬇️ ') + nm(r) + (c5.ok ? ': rientra nei criteri di lungo termine' : ': esce dai criteri di lungo termine (' + why(c5) + ')')); rinvii.push([id, 'ok5', prev.ok5]); }
        const miss = c5.L.filter((z) => z[3] === 'no').map((z) => z[0]);
        crit = ' · criteri lungo termine ' + c5.pass + '/4' + (miss.length ? ' (manca: ' + miss.join(', ') + ')' : '');
      } else {
        const s = sc(r);
        e.sc = s;
        crit = ' · punteggio ' + (s === null ? 'n.d.' : pfNum(s)) + '/100';
      }
      // riferimento tenuto finché il cambiamento non viene segnalato: anche le variazioni lente arrivano, una volta sola
      const rep1 = !!(prev && prev.n1 !== null && e.n1 !== null && Math.abs(e.n1 - prev.n1) >= 2), rep5 = !!(prev && prev.n5 !== null && e.n5 !== null && Math.abs(e.n5 - prev.n5) >= 5);
      if (rep1) { chg.push('📈 ' + nm(r) + ': netto atteso a 1 anno da ' + pfPct(prev.n1) + ' a ' + pfNet(e.n1)); rinvii.push([id, 'n1', prev.n1]); }
      if (rep5) { chg.push('📈 ' + nm(r) + ': netto atteso a 5 anni da ' + pfPct(prev.n5) + ' a ' + pfNet(e.n5)); rinvii.push([id, 'n5', prev.n5]); }
      // riga dello strumento: simbolo, nome, convenienza (punteggio del documento), netti attesi
      cur.push([(e.cv === null ? -1 : e.cv) * 1e6 + (e.n1 === null ? -1e5 : e.n1),
        (cv ? PF_EM[cv.lv] : '⚪') + ' ' + nm(r) + '\n     ' + (cv ? PF_LV[cv.lv].toLowerCase() + ' ' + cv.p : 'convenienza n.d.') + ' · netto atteso 1 anno ' + pfNet(e.n1) + ', 5 anni ' + pfNet(e.n5)]);
      nst[id] = Object.assign({}, e, { n1: !prev || prev.n1 === null || e.n1 === null || rep1 ? e.n1 : prev.n1, n5: !prev || prev.n5 === null || e.n5 === null || rep5 ? e.n5 : prev.n5 });
    }
    for (const [id, k, v] of rinvii.slice(5)) nst[id][k] = v; // oltre la quinta: torna al prossimo avviso
    try { localStorage.setItem('trsort.pfstate.' + kind, JSON.stringify(nst)); } catch (e) { /* spazio pieno */ }
    cur.sort((a, b) => a[0] - b[0]); // prima gli sconvenienti
    const T = etf ? 'ETF' : 'azioni';
    // la STESSA classifica della scheda (utente 8/12/2026: l'avviso era "completamente diverso dall'app"): netto atteso
    // dell'orizzonte dal piu alto, senza altri filtri; convenienza e rialzo sono scritti voce per voce
    const best = lst.map((r) => [m2Val(r, SEL_Y[selH]), r]).filter((x) => typeof x[0] === 'number').sort((a, b) => b[0] - a[0]).slice(0, 5)
      .map(([nh, r]) => { let cs = null; try { cs = convScore(r); } catch (x) { cs = null; } return [nh, r, cs]; });
    // TUTTO DEVE ARRIVARE (revisione 8/12/2026): la push taglia il testo dal fondo. Prima novita e portafoglio, poi la
    // classifica con il massimo dettaglio che ci sta (al massimo 2300 caratteri e 2400 byte)
    const byte = (t) => { let n = 0; for (const ch of t) { const p = ch.codePointAt(0); n += p < 128 ? (p === 10 || p === 34 || p === 92 ? 2 : 1) : p < 2048 ? 2 : p < 65536 ? 3 : 4; } return n; };
    const ci = (l) => { const t = l.join('\n'); return t.length <= 2300 && byte(t) <= 2400; };
    const coda = ['', 'Rialzo atteso, convenienza e netti sono stime del modello. Dati, non consigli.'];
    let quanti = Math.min(10, cur.length), testa = [];
    const faiTesta = () => [...(chg.length ? [...chg.slice(0, 5), ...(chg.length > 5 ? ['…altre novità al prossimo avviso: ' + (chg.length - 5)] : []), ''] : []), (/^azioni/i.test(T) ? 'LE TUE ' : 'I TUOI ') + T.toUpperCase(),
      ...cur.slice(0, quanti).map((x) => x[1]), ...(cur.length > quanti ? ['…e altri ' + (cur.length - quanti) + ' nell’app'] : [])];
    const voce = ([, r, cs], i, det) => {
      const pro = cs ? pfWhy(cs, 0) : [], contro = cs ? pfWhy(cs, 1) : [];
      const es = raStima(r) || {};
      const out = [(i + 1) + '. ' + nm(r) + (held.has(String(r.isin)) ? ' (ce l’hai)' : ''),
        '   ' + r.isin + ' · ' + (cs && cs.sc !== null ? convNum(cs.sc) + '/' + cs.full + ' ' + cs.giud + (cs.wpct === null ? '' : ' · ' + convNum(cs.wpct) + '%') + (cs.evita ? ' · rende meno di un titolo di Stato' : '') : 'convenienza n.d.'),
        '   📈 atteso: ' + raRiga([1 / 52, 1 / 12, 0.25, 1].map((h) => raVal(r, h))) + (es.dpaid > 0 ? ' (con cedole ' + pfPct(es.Tot) + ')' : ''),
        '   su 10.000 €: ' + (SEL_Y[selH] === 0.5 ? '6 mesi ' + pfNet(m2Val(r, 0.5)) + ' · ' : '') + '1a ' + pfNet(v1(r)) + ' · 3a ' + pfNet(m2Val(r, 3)) + ' · 5a ' + pfNet(v5(r))];
      if (det > 0 && pro.length) out.push('   ✓ ' + pro.slice(0, det > 1 ? 3 : 2).join(', '));
      if (det > 1 && contro.length) out.push('   ✗ ' + contro.slice(0, 2).join(', '));
      return out;
    };
    const prova = (n, det) => ['', '🏆 ' + T.toUpperCase() + ': MASSIMO NETTO ATTESO A ' + SEL_H[selH].label.toUpperCase() + ' (ordine della scheda, senza filtri)', ...best.slice(0, n).flatMap((b, i) => voce(b, i, det))];
    const nessuno = ['', 'Nessun netto atteso calcolabile nella lista.'];
    // il portafoglio si accorcia finché resta posto almeno per la prima voce della classifica
    const minimo = best.length ? prova(1, 0) : nessuno;
    for (testa = faiTesta(); quanti > 1 && !ci([...testa, ...minimo, ...coda]); testa = faiTesta()) quanti--;
    let classifica = best.length ? [] : nessuno;
    // prima il maggior numero di strumenti (fino a 5), poi il dettaglio
    for (let n = Math.min(5, best.length); n > 0 && !classifica.length; n--) {
      for (let det = 2; det >= 0 && !classifica.length; det--) if (ci([...testa, ...prova(n, det), ...coda])) classifica = prova(n, det);
    }
    const lines = [...testa, ...classifica, ...coda];
    const nlv = [0, 1, 2].map((k) => Object.values(nst).filter((x) => x.cv === k).length);
    const cnt = [2, 1, 0].filter((k) => nlv[k]).map((k) => nlv[k] + ' ' + PF_EM[k]).join('  ');
    const title = chg.length === 1 ? '🔔 ' + chg[0].replace(/^\S+ /, '').slice(0, 90)
      : chg.length ? '🔔 ' + T + ' in portafoglio: ' + chg.length + ' novità'
      : '📋 ' + T + ' in portafoglio: ' + (cnt || mine.length);
    pfPush(title, lines.join('\n'), 'tr-portafoglio-' + kind);
  }
  window.__trsortPf = () => ({ held: pfHeld() ? pfHeld().size : 0, types: (() => { try { return Object.keys(JSON.parse(localStorage.getItem('trsort.pf') || '{}').byType || {}); } catch (e) { return []; } })(), subs: [...pfSubs.values()], sent: { etf: localStorage.getItem('trsort.pfsent.etf'), azioni: localStorage.getItem('trsort.pfsent.azioni') }, last: localStorage.getItem('trsort.pfpush') });
  window.__trsortM2Cal = () => ({ lambda: { etf: m2Lam('etf'), azioni: m2Lam('azioni') }, cal: m2Cal });
  // fotografia settimanale: previsioni E fattori di ogni strumento, per misurare nel tempo cosa anticipa davvero
  const M2_COLS = ['isin', 'px', 'n6m', 'n1y', 'n3y', 'n5y', 'sig', 'div', 'score', 'ra1y', 'conv', 'cp', 'base', 'up', 'eps', 'm', 'm3', 'y', 'pos', 'dev', 'ter', 'sp', 'elig', 'bond', 'an', 'req'];
  function m2Log(kind, rows) {
    const wk = weekKey(), lk = 'trsort.m2log' + (kind === 'azioni' ? '7' : '3') + '.' + kind;
    if (m2LogBusy || localStorage.getItem(lk) === wk || !rows || rows.length < 20) return;
    // si salva a dati TR appena arrivati: niente prezzi rimasti in memoria da giorni
    if (rows.filter((r) => { const i = String(r.isin || r.id || ''), p = perf[i]; return p && m2Fresco(i, Math.max(p.t, p.tried || 0)); }).length < 0.9 * rows.length) return;
    m2LogBusy = true;
    setTimeout(async () => {
      try {
        const out = [], lam = m2Lam(kind);
        const num = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 1e4) / 1e4 : null);
        let i = 0;
        for (const r of rows) {
          if (++i % 50 === 0) await sleep(20); // la pagina resta fluida
          const isin = String(r.isin || r.id || ''), p = perf[isin];
          if (!p || p.f || !(p.px > 0) || !m2Fresco(isin, p.t)) continue; // stesso prezzo (ticker TR) usato poi per la verifica
          const n = SEL_Y.map((h) => num(m2Val(r, h)));
          if (n.every((v) => v === null)) continue;
          const x = m2In(r), m1 = m2Net(r, 1), base = baseM2(r), pt = base === null ? null : punteggio(r, PUNT_H, base);
          out.push([isin, p.px, ...n, num(x.sig), m1 ? num(m1.div) : null, pt ? pt.score : null, num(raVal(r, 1)), pt && pt.cs ? pt.cs.wpct : null,
            num(convPrezzo(r)), num(base), x.etf ? null : num(m2Up(r)), x.etf ? null : num(epsMean(r)), num(p.m), num(p.m3), num(p.y),
            num(x.pos), num(x.dev), num(x.ter), num(p.sp), x.etf ? (m2EtfOk(r, PUNT_H) ? 1 : 0) : 1, x.bond ? 1 : 0, num((raStima(r) || {}).A), x.etf || azPorta(r).ok ? 1 : 0]);
        }
        if (out.length >= 20) {
          const db = await m2Db();
          await m2Put(db, { k: wk + '|' + kind + (kind === 'azioni' ? '|7' : '|5'), ver: kind === 'azioni' ? 7 : 5, d: dayKey(), kind, t: Date.now(), lam, cols: M2_COLS, rows: out });
          db.close();
          try { localStorage.setItem(lk, wk); } catch (e) { /* spazio pieno */ }
        }
        await m2Calibrate();
      } catch (e) { /* riprova al prossimo giro */ }
      m2LogBusy = false;
    }, 1500);
  }
  // verifiche scadute: previsto contro reale e, per ogni fattore, quanto ha ordinato bene (correlazione sui ranghi)
  function m2Corr(x, y) {
    const n = x.length, mx = x.reduce((a, v) => a + v, 0) / n, my = y.reduce((a, v) => a + v, 0) / n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
    return sxy / Math.sqrt(sxx * syy || 1);
  }
  const m2Ranghi = (v) => { const o = m2Rank(v, (z) => z, 1); return v.map((_, i) => o.get(i)); };
  window.__trsortM2Check = async () => {
    const db = await m2Db(), all = await m2All(db);
    db.close();
    const out = { fotografie: all.map((x) => x.k), verifiche: [] };
    for (const sn of all) {
      for (const [h, nome] of M2_VER) {
        const c = m2Coppie(sn, h, nome);
        if (c.length < 10) continue;
        const pr = c.map((z) => z[0]), re = c.map((z) => z[1]), fattori = {};
        for (const f of ['score', 'ra1y', 'an', 'conv', 'cp', 'base', 'up', 'eps', 'm', 'm3', 'y', 'pos', 'dev', 'ter', 'sp']) {
          const col = sn.cols.indexOf(f);
          const v = col < 0 ? [] : c.filter((z) => z[2][col] !== null);
          if (v.length >= 30) fattori[f] = r2(m2Corr(m2Ranghi(v.map((z) => z[2][col])), m2Ranghi(v.map((z) => z[1]))));
        }
        const media = (a) => a.reduce((x, y) => x + y, 0) / a.length;
        out.verifiche.push({ giorno: sn.d, tipo: sn.kind, orizzonte: h, n: c.length, previsto_medio_annuo: r2(media(pr)), reale_medio_annuo: r2(media(re)), correlazione: r2(m2Corr(pr, re)), fattori });
      }
    }
    return out;
  };
  // Una sola finestra/scheda Trade Republic (la "guida", di preferenza quella visibile) scarica performance e storici;
  // le altre leggono i dati condivisi ogni 30 s. Con molte schede aperte il lavoro non si moltiplica.
  const ME = Math.random().toString(36).slice(2);
  let isLeader = false;
  function leaderTick() {
    const now = Date.now(), vis = document.visibilityState === 'visible';
    let L = null;
    try { L = JSON.parse(localStorage.getItem('trsort.leader') || 'null'); } catch (e) { L = null; }
    const mine = !!(L && L.id === ME);
    if (mine || !L || now - L.t > 15000 || (vis && !L.vis)) {
      try { localStorage.setItem('trsort.leader', JSON.stringify({ id: ME, t: now, vis })); } catch (e) { /* spazio pieno */ }
      isLeader = true;
    } else isLeader = false;
    return isLeader;
  }
  addEventListener('pagehide', () => { try { const L = JSON.parse(localStorage.getItem('trsort.leader') || 'null'); if (L && L.id === ME) localStorage.removeItem('trsort.leader'); } catch (e) { /* niente */ } });
  window.__trsortLeader = () => isLeader;
  // chiusura, crash del renderer o finestra in secondo piano: si salva subito quel che e in memoria
  const flush = () => { try { if (raCambi || raVuotiNuovi) raSalva(); } catch (e) { /* niente */ } try { savePerf(); } catch (e) { /* niente */ } try { if (etfHDirty || etfHBusy) saveEtfH(); } catch (e) { /* niente */ } };
  addEventListener('pagehide', flush);
  addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  let srvRefT = Date.now();
  function srvRefresh() {
    const now = Date.now();
    if (document.hidden || now - srvRefT < 300e3 || !marketOpen(now)) return;
    srvRefT = now;
    const qc = qClient();
    if (!qc) return;
    const ids = new Set(astCache.filter(isServer).map(screenerIdOf).filter(Boolean));
    if (!ids.size) return;
    try { qc.invalidateQueries({ predicate: (x) => x.queryKey && x.queryKey[0] === 'screenerInstrumentsInfinite' && ids.has(x.queryKey[1]) }); } catch (e) { /* al prossimo giro */ }
  }
  window.__trsortSrvRefresh = () => { srvRefT = 0; srvRefresh(); };

  /* ---------- stessa vista in tutte le finestre (app desktop, schede del browser, altre bacheche) ---------- */
  // Orizzonte, ordinamento e filtri: localStorage condiviso + evento 'storage' (arriva subito alle altre finestre).
  // Scheda dello Screener scelta nel widget e widget a tutto schermo: ricordati e riapplicati ovunque.
  const TAB_KEY = 'trsort.scrTab', EXP_KEY = 'trsort.expand';
  function syncFromStore(key, val) {
    if (key === PG_SORT_STORE) { setPgSort(val || 'pg1y', false); return; }
    if (key === SEL2_VIEW_KEY || key === STOCK2_VIEW_KEY) {
      let view = null;
      try { view = JSON.parse(val || 'null'); } catch (e) { /* predefinita */ }
      setSel2View(view, false, key === STOCK2_VIEW_KEY ? 4 : 2);
      return;
    }
    if (key === PG_CAP_KEY) { setPgCapital(val === null ? 5000 : Number(val), false); return; }
    if (key === 'trsort.sel.h') {
      const v = parseInt(val || '0', 10);
      if (v >= 0 && v < 4 && v !== selH) setSelH(v);
      return;
    }
    if (key === TAB_KEY) { applyTab(); return; }
    if (key === 'trsort.convman') { // titoli di Stato e inflazione cambiati in un'altra finestra
      let c = null;
      try { c = JSON.parse(val || 'null'); } catch (e) { c = null; }
      if (c && c.btp > -5 && c.infl > -20) { convMan = c; m2Bump++; perfDirty = true; }
      return;
    }
    if (key === 'trsort.fwd' || key === 'trsort.lt' || key === 'trsort.tg') { if (raUnisci()) { m2Bump++; perfDirty = true; } return; }
    if (key === 'trsort.raum') { const v = parseFloat(val); if (isFinite(v) && v !== raUm) { raUm = v; m2Bump++; perfDirty = true; } return; }
    if (key === 'trsort.esta') { estAmDaStore(val); return; }
    if (key === 'trsort.raume') { const v = parseFloat(val); if (isFinite(v) && v !== raUmE) { raUmE = v; m2Bump++; perfDirty = true; } return; }
    const m = /^trsort\.((?:w-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(key || '');
    if (!m) return;
    let o = null;
    try { o = JSON.parse(val || 'null'); } catch (e) { o = null; }
    o = o || {};
    for (const ast of astCache) {
      if (sid(ast) !== m[1]) continue;
      const st = state.get(ast);
      if (!st) continue;
      Object.assign(st, statoSalvato(o, colKind(ast))); st.box = null;
      applyView(ast, true);
      try { syncServer(ast); } catch (e) { /* al prossimo giro */ }
      try { updateButton(); } catch (e) { /* idem */ }
      if (panel && panel.style.display !== 'none' && target === ast && !panel.contains(document.activeElement)) buildPanel();
    }
  }
  addEventListener('storage', (ev) => { try { syncFromStore(ev.key, ev.newValue); } catch (e) { /* ignorato */ } });
  // scheda dello Screener: la scelta dell'utente vale per tutte le finestre e bacheche
  document.addEventListener('change', (ev) => {
    const i = ev.target;
    if (!i || i.type !== 'radio' || !i.closest || !i.closest('.widgetScreener [role="radiogroup"]')) return;
    if (i.checked && /^[0-9a-f-]{36}$/.test(i.value)) { try { localStorage.setItem(TAB_KEY, i.value); } catch (e) { /* spazio pieno */ } }
  }, true);
  function applyTab() {
    const want = localStorage.getItem(TAB_KEY);
    document.querySelectorAll('.widgetScreener [role="radiogroup"]').forEach((rg) => {
      // nessuna scelta salvata su questo dispositivo/browser: scheda "ETF selezionati" come nell'app desktop
      let i = want ? rg.querySelector('input[type="radio"][value="' + want + '"]') : null;
      if (!want) { const lb = [...rg.querySelectorAll('label')].find((x) => /etf selezionat/i.test(x.textContent || '')); i = lb ? (lb.htmlFor ? rg.querySelector('#' + CSS.escape(lb.htmlFor)) : lb.querySelector('input')) : null; }
      if (!i || i.checked) return;
      const l = i.id ? rg.querySelector('label[for="' + CSS.escape(i.id) + '"]') : i.closest('label');
      (l || i).click();
    });
  }
  // widget a tutto schermo: ricordato quando l'utente lo espande o lo riduce, riapplicato a ogni bacheca
  document.addEventListener('click', (ev) => {
    const b = ev.target && ev.target.closest && ev.target.closest('.ptWidgetHeader__fullScreenIcon');
    if (!b || !b.closest('.widgetScreener') || !ev.isTrusted) return;
    const exp = /espandi/i.test(b.getAttribute('aria-label') || '');
    try { localStorage.setItem(EXP_KEY, exp ? '1' : '0'); } catch (e) { /* spazio pieno */ }
  }, true);
  let viewPath = '', viewTabDone = false, viewExpDone = false, viewT = 0;
  function viewSync() {
    if (location.pathname !== viewPath) { viewPath = location.pathname; viewTabDone = false; viewExpDone = false; viewT = Date.now(); }
    if (viewPath.indexOf('/boards/') !== 0 || Date.now() - viewT > 60000) return;
    const ws = document.querySelectorAll('.widgetScreener');
    if (!ws.length) return;
    if (!viewTabDone && document.querySelector('.widgetScreener [role="radiogroup"] input[type="radio"]')) { viewTabDone = true; applyTab(); }
    if (!viewExpDone && document.querySelector('.gridDialog__widget .widgetScreener')) viewExpDone = true;
    if (!viewExpDone && localStorage.getItem(EXP_KEY) !== '0' && ws.length === 1) {
      const b = document.querySelector('.widgetScreener .ptWidgetHeader__fullScreenIcon');
      if (b && /espandi/i.test(b.getAttribute('aria-label') || '')) { viewExpDone = true; b.click(); }
    }
  }
  window.__trsortPerf = (isin) => perf[isin];

  async function perfRun() {
    // la finestra non guida, se visibile, scarica solo cio che la guida non porta (2 minuti di margine)
    if (perfBusy || (!isLeader && (document.visibilityState !== 'visible' || performance.now() < 90e3)) || !ensureWs()) return;
    const margine = isLeader ? 0 : 120e3;
    hotSet();
    const now = Date.now();
    const want = [], seen = new Set();
    for (const ast of astCache) {
      const st = state.get(ast);
      const tutte = isSelEtf(ast) || isSelStockAst(ast) || (!!st && activeFilters(st).some(([id]) => PERF_IDS.has(id) || id === 'change' || id === 'convLive'));
      const list = !tutte && st && st.view && ast.props.rows === st.view ? st.view : baseRows(ast);
      for (const r of list) {
        const i = String(r.isin || r.id || '');
        if (!i || seen.has(i)) continue;
        seen.add(i);
        const e = perf[i];
        if (e && e.retry > now) continue;
        if (!e || now - Math.max(e.t, e.tried || 0) > ttlFor(i, now) + margine || !('nh' in e) || e.retry) want.push(i);
        // righe visibili/prime 60: prezzo live e NAV subito, senza attendere la scadenza della cache
        else if (isLeader && hot.has(i) && !e.f && (!('px' in e) || (isEtfRow(r) && (!navC[i] || now - navC[i].t > NAV_TTL) && now - (navTry.get(i) || 0) > 600e3))) { navTry.set(i, now); want.push(i); }
      }
    }
    if (!want.length) return;
    want.sort((a, b) => (hot.has(b) ? 1 : 0) - (hot.has(a) ? 1 : 0));
    perfBusy = true;
    let k = 0, done = 0;
    const worker = async () => {
      while (k < want.length && ws && ws.readyState === 1) {
        const i = want[k++];
        try { await fetchPerf(i); } catch (e) { /* salta lo strumento */ }
        done++;
        if (done % 25 === 0) badge('Trade Republic: performance ' + done + '/' + want.length + '…', 'perf');
        if (Date.now() - perfSaved > 15000) savePerf();
      }
    };
    badge('Trade Republic: performance 0/' + want.length + '…', 'perf');
    await Promise.all(Array.from({ length: 12 }, worker));
    badge('', 'perf');
    savePerf();
    perfBusy = false;
  }

  function perfVal(row, key) {
    const e = perf[String(row.isin || row.id)];
    if (historyQuarantine(row, key, e, trC[dataQualityId(row)])) return null;
    return e && e[key] !== undefined ? e[key] : null;
  }

  const adapters = new WeakMap();
  function adaptDT(dt) {
    let a = adapters.get(dt);
    if (a) return a;
    const P = dt.props, sc = dt.parent;
    a = {
      _dt: dt,
      subTree: null,
      get isUnmounted() { return dt.isUnmounted; },
      props: {
        get rows() { return P.data; },
        set rows(v) { P.data = v; },
        get columns() { return P.columns; },
        set columns(v) { P.columns = v; },
        get totalCount() { return Array.isArray(P.data) ? P.data.length : 0; },
        handleScrollEnd() {},
        get screener() { return { id: 'w-' + ((sc && sc.props && sc.props.screenerId) || 'x'), name: 'Screener azioni' }; },
        get __v_raw() { return P.__v_raw; }
      }
    };
    adapters.set(dt, a);
    return a;
  }

  function findDT(ast) {
    if (ast._dt) return ast._dt.isUnmounted ? null : ast._dt;
    const c = dtCache.get(ast);
    if (c && !c.isUnmounted) return c;
    let hit = null;
    const seen = new WeakSet();
    const inst = (i, d) => {
      if (hit || !i || seen.has(i) || d > 14) return;
      seen.add(i);
      const p = i.props;
      if (p && 'tableMode' in p && Array.isArray(p.columns) && p.columns.some((x) => x.id === 'isin' || x.id === 'name') && p.columns.length >= ast.props.columns.length - 3) { hit = i; return; }
      visit(i.subTree, d + 1);
    };
    const visit = (n, d) => {
      if (hit || !n || typeof n !== 'object') return;
      if (n.component) { inst(n.component, d); return; }
      if (Array.isArray(n.children)) n.children.forEach((x) => visit(x, d));
      if (Array.isArray(n.dynamicChildren)) n.dynamicChildren.forEach((x) => visit(x, d));
    };
    visit(ast.subTree, 0);
    if (hit) dtCache.set(ast, hit);
    return hit;
  }

  // Aggancia una prop di un componente Vue: ogni valore che arriva dall'app passa da fix().
  function patchProp(inst, key, fix) {
    const raw = inst.props && inst.props.__v_raw;
    if (!raw || !(key in raw)) return false;
    const d = Object.getOwnPropertyDescriptor(raw, key);
    if (!d || d.get) return false;
    let stored = d.value, src = {}, out;
    Object.defineProperty(raw, key, {
      configurable: true,
      enumerable: true,
      get() { if (stored !== src) { src = stored; out = fix(stored); } return out; },
      set(v) { stored = v; }
    });
    // forza un nuovo rendering con il valore corretto
    const cur = stored;
    inst.props[key] = Array.isArray(cur) ? cur.slice() : (cur && typeof cur === 'object' ? Object.assign({}, cur) : cur);
    return true;
  }

  // sel: 0 scheda normale, 1 selezionati (colonne vademecum), 2 selezione 2 (solo colonne v2, niente netto atteso vecchio)
  // GESTISCI COLONNE (utente 8/12/2026 sera): { id: true/false } scelto dall'utente; senza scelta vale il predefinito
  let colVis = {};
  try { const v = JSON.parse(localStorage.getItem('trsort.colVis') || '{}'); if (v && typeof v === 'object' && !Array.isArray(v)) colVis = v; } catch (e) { colVis = {}; }
  const visCol = (p) => !!p && (typeof colVis[p.id] === 'boolean' ? colVis[p.id] : !p.hide);
  const perSel = (p, sel) => {
    const kind = sel === 4 ? 2 : sel;
    return p.sel ? p.sel === kind : !(kind === 2 && p.no2) && !(kind === 3 && p.no3);
  };
  const SEL2_VIEW_KEY = 'trsort.sel2View.v2';
  const STOCK2_VIEW_KEY = 'trsort.stock2View.v2';
  const SEL2_ANNUAL_NET = ['pg1y', 'pg3y', 'pg5y'];
  const SEL2_NET_COLS = [...SEL2_ANNUAL_NET, 'pg1w', 'pg1m'];
  const SEL2_RISK_COLS = SEL2_NET_COLS.flatMap(key => ['pgProb' + key.slice(2), 'pgP10' + key.slice(2)]);
  const SEL2_OBSERVED_COLS = PERF_COLS.filter(p => p.fmt === 'ria' && p.sel === 2).map(p => p.id);
  const SEL2_SCENARIO_COLS = [...SEL2_NET_COLS, ...SEL2_RISK_COLS];
  const SEL2_CORE_COLS = ['pgLiveMargin', 'pglPrice1w', 'pglPrice1m', 'pglPrice3m', 'pglPrice1y', 'pglPrice3y', 'pgObservedVol', 'pgObservedMdd', 'pgDataQuality'];
  const SEL2_ORDER = [...SEL2_ANNUAL_NET, 'pgLiveMargin', 'pg1w', 'pg1m', ...SEL2_OBSERVED_COLS, ...SEL2_RISK_COLS, ...SEL2_CORE_COLS.slice(1)];
  function cleanSel2View(value, sel = 2) {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const visibility = {};
    if (v.visibility && typeof v.visibility === 'object') for (const [id, shown] of Object.entries(v.visibility)) if (typeof shown === 'boolean' && Object.hasOwn(PERF_BY_ID, id) && perSel(PERF_BY_ID[id], sel)) visibility[id] = shown;
    return { essential: v.essential !== false, allHorizons: v.allHorizons !== false, dailyVisible: v.dailyVisible !== false, visibility };
  }
  function loadSel2View(sel) {
    const key = sel === 4 ? STOCK2_VIEW_KEY : SEL2_VIEW_KEY;
    try {
      const saved = localStorage.getItem(key);
      if (saved != null) return cleanSel2View(JSON.parse(saved), sel);
      const legacy = sel === 4 ? localStorage.getItem('trsort.stock2View.v1') : null;
      const previous = JSON.parse(legacy || localStorage.getItem('trsort.sel2View.v1') || 'null');
      const view = cleanSel2View({ visibility: previous && previous.visibility }, sel);
      // Install the newly requested full profile once. Keep other explicit column choices.
      SEL2_ANNUAL_NET.forEach(id => { delete view.visibility[id]; });
      localStorage.setItem(key, JSON.stringify(view));
      return view;
    } catch (e) { return cleanSel2View(null, sel); }
  }
  let sel2View = loadSel2View(2), stock2View = loadSel2View(4);
  const sel2ViewFor = sel => sel === 4 ? stock2View : sel2View;
  function visibleColFor(p, sel) {
    if (!p || !perSel(p, sel)) return false;
    if (sel === 3 && p.fmt === 'riaExpected') return p.id === riaExpectedId;
    if (sel === 3 && p.fmt === 'ria') return p.min === riaH;
    if (sel !== 2 && sel !== 4) return visCol(p);
    const view = sel2ViewFor(sel);
    // Il netto standard del periodo rimane disponibile anche quando manca la quotazione live.
    if (p.id === pgSortKey) return true;
    if (typeof view.visibility[p.id] === 'boolean') return view.visibility[p.id];
    if (!view.essential) return visCol(p);
    return SEL2_CORE_COLS.includes(p.id) || SEL2_OBSERVED_COLS.includes(p.id) || (view.allHorizons && SEL2_SCENARIO_COLS.includes(p.id));
  }
  const scopedLabel = (p, sel) => (sel === 2 || sel === 4) && p.selectionLabel ? p.selectionLabel : p.label;
  const sel2Rank = (p) => {
    const rank = SEL2_ORDER.indexOf(p.id);
    return rank < 0 ? SEL2_ORDER.length : rank;
  };
  const visibleColumnCache = new Map();
  const colsFor = (sel) => {
    const selection = sel === 2 || sel === 4;
    const view = selection ? sel2ViewFor(sel) : null;
    const period = selection ? pgSortKey : sel === 3 && typeof riaH !== 'undefined' ? riaH : null;
    const forecast = sel === 3 && typeof riaExpectedId !== 'undefined' ? riaExpectedId : null;
    const old = visibleColumnCache.get(sel);
    if (old && old.global === colVis && old.view === view && old.period === period && old.forecast === forecast) return old.cols;
    const cols = PERF_COLS.filter(p => visibleColFor(p, sel));
    if (view) cols.sort((a, b) => sel2Rank(a) - sel2Rank(b));
    visibleColumnCache.set(sel, { global: colVis, view, period, forecast, cols });
    return cols;
  };
  const notFor = (x, sel) => { const p = PERF_BY_ID[x]; return !!p && !visibleColFor(p, sel); };
  function refreshSel2Columns(sel = 2) {
    for (const a of astCache) {
      if (a.isUnmounted || colKind(a) !== sel) continue;
      try {
        refreshProp(a, 'columns');
        const dt = findDT(a);
        if (dt) { refreshProp(dt, 'columnVisibility'); refreshProp(dt, 'columnOrder'); }
        const st = state.get(a);
        if (st && st.key && PERF_BY_ID[st.key] && !visibleColFor(PERF_BY_ID[st.key], sel)) {
          st.key = visibleColFor(PERF_BY_ID.pgLiveMargin, sel) ? 'pgLiveMargin' : pgSortKey;
          st.dir = -1; st.box = null; save(a, st); applyView(a, true);
        }
      } catch (e) { /* componente smontato */ }
    }
    perfDirty = true;
    requestPerfPaint();
  }
  function setSel2View(value, persist = true, sel = 2) {
    const view = cleanSel2View(value, sel);
    if (sel === 4) stock2View = view;
    else sel2View = view;
    if (persist) { try { localStorage.setItem(sel === 4 ? STOCK2_VIEW_KEY : SEL2_VIEW_KEY, JSON.stringify(view)); } catch (e) { /* resta in memoria */ } }
    refreshSel2Columns(sel);
  }
  // mai ordinati da una colonna nascosta; chi ordinava per il vecchio Rialzo passa al rialzo atteso a 1 anno
  const chiaveOk = (k, sel = 0) => {
    if (sel === 3 && /^(rialzo|ra1w|ra1m|ra3m|ra1y)$/.test(k || '')) return riaExpectedId;
    if (k === 'rialzo') return 'ra1y';
    if (/^expRib[135]_[15]$/.test(String(k || ''))) k = k.slice(0, -1) + '3';
    return k && !(PERF_BY_ID[k] && !visibleColFor(PERF_BY_ID[k], sel)) ? k : null;
  };
  // colonne di Trade Republic con la variazione del giorno: accanto ci vanno gli euro su 10.000 €
  const GIORNO_IDS = ['change', 'technical.deltaClosingPricePct1d', 'technical.deltaClosingPricePctToday'];
  const GIORNO_SEL = GIORNO_IDS.map((id) => '[role="gridcell"][data-column-id="' + id + '"]').join(', ');
  // la percentuale e il segno sono quelli scritti nella cella (Trade Republic scrive il meno sui ribassi, niente piu sui
  // rialzi). Le due colonne di variazione misurano periodi diversi: il segno non va preso da altri dati
  const dailyColumnOwners = new WeakMap();
  function rememberDailyOwner(ast, dt, sel) {
    const old = dailyColumnOwners.get(dt), columns = ast.props.columns;
    const root = dt.subTree?.el || dt.vnode?.el;
    if (old && old.columns === columns && old.sel === sel && old.root === root) return;
    const day = (sel === 2 || sel === 4) && nativeDailyId(columns.map(c => c.id));
    const entry = {columns, sel, root, day};
    dailyColumnOwners.set(dt,entry); dailyColumnOwners.set(ast,entry);
    if (root && root.nodeType === 1) dailyColumnOwners.set(root,entry);
  }
  function ownsDailyCell(c) {
    const id = c.getAttribute('data-column-id');
    for (let e = c; e; e = e.parentElement) {
      const owner = dailyColumnOwners.get(e);
      if (owner) return owner.day === id;
    }
    for (let vm = c.__vueParentComponent || c.closest('[data-row-id]')?.__vueParentComponent; vm; vm = vm.parent) {
      const owner = dailyColumnOwners.get(vm);
      if (owner) return owner.day === id;
    }
    return false;
  }
  function paintGiorno(c, rowEl, info) {
    let s = c.querySelector('.trsort-eur');
    const testo = Array.from(c.childNodes).filter(n => n !== s).map(n => n.textContent || '').join(' ').trim();
    const m = testo.match(/([+\-−▼↓▲↑]\s*)?(\d+(?:[.,]\d+)*)\s*%/);
    let v = null, text = '', title = 'La stessa variazione su 10.000 € investiti', ticker = false;
    if (m) {
      const num = parseFloat(m[2].includes(',') ? m[2].replace(/\./g, '').replace(',', '.') : m[2]);
      const down = /[\-−▼↓]/.test(m[1] || '') || !!c.querySelector('[data-direction="Down"]');
      if (Number.isFinite(num)) { v = down ? -num : num; text = euroTxt(v); }
    } else if (rowEl && /^(?:[-—–…\s]*|n\.?d\.?|n\/?a)$/i.test(testo) && ownsDailyCell(c)) {
      const identity = info || renderedRowIdentity(rowEl);
      const d = identity.ok && typeof dailyTickerEvidence === 'function' && dailyTickerEvidence(identity.row);
      if (d && (d.status === 'fresh' || d.status === 'stale') && Number.isFinite(d.valuePct) && Number.isFinite(d.tradeAt)) {
        v = d.valuePct; ticker = true;
        if (d.status === 'fresh') trackObservedExpiry(d.tradeAt + PG_EXECUTABLE_MAX_AGE + 1);
        text = 'Oggi ' + fmtN(v) + '% · ' + (d.status === 'fresh' ? 'ticker ' + observedTimeFormat.format(d.tradeAt) : 'ultimo dato ' + observedDateTimeFormat.format(d.tradeAt));
        title = 'Ultimo scambio TR ' + d.lastPrice + ' / chiusura precedente ' + d.previousClose + ' − 1. ' + (d.exchange || '') + ' ' + (d.currency || '') + '. Dato informativo escluso dall’ordinamento nativo.';
      }
    }
    if (!text && !s) return;
    if (!s) { s = document.createElement('span'); s.className = 'trsort-eur'; c.appendChild(s); }
    if (c.classList && !c.classList.contains('trsort-giorno')) c.classList.add('trsort-giorno');
    if (s.title !== title) s.title = title;
    if (s.hasAttribute('data-trsort-day-ticker') !== ticker) s.toggleAttribute('data-trsort-day-ticker',ticker);
    if (s.textContent !== text) { s.textContent = text; s.style.color = v > 0 ? '#138a43' : v < 0 ? '#d32f2f' : ''; }
  }
  // Move only managed indicators and the identifying native columns. Keep all other native fields in their existing relative order.
  const SEL2_LEADING_IDS = new Set(['select', 'favorite', 'watchlist', 'name', 'core.shortName', 'instrument', 'symbol', 'isin', 'price', 'technical.quoteLastPriceToday']);
  const nativeDailyId = ids => ['technical.deltaClosingPricePctToday', 'change', 'technical.deltaClosingPricePct1d'].find(id => ids.includes(id));
  function selectionColumnOrder(ids, visible, columns) {
    const native = ids.filter(id => !PERF_IDS.has(id));
    const leading = [...SEL2_LEADING_IDS].filter(id => native.includes(id));
    if (!leading.length && native.length && !/^(?:fundamental|technical)\./.test(native[0])) leading.push(native[0]);
    const day = nativeDailyId(columns ? columns.map(c => c.id) : native);
    if (day && !leading.includes(day)) {
      const price = leading.indexOf(leading.includes('technical.quoteLastPriceToday') ? 'technical.quoteLastPriceToday' : 'price');
      leading.splice(price < 0 ? leading.length : price + 1, 0, day);
    }
    return [...leading, ...visible.map(p => p.id), ...native.filter(id => !leading.includes(id))];
  }
  function fixColumns(cols, sel) {
    const L = colsFor(sel);
    if (Array.isArray(cols) && cols.length && (sel === 2 || sel === 4)) {
      const existing = new Map(cols.map(c => [c.id, c]));
      const base = ['technical.quoteLastPriceToday', 'price', 'change', 'technical.deltaClosingPricePct1d', 'ter'].map(id => existing.get(id)).find(Boolean) ||
        cols.find(c => !PERF_IDS.has(c.id) && !SEL2_LEADING_IDS.has(c.id)) || {};
      const order = selectionColumnOrder(cols.map(c => c.id), L);
      const next = order.map(id => {
        const pc = PERF_BY_ID[id], old = existing.get(id);
        if (!pc) return old;
        const size = pc.fmt === 'pg' ? 154 : pc.size || 80, header = scopedLabel(pc, sel);
        if (old && old.size === size && old.header === header && !(old.minSize > size) && !(old.maxSize < size)) return old;
        const column = Object.assign({}, old || base, { id, accessorKey: id, accessorFn: undefined, header, cell: () => '', size, enableSorting: false });
        if (column.minSize > size) column.minSize = size;
        if (column.maxSize < size) column.maxSize = size;
        return column;
      });
      return next.length === cols.length && next.every((c, i) => c === cols[i]) ? cols : next;
    }
    if (Array.isArray(cols) && cols.some((c) => notFor(c.id, sel))) cols = cols.filter((c) => !notFor(c.id, sel));
    const staleLabel = (c) => PERF_BY_ID[c.id]?.selectionLabel && c.header !== scopedLabel(PERF_BY_ID[c.id], sel);
    if (Array.isArray(cols) && cols.some(staleLabel)) cols = cols.map(c => staleLabel(c)
      ? { ...c, header: scopedLabel(PERF_BY_ID[c.id], sel), size: sel === 2 || sel === 4 ? 154 : PERF_BY_ID[c.id].size } : c);
    if (!Array.isArray(cols) || !cols.length || L.every((p) => cols.some((c) => c.id === p.id))) return cols;
    const base = cols.find((c) => c.id === 'change') || cols.find((c) => c.id === 'technical.deltaClosingPricePct1d') || cols.find((c) => c.id === 'ter') || cols[cols.length - 1];
    const add = L.filter((p) => !cols.some((c) => c.id === p.id))
      .map((p) => Object.assign({}, base, { id: p.id, accessorKey: p.id, accessorFn: undefined, header: scopedLabel(p, sel), cell: () => '', size: (sel === 2 || sel === 4) && p.selectionLabel ? 154 : p.size || 80, enableSorting: false }));
    const n = cols.slice();
    n.splice(n.indexOf(base) + 1, 0, ...add);
    return n;
  }

  function fixVisibility(vis, sel, columns) {
    if (!vis || typeof vis !== 'object') return vis;
    const L = colsFor(sel);
    const day = (sel === 2 || sel === 4) && nativeDailyId((columns || []).map(c => c.id));
    const showDay = day && sel2ViewFor(sel).dailyVisible;
    if ((!day || vis[day] === showDay) && L.every(p => vis[p.id] === true)) return vis;
    const nv = Object.assign({}, vis);
    L.forEach(p => { nv[p.id] = true; });
    if (day) nv[day] = showDay;
    return nv;
  }

  function fixOrder(ord, sel, columns) {
    const L = colsFor(sel);
    if (Array.isArray(ord) && ord.length && (sel === 2 || sel === 4)) {
      const ids = ord.slice(), placed = new Set(ids);
      for (const c of columns || []) if (!placed.has(c.id) && !PERF_IDS.has(c.id)) { ids.push(c.id); placed.add(c.id); }
      const next = selectionColumnOrder(ids, L, columns);
      return next.length === ord.length && next.every((id, i) => id === ord[i]) ? ord : next;
    }
    if (!Array.isArray(ord) || !ord.length || (L.every((p) => ord.includes(p.id)) && !ord.some((x) => notFor(x, sel)))) return ord;
    const o = ord.filter((x) => !PERF_IDS.has(x));
    let at = o.indexOf('change');
    if (at < 0) at = o.indexOf('technical.deltaClosingPricePct1d');
    if (at < 0) at = o.indexOf('price');
    o.splice(at < 0 ? o.length : at + 1, 0, ...L.map((p) => p.id));
    return o;
  }

  const patched = new WeakSet();
  const selAst = new WeakMap();
  function refreshProp(inst, key) {
    try { const c = inst.props[key]; inst.props[key] = Array.isArray(c) ? c.slice() : (c && typeof c === 'object' ? Object.assign({}, c) : c); } catch (e) { /* smontato */ }
  }
  function ensureColumns(ast) {
    const sel = colKind(ast);
    const was = selAst.get(ast);
    selAst.set(ast, sel);
    if (!patched.has(ast)) { if (patchProp(ast, 'columns', (c) => fixColumns(c, selAst.get(ast)))) patched.add(ast); }
    else if (was !== undefined && was !== sel) refreshProp(ast, 'columns');
    const dt = findDT(ast);
    if (!dt) return;
    rememberDailyOwner(ast, dt, sel);
    if (!patched.has(dt)) {
      patchProp(dt, 'columnVisibility', (v) => fixVisibility(v, selAst.get(ast), ast.props.columns));
      patchProp(dt, 'columnOrder', (o) => fixOrder(o, selAst.get(ast), ast.props.columns));
      patched.add(dt);
    } else if (was !== undefined && was !== sel) { refreshProp(dt, 'columnVisibility'); refreshProp(dt, 'columnOrder'); }
  }

  // celle delle colonne aggiunte: ogni colonna di PERF_COLS deve rientrare qui (la verifica automatica lo controlla)
  const PAINT_SEL = '[role="gridcell"][data-column-id^="rz"], [role="gridcell"][data-column-id^="perf"], [role="gridcell"][data-column-id^="exp"], [role="gridcell"][data-column-id="pxNav"], [role="gridcell"][data-column-id^="trend"], [role="gridcell"][data-column-id^="m2"], [role="gridcell"][data-column-id^="ra"], [role="gridcell"][data-column-id^="dIn"], [role="gridcell"][data-column-id^="pg"], [role="gridcell"][data-column-id^="tsRec"], [role="gridcell"][data-column-id^="tsInt"], [role="gridcell"][data-column-id^="tsLun"], [role="gridcell"][data-column-id="tsTR"], [role="gridcell"][data-column-id="tsTL"]';
  const paintMancanti = () => typeof document.createElement('div').matches !== 'function' ? [] : Object.keys(PERF_BY_ID).filter((id) => { const d = document.createElement('div'); d.setAttribute('role', 'gridcell'); d.setAttribute('data-column-id', id); return !d.matches(PAINT_SEL) && !d.matches(GIORNO_SEL); });
  let paintErr = ''; // ultimo errore di disegno: lo riporta la verifica automatica
  let rowIdentityAudit = [];
  // Il DOM virtualizzato puo riutilizzare i nodi: identita e celle devono appartenere
  // allo stesso strumento anche durante il rendering successivo a un ordinamento.
  const rowIdentityString = (r) => r && typeof r === 'object' ? String(r.isin || r.id || '') : '';
  function renderedRowIdentity(el) {
    const rid = String(el.getAttribute('data-row-id') || ''), row = rowByIsin.get(rid);
    const out = { rid, row, ok: false, name: row && (row.name || row['core.shortName']) || '', nativeName: '', nativeId: '', why: '' };
    if (!rid || !row) { out.why = 'Dati della riga non ancora disponibili; attendo lo stesso ISIN.'; return out; }
    if (rowIdentityString(row) !== rid) { out.why = 'Identita incoerente fra riga e dati del modello.'; return out; }
    const nameCell = el.querySelector('[data-column-id="name"], [data-column-id="core.shortName"]');
    const isinCell = el.querySelector('[data-column-id="isin"]');
    out.nativeName = nameCell ? String(nameCell.textContent || '').replace(/\s+/g, ' ').trim() : '';
    const explicitIsin = isinCell && String(isinCell.textContent || '').trim();
    if (explicitIsin && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(explicitIsin)) out.nativeId = explicitIsin;
    // Legge solo il contesto della cella nativa, mai un indice della vista ordinata.
    let vm = (nameCell && nameCell.__vueParentComponent) || (isinCell && isinCell.__vueParentComponent) || el.__vueParentComponent;
    for (let depth = 0; vm && depth < 8; depth++, vm = vm.parent) {
      const p = vm.props || {}, candidate = (p.cell && p.cell.row && p.cell.row.original) || (p.row && p.row.original) ||
        (p.row && p.row.isin ? p.row : null) || (p.item && p.item.isin ? p.item : null);
      if (!candidate) continue;
      const nativeId = rowIdentityString(candidate);
      if (nativeId && ((out.nativeId && nativeId !== out.nativeId) || nativeId !== rid)) {
        out.nativeId = nativeId; out.why = 'La cella nativa e gli indicatori si riferiscono a ISIN diversi; attendo il rendering coerente.'; return out;
      }
      if (nativeId) out.nativeId = nativeId;
      // Legge la riga del widget corrente se lo schema nativo identifica i dati del modello.
      const nativeStock = 'technical.quoteLastPriceToday' in candidate && 'fundamental.peRatio' in candidate;
      const nativeFund = 'ter' in candidate && ('peRatio' in candidate || 'yield' in candidate);
      if (nativeId === rid && (nativeStock || nativeFund && candidate.name)) {
        out.row = nativeFund ? etfCompleta(candidate, row) : candidate;
        out.name = out.row.name || out.row['core.shortName'] || '';
      }
      break;
    }
    if (out.nativeId && out.nativeId !== rid) { out.why = 'ISIN visibile diverso dalla riga del modello; indicatori sospesi.'; return out; }
    // Il nome e un controllo aggiuntivo, quando e presente per intero. I nomi
    // abbreviati con ellissi e le colonne non renderizzate non diventano falsi errori.
    const norm = (v) => String(v || '').normalize('NFKC').toLocaleLowerCase('it-IT').replace(/\s+/g, ' ').trim();
    const actual = norm(out.nativeName), expected = norm(out.name);
    if (actual && expected && !/[.]{3}|…/.test(actual) && !actual.includes(expected) && !expected.includes(actual)) {
      out.why = 'Nome nativo non coerente con l’ISIN del modello; indicatori sospesi durante il riordino.'; return out;
    }
    out.ok = true;
    return out;
  }
  function clearIdentityCell(c, info) {
    if (c.textContent !== 'n.d.') c.textContent = 'n.d.';
    const title = 'Identita riga non verificata: ' + info.why;
    if (c.title !== title) c.title = title;
    c.trK = null;
    if (c.getAttribute('data-trsort-instrument')) c.removeAttribute('data-trsort-instrument');
    if (c.getAttribute('data-trsort-identity') !== 'blocked') c.setAttribute('data-trsort-identity', 'blocked');
  }
  window.__trsortRowIdentity = () => rowIdentityAudit.map((x) => Object.assign({}, x));
  const standardCellPaint = new WeakMap();
  const mountedPaintCells = new Set(), visibleMetrics = new Set(), visibleChanges = new Set();
  let paintStructureDirty = true;
  const paintViewport = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    let entered = false;
    for (const {target, isIntersecting} of entries) {
      visibleMetrics.delete(target); visibleChanges.delete(target);
      if (!isIntersecting || !mountedPaintCells.has(target)) continue;
      const cells = PERF_BY_ID[target.getAttribute('data-column-id')] ? visibleMetrics : visibleChanges;
      cells.add(target); entered = true;
    }
    if (entered) requestPerfPaint();
  }, {rootMargin:'48px'});
  function syncPaintViewport() {
    if (!paintViewport || !paintStructureDirty) return;
    paintStructureDirty = false;
    const cells = new Set(document.querySelectorAll(PAINT_SEL + ', ' + GIORNO_SEL));
    for (const c of mountedPaintCells) if (!cells.has(c)) {
      paintViewport.unobserve(c); mountedPaintCells.delete(c); visibleMetrics.delete(c); visibleChanges.delete(c);
    }
    for (const c of cells) {
      if (!mountedPaintCells.has(c)) { mountedPaintCells.add(c); paintViewport.observe(c); }
      else if (visibleMetrics.has(c) || visibleChanges.has(c)) {
        const metric = !!PERF_BY_ID[c.getAttribute('data-column-id')];
        (metric ? visibleChanges : visibleMetrics).delete(c); (metric ? visibleMetrics : visibleChanges).add(c);
      }
    }
  }
  function paintPerf() {
    if (document.hidden) return;
    syncPaintViewport();
    const identities = new Map();
    (paintViewport ? visibleMetrics : document.querySelectorAll(PAINT_SEL)).forEach((c) => {
      const pc = PERF_BY_ID[c.getAttribute('data-column-id')];
      if (!pc) return;
      const r = c.closest('[data-row-id]');
      if (!r) return;
      let info = identities.get(r);
      if (!info) { info = renderedRowIdentity(r); identities.set(r, info); }
      if (!info.ok) { clearIdentityCell(c, info); return; }
      const rid = info.rid;
      if (c.getAttribute('data-trsort-identity') === 'blocked') {
        c.textContent = ''; c.title = ''; c.trK = null; c.removeAttribute('data-trsort-identity');
      }
      try {
        if (pc.fmt === 'pg' || pc.fmt === 'modelNetRisk') {
          const now = Date.now();
          if (info.standardStamp === undefined) {
            const hist = trC[rid];
            info.standardStamp = [PG_CAP, m2Bump, VALX.ver, m2QuoteFingerprint(info.row), hist && hist.ts,
              info.row.price, info.row['technical.quoteLastPriceToday']].join('|');
          }
          const old = standardCellPaint.get(c);
          if (old && old.row === info.row && old.id === pc.id && old.stamp === info.standardStamp &&
              now >= old.at && now - old.at < 750 && old.span && old.span === c.firstElementChild) return;
          paintCell(c, pc, rid, info.row);
          standardCellPaint.set(c, {row:info.row, id:pc.id, stamp:info.standardStamp, at:now, span:c.firstElementChild});
        } else paintCell(c, pc, rid, info.row);
        if (c.getAttribute('data-trsort-instrument') !== rid) c.setAttribute('data-trsort-instrument', rid);
      } catch (e) {
        clearIdentityCell(c, { why: 'Calcolo della riga non disponibile; nessun valore precedente riutilizzato.' });
        paintErr = pc.id + ' ' + rid + ': ' + String((e && e.message) || e).slice(0, 120);
      }
    });
    rowIdentityAudit = [...identities.values()].slice(0, 100).map(({ rid, ok, name, nativeName, nativeId, why }) => ({ rid, ok, name, nativeName, nativeId, why }));
    (paintViewport ? visibleChanges : document.querySelectorAll(GIORNO_SEL)).forEach((c) => {
      const r = c.closest('[data-row-id]');
      if (!r) return;
      try { paintGiorno(c, r, identities.get(r)); } catch (e) { paintErr = 'giorno: ' + String((e && e.message) || e).slice(0, 120); }
    });
  }
  function paintCell(c, pc, rid, row) {
    if (pc.fmt === 'ria' && RIA_OBSERVED.has(pc.min)) { paintObservedReturn(c, row, pc.min, pc.id.startsWith('rz') ? riaObservationMode : undefined); return; }
    const e = perf[rid];
    const rejectedHistory = !pc.calc && historyQuarantine(row, pc.key, e, trC[dataQualityId(row)]);
    if (rejectedHistory) {
      let label = c.querySelector('.trsort-pv');
      if (!label) { label = document.createElement('span'); label.className = 'trsort-pv'; c.replaceChildren(label); }
      if (label.textContent !== 'n.d.') label.textContent = 'n.d.'; label.style.color = ''; label.title = '';
      if (c.title !== rejectedHistory) c.title = rejectedHistory;
      c.trK = null; return;
     }
    if (['liveMargin', 'livePrice', 'riaExpected', 'observedVol', 'observedMdd', 'dataQuality'].includes(pc.fmt)) { paintLiveMetric(c, pc, row); return; }
    if (pc.fmt === 'm2' || pc.fmt === 'm2s') { paintM2(c, pc, row); return; }
    if (pc.fmt === 'tp') { paintTp(c, pc, row); return; }
    if (pc.fmt === 'intra') { paintIntra(c, pc, row); return; }
    if (pc.fmt === 'ria') { paintRia(c, pc, row); return; }
    if (pc.fmt === 'vol') { paintVol(c, pc, row); return; }
    if (pc.fmt === 'marg' || pc.fmt === 'gp' || pc.fmt === 'sf' || pc.fmt === 'pma' || pc.fmt === 'pg' || pc.fmt === 'modelNetRisk' || /^vad/.test(pc.fmt)) { paintInd(c, pc, row); return; }
    if (pc.fmt === 'raN') {
      const z = raAnni(row, pc.anni);
      let s6 = c.querySelector('.trsort-pv');
      if (!s6) { s6 = document.createElement('span'); s6.className = 'trsort-pv'; c.appendChild(s6); }
      const num6 = !!z && z.v !== null, tondo = (n) => (n > 0 ? '+' : '') + Math.round(n);
      const es6 = num6 ? raStima(row) : null, x6 = num6 ? m2In(row) : null;
      const fonte = es6 ? String(es6.src) : '', soloAnd = fonte.startsWith('andamento del prezzo') || fonte.startsWith('base prudente'), soloFond = fonte.startsWith('solo fondamentali');
      const t6 = !z ? '…' : !num6 ? 'n.d.' : fmtN(z.v) + '% · ' + (z.tassi ? 'dipende dai tassi' : 'da ' + tondo(z.giu) + ' a ' + tondo(z.su)) + (soloAnd ? ' A' : soloFond ? ' F' : '');
      if (s6.textContent !== t6) { s6.textContent = t6; s6.style.color = !num6 ? '' : z.v > 0 ? '#138a43' : '#d32f2f'; }
      const tip6 = !z ? '' : !num6 ? z.why || '' : 'Rialzo atteso del prezzo in ' + pc.anni + ' anni, caso centrale: ' + fmtN(z.v) + '% = ' + euroTxt(z.v) +
        '\nAnno per anno: ' + z.anni.map((p, i) => (i + 1) + '° ' + fmtN(p) + '%').join(' · ') +
        (z.tassi ? '\nIl valore suppone che il tasso resti quello di oggi: se i tassi cambiano, il risultato cambia.' :
          '\nIn 8 casi su 10: da ' + fmtN(z.giu) + '% a ' + fmtN(z.su) + '% (volatilità ' + Math.round(z.sig * 100) + '%; negli anni di crollo va peggio)' +
          '\nLa forchetta conta solo le oscillazioni del prezzo, non un errore della stima' + (x6.bond ? ' né un cambio dei tassi' : '') + '.') +
        '\nFonte: ' + fonte + '.' + (soloAnd ? ' A = mancano i fondamentali (nessun P/E): base prudente 3% − TER, poco affidabile.' : soloFond ? ' F = nessuna stima di analisti.' : '') +
        '\n1° anno = colonna «Rialzo atteso 1 anno». Dal 2° senza analisti, crescita che rallenta, meno l\'effetto della volatilità.' +
        (es6.porta && !es6.porta.ok ? '\nLimite per le azioni fuori requisiti applicato ogni anno.' : '') +
        '\nSolo prezzo: dividendi, tasse e costi sono nel netto atteso.' +
        '\nStima non verificata: con 5 anni di storia non si può controllare quanto indovina a ' + pc.anni + ' anni.';
      if (c.title !== tip6) c.title = tip6;
      return;
    }
    const v = pc.calc ? pc.calc(row) : perfVal(row, pc.key);
    const sc = pc.fmt === 'score', nv = pc.fmt === 'nav', cv = pc.fmt === 'conv';
    if (pc.fmt === 'ra') {
      const es = row ? raStima(row) : undefined;
      let s5 = c.querySelector('.trsort-pv');
      if (!s5) { s5 = document.createElement('span'); s5.className = 'trsort-pv'; c.appendChild(s5); }
      // "F" = nessuna stima di analisti (ne diretta ne dai titoli contenuti): il rialzo viene dai soli fondamentali
      const t5 = !es ? '…' : es.P === null ? '-' : fmtN(v) + '% · ' + euroTxt(v) + (String(es.src).startsWith('solo fondamentali') ? ' F' : '');
      if (s5.textContent !== t5) { s5.textContent = t5; s5.style.color = !es || es.P === null ? '' : v > 0 ? '#138a43' : '#d32f2f'; }
      if (!es) { c.trK = null; if (c.title) c.title = ''; return; }
      if (tipVecchio(c, rid + pc.id + t5)) { const tip5 = raTip(row); if (c.title !== tip5) c.title = tip5; }
      return;
    }
    if (pc.fmt === 'cresc') {
      const x = crescita(row, pc.g);
      let s8 = c.querySelector('.trsort-pv');
      if (!s8) { s8 = document.createElement('span'); s8.className = 'trsort-pv'; c.appendChild(s8); }
      const t8 = x === undefined ? '…' : x === null ? '-' : virg(x.score) + '/10 · ' + (x.tutto > 0 ? '+' : '') + x.tutto.toFixed(1).replace('.', ',') + '%';
      const tip8 = x ? CR_DEF[pc.g].nome + ': ' + virg(x.score) + '/10\n' + x.parti.map(([n, ret]) => n + ': ' + fmtN(ret) + '%').join('\n') +
        '\n10 = in forte crescita in tutti i periodi, 5,5 = fermo, 1 = in forte calo.\nNella cella: punteggio · variazione di prezzo dell\'intero periodo.' : x === null ? 'Storia troppo corta per questo periodo' : '';
      if (s8.textContent !== t8) { s8.textContent = t8; s8.style.color = !x ? '' : x.score >= 7 ? '#138a43' : x.score >= 5.5 ? '#b86e00' : '#d32f2f'; s8.style.fontWeight = x && x.score >= 8 ? '700' : ''; }
      if (c.title !== tip8) c.title = tip8;
      return;
    }
    if (pc.fmt === 'ts') {
      const x = trendScore(row, pc.g);
      let s4 = c.querySelector('.trsort-pv');
      if (!s4) { s4 = document.createElement('span'); s4.className = 'trsort-pv'; c.appendChild(s4); }
      const t4 = x === undefined ? '…' : x === null ? '-' : String(x.score).replace('.', ',') + '/10';
      const tip = x ? pc.label + ': ' + t4 + ' (10 = salita forte e regolare, 5,5 = fermo, 1 = discesa forte)\n' +
        x.parti.map(([n, ret, cv]) => n + ': ' + fmtN(ret) + '%' + (cv ? ' · andamento ' + fmtN(cv.v) : '')).join('\n') : x === null ? 'Storia troppo corta per questo periodo' : '';
      if (s4.textContent !== t4) { s4.textContent = t4; s4.style.color = !x ? '' : x.score >= 7 ? '#138a43' : x.score >= 5 ? '#b86e00' : '#d32f2f'; s4.style.fontWeight = x && x.score >= 8 ? '700' : ''; }
      if (c.title !== tip) c.title = tip;
      return;
    }
    const hx = { exp3m: [0.25, '3 mesi'], exp6m: [0.5, '6 mesi'], exp1y: [1, '1 anno'], exp3y: [3, '3 anni'], exp5y: [5, '5 anni'] }[pc.id];
    if (hx) { paintM2(c, { fmt: 'm2', h: hx[0], lbl: hx[1] }, row); return; }
    if (sc && pc.hi !== undefined) {
      const rw3 = row, vv = vad(rw3, pc.hi);
      const x3 = vv && !vv.excl ? punteggio(rw3, pc.hi, vv.pct / 100) : null;
      const t3 = !vv ? '…' : vv.excl ? 'escluso' : x3 ? String(x3.score).replace('.', ',') + '/10 · ' + vv.cls : '…';
      let s3 = c.querySelector('.trsort-pv');
      if (!s3) { s3 = document.createElement('span'); s3.className = 'trsort-pv'; c.appendChild(s3); }
      if (s3.textContent !== t3) {
        s3.textContent = t3;
        s3.style.color = !x3 ? '' : x3.score >= 7 ? '#138a43' : x3.score >= 5 ? '#b86e00' : '#d32f2f';
      }
      let tip3 = s3.title;
      if (tipVecchio(c, rid + pc.id + t3)) {
        const corto = (n) => n.replace(/^Posizione range.*/, 'range').replace(/^Prezzo vs SMA.*/, 'SMA').replace(/^Tipo di ETF/, 'tipo').replace(/^TER.*/, 'TER').replace(/^Crescita EPS.*/, 'EPS').replace(/^Free cash.*/, 'FCF').replace(/^Debito.*/, 'debito').replace(/^Rendimento.*/, 'netto');
        const crit3 = !vv || vv.excl ? '' : vv.etf ? 'Vademecum (punti x peso): ' + vv.L.map((x) => corto(x.n) + ' ' + x.p + 'x' + x.m).join(' · ') + '\nTotale ' + vv.pts + '/' + vv.max + ' = ' + virg(vv.pct) + '% -> classe ' + vv.cls :
          'Tabella: ' + vv.L.map((x, i9) => ['P/E', 'range', 'obiettivo', 'utili'][['P/E (terzili)', 'Posizione nel range 52 settimane', 'Margine verso il prezzo obiettivo (upside)', 'Crescita EPS annuale attuale'].indexOf(x.n)] + ' ' + (x.p === null ? 'n.d.' : x.p)).join(' · ') + (vv.sc !== null && vv.max < 8 ? ' (n.d. = dato mancante: totale riportato a 8)' : '') +
          '\nTotale ' + (vv.sc === null ? 'n.d.' : virg(vv.sc) + '/8') + ' -> classe ' + vv.cls + (vv.porta.ok ? '' : ' (' + vv.porta.no.join(', ') + ')');
        tip3 = entro(vv && !vv.excl ? (x3 ? puntTip(x3, crit3, rw3) : crit3) : vv && vv.excl ? 'Escluso dal passo 1 (requisito obbligatorio)' : '');
      }
      if (s3.title !== tip3) s3.title = tip3;
      return;
    }
    if (pc.fmt === 'rib') {
      let s9 = c.querySelector('.trsort-pv');
      if (!s9) { s9 = document.createElement('span'); s9.className = 'trsort-pv'; c.appendChild(s9); }
      const num9 = typeof v === 'number' && isFinite(v);
      const net = row && v !== undefined ? m2Val(row, pc.hn) : undefined, dd = row && v !== undefined ? ribassoOss(row) : undefined;
      const uno = (n) => (n > 0 ? '+' : '') + n.toFixed(1).replace('.', ',');
      const t9 = v === undefined ? '…' : !num9 ? 'n.d.' : uno(v) + '% · ' + uno(net) + ' − ' + dd.toFixed(1).replace('.', ',');
      const tip9 = num9 ? 'Netto atteso a ' + anniTxt(pc.hn) + ': ' + fmtN(net) + '% = ' + euroTxt(net) +
        ((ri9) => !ri9 ? '\nRibasso mediano in 3 anni: ' + dd.toFixed(2).replace('.', ',') + '% (prezzi settimanali Trade Republic)'
          : ri9.da === 'gemelli' ? '\nMeno di 1 anno di storia: ribasso mediano in 3 anni di ' + ri9.n + ' ETF sullo stesso indice (es. ' + ri9.es + '): ' + dd.toFixed(2).replace('.', ',') + '%'
            : '\nMeno di 3 anni di storia: ribasso mediano in 1 anno: ' + dd.toFixed(2).replace('.', ',') + '% (prezzi giornalieri Trade Republic)')(ribInfo.get(String(row.isin || row.id))) +
        '\nRibasso mediano = mediana, su tutti i punti del periodo, della distanza del prezzo dal massimo precedente: il calo tipico, non il peggiore.' +
        '\nDifferenza: ' + fmtN(v) + '%' +
        '\nNella cella: differenza · netto − ribasso. Più è alta, meglio è.' +
        '\nSotto zero: il calo già visto è più grande del guadagno stimato.' +
        '\nIl netto è una stima del modello; il ribasso è il passato, non il peggio possibile.' :
        v === null ? (dd === null ? 'Ribasso mediano non disponibile: ' + ((trC[String(row.isin || row.id)] || {}).span > 0 ? 'meno di 1 anno di storia' : 'storico dei prezzi non ancora ottenuto') : 'Netto atteso a ' + anniTxt(pc.hn) + ' non calcolabile') : '';
      if (s9.textContent !== t9) { s9.textContent = t9; s9.style.color = !num9 ? '' : v >= 0 ? '#138a43' : '#d32f2f'; }
      if (c.title !== tip9) c.title = tip9;
      return;
    }
    if (pc.fmt === 'rap') {
      let s7 = c.querySelector('.trsort-pv');
      if (!s7) { s7 = document.createElement('span'); s7.className = 'trsort-pv'; c.appendChild(s7); }
      const z = v === undefined ? null : scenari(row, pc.hz);
      const uno = (n, segno) => (segno && n > 0 ? '+' : '') + n.toFixed(1).replace('.', ',');
      const due = (n) => n.toFixed(2).replace('.', ',');
      const t7 = z ? (v === null ? 'n.d.' : uno(v) + '%') + ' · ' + uno(z.mod, 1) + ' / ' + uno(z.sfav, 1) : v === null ? '-' : '…';
      const tip7 = z ? 'Netto atteso a ' + (pc.hz === 1 ? '1 anno' : pc.hz + ' anni') +
        '\nModerato: ' + fmtN(z.mod) + '% = ' + euroTxt(z.mod) +
        '\nSfavorevole: ' + fmtN(z.sfav) + '% = ' + euroTxt(z.sfav) +
        '\n' + volTxt(z) +
        (v === null ? '\nRapporto non calcolabile: il netto moderato non è un guadagno.' :
          '\nRapporto = ' + due(z.sfav) + ' ÷ ' + due(z.mod) + ' × 100 = ' + due(v) + '%' +
          '\nNella cella: rapporto · moderato / sfavorevole (%). Più è alto, meglio è.' +
          (z.sfav < 0 ? '\nNegativo: nello scenario sfavorevole si perde; -100% = perdita pari al guadagno moderato.' : '\nPositivo: anche lo sfavorevole è un guadagno; 100% = uguale al moderato.')) +
        '\n' + NOTA_SCEN : v === null ? 'Netto atteso non calcolabile per questo strumento' : '';
      if (s7.textContent !== t7) { s7.textContent = t7; s7.style.color = z && v !== null && z.sfav >= 0 ? '#138a43' : ''; }
      if (c.title !== tip7) c.title = tip7;
      return;
    }
    if (cv) {
      const rw = row, cs = convScore(rw);
      const t2 = cs ? convTxt(cs) : v === null ? '-' : '…';
      let s2 = c.querySelector('.trsort-pv');
      if (!s2) {
        s2 = document.createElement('span'); s2.className = 'trsort-pv'; c.appendChild(s2);
        s2.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); convManEdit(); paintPerf(); });
      }
      const tt2 = cs ? convTitle(cs) : '';
      if (s2.textContent !== t2 || s2.title !== tt2) {
        s2.textContent = t2;
        // giudizio della sezione 4; premio netto negativo = evitare (rosso)
        s2.style.color = !cs ? '' : cs.evita ? '#d32f2f' : cs.col || (cs.wpct === null ? '' : cs.wpct >= 60 ? '#138a43' : cs.wpct >= 40 ? '#b86e00' : '#d32f2f');
        s2.style.fontWeight = cs && !cs.evita && cs.giud === 'molto conveniente' ? '700' : '';
        s2.title = tt2;
      }
      return;
    }
    const txt = v === null || v === undefined ? (sc || nv ? (v === null ? (nv ? 'n.d.' : '-') : '…') : (e && !e.f && v !== undefined ? '-' : '…')) : sc ? v + '%' : nv ? v.toFixed(2).replace('.', ',') + '%' : (v > 0 ? '+' : '') + v.toFixed(2).replace('.', ',') + '%';
    let s = c.querySelector('.trsort-pv');
    if (!s) { s = document.createElement('span'); s.className = 'trsort-pv'; c.appendChild(s); }
    if (pc.id === 'trendTot') {
      const rw6 = row;
      const p6 = (k) => { const z = rw6 ? trendVal(rw6, k) : null; return typeof z === 'number' ? fmtN(z) + '%' : 'n.d.'; };
      const tt6 = 'Il più basso fra media e valore centrale di: 1 mese ' + p6('m1') + ' · 3 mesi ' + p6('m3') + ' · 1 anno ' + p6('y') +
        '\nAndamento = salita della retta di tendenza meno le flessioni (negativo = curva debole)\n- = meno di 11 mesi di storia';
      if (c.title !== tt6) c.title = tt6;
    }
    const tk = { trend1d: 'd', trend1w: 'w', trend1m: 'm1', trend3m: 'm3', trend1y: 'y', trend3y: 'y3' }[pc.id];
    if (tk) { const te = trC[rid] && trC[rid][tk]; const tt = te ? 'Retta di tendenza ' + te.g + '% · flessione media ' + te.ui + '% · flessione massima ' + te.dd + '%' : ''; if (c.title !== tt) c.title = tt; }
    if (s.textContent !== txt) {
      s.textContent = txt;
      s.style.color = v === null || v === undefined ? '' : nv ? (v <= 100 ? '#138a43' : '') : sc ? (v >= 75 ? '#138a43' : v >= 50 ? '#b86e00' : '#d32f2f') : (v >= 0 ? '#138a43' : '#d32f2f');
    }
  }
  let paintQueued = false, lastPaint = 0;
  function requestPerfPaint() {
    if (paintQueued) return;
    paintQueued = true;
    setTimeout(() => requestAnimationFrame(() => { paintQueued = false; lastPaint = Date.now(); paintPerf(); }), Math.max(0, 150 - (Date.now() - lastPaint)));
  }
  function nativePaintMutation(m) {
    if (m.type === 'attributes') return m.attributeName === 'data-row-id' || m.attributeName === 'data-column-id';
    const el = m.target && (m.target.nodeType === 1 ? m.target : m.target.parentElement);
    if (!el || !el.closest) return false;
    // Le nostre scritte possono cambiare ad ogni quotazione: non devono innescare
    // altre pitture. Le celle native e l'identita della riga restano osservate.
    if (el.closest(PAINT_SEL) || el.closest('.trsort-eur')) return false;
    if (m.type === 'characterData') return !!el.closest('[data-row-id]');
    return m.type === 'childList';
  }
  new MutationObserver((records) => {
    let repaint = false;
    for (const m of records) {
      if (!nativePaintMutation(m)) continue;
      repaint = true;
      if (!paintViewport || paintStructureDirty) continue;
      if (m.attributeName === 'data-column-id') paintStructureDirty = true;
      else if (m.type === 'childList') {
        for (const nodes of [m.addedNodes, m.removedNodes]) for (const n of nodes || []) {
          if (n.nodeType === 1 && (n.matches('[data-column-id], [data-row-id]') || n.querySelector('[data-column-id], [data-row-id]'))) { paintStructureDirty = true; break; }
        }
      }
    }
    if (repaint) requestPerfPaint();
  }).observe(document.documentElement, { childList: true, characterData: true, attributes: true, attributeFilter: ['data-row-id','data-column-id'], subtree: true });

  const state = new Map();
  const live = new Map();
  const liveIds = new Set();
  const loads = new WeakMap();
  const lastTry = new WeakMap();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let panel = null, btn = null, target = null, lastScan = 0, astCache = [], astSig = '', astScanT = 0;

  function addStyle() {
    if (document.getElementById('trsort-style')) return;
    const s = document.createElement('style');
    s.id = 'trsort-style';
    s.textContent = `
      [role="columnheader"][data-column-id] { cursor: pointer; }
      [role="columnheader"][data-trsort="asc"]::after  { content: " \\25B2"; color: #2196F3; font-size: 10px; }
      [role="columnheader"][data-trsort="desc"]::after { content: " \\25BC"; color: #2196F3; font-size: 10px; }
      #trsort-badge { position: fixed; right: 16px; bottom: 16px; z-index: 99999; background: #2196F3; color: #fff;
        font: 12px sans-serif; padding: 6px 10px; border-radius: 6px; display: none; }
      #trsort-btn { position: fixed; left: 16px; bottom: 16px; z-index: 99999; background: #2196F3; color: #fff;
        border: 0; border-radius: 6px; padding: 7px 12px; font: 600 12px sans-serif; cursor: pointer; display: none; }
      #trsort-cbtn { position: fixed; left: 200px; bottom: 16px; z-index: 99999; background: #2196F3; color: #fff;
        border: 0; border-radius: 6px; padding: 7px 12px; font: 600 12px sans-serif; cursor: pointer; display: none; }
      #trsort-panel .trf-enum.trc-lista { max-height: none; overflow: visible; margin-top: 10px; }
      #trsort-panel .trf-enum.trc-lista label { white-space: normal; padding: 3px 0; border-bottom: 1px solid #f0f0f0; }
      #trsort-panel .trc-lista small { color: #666; }
      [role="gridcell"]:is([data-column-id="pg1w"],[data-column-id="pg1m"],[data-column-id="pg3m"],[data-column-id="pg1y"],[data-column-id="pg3y"],[data-column-id="pg5y"]) { container: trsort-net / inline-size; }
      @container trsort-net (max-width: 205px) { .trsort-net-detail { display: none; } }
      #trsort-panel { position: fixed; top: 70px; right: 16px; width: 414px; box-sizing: border-box; max-width: calc(100vw - 32px); max-height: calc(100vh - 110px); overflow: auto;
        background: #fff; color: #1a1a1a; border: 1px solid #d0d0d0; border-radius: 8px; z-index: 99999;
        font: 12px sans-serif; padding: 0 12px 12px; box-shadow: 0 8px 30px rgba(0,0,0,.18); display: none; }
      #trsort-panel .trf-head { position: sticky; top: 0; background: #fff; padding: 10px 0 8px; border-bottom: 1px solid #e0e0e0;
        display: flex; flex-wrap: wrap; gap: 6px; align-items: center; z-index: 1; }
      #trsort-panel .trf-title { font-weight: 700; font-size: 13px; flex: 1 1 100%; }
      #trsort-panel .trf-count { flex: 1 1 auto; color: #1565c0; }
      #trsort-panel button { background: #f2f2f2; color: #1a1a1a; border: 1px solid #c8c8c8; border-radius: 4px; padding: 3px 9px; cursor: pointer; font: 12px sans-serif; }
      #trsort-panel select, #trsort-panel input[type="text"] { background: #fff; color: #1a1a1a; border: 1px solid #c8c8c8; border-radius: 4px; padding: 4px 6px; font: 12px sans-serif; }
      #trsort-panel select { flex: 1 1 100%; }
      #trsort-panel .trf-note { color: #9a6400; margin: 8px 0 0; }
      #trsort-panel .trf-row { margin: 10px 0 0; }
      #trsort-panel .trf-label { font-weight: 600; margin-bottom: 4px; }
      #trsort-panel .trf-label small { font-weight: 400; color: #666; }
      #trsort-panel .trf-pair { display: flex; gap: 6px; }
      #trsort-panel .trf-pair input { flex: 1 1 0; min-width: 0; }
      #trsort-panel .trf-wide { width: 100%; box-sizing: border-box; }
      #trsort-panel .trf-enum { max-height: 120px; overflow: auto; border: 1px solid #d0d0d0; border-radius: 4px; padding: 4px 6px; }
      #trsort-panel .trf-enum label { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
      #trsort-panel .trf-on .trf-label { color: #2196F3; }
      #trsort-sel { position: fixed; left: 16px; bottom: 52px; z-index: 99999; display: none; gap: 4px; align-items: center; flex-wrap: wrap;
        max-width: 560px; background: #fff; color: #1a1a1a; border: 1px solid #d0d0d0; box-shadow: 0 2px 10px rgba(0,0,0,.12); border-radius: 8px; padding: 6px 8px; font: 12px sans-serif; }
      #trsort-sel .trs-t { font-weight: 700; margin-right: 4px; }
      #trsort-sel button { background: #f2f2f2; color: #1a1a1a; border: 1px solid #c8c8c8; border-radius: 4px; padding: 3px 9px; cursor: pointer; font: 12px sans-serif; }
      #trsort-sel button.on { background: #2196F3; border-color: #2196F3; color: #fff; font-weight: 700; }
      #trsort-sel .trs-n { color: #1565c0; margin-left: 6px; }
      #trsort-sel .trs-legacy, #trsort-sel .trs-net { display: inline-flex; gap: 4px; align-items: center; flex-wrap: wrap; }
      #trsort-sel .trs-cap { display: inline-flex; gap: 4px; align-items: center; margin-left: 6px; white-space: nowrap; }
      #trsort-sel .trs-cap input { width: 96px; padding: 3px 5px; background: #fff; color: #1a1a1a; border: 1px solid #c8c8c8; border-radius: 4px; font: 12px sans-serif; }
      #trsort-ria { position: fixed; left: 16px; bottom: 52px; z-index: 99999; display: none; gap: 4px; align-items: center; flex-wrap: wrap;
        max-width: 980px; background: #fff; color: #1a1a1a; border: 1px solid #d0d0d0; box-shadow: 0 2px 10px rgba(0,0,0,.12); border-radius: 8px; padding: 6px 8px; font: 12px sans-serif; }
      #trsort-ria .trs-t { font-weight: 700; margin-right: 4px; }
      #trsort-ria button { background: #f2f2f2; color: #1a1a1a; border: 1px solid #c8c8c8; border-radius: 4px; padding: 3px 9px; cursor: pointer; font: 12px sans-serif; }
      #trsort-ria button.on { background: #138a43; border-color: #138a43; color: #fff; font-weight: 700; }
      #trsort-ria .trs-expected { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
      #trsort-ria .trs-expected select { padding: 3px; border: 1px solid #c8c8c8; border-radius: 4px; background: #fff; color: #1a1a1a; font: inherit; }
      #trsort-ria .trs-n { color: #1565c0; margin-left: 6px; }
      .trsort-pv { display: block; width: 100%; text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }
      .trsort-giorno { display: flex !important; flex-direction: column !important; justify-content: center !important; align-items: flex-end !important; line-height: 11px !important; }
      .trsort-giorno > * { height: 11px !important; min-height: 0 !important; line-height: 11px !important; margin: 0 !important; padding-top: 0 !important; padding-bottom: 0 !important; font-size: 11px !important; }
      .trsort-eur { white-space: nowrap; font-variant-numeric: tabular-nums; font-weight: 600; }
      .trsort-giorno > .trsort-eur { font-size: 10px !important; }
      .assetScreenerTable__table > .data-table__fake-h-scroll { height: 18px !important; pointer-events: auto !important;
        overflow-x: auto !important; overflow-y: hidden !important; scrollbar-width: auto !important;
        scrollbar-color: #7c828c #e4e6ea !important; z-index: 6 !important; }
      .trsort-hbar { position: fixed; z-index: 99990; height: 16px; overflow-x: scroll; overflow-y: hidden; background: #e4e6ea;
        scrollbar-width: auto; scrollbar-color: #7c828c #e4e6ea; border-radius: 3px; display: none; }
      .trsort-hbar > div { height: 1px; }
    `;
    (document.head || document.documentElement).appendChild(s);
  }

  const badges = {};
  function badge(text, k) {
    badges[k || 'load'] = text;
    const all = Object.values(badges).filter(Boolean).join('  ·  ');
    let b = document.getElementById('trsort-badge');
    if (!b) { b = document.createElement('div'); b.id = 'trsort-badge'; document.body.appendChild(b); }
    b.textContent = all;
    b.style.display = all ? 'block' : 'none';
  }

  function findASTs() {
    const root = document.querySelector('[data-v-app]');
    const out = [];
    if (!root || !root._vnode) return out;
    const seen = new WeakSet();
    const inst = (i) => {
      if (!i || seen.has(i)) return;
      seen.add(i);
      const p = i.props;
      if (p && Array.isArray(p.rows) && Array.isArray(p.columns) && typeof p.handleScrollEnd === 'function') out.push(i);
      else if (p && 'tableMode' in p && Array.isArray(p.data) && Array.isArray(p.columns) && i.parent && i.parent.type && (i.parent.type.__name || i.parent.type.name) === 'ScreenerTable') { out.push(adaptDT(i)); return; }
      visit(i.subTree);
    };
    const visit = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.component) { inst(n.component); return; }
      if (n.suspense && n.suspense.activeBranch) visit(n.suspense.activeBranch);
      if (Array.isArray(n.children)) n.children.forEach(visit);
      if (Array.isArray(n.dynamicChildren)) n.dynamicChildren.forEach(visit);
    };
    visit(root._vnode);
    return out;
  }

  function boxFor(h) {
    let e = h;
    while (e && e !== document.body && !e.querySelector('[data-row-id]')) e = e.parentElement;
    return e || null;
  }

  function matches(ast, box) {
    if (!box) return false;
    const ids = new Set([...box.querySelectorAll('[data-row-id]')].slice(0, 60).map((r) => r.getAttribute('data-row-id')));
    return ast.props.rows.some((r) => ids.has(String(r.id)));
  }

  function parseNum(cell) {
    if (cell.querySelector('[data-trsort-day-ticker]')) return null;
    const t = (cell.textContent || '').replace(/ /g, ' ').trim();
    const m = t.match(/[-−]?\d[\d.]*(?:,\d+)?/);
    if (!m) return null;
    let n = parseFloat(m[0].replace('−', '-').replace(/\./g, '').replace(',', '.'));
    if (isNaN(n)) return null;
    if (/\bMld\b/i.test(t)) n *= 1e9; else if (/\bMln\b/i.test(t)) n *= 1e6;
    if (n > 0 && cell.querySelector('[data-direction="Down"]')) n = -n;
    return n;
  }

  function collectLive() {
    if (!liveIds.size) return;
    document.querySelectorAll('[role="gridcell"][data-column-id]').forEach((c) => {
      const id = c.getAttribute('data-column-id');
      if (!liveIds.has(id)) return;
      const r = c.closest('[data-row-id]');
      if (!r) return;
      const v = parseNum(c);
      if (v === null) return;
      const rid = r.getAttribute('data-row-id');
      let o = live.get(rid);
      if (!o) live.set(rid, (o = {}));
      o[id] = v;
    });
  }

  function accessor(ast, colId) {
    const col = ast.props.columns.find((c) => c.id === colId);
    return (col && col.accessorKey) || colId;
  }

  function val(row, colId, key) {
    if (PERF_BY_ID[colId]) { const pc = PERF_BY_ID[colId]; if (pc.calc) { const x = pc.calc(row); return x === undefined ? null : x; } return perfVal(row, pc.key); }
    let v = row[key];
    if (v === undefined) { const o = live.get(String(row.id)); v = o ? o[colId] : undefined; }
    if ((v === undefined || v === null) && colId === 'change') v = perfVal(row, 'd');
    if (v === undefined || v === null || v === '') return null;
    if (colId === 'inceptionDate' && typeof v === 'string') {
      const m = v.toLowerCase().match(/([a-z]{3})[a-z]*\.?\s+(\d{4})/);
      if (m && m[1] in MONTHS) return Number(m[2]) * 12 + MONTHS[m[1]];
    }
    return v;
  }

  function sortVal(row, colId, key) {
    const pc = PERF_BY_ID[colId];
    if (!pc || !pc.sortCalc) return val(row, colId, key);
    const v = pc.sortCalc(row);
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  function cmp(a, b, dir) {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    if (typeof a === 'number' && typeof b === 'number') return (a - b) * dir;
    return String(a).localeCompare(String(b), 'it', { numeric: true, sensitivity: 'base' }) * dir;
  }

  const total = (ast) => Number(ast.props.totalCount) || 0;

  function baseRows(ast) {
    const st = state.get(ast);
    return st && st.view && ast.props.rows === st.view ? st.orig : ast.props.rows;
  }

  function num(s) {
    if (s === '' || s === null || s === undefined) return null;
    const n = parseFloat(String(s).replace(/\s/g, '').replace(',', '.'));
    return isNaN(n) ? null : n;
  }

  function isActive(f) {
    return !!f && (num(f.min) !== null || num(f.max) !== null || !!(f.text && f.text.trim()) || !!(f.vals && f.vals.length));
  }

  function activeFilters(st) {
    return Object.entries(st.filters).filter(([, f]) => isActive(f));
  }

  function passes(ast, row, fl) {
    for (const [colId, f] of fl) {
      const v = colId === 'expConv' ? convFiltro(row) : colId === 'convLive' ? convLivePct(row) : val(row, colId, accessor(ast, colId));
      if (f.vals && f.vals.length && (v === null || !f.vals.includes(String(v)))) return false;
      if (f.text && f.text.trim()) {
        if (v === null) return false;
        const s = String(v).toLowerCase();
        const terms = f.text.toLowerCase().split(',').map((t) => t.trim()).filter(Boolean);
        if (terms.length && !terms.some((t) => s.includes(t))) return false;
      }
      const mn = num(f.min), mx = num(f.max);
      if (mn !== null || mx !== null) {
        if (typeof v !== 'number') return false;
        const x = colId === 'inceptionDate' ? Math.floor(v / 12) : v * (fixedScale(ast, colId) || f.scale || 1);
        if (mn !== null && x < mn) return false;
        if (mx !== null && x > mx) return false;
      }
    }
    return true;
  }

  // valore usato dal filtro Convenienza: il punteggio mostrato (ETF su 6, azioni su 8)
  function convFiltro(r) {
    const cs = convScore(r);
    return cs ? cs.sc : null;
  }
  // filtro "Convenienza prezzo live (%)": la percentuale scritta accanto al punteggio, ricalcolata sui prezzi live
  function convLivePct(r) {
    const cs = convScore(r);
    return cs ? cs.wpct : null;
  }
  // filtri salvati che non valgono piu: il Rialzo storico non esiste piu (utente 8/12/2026); le soglie di Convenienza
  // oltre 8 erano percentuali, non punteggi
  function filtriVecchi(fl) {
    delete fl.rialzo;
    for (const k of Object.keys(fl)) if (/^expRib[135]_[15]$/.test(k)) delete fl[k];
    const c = fl.expConv;
    if (c) {
      for (const k of ['min', 'max']) if (num(c[k]) > 8) delete c[k];
      if (num(c.min) === null && num(c.max) === null) delete fl.expConv;
    }
    return fl;
  }
  // stato salvato con un indicatore scenari precedente: le soglie min/max (in punti) si tolgono, una volta sola (save()
  // scrive dv). Senza dv l'ordine voleva dire "piu piccolo = meglio": riparte dal piu alto.
  function statoSalvato(o, sel = 0) {
    const key = chiaveOk(o.key, sel), filters = filtriVecchi(o.filters || {});
    let dir = o.dir || -1;
    if (o.dv !== 3) {
      if (o.dv !== 2 && /^expDelta/.test(key || '')) dir = -1;
      for (const h of [1, 3, 5]) delete filters['expDelta' + h];
    }
    return { key, dir, filters };
  }
  function applyView(ast, force) {
    const st = state.get(ast);
    if (!st) return;
    const cur = ast.props.rows;
    if (!force && cur === st.view) return;
    let base = st.view && cur === st.view ? st.orig : cur;
    if (isSelEtf(ast) || riaEtfIntera(ast)) {
      if (base === cur) { captureEtfReceived(ast, cur); const s = viviDi(ast); for (const r of cur) s.add(String(r.isin || r.id)); }
      // righe appena consegnate dall'app, o lista salvata cambiata
      if (etfCUso() && (base === cur || st.etfT !== etfC.t)) { base = etfMerged(base); st.etfT = etfC.t; }
    }
    st.orig = base;
    const fl = activeFilters(st).filter(([c, f]) => !isSrvFilter(ast, c, f));
    let arr = fl.length ? base.filter((r) => passes(ast, r, fl)) : base;
    if (isRiaAst(ast)) arr = arr.filter((r) => riaOk(ast, r));
    if (isSelEtf(ast)) {
      const hi = selH;
      if (base.length >= etfSecN) m2EtfSec(base);
      if (selVar(ast) === 2) {
        arr = arr.filter((r) => m2EtfOk(r, hi));
        // solo con l'elenco completo (anche di qualche giorno fa): con una parte degli ETF la classifica sarebbe sbagliata
        const intera = etfCUso() && etfC.v === ETFC_V && base.length >= 1000;
        if (!loads.has(ast) && isLeader && intera && m2LogDue('etf')) m2Log('etf', base);
        if (!loads.has(ast) && isLeader && intera && pfDue('etf')) { try { pfAlerts('etf', base, null); } catch (e) { /* al prossimo giro */ } }
      } else arr = arr.filter((r) => evalEtf(r, hi).ok);
    }
    if (st.key === 'pgLiveMargin') {
      const ranked=pgRankLive(arr,st.dir,pgSortMetric,Date.now());
      arr=ranked.rows; pgRankExpiry.set(ast,ranked.nextExpiry);
      pgStreamStats.lastRankComputedAt=Date.now();
      pgRankStats.set(ast,{lastRankComputedAt:pgStreamStats.lastRankComputedAt,available:ranked.available,total:arr.length});
    } else if (st.key) {
      const vc = SORT_AS[st.key] || st.key;
      const key = accessor(ast, vc);
      const sc = !!PERF_BY_ID[vc] && (PERF_BY_ID[vc].fmt === 'score' || PERF_BY_ID[vc].fmt === 'm2s');
      // a parita di punteggio: prima il rendimento annuo atteso piu alto, poi la convenienza del prezzo
      const tie = (r) => {
        const n = annuo3(r), c = convScore(r);
        return [n === null ? -1e9 : n, convCalc(c) ? c.key : -1e9];
      };
      // ORDINE (utente 8/12/2026): ogni colonna, punteggi di trend compresi, ordina solo per il valore che mostra, senza
      // raggruppamenti (per vedere solo i forti c'e il filtro Rialzo)
      const pc = PERF_BY_ID[vc];
      const punt = !!pc && pc.fmt === 'ts';
      // a parita di punteggio di trend: netto atteso dell'orizzonte piu alto
      const pari = (r) => { const n = m2Val(r, SEL_Y[selH]); return [typeof n === 'number' && isFinite(n) ? n : -1e9, 0]; };
      // CONVENIENZA (utente 8/12/2026, "includi anche gli indicatori" degli scenari): punti e percentuale del documento
      // restano primi; a parita, prima il rapporto sfavorevole/moderato piu alto (6 mesi usa 1 anno), poi il netto
      const conv = !!pc && pc.fmt === 'conv', hz = Math.max(1, SEL_Y[selH]);
      const pariConv = (r) => { const d = rapScen(r, hz), n = m2Val(r, hz); return [typeof d === 'number' && isFinite(d) ? d : -1e9, typeof n === 'number' && isFinite(n) ? n : -1e9]; };
      // TR tot / TL tot: a parita di punteggio la variazione scritta nella cella, nello stesso verso dell'ordine
      const cresc = !!pc && pc.fmt === 'cresc';
      const pariCr = (r) => { const x = crescita(r, pc.g); return [x ? (st.dir === -1 ? x.tutto : -x.tutto) : -1e9, 0]; };
      const dec = arr.map((r, i) => [sortVal(r, vc, key), i, r, sc ? tie(r) : punt ? pari(r) : conv ? pariConv(r) : cresc ? pariCr(r) : null]);
      dec.sort((x, y) => cmp(x[0], y[0], st.dir) || (sc || punt || conv || cresc ? (y[3][0] - x[3][0]) || (y[3][1] - x[3][1]) : 0) || x[1] - y[1]);
      arr = dec.map((d) => d[2]);
    }
    if (cur === st.view && sameRows(cur, arr)) return;
    st.view = arr;
    if (cur !== arr) {
      ast.props.rows = arr;
      // I dati nuovi devono essere disponibili prima del frame che disegna le celle.
      for (const r of arr) { const id = rowIdentityString(r); if (id) rowByIsin.set(id, r); }
      requestPerfPaint(); // dopo il flush microtask di Vue, non sulla vecchia riga DOM
    }
  }
  function sameRows(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function sid(ast) {
    const s = ast.props.screener;
    return s && s.id ? String(s.id) : null;
  }

  function save(ast, st) {
    const id = sid(ast);
    if (!id) return;
    try { localStorage.setItem('trsort.' + id, JSON.stringify({ key: st.key, dir: st.dir, filters: st.filters, dv: 3 })); } catch (e) { /* spazio pieno */ }
  }

  function restore(ast) {
    const id = sid(ast);
    if (!id) return null;
    try { return JSON.parse(localStorage.getItem('trsort.' + id) || 'null'); } catch (e) { return null; }
  }

  function registerLive(ast, st) {
    const rows = baseRows(ast);
    if (st.liveDone || !rows.length) return;
    st.liveDone = true;
    for (const c of ast.props.columns) {
      const k = c.accessorKey || c.id;
      if (c.id !== 'sparkline' && !PERF_IDS.has(c.id) && !rows.some((r) => r[k] !== undefined)) liveIds.add(c.id);
    }
  }

  function getState(ast) {
    let st = state.get(ast);
    if (st) return st;
    const saved = restore(ast) || {};
    st = Object.assign(statoSalvato(saved, colKind(ast)), { orig: null, view: null, box: null, liveDone: false });
    state.set(ast, st);
    registerLive(ast, st);
    if (st.key || activeFilters(st).length) applyView(ast, true);
    return st;
  }

  const inUse = (st) => !!(st.key || activeFilters(st).length);
  const inUseAst = (ast, st) => inUse(st) || isSelEtf(ast);

  function loadAll(ast) {
    if (loads.has(ast)) return loads.get(ast);
    const etf = isSelEtf(ast) || riaEtfIntera(ast);
    if (etf && !etfCLetta) return etfCPronto.then(() => loadAll(ast));
    if (etf && etfCFresh()) return Promise.resolve();
    lastTry.set(ast, Date.now());
    const conta = () => { if (!etf) return baseRows(ast).length; applyView(ast); return viviDi(ast).size; };
    const p = (async () => {
      let guard = 0, stall = 0;
      try {
        while (!ast.isUnmounted && conta() < total(ast) && guard++ < 100) {
          const before = conta();
          badge('Trade Republic: caricamento ' + before + '/' + total(ast) + '…');
          ast.props.handleScrollEnd();
          const t0 = Date.now();
          while (!ast.isUnmounted && conta() === before && Date.now() - t0 < 6000) await sleep(150);
          if (conta() === before) { if (++stall >= 2) break; } else stall = 0;
          applyView(ast);
          refreshCount();
        }
      } catch (e) { /* tiene le righe gia caricate */ }
      if (etf && !ast.isUnmounted && conta() >= total(ast)) { saveEtfC(baseRows(ast), total(ast), viviDi(ast)); applyView(ast, true); }
      badge('');
      if (panel && panel.style.display !== 'none' && target === ast && !panel.contains(document.activeElement)) buildPanel();
    })().finally(() => loads.delete(ast));
    loads.set(ast, p);
    return p;
  }

  function mark(ast, st) {
    if (!st.key) return;
    if (!st.box || !st.box.isConnected) {
      st.box = null;
      for (const h of document.querySelectorAll('[role="columnheader"][data-column-id="' + st.key + '"]')) {
        const b = boxFor(h);
        if (matches(ast, b)) { st.box = b; break; }
      }
      if (!st.box) return;
    }
    st.box.querySelectorAll('[role="columnheader"][data-column-id]').forEach((x) => {
      const want = x.getAttribute('data-column-id') === st.key ? (st.dir > 0 ? 'asc' : 'desc') : '';
      if ((x.getAttribute('data-trsort') || '') !== want) x.setAttribute('data-trsort', want);
    });
  }

  /* ---------- pannello filtri ---------- */

  function headerText(colId) {
    const e = document.querySelector('[role="columnheader"][data-column-id="' + colId + '"] .data-table__header-label-inner');
    return e ? e.textContent.trim() : '';
  }

  function colMeta(ast, colId) {
    const sf = isServer(ast) ? srvFilter(colId) : null;
    if (sf) {
      const sc = srvCol(colId);
      const pct = !!(sc && sc.type === 'PERCENTAGE');
      let scale = pct ? 100 : 1, unit = pct ? '%' : '';
      if (!pct && sf.f.type === 'range') {
        const k = accessor(ast, colId);
        let max = 0;
        for (const r of baseRows(ast)) { const v = r[k]; if (typeof v === 'number' && Math.abs(v) > max) max = Math.abs(v); }
        if (max > 1e7) { scale = 1e-6; unit = 'Mln'; }
      }
      let label = (sc && sc.label) || headerText(colId) || colId;
      if (unit) label += ' (' + unit + ')';
      if (sf.f.type === 'select') return { colId, kind: 'enum', scale: 1, isLive: false, label, options: ((sf.f.setup && sf.f.setup.options) || []).map((o) => [o.label, null]), server: true };
      return { colId, kind: 'num', scale, isLive: false, label, options: null, server: true };
    }
    if (colId === 'expConv') return { colId, kind: 'num', scale: 1, isLive: false, label: 'Convenienza prezzo: punteggio (ETF fino a 6, azioni fino a 8)', options: null };
    if (colId === 'convLive') return { colId, kind: 'num', scale: 1, isLive: false, label: 'Convenienza prezzo live (%)', options: null };
    const key = accessor(ast, colId);
    const isLive = liveIds.has(colId);
    let kind = 'num', scale = 1, unit = '', options = null;
    if (colId === 'inceptionDate') kind = 'year';
    else if (fixedScale(ast, colId)) { scale = 100; unit = '%'; }
    else if (!isLive) {
      const vals = baseRows(ast).map((r) => r[key]).filter((v) => v !== null && v !== undefined && v !== '');
      if (vals.length && typeof vals[0] !== 'number') {
        const counts = new Map();
        for (const v of vals) counts.set(String(v), (counts.get(String(v)) || 0) + 1);
        if (counts.size <= 60) {
          kind = 'enum';
          options = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], 'it'));
        } else kind = 'text';
      } else if (vals.length) {
        let max = 0;
        for (const v of vals) if (Math.abs(v) > max) max = Math.abs(v);
        if (PCT.has(colId) && max <= 1) { scale = 100; unit = '%'; }
        else if (max > 1e7) { scale = 1e-6; unit = 'Mln'; }
      }
    }
    const sc0 = isServer(ast) ? srvCol(colId) : null;
    let label = (PERF_BY_ID[colId] && scopedLabel(PERF_BY_ID[colId], colKind(ast))) || LABELS[colId] || (sc0 && sc0.label) || headerText(colId) || colId;
    if (!LABELS[colId] && unit) label += ' (' + unit + ')';
    return { colId, kind, scale, isLive, label, options };
  }

  function el(tag, props, children) {
    const e = document.createElement(tag);
    if (props) Object.assign(e, props);
    (children || []).forEach((c) => e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return e;
  }

  function setFilter(ast, colId, patch, rowEl) {
    const st = getState(ast);
    const f = Object.assign({}, st.filters[colId] || {}, patch);
    if (isActive(f)) st.filters[colId] = f; else delete st.filters[colId];
    if (rowEl) rowEl.classList.toggle('trf-on', isActive(f));
    clearTimeout(st.timer);
    st.timer = setTimeout(() => {
      applyView(ast, true);
      save(ast, st);
      syncServer(ast);
      refreshCount();
      updateButton();
      if (baseRows(ast).length < total(ast)) loadAll(ast);
    }, 250);
  }

  function refreshCount() {
    if (!panel || panel.style.display === 'none' || panel.dataset.modo === 'colonne' || !target) return;
    const c = panel.querySelector('.trf-count');
    if (!c) return;
    const st = state.get(target);
    const base = baseRows(target).length;
    const shown = st && st.view && target.props.rows === st.view ? st.view.length : base;
    c.textContent = 'Risultati: ' + shown + ' su ' + base + (base < total(target) ? ' caricati (totale ' + total(target) + ')' : '');
  }

  function buildPanel() {
    const asts = findASTs().filter((a) => a.props.columns.length);
    if (!asts.length) return;
    if (!target || target.isUnmounted || !asts.includes(target)) target = asts[0];
    const ast = target;
    const st = getState(ast);
    registerLive(ast, st);
    collectLive();
    if (!panel) {
      panel = el('div', { id: 'trsort-panel' });
      ['keydown', 'keyup', 'keypress', 'wheel', 'mousedown', 'click'].forEach((ev) => panel.addEventListener(ev, (e) => e.stopPropagation()));
      document.body.appendChild(panel);
    }
    panel.replaceChildren();
    panel.style.display = 'block';
    panel.dataset.modo = 'filtri';

    const head = el('div', { className: 'trf-head' });
    if (asts.length > 1) {
      const sel = el('select');
      asts.forEach((a, i) => sel.appendChild(el('option', { value: String(i), selected: a === ast, textContent: (a.props.screener && a.props.screener.name) || 'Screener ' + (i + 1) })));
      sel.addEventListener('change', () => { target = asts[Number(sel.value)]; buildPanel(); });
      head.appendChild(sel);
    } else {
      head.appendChild(el('div', { className: 'trf-title', textContent: 'Filtri · ' + ((ast.props.screener && ast.props.screener.name) || 'Screener') }));
    }
    head.appendChild(el('span', { className: 'trf-count' }));
    const reset = el('button', { type: 'button', textContent: 'Azzera filtri' });
    reset.addEventListener('click', () => { st.filters = {}; st.extra = new Set(); save(ast, st); applyView(ast, true); syncServer(ast); updateButton(); buildPanel(); });
    const close = el('button', { type: 'button', textContent: 'Chiudi' });
    close.addEventListener('click', () => { panel.style.display = 'none'; });
    head.appendChild(reset);
    head.appendChild(close);
    panel.appendChild(head);

    if (baseRows(ast).length < total(ast)) {
      panel.appendChild(el('div', { className: 'trf-note', textContent: 'Caricamento di tutti gli strumenti in corso: le liste si completano da sole a caricamento finito.' }));
      loadAll(ast);
    }

    const srv = isServer(ast);
    const list = ast.props.columns.map((c) => c.id).filter((id) => id !== 'sparkline' && id !== 'local.sparkline1d');
    // il filtro della percentuale sta sotto quello del punteggio; le colonne nascoste restano filtrabili
    const iw = list.indexOf('tsLun'), selF = colKind(ast);
    list.splice(iw >= 0 ? iw + 1 : list.length, 0, ...PERF_COLS.filter((p) => !visibleColFor(p, selF) && perSel(p, selF) && !list.includes(p.id)).map((p) => p.id));
    const ic = list.indexOf('expConv');
    if (ic >= 0) list.splice(ic + 1, 0, 'convLive');
    const extra = st.extra || (st.extra = new Set());
    if (srv) for (const k of [...Object.keys(st.filters), ...extra]) if (!list.includes(k) && srvFilter(k)) list.push(k);
    if (srv && srvOptions()) {
      const o = srvOptions();
      const add = el('div', { className: 'trf-row' });
      add.appendChild(el('div', { className: 'trf-label' }, ['Aggiungi filtro su qualsiasi indicatore TR (tutto il mercato)']));
      const dl = el('datalist', { id: 'trf-dl' });
      const byLabel = new Map();
      for (const c of o.cols.values()) {
        if (!c || !c.label || list.includes(c.name) || !srvFilter(c.name)) continue;
        const lab = c.label + ' — ' + c.name;
        byLabel.set(lab, c.name);
        dl.appendChild(el('option', { value: lab }));
      }
      const inp = el('input', { type: 'text', className: 'trf-wide', placeholder: 'cerca: ADR %, RSI, volume, P/E, utili…' });
      inp.setAttribute('list', 'trf-dl');
      inp.addEventListener('change', () => { const id = byLabel.get(inp.value); if (!id) return; extra.add(id); buildPanel(); });
      add.appendChild(inp);
      add.appendChild(dl);
      panel.appendChild(add);
    }
    if (srv) panel.appendChild(el('div', { className: 'trf-note', textContent: 'Clic su un\'intestazione: ordina tutto il mercato. Filtri «tutto il mercato» calcolati da Trade Republic; le colonne aggiunte su tutta la lista, gli altri solo sui titoli caricati.' }));

    for (const colId of list) {
      const col = { id: colId };
      const m = colMeta(ast, col.id);
      const f = st.filters[col.id] || {};
      const row = el('div', { className: 'trf-row' + (isActive(f) ? ' trf-on' : '') });
      const lab = el('div', { className: 'trf-label' }, [m.label]);
      if (m.isLive) lab.appendChild(el('small', { textContent: ' · solo valori gia comparsi a schermo' }));
      if (srv) lab.appendChild(el('small', { textContent: m.server ? ' · tutto il mercato' : PERF_BY_ID[colId] || colId === 'convLive' ? ' · tutta la lista' : ' · solo titoli caricati' }));
      if (srv && !PERF_BY_ID[colId] && colId !== 'convLive' && !ast.props.columns.some((c) => c.id === colId)) {
        const rm = el('button', { type: 'button', textContent: 'Rimuovi' });
        rm.style.marginLeft = '6px';
        rm.addEventListener('click', () => { delete st.filters[colId]; extra.delete(colId); save(ast, st); applyView(ast, true); syncServer(ast); updateButton(); buildPanel(); });
        lab.appendChild(rm);
      }
      row.appendChild(lab);

      if (m.kind === 'num' || m.kind === 'year') {
        const pair = el('div', { className: 'trf-pair' });
        const mk = (which, ph) => {
          const inp = el('input', { type: 'text', inputMode: 'decimal', placeholder: ph, value: f[which] != null ? String(f[which]) : '' });
          inp.addEventListener('input', () => setFilter(ast, col.id, { [which]: inp.value, scale: m.scale }, row));
          return inp;
        };
        pair.appendChild(mk('min', m.kind === 'year' ? 'dall\'anno' : 'minimo'));
        pair.appendChild(mk('max', m.kind === 'year' ? 'all\'anno' : 'massimo'));
        row.appendChild(pair);
      } else if (m.kind === 'text') {
        const inp = el('input', { type: 'text', className: 'trf-wide', placeholder: 'contiene… (piu valori separati da virgola)', value: f.text || '' });
        inp.addEventListener('input', () => setFilter(ast, col.id, { text: inp.value }, row));
        row.appendChild(inp);
      } else {
        const box = el('div', { className: 'trf-enum' });
        const chosen = new Set(f.vals || []);
        for (const [v, n] of m.options) {
          const cb = el('input', { type: 'checkbox', checked: chosen.has(v) });
          cb.addEventListener('change', () => {
            if (cb.checked) chosen.add(v); else chosen.delete(v);
            setFilter(ast, col.id, { vals: [...chosen] }, row);
          });
          const testo = document.createTextNode(' ' + v + (n == null ? '' : ' (' + n + ')'));
          box.appendChild(el('label', null, [cb, testo]));
        }
        row.appendChild(box);
      }
      panel.appendChild(row);
    }
    refreshCount();
  }

  function colVisSet(nuovo) {
    colVis = nuovo && typeof nuovo === 'object' ? nuovo : {};
    try { if (Object.keys(colVis).length) localStorage.setItem('trsort.colVis', JSON.stringify(colVis)); else localStorage.removeItem('trsort.colVis'); } catch (e) { /* spazio pieno */ }
    for (const a of astCache) {
      try {
        if (a.isUnmounted) continue;
        refreshProp(a, 'columns');
        const dt = findDT(a);
        if (dt) { refreshProp(dt, 'columnVisibility'); refreshProp(dt, 'columnOrder'); }
      } catch (e) { /* smontato */ }
    }
    try { paintPerf(); } catch (e) { /* al prossimo giro */ }
  }
  let columnPanelScope = null;
  function buildCols() {
    if (!panel) {
      panel = el('div', { id: 'trsort-panel' });
      ['keydown', 'keyup', 'keypress', 'wheel', 'mousedown', 'click'].forEach((ev) => panel.addEventListener(ev, (e) => e.stopPropagation()));
      document.body.appendChild(panel);
    }
    panel.replaceChildren();
    panel.style.display = 'block';
    panel.dataset.modo = 'colonne';
    const mounted = new Set(astCache.filter(a => !a.isUnmounted).map(colKind));
    const scopes = [];
    if (mounted.has(4)) scopes.push(['stock2', 'Azioni selezione 2', 4]);
    if (mounted.has(2)) scopes.push(['selection2', 'ETF selezione 2', 2]);
    scopes.push(['general', 'Altre schede', 0]);
    const [active, title, sel] = scopes.find(([id]) => id === columnPanelScope) || scopes[0];
    const scoped = sel !== 0;
    const columns = scoped ? PERF_COLS.filter(p => perSel(p, sel)).sort((a, b) => sel2Rank(a) - sel2Rank(b)) : PERF_COLS.filter(p => p.sel !== 2);
    const shown = p => scoped ? visibleColFor(p, sel) : visCol(p);
    const view = () => sel2ViewFor(sel);
    const apply = value => setSel2View(value, true, sel);
    const head = el('div', { className: 'trf-head' });
    head.appendChild(el('div', { className: 'trf-title', textContent: 'Gestisci colonne' }));
    if (scopes.length > 1) {
      const scope = el('select', { title: 'Schede a cui applicare la scelta delle colonne' });
      scope.setAttribute('aria-label', 'Ambito delle colonne');
      for (const [value, textContent] of scopes) scope.appendChild(el('option', { value, textContent, selected: value === active }));
      scope.addEventListener('change', () => { columnPanelScope = scope.value; buildCols(); });
      head.appendChild(scope);
    }
    head.appendChild(el('span', { className: 'trf-count', textContent: columns.filter(shown).length + ' accese su ' + columns.length }));
    const bulk = (value) => {
      const v = {}; columns.forEach((p) => { v[p.id] = value; });
      if (scoped) apply({ ...view(), visibility: v }); else colVisSet(v);
      buildCols();
    };
    const tutte = el('button', { type: 'button', textContent: 'Tutte' });
    tutte.addEventListener('click', () => bulk(true));
    const nessuna = el('button', { type: 'button', textContent: scoped ? 'Solo netto del periodo' : 'Nessuna' });
    nessuna.addEventListener('click', () => bulk(false));
    const pred = el('button', { type: 'button', textContent: scoped ? 'Ripristina indicatori' : 'Predefinite', title: scoped ? 'Ripristina gli indicatori di ' + title : 'Ripristina le colonne predefinite' });
    pred.addEventListener('click', () => { if (scoped) apply(null); else colVisSet({}); buildCols(); });
    const close = el('button', { type: 'button', textContent: 'Chiudi' });
    close.addEventListener('click', () => { panel.style.display = 'none'; });
    [tutte, nessuna, pred, close].forEach((b) => head.appendChild(b));
    panel.appendChild(head);
    if (scoped) {
      const showDay = el('input', {type: 'checkbox', checked: view().dailyVisible});
      showDay.addEventListener('change', () => { apply({...view(), dailyVisible: showDay.checked}); buildCols(); });
      panel.appendChild(el('label', {className: 'trf-note'}, [showDay, document.createTextNode(' Variazione giornaliera di Trade Republic')]));
      const showPg = el('input', { type: 'checkbox', checked: view().allHorizons });
      showPg.addEventListener('change', () => {
        const visibility = { ...view().visibility };
        SEL2_SCENARIO_COLS.forEach(id => { delete visibility[id]; });
        apply({ ...view(), allHorizons: showPg.checked, visibility }); buildCols();
      });
      panel.appendChild(el('label', { className: 'trf-note' }, [showPg, document.createTextNode(' Mostra netto, probabilità e P10 per i cinque periodi')]));
    }
    panel.appendChild(el('div', { className: 'trf-note', textContent: scoped
      ? 'I netti attesi per periodo sono medie del modello standard. Il margine live usa il prezzo di acquisto attuale. La probabilità indica gli esiti con utile netto. Il 10% degli esiti stimati ha rendimento inferiore al P10.'
      : 'Le preferenze generali regolano le altre schede. Le colonne nascoste restano disponibili nei filtri.' }));
    const dove = (p) => (p.sel === 3 ? ' · solo schede «rialzi recenti»' : p.sel === 1 ? ' · solo schede «selezionati»' : p.sel === 2 ? ' · solo schede «selezione 2»' : p.no2 ? ' · non nelle schede «selezione 2»' : '');
    const box = el('div', { className: 'trf-enum trc-lista' });
    for (const p of columns) {
      const activeNet = scoped && p.id === pgSortKey;
      const cb = el('input', { type: 'checkbox', checked: shown(p), disabled: activeNet });
      cb.addEventListener('change', () => {
        if (scoped) apply({ ...view(), visibility: { ...view().visibility, [p.id]: cb.checked } });
        else colVisSet({ ...colVis, [p.id]: cb.checked });
        const count = panel.querySelector('.trf-count'); if (count) count.textContent = columns.filter(shown).length + ' accese su ' + columns.length;
      });
      const lab = el('label', null, [cb, document.createTextNode(' ' + scopedLabel(p, sel))]);
      const d = dove(p); if (d) lab.appendChild(el('small', { textContent: d }));
      if (activeNet) lab.appendChild(el('small', { textContent: ' · periodo selezionato' }));
      else if (p.hide) lab.appendChild(el('small', { textContent: ' · spenta in origine' }));
      box.appendChild(lab);
    }
    panel.appendChild(box);
  }
  let cbtn = null;
  function updateButton() {
    if (!document.body) return;
    if (!cbtn || !cbtn.isConnected) {
      cbtn = el('button', { id: 'trsort-cbtn', type: 'button', textContent: 'Gestisci colonne' });
      cbtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (panel && panel.style.display !== 'none' && panel.dataset.modo === 'colonne') panel.style.display = 'none';
        else buildCols();
      });
      document.body.appendChild(cbtn);
    }
    if (!btn || !btn.isConnected) {
      btn = el('button', { id: 'trsort-btn', type: 'button' });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (panel && panel.style.display !== 'none' && panel.dataset.modo !== 'colonne') panel.style.display = 'none';
        else buildPanel();
      });
      document.body.appendChild(btn);
    }
    let n = 0;
    for (const a of astCache) { const st = state.get(a); if (st) n += activeFilters(st).length; }
    btn.style.display = astCache.length ? 'block' : 'none';
    cbtn.style.display = astCache.length ? 'block' : 'none';
    btn.textContent = 'Filtri colonne' + (n ? ' (' + n + ' attivi)' : '');
  }

  /* ---------- ordinamento al clic sull'intestazione ---------- */

  window.addEventListener('click', (e) => {
    const h = e.target.closest && e.target.closest('[role="columnheader"][data-column-id]');
    if (!h || e.target.closest('button, input')) return;
    const colId = h.getAttribute('data-column-id');
    const box = boxFor(h);
    const ast = findASTs().find((a) => a.props.columns.some((c) => c.id === colId) && matches(a, box));
    if (!ast) return;
    const col = ast.props.columns.find((c) => c.id === colId);
    if (isServer(ast) && !PERF_BY_ID[colId]) {
      let sortId = col && col.enableSorting ? colId : null;
      if (!sortId && colId === 'local.sparkline1d') sortId = ['technical.deltaClosingPricePctToday', 'technical.deltaClosingPricePct1d'].find((x) => ast.props.columns.some((c) => c.id === x && c.enableSorting)) || null;
      const dt = ast._dt;
      if (sortId && dt && dt.vnode && dt.vnode.props && typeof dt.vnode.props.onSortingChange === 'function') {
        e.stopPropagation();
        e.preventDefault();
        const cur = (dt.props.sorting || [])[0];
        const direction = cur && cur.id === sortId && cur.direction === 'desc' ? 'asc' : 'desc';
        const st0 = getState(ast);
        st0.key = null;
        save(ast, st0);
        applyView(ast, true);
        if (box) box.querySelectorAll('[data-trsort]').forEach((x) => x.removeAttribute('data-trsort'));
        try { dt.vnode.props.onSortingChange([{ id: sortId, direction }]); } catch (err) { /* ordinamento non riuscito */ }
        return;
      }
    }
    if (col && col.enableSorting) return;
    e.stopPropagation();

    const st = getState(ast);
    registerLive(ast, st);
    target = ast;
    const vc = SORT_AS[colId] || colId;
    const key = accessor(ast, vc);
    const sample = baseRows(ast).map((r) => r[key]).find((v) => v !== null && v !== undefined);
    const textual = typeof sample === 'string' && vc !== 'inceptionDate';
    st.dir = st.key === colId ? -st.dir : (textual ? 1 : -1);
    st.key = colId;
    st.box = box;
    collectLive();
    applyView(ast, true);
    mark(ast, st);
    save(ast, st);
    refreshCount();
    if (baseRows(ast).length < total(ast)) loadAll(ast);
  }, true);

  // Stato nel titolo della finestra: lo legge il watchdog sul PC (avvisi sul telefono con TR Segnali)
  const TSEP = ' \u00b7 ';
  function statusTitle() {
    const now = Date.now();
    let st;
    if (/^\/login/.test(location.pathname)) st = 'accesso richiesto';
    else {
      const isins = new Set();
      astCache.forEach((a) => { for (const r of baseRows(a)) isins.add(String(r.isin || r.id)); });
      if (!isins.size) st = 'collegato';
      else {
        let fresh = 0, last = 0;
        for (const i of isins) {
          const e = perf[i];
          if (!e || e.f || !Number.isFinite(e.px) || !(e.px > 0) || !Number.isFinite(e.nh) || !(e.nh > 0) || !Number.isFinite(e.t) || !(e.t > 0) || e.t > now) continue;
          last = Math.max(last, e.t);
          if (now - e.t <= ttlFor(i, now) + 300e3) fresh++;
        }
        const hm = last ? new Date(last).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : '--:--';
        st = 'aggiornato ' + hm + TSEP + fresh + '/' + isins.size;
      }
    }
    const t = (document.title.split(TSEP)[0] || 'Trade Republic') + TSEP + st;
    if (document.title !== t) document.title = t;
  }
  window.__trsortStatus = () => document.title;

  const PROF = {};
  const prof = (name, fn) => function () {
    const t = performance.now();
    try { return fn.apply(this, arguments); } finally {
      const d = performance.now() - t, p = PROF[name] || (PROF[name] = { n: 0, ms: 0, max: 0 });
      p.n++; p.ms += d; if (d > p.max) p.max = d;
    }
  };
  findASTs = prof('findASTs', findASTs); collectLive = prof('collectLive', collectLive); syncServer = prof('syncServer', syncServer);
  ensureColumns = prof('ensureColumns', ensureColumns); updateButton = prof('updateButton', updateButton); perfRun = prof('perfRun', perfRun);
  selTick = prof('selTick', selTick); statusTitle = prof('statusTitle', statusTitle); applyView = prof('applyView', applyView);
  paintPerf = prof('paintPerf', paintPerf); mark = prof('mark', mark); refreshCount = prof('refreshCount', refreshCount);
  savePerf = prof('savePerf', savePerf); saveEtfH = prof('saveEtfH', saveEtfH); registerLive = prof('registerLive', registerLive);
  m2StockList = prof('m2StockList', m2StockList); m2EtfSec = prof('m2EtfSec', m2EtfSec); saveTrend = prof('saveTrend', saveTrend);
  saveEtfC = prof('saveEtfC', saveEtfC); m2Log = prof('m2Log', m2Log); pfAlerts = prof('pfAlerts', pfAlerts); etfMerged = prof('etfMerged', etfMerged);
  loadAll = prof('loadAll', loadAll); viewSync = prof('viewSync', viewSync); applyTab = prof('applyTab', applyTab); hotSet = prof('hotSet', hotSet);
  selStockResponse = prof('selStockResponse', selStockResponse);
  // fluidita (7/12/2026): blocchi del thread principale nella finestra vera, salvati ogni 30 s per poterli leggere da fuori
  const LT = { n: 0, ms: 0, max: 0, first10: 0 };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { LT.n++; LT.ms += e.duration; if (e.duration > LT.max) LT.max = e.duration; if (e.startTime < 10000) LT.first10 += e.duration; } }).observe({ type: 'longtask', buffered: true }); } catch (e) { /* non disponibile */ }
  setInterval(() => { try { localStorage.setItem('trsort.prof.' + (isLeader ? 'leader' : 'altra'), JSON.stringify({ t: Date.now(), up: Math.round(performance.now() / 1000), lt: { n: LT.n, ms: Math.round(LT.ms), max: Math.round(LT.max), first10: Math.round(LT.first10) }, prof: window.__trsortProf() })); } catch (e) { /* spazio pieno */ } }, 30000);

  /* ---------- VERIFICA AUTOMATICA ogni 30 minuti su TUTTI i dati (richieste utente 7/12 e 8/12/2026) ----------
     Su ogni strumento in memoria (tabelle aperte e universo azioni caricato): dati di prezzo e grafici presenti e
     possibili (quelli impossibili o contraddittori vengono riscaricati); Rialzo, netto atteso ai 4 orizzonti, scenari,
     punteggio, convenienza, trend e andamento totale dentro le loro regole e uguali al ricalcolo da capo; ogni cella e
     riquadro disegnati senza errori; filtri e ordine di ogni tabella. Un campione a rotazione viene riscaricato da
     Trade Republic e confrontato. Lavora a piccoli pezzi, senza bloccare la pagina. Esito in 'trsort.selftest' e
     all'host locale (log su disco e Drive, notifica al telefono se ci sono errori). Solo la scheda principale. */
  const ST_EVERY = 30 * 60e3, ST_CAMPIONE = 60, ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
  // pausa che resta immediata anche nelle finestre in secondo piano (li i timer vengono rallentati a uno al minuto)
  const respiro = () => new Promise((res) => {
    if (typeof MessageChannel !== 'function') { setTimeout(res, 0); return; }
    const ch = new MessageChannel();
    ch.port1.onmessage = () => { ch.port1.close(); res(); };
    ch.port2.postMessage(0);
  });
  // dati di mercato impossibili o contraddittori: motivo, oppure ''
  function datoGuasto(p) {
    if (['w', 'm', 'm3', 'y', 'y3', 'y5', 'd'].some((k) => p[k] !== null && p[k] !== undefined && !(typeof p[k] === 'number' && isFinite(p[k]) && p[k] > -100))) return 'variazione impossibile';
    if (p.px !== null && p.px !== undefined && !(p.px > 0)) return 'prezzo impossibile';
    if (p.rng > 0 && p.rng < 0.999) return 'massimo sotto il minimo';
    if (p.nh > 1.25 || (p.nh > 0 && p.rng >= 1 && p.nh * p.rng < 0.8)) return 'prezzo fuori dall\'escursione di 52 settimane';
    return '';
  }
  function storicoGuasto(t) {
    for (const k of ['d', 'w', 'm1', 'm3', 'm6', 'y', 'y3', 'y5']) {
      const c = t[k];
      if (c && (![c.v, c.g, c.ui, c.dd].every((z) => typeof z === 'number' && isFinite(z)) || c.dd < 0 || c.dd > 100 || c.ui < 0 || c.ui > c.dd + 0.01)) return true;
    }
    if (t.sig !== undefined && t.sig !== null && !(t.sig >= 0 && t.sig < 50)) return true;
    return t.span !== undefined && !(t.span >= 0);
  }
  // indicatori di uno strumento fuori dalle loro regole o diversi dal ricalcolo: elenco dei nomi
  function legacyNetInBounds(n) {
    if (!Number.isFinite(n.net) || n.net < -100) return false;
    if (n.net > -100) return true;
    // «−100,00%» può essere arrotondato. Verifica prima il patrimonio non arrotondato.
    const {V, B, tGain} = n;
    if (![V, B, tGain].every(Number.isFinite) || V < 0 || B < 0 || tGain < 0 || tGain > 1) return false;
    const finalValue = V - Math.max(0, V - B) * tGain;
    return Number.isFinite(finalValue) && finalValue >= 0 && r2((finalValue - 1) * 100) === n.net;
  }
  function fuoriRegola(r, id, sel) {
    const out = [], male = (k) => { if (!out.includes(k)) out.push(k); };
    const fin = (x) => typeof x === 'number' && isFinite(x);
    // rialzi attesi: i 4 valori sono la stessa stima annua riportata al periodo (stesso segno, in ordine, mai sotto -100)
    const es = raStima(r), att = [1 / 52, 1 / 12, 0.25, 1].map((h) => raVal(r, h));
    if (es && es.P !== null) {
      const ordine = att.every((v, i) => !i || (es.P >= 0 ? v >= att[i - 1] - 0.011 : v <= att[i - 1] + 0.011));
      if (!att.every((v) => fin(v) && v > -100) || !ordine || !(Math.abs(att[3] - es.P) <= 0.011)) male('rialzo');
    } else if (att.some((v) => v !== null && v !== undefined)) male('rialzo');
    for (const h of SEL_Y) {
      const diverso = () => {
        const a = m2Net(r, h), b = m2NetRaw(r, h);
        if (!a || !b) return !a !== !b;
        if (a.net === null || b.net === null) return a.net !== b.net;
        return !legacyNetInBounds(a) || !legacyNetInBounds(b) || Math.abs(a.net - b.net) > 0.05;
      };
      if (diverso()) { m2Memo.delete(r); if (diverso()) male('netto'); }
      const s = scenari(r, h);
      if (s && !(fin(s.sfav) && fin(s.mod) && s.sfav >= -100.01 && s.sfav <= s.mod + 0.01)) male('scenari');
    }
    const cs = convScore(r);
    if (cs) {
      const j = cs.sc === null ? null : CONV_J[cs.etf ? 'e' : 's'].find((x) => cs.sc >= x[0]);
      if (!(cs.sc === null || (cs.sc >= 0 && cs.sc <= cs.full)) || !(cs.wpct === null || (cs.wpct >= 0 && cs.wpct <= 100)) ||
        !cs.L.every((x) => x.pt === null || (x.pt >= 0 && x.pt <= 2)) || (j && j[1] !== cs.giud) || !fin(cs.key)) male('convenienza');
    }
    for (const v of sel === 1 ? [0, 1, 2, 3].map((i) => vadScoreVal(r, i)) : [m2ScoreVal(r)]) if (v !== null && v !== undefined && !(v >= 1 && v <= 10)) male('punteggio');
    const base = baseM2(r), x = base === null ? null : punteggio(r, PUNT_H, base);
    if (x && !(x.score >= 1 && x.score <= 10)) male('punteggio');
    for (const g of ['rec', 'int', 'lun']) { const t = trendScore(r, g); if (t && !(t.score >= 1 && t.score <= 10)) male('trend'); }
    for (const g of ['tr', 'tl']) { const t = crescita(r, g); if (t && !(t.score >= 1 && t.score <= 10 && fin(t.tutto))) male('trend'); }
    const tt = trendTot(r);
    if (tt && !(tt.score >= 1 && tt.score <= 7)) male('trend');
    const at = andTot(r);
    if (typeof at === 'number') {
      const v = ['m1', 'm3', 'y'].map((k) => trendVal(r, k));
      if (!(at >= Math.min(...v) - 0.01 && at <= Math.max(...v) + 0.01)) male('trend');
    }
    return out;
  }
  // ogni cella e riquadro dello strumento disegnati fuori schermo: nessun errore, nessun "NaN", niente riquadri tagliati
  const SPORCO = /NaN|undefined|Infinity|\[object|\bnull\b/;
  function celleGuaste(r, id, sel) {
    const out = [];
    for (const pc of colsFor(sel)) {
      try {
        const c = document.createElement('div');
        paintCell(c, pc, id, r);
        const s = c.querySelector('.trsort-pv');
        const testo = (s && s.textContent) || '', tips = [c.title || '', (s && s.title) || ''];
        if (!testo) out.push(pc.id + ' vuota');
        else if (SPORCO.test(testo) || tips.some((t) => SPORCO.test(t))) out.push(pc.id + ' illeggibile');
        else if (tips.some((t) => t.length > 1024)) out.push(pc.id + ' riquadro tagliato');
      } catch (e) { out.push(pc.id + ': ' + String((e && e.message) || e).slice(0, 60)); }
    }
    return out;
  }
  // filtri e ordine: la lista mostrata deve essere esattamente quella delle regole scelte dall'utente
  function controlloTabella(ast) {
    const st = state.get(ast);
    if (!st || !inUseAst(ast, st) || loads.has(ast)) return null;
    applyView(ast, true);
    const view = ast.props.rows, ids = (l) => l.map((r) => String(r.isin || r.id));
    const fl = activeFilters(st).filter(([c, f]) => !isSrvFilter(ast, c, f));
    const scelta = (r) => (isRiaAst(ast) ? riaOk(ast, r) : !isSelEtf(ast) || (selVar(ast) === 2 ? m2EtfOk(r, selH) : evalEtf(r, selH).ok));
    const attese = ids(baseRows(ast).filter((r) => (!fl.length || passes(ast, r, fl)) && scelta(r)));
    const mostrate = ids(view), set = new Set(attese), errori = [];
    if (mostrate.length !== attese.length || mostrate.some((i) => !set.has(i))) errori.push('filtri: ' + mostrate.length + ' righe mostrate, ' + attese.length + ' attese');
    if (st.key === 'pgLiveMargin') {
      const expected=pgRankLive(view,st.dir,pgSortMetric,Date.now()).rows;
      if (!sameRows(view,expected)) errori.push('Ordine live '+pgSortMetric+' non corrispondente ai valori attuali');
    } else if (st.key) {
      const vc = SORT_AS[st.key] || st.key, key = accessor(ast, vc);
      let fuori = 0, nan = 0, pv = null;
      view.forEach((r, i) => {
        const v = val(r, vc, key);
        if (typeof v === 'number' && isNaN(v)) nan++;
        if (i && cmp(pv, v, st.dir) > 0) fuori++;
        pv = v;
      });
      if (fuori || nan) errori.push('ordine per ' + st.key + ': ' + fuori + ' righe fuori posto, ' + nan + ' valori non numerici');
    }
    return { n: view.length, errori, st };
  }
  // un campione a rotazione riscaricato da Trade Republic e confrontato con quanto era in memoria
  async function confrontoTR(ids) {
    if (!ws || ws.readyState !== 1) return { n: 0, diversi: [], motivo: 'connessione prezzi non disponibile' };
    const buoni = ids.filter((i) => perf[i] && !perf[i].f && perf[i].px > 0 && Date.now() - perf[i].t < 86400e3).sort();
    if (!buoni.length) return { n: 0, diversi: [], motivo: 'nessun dato recente' };
    let pos = 0;
    try { pos = Number(localStorage.getItem('trsort.audit.pos')) || 0; } catch (e) { pos = 0; }
    const scelti = [];
    for (let k = 0; k < Math.min(ST_CAMPIONE, buoni.length); k++) scelti.push(buoni[(pos + k) % buoni.length]);
    try { localStorage.setItem('trsort.audit.pos', String((pos + scelti.length) % buoni.length)); } catch (e) { /* spazio pieno */ }
    let k = 0, n = 0;
    const diversi = [];
    const worker = async () => {
      while (k < scelti.length) {
        const i = scelti[k++], prima = perf[i];
        try { await fetchPerf(i); } catch (e) { continue; }
        const dopo = perf[i];
        if (!dopo || dopo === prima || dopo.f || !(dopo.px > 0)) continue; // nessuna risposta: non verificabile
        n++;
        const mossa = Math.abs(dopo.px / prima.px - 1) * 100;
        if (['w', 'm', 'm3', 'y'].some((p) => typeof dopo[p] === 'number' && (typeof prima[p] !== 'number' || Math.abs((1 + dopo[p] / 100) / (1 + prima[p] / 100) - 1) * 100 > mossa + 8))) diversi.push(i);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return { n, diversi };
  }

  let stBusy = false;
  async function selfTest() {
    if (stBusy) return null;
    stBusy = true;
    try { return await verifica(); } finally { stBusy = false; }
  }
  async function verifica() {
    const t0 = Date.now();
    const C = [], add = (n, lv, info) => C.push([n, lv, String(info === undefined ? '' : info).slice(0, 300)]);
    const es = (l, n) => l.slice(0, n || 6).join(', ') + (l.length > (n || 6) ? ' …' : '');
    for (const k of ['s', 'e']) for (let hc = 0; hc < 3; hc++) {
      const sum = Object.values(CONV_W[k]).reduce((a, v) => a + v[hc], 0);
      if (sum !== 100) add('Pesi ' + (k === 's' ? 'azioni' : 'ETF') + ' ' + ['6 mesi-1 anno', '3 anni', '5 anni'][hc], 'err', 'somma ' + sum + ' invece di 100');
    }
    if (!C.length) add('Pesi della tabella d\'impatto', 'ok', 'somma 100 per azioni ed ETF in tutti gli orizzonti');

    // tutti gli strumenti in memoria: id -> [riga, tipo di scheda]
    const tutti = new Map(), doppi = [];
    const prendi = (r, sel) => {
      const id = String((r && (r.isin || r.id)) || '');
      if (!ISIN_RE.test(id)) return;
      const c = tutti.get(id);
      if (!c || (sel && !c[1])) tutti.set(id, [r, sel]);
    };
    for (const ast of astCache) {
      if (ast.isUnmounted) continue;
      const kind = selKind(ast), sel = kind === 2 ? colKind(ast) : kind, visti = new Set();
      for (const r of baseRows(ast)) {
        const id = String(r.isin || r.id || '');
        if (visti.has(id)) doppi.push(id);
        visti.add(id);
        prendi(r, sel);
      }
    }
    for (const r of m2ScItems || []) prendi(r, 4);
    const rows = new Map([...tutti].filter(([, v]) => v[1])).size; // righe delle schede selezionate

    if (!tutti.size) add('Dati', 'warn', 'nessuno strumento in memoria: screener non aperti o accesso a Trade Republic richiesto');
    let conPrezzi = 0, falliti = 0, conGrafici = 0, nConv = 0, live = 0, nc = 0, nm = 0, ne = 0, nb = 0, azioni = 0, nCsAz = 0, nEps = 0;
    const raQ = { s: [0, 0], e: [0, 0] }; // [con rialzo calcolato (non obbligazionari), di cui con stime di analisti]
    const datiRotti = [], graficiRotti = [], navStrani = [], liveBad = [], regole = {}, celle = [], voci = new Map();
    let pezzo = performance.now(), fatti = 0;
    for (const [id, [r, sel]] of tutti) {
      const p = perf[id], t = trC[id], etf = isEtfRow(r);
      if (!etf) azioni++;
      if (p && !p.f) {
        conPrezzi++;
        const m = datoGuasto(p);
        if (m) { datiRotti.push(id + ' ' + m); p.t = 0; delete p.tried; perfChg = true; } // si riscarica al giro dopo
      } else if (p) falliti++;
      if (t && t.span !== undefined) {
        conGrafici++;
        if (storicoGuasto(t)) { graficiRotti.push(id); delete t.tl; delete t.ts; trChg = true; }
      }
      try {
        const cs = convScore(r);
        if (cs && (cs.sc !== null || cs.wpct !== null)) nConv++;
        if (cs && !etf) { nCsAz++; const ep = cs.L.find((x) => x.n === 'Crescita EPS annuale attuale'); if (ep && ep.v !== null) nEps++; }
        {
          const k = etf ? 'peRatio' : 'fundamental.peRatio', raw = SN0(r, k);
          if (Number.isFinite(raw) && !(etf && peFix(r))) {
            const q = modelLiveQuote(r), effective = SN(r, k, true);
            const base = SN0(r, 'technical.quoteLastPriceToday') || SN0(r, 'price');
            const expected = q && base > 0 ? raw * q.px / base : raw;
            if (q && base > 0 && q.px !== base) live++;
            if (!Number.isFinite(effective) || Math.abs(effective - expected) > 1e-8 * Math.max(1, Math.abs(expected))) liveBad.push(id);
          }
        }
        if (convPrezzo(r) !== null) nc++;
        const es = raStima(r);
        if (es && es.P !== null && m2In(r).bond) nb++;
        else if (es && es.P !== null) { const q3 = raQ[etf ? 'e' : 's']; q3[0]++; if (es.an && ((es.an.up !== null && es.an.up !== undefined) || es.an.ext)) q3[1]++; }
        if (isEtfR(r)) { ne++; if (mddOf(r, 0.15).storico) nm++; }
        const nav = etf ? pxNav(r) : null;
        if (typeof nav === 'number' && !(nav >= 70 && nav <= 140)) navStrani.push(id + ' ' + nav + '%');
        for (const k of fuoriRegola(r, id, sel)) (regole[k] = regole[k] || []).push(id);
      } catch (e) { (regole.errore = regole.errore || []).push(id + ' ' + String((e && e.message) || e).slice(0, 60)); }
      const g = celleGuaste(r, id, sel);
      if (g.length) { celle.push(id); for (const v of g) voci.set(v, (voci.get(v) || 0) + 1); }
      fatti++;
      if (performance.now() - pezzo > 12) { await respiro(); pezzo = performance.now(); }
    }
    if (datiRotti.length || graficiRotti.length) perfDirty = true;

    const n = tutti.size;
    if (n) {
      add('Strumenti controllati', doppi.length ? 'warn' : 'ok', n + ' (ETF ' + (n - azioni) + ', azioni ' + azioni + (azioni ? '' : ': si controllano quando la scheda Azioni e aperta') + ')' + (doppi.length ? '; righe doppie: ' + es(doppi, 4) : ''));
      add('Dati di mercato (prezzo e performance)', conPrezzi < n * 0.9 || datiRotti.length > n * 0.01 ? 'warn' : 'ok', conPrezzi + ' su ' + n + ', ' + falliti + ' senza risposta' + (datiRotti.length ? '; ' + datiRotti.length + ' impossibili, riscaricati: ' + es(datiRotti, 3) : '; nessun valore impossibile'));
      add('Grafici (trend e andamenti)', conGrafici < n * 0.7 || graficiRotti.length > n * 0.01 ? 'warn' : 'ok', conGrafici + ' su ' + n + (graficiRotti.length ? '; ' + graficiRotti.length + ' incoerenti, riscaricati: ' + es(graficiRotti, 4) : '; nessun valore incoerente'));
      if (navStrani.length) add('Prezzo / NAV insolito (dato di Trade Republic)', navStrani.length > n * 0.02 ? 'warn' : 'ok', navStrani.length + ' fuori da 70-140%: ' + es(navStrani, 4));
      add('Adeguamento al prezzo live', liveBad.length ? 'err' : 'ok', live + ' strumenti con P/E adeguato al prezzo live' + (liveBad.length ? '; incoerenti: ' + liveBad.length + ' (' + es(liveBad) + ')' : ''));
      const regola = (k, nome, bene) => add(nome, regole[k] ? 'err' : 'ok', regole[k] ? regole[k].length + ' fuori regola: ' + es(regole[k]) : bene);
      regola('rialzo', 'Rialzo atteso 1 settimana, 1 mese, 3 mesi, 1 anno', 'coerenti su ' + n);
      add('Rialzo atteso: stime degli analisti usate', (raQ.s[0] && raQ.s[1] < raQ.s[0] * 0.5) || (raQ.e[0] && raQ.e[1] < raQ.e[0] * 0.3) ? 'warn' : 'ok',
        'azioni ' + raQ.s[1] + ' su ' + raQ.s[0] + '; ETF azionari ' + raQ.e[1] + ' su ' + raQ.e[0] + ' (dai titoli contenuti); gli altri solo fondamentali');
      {
        const da = raDiag.az, de = raDiag.etf, rp = da.rapp.slice().sort((p1, p2) => p1 - p2), med = rp.length ? rp[Math.floor(rp.length / 2)] : null;
        add('Stime Trade Republic (letture di questa sessione)', (da.chieste > 10 && !da.stime) || (de.chieste > 10 && !de.composizioni) || (med !== null && (med < 0.8 || med > 1.25)) ? 'warn' : 'ok',
          'azioni: ' + da.chieste + ' chieste, ' + da.risposte + ' risposte, ' + da.stime + ' con giudizi' + (med === null ? '' : ', obiettivo/screener ' + med) +
          '; ETF: ' + de.chieste + '/' + de.risposte + '/' + de.composizioni + '; obiettivi in memoria ' + Object.keys(tgC).length + ', mediana azioni ' + raUm + ', ETF ' + raUmE + (raDiag.errore ? '; errore: ' + raDiag.errore : ''));
        if ((da.chieste && !da.stime) || (de.chieste && !de.composizioni)) add('Stime Trade Republic: campi ricevuti', 'ok', 'azioni ' + JSON.stringify(da.chiavi) + '; ETF ' + JSON.stringify(de.chiavi) + ' voce ' + JSON.stringify(de.voce));
      }
      regola('netto', 'Netto atteso 6 mesi, 1, 3 e 5 anni', 'tutti uguali al ricalcolo da capo su ' + n);
      regola('scenari', 'Scenari sfavorevole e moderato', 'sfavorevole mai sopra il moderato');
      regola('punteggio', 'Punteggio 1-10', 'tutti in scala');
      { const cnt = {}; for (const [k9, s9] of VALX.stato) { const c9 = k9.split('|')[1] + ' ' + s9.stato; cnt[c9] = (cnt[c9] || 0) + 1; }
        { const hm = (t) => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }), cam = [];
          for (const [i9, g9] of intraG) {
            if (cam.length >= 6 || !g9.a || !g9.a.length) continue;
            const r9 = rowByIsin.get(i9) || { isin: i9 }, v9 = [15, 30, 60].map((m) => { const z = intraDati(r9, m); return z ? z.v : '…'; });
            cam.push(i9 + ' ' + (g9.ex || 'TIB') + ' passo ' + Math.round(g9.step / 60e3) + 'm scaricato ' + hm(g9.t) + ' 15/30/60=' + v9.join('/') + ' d=' + (perf[i9] ? perf[i9].d : '?') + ' punti ' + g9.a.map((p) => hm(p.x) + '=' + p.c).join(' '));
          }
          add('Rialzo ultimi 15/30/60 min: grafici di oggi (campione)', 'ok', cam.length ? cam.join(' || ') : 'nessun grafico in memoria'); }
        { const ora9 = Date.now(), U9 = regUniverso(ora9), fine9 = regAperto(ora9) ? ora9 : ultimaChiusura(ora9); let tot9 = 0, fr9 = 0, ser9 = 0;
          for (const i9 of U9.keys()) { tot9++; const s9 = regSerieDi(i9); if (s9) { ser9++; if (fine9 - s9.S.t[s9.S.t.length - 1] < REG.fresco) fr9++; } }
          const c60 = regClassifica('E', 60, ora9, false, 1), a60 = regClassifica('A', 60, ora9, false, 1), c18 = regClassifica('E', 1080, ora9, false, 1), pr9 = (c) => (c.righe[0] ? c.righe[0][2].n.slice(0, 22) + ' ' + fmtN(c.righe[0][0]) : '-') + ' (' + c.calcolati + ')';
          add('Rialzi recenti (registro prezzi TR)', !regAperto(ora9) || !tot9 || fr9 >= tot9 * 0.5 ? 'ok' : 'warn', tot9 + ' seguiti, ' + ser9 + ' con prezzi, ' + fr9 + ' freschi' + (regGiri.t ? '; giro ' + oraTxt(regGiri.t) + ' ' + regGiri.n + '/' + regGiri.chiesti + ' coda ' + regGiri.coda : '') + '; 5 giorni ' + (regSi5d ? 'si' : regNo5d ? 'no' : '…') +
            '; primo ETF 60 min ' + pr9(c60) + ', 18 h ' + pr9(c18) + '; azioni 60 min ' + pr9(a60)); }
        for (const a9 of riaAperte()) {
          const st9 = state.get(a9), v9 = (st9 && st9.view) || [], nome9 = isRiaStock(a9) ? 'Azioni rialzi recenti' : 'ETF rialzi recenti', guaste9 = [];
          let con9 = 0;
          const mk9 = /^rz(\d+)$/.exec(String((st9 && st9.key) || '')), min9 = mk9 ? +mk9[1] : riaH;
          for (const r of v9) { const x = riaRankVal(r, min9); if (x !== null && x !== undefined) con9++; }
          for (const r of v9.slice(0, 200)) for (const pc of PERF_COLS) {
            if ((pc.fmt !== 'ria' && pc.fmt !== 'vol') || guaste9.length > 5) continue;
            try { const c = document.createElement('div'); paintCell(c, pc, String(r.isin || r.id), r); const s = c.querySelector('.trsort-pv'), t = (s && s.textContent) || ''; if (!t || SPORCO.test(t) || SPORCO.test(c.title || '')) guaste9.push(pc.id + ' ' + String(r.isin || r.id)); } catch (e) { guaste9.push(pc.id + ': ' + String((e && e.message) || e).slice(0, 50)); }
          }
          add('Scheda ' + nome9, guaste9.length ? 'err' : !v9.length || (regAperto(Date.now()) && con9 < v9.length * 0.3) ? 'warn' : 'ok', v9.length + ' righe, ' + con9 + ' con il rialzo degli ultimi ' + (RIA_H.find((h) => h[0] === min9) || [0, min9 + ' min'])[1] + (guaste9.length ? '; celle guaste: ' + guaste9.join(', ') : '') + (v9[0] ? '; prima: ' + String(v9[0].name || v9[0].isin || '').slice(0, 30) + ' ' + fmtN(riaRankVal(v9[0], min9)) : ''));
        }
        add('Indicatori validati con fonti esterne', Object.keys(cnt).length ? 'ok' : 'warn', Object.keys(cnt).length ? Object.entries(cnt).sort().map(([a, b]) => a + ' ' + b).join(', ') : 'nessun dato esterno ancora letto'); }
      add('Convenienza prezzo', regole.convenienza ? 'err' : nConv ? 'ok' : 'warn', nConv + ' strumenti calcolati su ' + n + (regole.convenienza ? '; fuori regola: ' + es(regole.convenienza) : ''));
      if (nCsAz) add('EPS nella convenienza delle azioni', nEps >= nCsAz * 0.7 ? 'ok' : 'warn', nEps + ' azioni su ' + nCsAz + ' con la crescita EPS (per le altre Trade Republic non la fornisce)');
      regola('trend', 'Trend 1-10 e andamento totale', 'tutti coerenti');
      if (regole.errore) add('Errori di calcolo', 'err', regole.errore.length + ': ' + es(regole.errore, 3));
      { let man9 = []; try { man9 = paintMancanti(); } catch (e) { man9 = ['controllo non riuscito: ' + String((e && e.message) || e).slice(0, 80)]; }
        add('Colonne disegnate a schermo', man9.length ? 'err' : 'ok', man9.length ? 'colonne mai disegnate (celle vuote): ' + man9.join(', ') : 'tutte le ' + Object.keys(PERF_BY_ID).length + ' colonne aggiunte hanno il disegno delle celle'); }
      { let hb9 = []; try { hb9 = hbStato(); } catch (e) { hb9 = [['controllo', 'non riuscito: ' + String((e && e.message) || e).slice(0, 80)]]; }
        add('Barra di scorrimento orizzontale', hb9.some((x) => /MANCA|non riuscito/.test(x[1])) ? 'err' : hb9.length ? 'ok' : 'warn', hb9.length ? hb9.map((x) => x.join(': ')).join(' · ') : 'nessuna tabella dello Screener visibile'); }
      add('Celle e riquadri', celle.length ? 'err' : 'ok', celle.length ? celle.length + ' strumenti con problemi: ' + es([...voci].sort((a, b) => b[1] - a[1]).map(([v, q2]) => v + ' x' + q2), 5) + ' (es. ' + es(celle, 3) + ')' : colsFor(0).length + '+ colonne disegnate senza errori per ' + n + ' strumenti');
      add('Netto atteso: convenienza live e massimo ribasso', nc > (n - nb) * 0.7 && nm >= ne * 0.8 ? 'ok' : 'warn', 'convenienza su ' + nc + '/' + (n - nb) + ' non obbligazionari, massimo ribasso dallo storico su ' + nm + '/' + ne + ' ETF');
      const open = marketOpen(Date.now()), ids = [...tutti.keys()], now = Date.now();
      {
        const L = ids.map((i) => trC[i]).filter((e) => e && e.sig > 0 && e.sigL > 0);
        const m = (k) => { const a = L.map((e) => e[k]).sort((p1, p2) => p1 - p2); return a.length ? Math.round(a[Math.floor(a.length / 2)] * 100) : 0; };
        const em = trC.IE00BKM4GZ66, wo = trC.IE00B4L5Y983, p = (e) => (e && e.sig > 0 ? Math.round(e.sig * 100) + '%/' + (e.sigL > 0 ? Math.round(e.sigL * 100) + '%' : '-') : '-');
        const Lp = ids.filter((i) => trC[i] && trC[i].pv > 0), quali = (f) => Lp.filter((i) => f(trC[i]));
        const puliti = quali((e) => e.pul > 0), sett = quali((e) => e.sporco), contra = quali((e) => e.y && typeof e.dda === 'number' && e.y.dd > e.dda * 1.2 + 3);
        add('Congruita degli storici (1 anno contro 5 anni)', contra.length ? 'warn' : 'ok', Lp.length + ' riletti su ' + ids.length + '; punti anomali tolti in ' + puliti.length +
          (puliti.length ? ' (es. ' + puliti.slice(0, 3).join(', ') + ')' : '') + '; ultimo anno preso dal settimanale: ' + sett.length + '; ancora contraddittori: ' + contra.length +
          (contra.length ? ' (es. ' + contra.slice(0, 3).join(', ') + ')' : ''));
        add('Volatilita ultimo anno / lungo periodo', 'ok', L.length + ' con entrambe; mediane ' + m('sig') + '%/' + m('sigL') + '%; ultimo anno oltre 1,4 volte il lungo: ' +
          L.filter((e) => e.sig > e.sigL * 1.4).length + '; Core MSCI EM ' + p(em) + ', Core MSCI World ' + p(wo));
        const re = (tutti.get('IE00BKM4GZ66') || [])[0];
        if (re) add('Sfavorevole Core MSCI EM 1, 3 e 5 anni', 'ok', [1, 3, 5].map((h) => { const z = scenari(re, h); return z ? fmtN(z.sfav) + '% (col solo ultimo anno ' + fmtN(z.sfav1) + '%), moderato ' + fmtN(z.mod) + '%' : 'n.d.'; }).join('; '));
      }
      const have = ids.filter((i) => trC[i] && trC[i].d && trC[i].w), fresh = have.filter((i) => !open || now - trC[i].ts < 90 * 60e3);
      const quanti = (d, w) => have.filter((i) => trC[i].d.v >= d && trC[i].w.v >= w).length;
      add('Andamenti 1 giorno e 1 settimana', fresh.length / n >= 0.7 ? 'ok' : 'warn', have.length + ' calcolati su ' + n + ', ' + fresh.length + ' aggiornati; con 1G>=1 e 1S>=0: ' + quanti(1, 0) + '; con 1G>=0 e 1S>=0: ' + quanti(0, 0));
    }
    { const bad = rowIdentityAudit.filter((x) => !x.ok); add('Identita delle righe visibili', bad.length ? 'err' : rowIdentityAudit.length ? 'ok' : 'warn', bad.length ? bad.length + ' righe sospese: ' + bad.slice(0, 3).map((x) => x.rid + ' ' + x.why).join(' · ') : rowIdentityAudit.length + ' righe controllate per ISIN e contesto nativo'); }
    if (paintErr) { add('Disegno delle celle a schermo', 'err', paintErr); paintErr = ''; }
    if (marketOpen(Date.now())) {
      const hs = [...hot].filter((i) => tutti.has(i)), now = Date.now();
      const fr = hs.filter((i) => perf[i] && !perf[i].f && now - perf[i].t < 12 * 60e3).length;
      add('Dati live delle righe visibili', !hs.length ? 'warn' : fr / hs.length >= 0.8 ? 'ok' : 'warn', fr + ' su ' + hs.length + ' aggiornati negli ultimi 12 minuti');
    } else add('Dati live delle righe visibili', 'ok', 'mercato chiuso');
    if (astCache.some(isSelStockAst)) add('Terzili P/E azioni', peTerS ? 'ok' : 'warn', peTerS ? peTerS.map((x) => r2(x)).join(' / ') : 'non ancora calcolati');
    if (astCache.some(isSelEtf)) { const t = terPeers().pe; add('Terzili P/E ETF', t ? 'ok' : 'warn', t ? t.map((x) => r2(x)).join(' / ') : 'cache ETF non pronta'); }

    for (const ast of astCache) {
      if (ast.isUnmounted || !isSelEtf(ast) || selVar(ast) !== 2) continue;
      try {
        const tutte = baseRows(ast).filter(etfStatic), L = [];
        let nd = 0, em = 0, emNd = 0;
        for (const r of tutte) {
          const v = m2Val(r, SEL_Y[selH]), e = /emerging|emergent|\bem\b/i.test([r.name, r.underlyingIndex, r.region].join(' '));
          if (e) em++;
          if (typeof v === 'number') L.push([v, r]); else { nd++; if (e) emNd++; }
        }
        L.sort((p1, p2) => p2[0] - p1[0]);
        add('Elenco ETF selezione 2', etfCFresh() ? 'ok' : 'warn', tutte.length + ' in lista, ' + L.length + ' con netto atteso, ' + nd + ' n.d.; emergenti ' + em + ' (' + emNd + ' n.d.); elenco ' + (etfCFresh() ? 'completo' : 'da ricaricare'));
        add('Primi 5 per netto atteso ' + SEL_H[selH].label, 'ok', L.slice(0, 5).map(([v, r]) => String(r.isin) + ' ' + fmtN(v) + '%').join(', '));
      } catch (e) { add('Elenco ETF selezione 2', 'err', String((e && e.message) || e).slice(0, 150)); }
      break;
    }
    try {
      let occ = 0;
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); occ += k.length + (localStorage.getItem(k) || '').length; }
      add('Memoria del browser', occ > 4.7e6 ? 'warn' : 'ok', Math.round(occ / 52428.8) + '% usata');
    } catch (e) { /* non leggibile */ }

    const classifica = [];
    for (const ast of astCache) {
      if (ast.isUnmounted) continue;
      const sel = isSelEtf(ast) || isSelStockAst(ast);
      const nome = isSelEtf(ast) ? String((ast.props.screener && ast.props.screener.name) || 'ETF') : isSelStockAst(ast) ? 'Azioni selezione ' + selVar(ast) : String((ast.props.screener && ast.props.screener.name) || 'Screener');
      let x = null;
      try { x = controlloTabella(ast); } catch (e) { add('Filtri e ordine ' + nome, 'err', 'errore: ' + String((e && e.message) || e).slice(0, 200)); continue; }
      if (!x) continue;
      if (C.length < 34) add('Filtri e ordine ' + nome, x.errori.length ? 'err' : 'ok', x.errori.length ? x.errori.join('; ') : x.n + ' righe' + (x.st.key ? ', ordine per ' + x.st.key + ' verificato su tutte' : ', nessun ordinamento scelto'));
      if (!sel) continue;
      if (!ast.props.rows.length) {
        const evidence = documentedSelection(ast, nome);
        if (evidence.screenerId) classifica.push({ scheda: nome, ...evidence, righe: 0, prime: [] });
        continue;
      }
      const h = SEL_Y[selH];
      // richiesta utente 8/12: in cima non devono esserci solo gli strumenti meno volatili (1, 3 e 5 anni)
      try {
        // sulla lista della scheda senza i filtri dell utente: con pochi risultati il controllo non deve saltare
        let tutte = baseRows(ast);
        if (isSelEtf(ast)) tutte = tutte.filter((r) => (selVar(ast) === 2 ? m2EtfOk(r, selH) : evalEtf(r, selH).ok));
        const base = tutte.map((r) => ({ r, s: m2In(r).sig })).filter((z) => z.s > 0);
        if (base.length >= 60) {
          const sg = base.map((z) => z.s).sort((p1, p2) => p1 - p2), terzo = sg[Math.floor(sg.length / 3)];
          let allarme = false;
          const voci5 = [1, 2, 3].map((j) => {
            const L = base.map((z) => ({ v: m2Val(z.r, SEL_Y[j]), s: z.s })).filter((z) => typeof z.v === 'number').sort((p1, p2) => p2.v - p1.v);
            const calmi = (k) => L.slice(0, k).filter((z) => z.s <= terzo).length;
            if (L.length >= 60 && (calmi(20) >= 12 || calmi(5) === 5)) allarme = true;
            return SEL_H[j].label + ': ' + calmi(20) + ' su 20, ' + calmi(5) + ' su 5';
          });
          add('Classifica e volatilita ' + nome, allarme ? 'warn' : 'ok', 'primi per netto nel terzo meno volatile - ' + voci5.join('; '));
        }
      } catch (e) { add('Classifica e volatilita ' + nome, 'err', String((e && e.message) || e).slice(0, 150)); }
      classifica.push({ scheda: nome, ...documentedSelection(ast, nome), orizzonte: SEL_H[selH].label, colonna: x.st.key, righe: ast.props.rows.length,
        prime: ast.props.rows.slice(0, 30).map((r) => { const e = perf[String(r.isin || r.id)] || {}, cs = convScore(r);
          const es = raStima(r) || {};
          return [String(r.isin || r.id), String(r.name || r['core.shortName'] || '').slice(0, 40), raVal(r, 1), m2Val(r, h), e.w, e.m, e.m3, e.y, cs ? convTxt(cs) : '-', es.A === undefined ? null : r2(es.A), Math.round(m2In(r).sig * 100), tsVal(r, 'rec'), tsVal(r, 'int'), tsVal(r, 'lun')]; }) });
    }
    if (n) {
      const cf = await confrontoTR([...tutti.keys()]);
      add('Confronto con Trade Republic (campione a rotazione)', !cf.n || cf.diversi.length > cf.n * 0.1 ? 'warn' : 'ok', cf.n ? cf.n + ' riscaricati: ' + (cf.n - cf.diversi.length) + ' coincidono' + (cf.diversi.length ? ', ' + cf.diversi.length + ' diversi (ora aggiornati): ' + es(cf.diversi, 4) : '') : cf.motivo || 'nessuna risposta');
    }
    try {
      const held = pfHeld(), h = SEL_Y[selH], liste = [];
      const az = astCache.find((a) => !a.isUnmounted && isSelStockAst(a));
      if (az) liste.push(['Azioni', baseRows(az)]);
      if (etfCUso()) { const l = etfC.rows.filter((r) => m2EtfOk(r, selH)); if (l.length >= etfSecN) m2EtfSec(l); liste.push(['ETF', l]); }
      const voce = (r, posto) => { const e = perf[String(r.isin || r.id)] || {}, cs = convScore(r);
        return [String(r.isin || r.id), String(r.name || r['core.shortName'] || '').slice(0, 40), [1 / 52, 1 / 12, 0.25, 1].map((x) => raVal(r, x)), [0.5, 1, 3, 5].map((x) => m2Val(r, x)), e.w, e.m, e.m3, e.y, cs ? convTxt(cs) : '-', posto]; };
      const miei = [], pgClass = [];
      for (const [tipo, l] of liste) {
        const ord = l.map((r) => [m2Val(r, h), r]).filter((z) => typeof z[0] === 'number').sort((a, b) => b[0] - a[0]);
        if (held) ord.forEach(([, r], i) => { if (held.has(String(r.isin || r.id))) miei.push(voce(r, i + 1 + '/' + ord.length)); });
        // righe: [orizzonte, posto/totale, isin, nome, guadagno netto probabile %, netto atteso %, probabilita %, rialzo atteso % (max 1 anno),
        //         guadagno netto probabile in euro su 5.000, netto atteso in euro su 5.000]
        for (const [nm, quanti, filtro] of tipo === 'ETF' ? [['ETF azionari per guadagno netto probabile', 10, (r) => /^(equit|azion)/i.test(String(r.etfType || ''))], ['ETF (tutti) per guadagno netto probabile', 10, () => true]] : [['Azioni per guadagno netto probabile', 10, () => true]]) {
          const l2 = l.filter(filtro), prime = [];
          for (const [hh, lab] of PG_H) {
            const oo = l2.map((r) => [pgVal(r, hh), r]).filter((z) => typeof z[0] === 'number').sort((a, b) => b[0] - a[0]);
            oo.slice(0, quanti).forEach(([p, r], i) => { const z9 = probGuad(r, hh); prime.push([lab, i + 1 + '/' + oo.length, String(r.isin || r.id), String(r.name || '').slice(0, 40), p, z9.net, z9.v, raVal(r, Math.min(hh, 1)), Math.round(p * PG_CAP / 100), Math.round(z9.net * PG_CAP / 100)]); });
          }
          pgClass.push({ scheda: nm, orizzonte: PG_H.map((z) => z[1]).join(' · '), righe: l2.length, prime });
        }
        if (tipo === 'ETF' && !classifica.some((c) => /ETF \(elenco/i.test(c.scheda))) classifica.push({ scheda: 'ETF (elenco salvato)', orizzonte: SEL_H[selH].label, righe: ord.length, prime: ord.slice(0, 30).map(([, r], i) => voce(r, i + 1 + '/' + ord.length)) });
      }
      if (held) classifica.push({ scheda: 'Portafoglio', orizzonte: SEL_H[selH].label, righe: held.size, prime: miei });
      classifica.push(...pgClass);
    } catch (e) { add('Portafoglio e classifica salvata', 'warn', String((e && e.message) || e).slice(0, 150)); }
    if (prefRap) classifica.unshift({ scheda: 'Preferiti', prime: [prefRap] });
    const age = (Date.now() - (convMan.t || 0)) / 864e5;
    add('Dati a mano (titoli di Stato, inflazione)', age > 31 ? 'warn' : 'ok', 'BTP ' + convMan.btp + '%, inflazione ' + convMan.infl + '%, impostati ' + Math.floor(age) + ' giorni fa');
    const err = C.filter((c) => c[1] === 'err').length, warn = C.filter((c) => c[1] === 'warn').length;
    const rep = { t: Date.now(), ok: !err, err, warn, righe: rows, conv: nConv, tutti: n, secondi: Math.round((Date.now() - t0) / 100) / 10, orizzonte: selH, checks: C, observedMarketSamples: [...observedMarketSamples.values()], classifica: classifica.slice(0, 8) };
    try { localStorage.setItem('trsort.selftest', JSON.stringify(rep)); } catch (e) { /* spazio pieno */ }
    try { window.postMessage({ __trsortTest: rep }, location.origin); } catch (e) { /* bridge assente */ }
    return rep;
  }
  window.__trsortSelfTest = selfTest;
  // Dati degli ETF in un file locale (TR-Screener-Autorun\dati-etf.json) per controllare a parte netti, crescita e
  // convenienza (utente 8/12/2026). Solo dati di mercato e calcoli: niente portafoglio, niente accesso, niente Drive.
  // Esportazione esplicita: universo degli endpoint/cache, mai st.view o filtri della tabella.
  const COMPLETE_EXPORT_VERSION = 'complete-screener-export-2026-12-09.3';
  let completeExportBusy = false;
  const exportSnapshot = (x) => x === undefined ? null : JSON.parse(JSON.stringify(x, (k, v) => typeof v === 'number' && !Number.isFinite(v) ? null : v));
  const exportTry = (fn) => { try { return exportSnapshot(fn()); } catch (e) { return { exportError: String(e && e.message || e) }; } };
  async function cryptoExportCatalog() {
    await cryptoCacheReady;
    let catalog = cryptoCatalog, refreshError = null;
    const listed = new Map(cryptoRows);
    let from = 'cache';
    const fresh = c => c && c.complete && Array.isArray(c.isins) && c.isins.length === c.count &&
      Number.isFinite(c.t) && c.t <= Date.now() && Date.now() - c.t < 6 * 3600e3;
    if (!fresh(catalog)) {
      try {
        if (!ensureWs()) throw new Error('Connessione al catalogo TR non disponibile');
        const items = await cryptoFetchCatalog();
        for (const r of items) listed.set(r.isin, { ...listed.get(r.isin), ...r });
        catalog = { complete: true, isins: items.map(r => r.isin), count: items.length, t: Date.now() };
        from = 'endpoint';
      } catch (e) { refreshError = String(e && e.message || e); }
    }
    const ids = Array.isArray(catalog.isins) ? new Set(catalog.isins) : null;
    const rows = [...listed.values()].filter(r => typeof r.isin === 'string' && (!ids || ids.has(r.isin)));
    const completeEndpoint = fresh(catalog) && rows.length === catalog.count && ids.size === rows.length;
    return { rows, coverage: { source: 'Trade Republic neonSearch crypto IT', from, completeEndpoint,
      declaredCount: catalog.count, received: rows.length, retrievedAt: catalog.t || null, error: refreshError,
      quoteAndHistoryScope: 'Ultime osservazioni già ricevute dallo screener crypto. Mancanti o scadute: stima non disponibile.' } };
  }
  function cryptoExportRow(observation, capital, taxRate, calculatedAt) {
    const row = exportSnapshot(observation), pg = {}, indicators = {}, indicatorStatus = {};
    for (const [k, h, label] of [['1w',7/365.25,'7 giorni'],['1m',1/12,'1 mese'],['3m',.25,'3 mesi'],['6m',.5,'6 mesi'],['1y',1,'1 anno'],['3y',3,'3 anni'],['5y',5,'5 anni']]) {
      let z;
      try { z = cryptoForecast(row, h, capital, { taxRate, now: calculatedAt }); }
      catch (e) { z = {status:'error',reason:String(e && e.message || e)}; }
      const ok = z.status === 'conditional_uncalibrated', m = z.model;
      const item = { horizonYears:h, label, status:z.status, reason:z.reason || null };
      for (const key of ['meanNetEUR','meanNetPct','probabilityProfitPct','medianNetEUR','medianNetPct','p10NetEUR','p10NetPct','p90NetPct']) item[key] = ok ? z[key] : null;
      item.p90NetEUR = ok ? z.p90NetPct * capital / 100 : null;
      item.input = ok ? { grossMedian:m.grossMean * Math.exp(-m.sigma * m.sigma / 2), grossMean:m.grossMean,
        taxBasis:1, sigma:m.sigma, capital, taxRate:m.taxRate, spread:m.roundTripSpreadFraction, spreadObserved:true,
        quotedSpread:m.quotedMidSpreadFraction, buyFee:m.commissionBuy, sellFee:m.commissionSell,
        deductibleFees:m.feesDeductible, postTaxCost:m.postTaxCostFraction } : null;
      item.details = ok ? { volatilityPct:z.volatilityPct, maxDrawdownPct:z.maxDrawdownPct, source:z.source, modelJSON:JSON.stringify(m) } : null;
      pg[k] = item; indicators['pg'+k] = item.meanNetPct; indicatorStatus['pg'+k] = ok ? 'available' : z.status;
    }
    const book = row.quoteProvenance ? { bid: row.bid, ask: row.ask, bidAt: row.bidAt, askAt: row.askAt,
      retrievedAt: row.quoteRetrievedAt, exchange: row.quoteExchange, bidCurrency: row.bidCurrency,
      askCurrency: row.askCurrency, source: row.quoteProvenance.source,
      requestId: row.quoteProvenance.requestId,
      currencyEvidence: { bid: row.quoteProvenance.currencyEvidence?.bid,
        ask: row.quoteProvenance.currencyEvidence?.ask },
      qualityId: row.nativeBook?.qualityId ?? null,
      quality: row.nativeBook?.quality ?? null,
      marketOpen: row.nativeBook?.marketOpen ?? null,
      bidSize: row.nativeBook?.bidSize?.value ?? null,
      askSize: row.nativeBook?.askSize?.value ?? null,
      bidSizeField: row.nativeBook?.bidSize?.field ?? null,
      askSizeField: row.nativeBook?.askSize?.field ?? null,
      bidDepthEUR: row.nativeBook?.bidDepthEUR ?? null,
      askDepthEUR: row.nativeBook?.askDepthEUR ?? null } : null;
    return {isin:row.isin, assetType:'crypto', name:row.name || null, capitalEUR:capital, modelVersion:CRYPTO_MODEL_VERSION,
      predictiveValidation:'not_validated', calculatedAt, sourceNames:['Trade Republic neonSearch crypto IT','trsort-crypto'],
      quoteMarketTimestamp:row.quoteAt || null, quoteRetrievedAt:row.quoteRetrievedAt || null,
      performanceRetrievedAt:row.historyRetrievedAt || null, liveExecutableQuote:book,
      raw:row, indicators, indicatorStatus, pg};
  }
  // Values, composite sort keys and multi-part display components have different meanings.
  // Never publish an ordering penalty (e.g. -1e6 for 'evitare') as a financial percentage.
  function exportIndicatorRecord(c, r, evaluatedAt) {
    if (c.fmt === 'modelNetRisk') {
      const estimate = probGuad(r, c.h), value = estimate && estimate[c.field];
      const ok = Number.isFinite(value);
      return { value: ok ? value : null, status: ok ? 'conditional_uncalibrated' : 'missing', sortKey: null,
        details: { horizon: c.lbl, horizonYears: c.h, capitalEUR: PG_CAP, model: 'standard', field: c.field === 'v' ? 'probability_net_profit_pct' : 'p10_net_return_pct',
          calibrated: false, ...(ok ? {} : { reason: estimate && estimate.why || 'Dati insufficienti' }) } };
    }
    if (c.fmt === 'riaExpected' || c.fmt === 'livePrice') {
      const z = pgLiveScenario(r, c.h, evaluatedAt);
      return { value: z.available ? z.pricePerformancePct : null, status: z.available ? 'conditional_uncalibrated' : 'missing',
        sortKey: null, details: z.available ? { horizon: c.lbl, horizonYears: c.h, unit: c.unit, entryAsk: z.quote.ask,
          expectedPrice: z.quote.mid * z.model.priceOnlyGrossMean, quoteAt: z.quote.quoteAt, exchange: z.quote.exchange,
          currency: 'EUR', calculatedAt: z.model.calculatedAt, modelVersion: z.model.version, calibrated: false } : { horizon: c.lbl, reason: z.why } };
    }
    if (c.fmt === 'ria' && RIA_OBSERVED.has(c.min)) {
      const o = observedIntraday(r, c.min, evaluatedAt);
      const available = Number.isFinite(o.v);
      const sample = available ? o : o.delayed || o.lastVerified;
      const rankingUsesSample = c.id?.startsWith('pgObsRet') || c.id?.startsWith('rz') && riaObservationMode === 'verified';
      return { value: available ? o.v : rankingUsesSample && sample ? sample.v : null, status: available ? 'available' : o.delayed ? 'delayed_excluded_from_live' : sample ? 'last_verified_excluded_from_live' : 'missing', sortKey: null,
        details: sample ? { minutes: c.min, priceNow: sample.pNow, priceThen: sample.pThen, timeNow: sample.tNow, timeThen: sample.tThen,
          currency: sample.currency, exchange: sample.ex, source: sample.source, expiresAt: sample.expiresAt,
          ...(!available ? {delayedValuePct: sample.v, excludedFromLiveRanking: true, sourceStepMs:sample.sourceStepMs, maxAgeMs:sample.maxAgeMs, reason: o.why} : {}) } : { minutes: c.min, reason: o.why } };
    }
    const v = c.calc ? c.calc(r) : perfVal(r, c.key);
    const result = {
      value: v === undefined || v === null || typeof v === 'number' && !Number.isFinite(v) ? null : exportSnapshot(v),
      status: v === undefined ? 'loading_or_unavailable' : v === null ? 'missing' : typeof v === 'number' && !Number.isFinite(v) ? 'nonfinite' : 'available',
      sortKey: c.sortCalc ? exportTry(() => c.sortCalc(r)) : null,
      details: null
    };
    if (c.fmt === 'conv') {
      const x = convScore(r);
      result.details = x ? { score: x.sc, scoreMax: x.full, percentage: x.wpct, avoid: x.evita, judgement: x.giud, displayedText: convTxt(x), percentageMeaning: 'Indice di convenienza; non probabilità di guadagno né rendimento' } : null;
    } else if (c.fmt === 'gp') {
      const x = gp52(r);
      if (x && x.v !== null) {
        result.details = { displayedText: x.alMin ? 'al minimo' : String(x.v), atMinimum: x.alMin,
          exactRatio: x.giu > 0 ? x.su / x.giu : null, denominatorZero: x.giu === 0,
          displayCapped: !x.alMin && x.giu > 0 && x.su / x.giu > 999,
          atMinimumTolerancePct: 0.1, meaning: 'Rapporto (massimo 52S − prezzo)/(prezzo − minimo 52S); 999 è chiave convenzionale per al minimo o tetto visualizzato' };
        if (x.alMin) result.status = 'categorical_available';
      }
    } else if (c.fmt === 'rap') {
      const x = scenari(r, c.hz);
      result.details = x ? { moderateNetPct: x.mod, adverseNetPct: x.sfav, ratioTimes100: result.value,
        denominatorNearZero: x.mod > 0 && x.mod < 0.5,
        warning: x.mod > 0 && x.mod < 0.5 ? 'Rapporto sensibile: netto moderato inferiore a 0,5 punti percentuali' : null,
        meaning: 'Rapporto sfavorevole/moderato × 100, senza limite inferiore; non rendimento del capitale', capitalEUR: CAPITALE } : null;
    }
    return result;
  }
  async function exportCompleteScreener(button) {
    if (completeExportBusy) return null;
    completeExportBusy = true;
    const text = (s) => { if (button) { button.textContent = s; button.disabled = true; } };
    let response = null;
    try {
      text('Caricamento universo…');
      const requestedAt = Date.now(), capital = PG_CAP, errors = [], sourceRows = [], stockLoad = { requestedFilters: [], completeEndpoint: false };
      await Promise.all([loadSelList(), etfCPronto]);
      const stockId = raScreener() || [...selList.map].find(([, x]) => x.type === 'SCREENER')?.[0];
      if (stockId) {
        stockLoad.screenerId = stockId;
        stockLoad.url = API + '/' + stockId + '/items/query';
        try {
          const r = await fullStockResponse(stockId, stockLoad.url, [], ultimiHdr), j = await r.json();
          if (!Array.isArray(j.items) || j.cursor) throw new Error('risposta azioni incompleta');
          const cache = [...fullC].find(([key]) => key.startsWith(stockId + '|') && key.includes('|[]|'))?.[1];
          const retrievedAt = cache && cache.t || null;
          sourceRows.push({ name: 'stock_endpoint_unfiltered', type: 'stock', t: retrievedAt, rows: j.items });
          Object.assign(stockLoad, { completeEndpoint: true, receivedUnique: j.items.length, cursor: j.cursor, retrievedAt, brokerCatalogTotal: null });
        } catch (e) { errors.push('azioni: ' + String(e && e.message || e)); }
      } else errors.push('azioni: identificativo screener non disponibile');
      for (const a of astCache.filter((a) => !a.isUnmounted && (isSelEtf(a) || riaEtfIntera(a)))) {
        try { await loadAll(a); } catch (e) { errors.push('ETF: ' + String(e && e.message || e)); }
      }
      const observedEtfSources = [], observedEtfCoverage = [];
      for (const a of astCache.filter((a) => !a.isUnmounted && (isSelEtf(a) || riaEtfIntera(a)))) {
        const id = sid(a) || screenerIdOf(a), received = etfReceived.get(a), rows = baseRows(a) || [];
        const expected = total(a), currentIds = new Set(rows.filter((r) => r && (r.isin || r.id)).map((r) => String(r.isin || r.id)));
        observedEtfSources.push({ name: 'ETF.baseRows:' + id, type: 'ETF', t: null, rows });
        if (received) observedEtfSources.push({ name: 'ETF.receivedRaw:' + id, type: 'ETF', t: received.observedAt, rows: [...received.rows.values()] });
        observedEtfCoverage.push({ screenerId: id, expectedFromApp: expected, observedUnique: viviDi(a).size,
          capturedRawUnique: received ? received.rows.size : 0, mergedBaseUnique: currentIds.size,
          largestRawBatchRows: received ? received.largestBatchRows : null,
          largestRawBatchUnique: received ? received.largestBatchUnique : null,
          largestRawBatchWithoutId: received ? received.largestBatchWithoutId : null,
          observedAt: received ? received.observedAt : null,
          countGapUnexplained: expected > 0 ? Math.max(0, expected - viviDi(a).size) : null,
          reconciled: expected > 0 && !!received && received.rows.size === expected && viviDi(a).size === expected });
      }
      const etfLoad = { completeEndpoint: !!(etfC && etfC.complete === true && Array.isArray(etfC.allRows) && etfC.allRows.length === etfC.sourceReceived && etfC.sourceReceived >= etfC.sourceTotal),
        sourceTotal: etfC && etfC.sourceTotal, sourceReceived: etfC && etfC.sourceReceived, cacheVersion: etfC && etfC.v,
        retrievedAt: etfC && etfC.t, allRowsAvailable: !!(etfC && Array.isArray(etfC.allRows)), observed: observedEtfCoverage };
      if (observedEtfCoverage.some((x) => x.expectedFromApp > 0 && (!x.reconciled || x.expectedFromApp !== etfC?.sourceTotal))) etfLoad.completeEndpoint = false;
      if (!etfLoad.completeEndpoint) errors.push('ETF: copertura completa non verificata; inclusi tutti i record disponibili, senza escludere leva/short presenti in allRows');
      // Fonti meno recenti prima: ogni variante originale viene conservata, senza cancellazioni da campi null.
      const freshStock = sourceRows.splice(0);
      for (const [id, e] of selUniM) if (e && Array.isArray(e.items)) sourceRows.push({ name: 'selUniM:' + id, type: 'stock', t: e.t, filters: e.key, rows: e.items });
      for (const [key, e] of fullC) if (e && Array.isArray(e.items)) sourceRows.push({ name: 'fullC:' + key, type: 'stock', t: e.t, filters: key, rows: e.items });
      if (etfC) sourceRows.push({ name: etfLoad.allRowsAvailable ? 'etfC.allRows' : 'etfC.rows', type: 'ETF', t: etfC.t, rows: etfC.allRows || etfC.rows || [] });
      sourceRows.push(...observedEtfSources, ...freshStock);
      const byIsin = new Map(), sourceCounts = [];
      const add = (r, source) => {
        const key = r && (r.isin || (source.type === 'ETF' && ISIN_RE.test(String(r.id || '')) ? r.id : null));
        if (!key) return;
        const isin = String(key), prior = byIsin.get(isin), entry = prior || { isin, type: source.type, raw: {}, variants: [], sources: [] };
        const raw = exportSnapshot(r), encoded = JSON.stringify(raw);
        if (!entry.variants.some((v) => v.encoded === encoded)) entry.variants.push({ source: source.name, retrievedAt: source.t || null, raw, encoded });
        for (const k of Object.keys(raw)) if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '' && (!source.enrichOnly || entry.raw[k] === undefined || entry.raw[k] === null || entry.raw[k] === '')) entry.raw[k] = raw[k];
        if (!entry.sources.includes(source.name)) entry.sources.push(source.name);
        if (source.type === 'ETF') { entry.type = 'ETF'; etfSourceIds.add(isin); }
        byIsin.set(isin, entry);
      };
      for (const s of sourceRows) {
        sourceCounts.push({ source: s.name, rows: s.rows.length, retrievedAt: s.t || null, requestOrCacheKey: s.filters || null });
        for (const r of s.rows) add(r, s);
      }
      let rowMapIncluded = 0, rowMapUnclassified = 0;
      for (const r of rowByIsin.values()) {
        const known = r && byIsin.get(String(r.isin || r.id)), type = isEtfR(r) ? 'ETF' : known ? known.type : r && Object.keys(r).some((k) => k.startsWith('fundamental.')) ? 'stock' : null;
        if (type) { add(r, { name: 'rowByIsin', type, t: null, enrichOnly: true }); rowMapIncluded++; } else rowMapUnclassified++;
      }
      sourceCounts.push({ source: 'rowByIsin', rows: rowByIsin.size, included: rowMapIncluded, unclassifiedExcluded: rowMapUnclassified, retrievedAt: null });
      text('Verifica catalogo crypto…');
      const cryptoExport = await cryptoExportCatalog(), cryptoExportTax = cryptoTax;
      if (!cryptoExport.coverage.completeEndpoint) errors.push('Crypto: catalogo incompleto o scaduto; ' + (cryptoExport.coverage.error || 'conteggio non riconciliato'));
      sourceCounts.push({ source: cryptoExport.coverage.source, rows:cryptoExport.rows.length, retrievedAt:cryptoExport.coverage.retrievedAt });
      if (!byIsin.size && !cryptoExport.rows.length) throw new Error('Nessuno strumento disponibile per esportazione');
      const metadata = { version: COMPLETE_EXPORT_VERSION, requestedAt, snapshotStartedAt: Date.now(), capitalEUR: capital,
        scope: 'Azioni, ETF e crypto degli endpoint e delle cache osservabili. Copertura per fonte indicata nei conteggi.',
        cryptoLoad: cryptoExport.coverage, completeAvailableEndpoints: stockLoad.completeEndpoint && etfLoad.completeEndpoint && cryptoExport.coverage.completeEndpoint, completeGlobalBrokerCatalog: false,
        stockLoad, etfLoad, sourceCounts, errors, deduplication: 'ISIN; varianti originali conservate; cache prima, dati ETF ricevuti prima del merge e endpoint azioni dopo; rowByIsin completa solo campi mancanti. Timestamp osservazione non equivale a pubblicazione del singolo campo',
        selectionFiltersAppliedToExport: false, selection2StockDefaultMinTurnoverEUR: 10000,
        selectionState: astCache.filter((a) => isSelEtf(a) || isSelStockAst(a)).map((a) => ({ id: sid(a) || screenerIdOf(a), name: a.props.screener && a.props.screener.name, state: exportSnapshot(restore(a)), serverFilters: exportSnapshot(a.props.filters) })),
        model: { version: window.__trsortNetUi.version, calibrated: false, predictiveValidation: 'not_validated', validationScope: 'Controlli di aritmetica, dati e integrazione; nessuna prova di accuratezza predittiva PG', type: 'multifactor-mean plus conditional lognormal net payoff',
          assumptions: 'Stime non calibrate; fiscalita di scenario non verificata: ETF 26% senza quota white-list verificata; azioni dividendi 15% estero ipotizzato poi 26% sul netto frontiera (37.1%), paese/trattato ignoti, nessuna inferenza ISIN, nessun credito/rimborso. Dividendi e base fiscale deterministici. PG: bollo 0.2% annuo sui valori attesi alle scadenze annuali/finali, proporzionale per frazioni anno, costo post-imposte non deducibile pagato a parte senza disinvestimenti simulati. Commissioni acquisto/vendita 1 EUR ciascuna; costo roundtrip dello spread osservato s/(1+s/2), oppure 0.2% ipotizzato. Altri indicatori conservano modello/capitale originali quando previsto.',
          RA: exportSnapshot(RA), PG_H, sourceCode: { pgNetDistribution: String(pgNetDistribution), pgNormalCdf: String(pgNormalCdf), probGuad: String(probGuad), m2NetRaw: String(m2NetRaw), m2InRaw: String(m2InRaw), raRaw: String(raRaw), pgErr: String(pgErr), sigScen: String(sigScen) } },
        columns: PERF_COLS.map(({ id, label, key, h, fmt, unit, sortCalc }) => ({ id, label, key, h, fmt, unit, hasCompositeSortKey: !!sortCalc })),
        indicatorSemantics: { version: 2, values: 'Valori numerici visualizzati; expConv contiene ora la percentuale 0..100, non la chiave di ordinamento delle esportazioni precedenti', sortKeys: 'Chiavi composite e sentinelle solo in indicatorSortKeys, senza unità finanziaria; ordine legacy preservato', details: 'Componenti della cella in indicatorDetails; expDelta è un rapporto, non la perdita del capitale; raTgtR al minimo è categorical_available con valore numerico null' },
        units: { pgPercent: 'punti percentuali', pgProbability: '0..100 percento', pgEUR: 'euro sul capitale PG', raw: 'unità originali della fonte' },
        missing: 'null/missing/loading/error conservati; non sostituiti con zero', csv: 'UTF-8 BOM; separatore punto e virgola; decimali virgola; testo formula protetto; JSON lunghi suddivisi in celle da 28000 caratteri' };
      const righe = []; let yielded = performance.now();
      for (const entry of [...byIsin.values()].sort((a, b) => a.isin.localeCompare(b.isin))) {
        if (PG_CAP !== capital) throw new Error('Capitale cambiato durante esportazione: ripeti per ottenere un unico capitale coerente');
        const r = entry.raw, isin = entry.isin, calculatedAt = Date.now(), indicators = {}, indicatorStatus = {}, indicatorSortKeys = {}, indicatorDetails = {};
        for (const c of PERF_COLS) {
          try {
            const record = exportIndicatorRecord(c, r, calculatedAt);
            indicators[c.id] = record.value; indicatorStatus[c.id] = record.status;
            if (c.sortCalc) indicatorSortKeys[c.id] = record.sortKey;
            if (record.details !== null) indicatorDetails[c.id] = record.details;
          } catch (e) { indicators[c.id] = null; indicatorStatus[c.id] = 'error: ' + String(e && e.message || e); }
        }
        const dailyChange = dailyTickerEvidence(r, calculatedAt);
        indicators.trDailyTickerPct = dailyChange.valuePct;
        indicatorStatus.trDailyTickerPct = dailyChange.status;
        indicatorDetails.trDailyTickerPct = dailyChange;
        const x = exportTry(() => m2In(r)), ra = exportTry(() => { const e = raStima(r); return e ? { ...e, evaluatedTYears: [1, 2, 3, 4, 5].map((n) => typeof e.T === 'function' ? e.T(n) : null) } : e; });
        const pg = {};
        for (let k = 0; k < PG_H.length; k++) {
          const [h, label] = PG_H[k], key = ['1w', '1m', '3m', '1y', '3y', '5y'][k];
          try {
            const z = probGuad(r, h), n = m2Net(r, h), ok = z && Number.isFinite(z.g) && Number.isFinite(z.v);
            pg[key] = { horizonYears: h, label, status: ok ? 'conditional_uncalibrated' : z === undefined ? 'loading_or_unavailable' : 'missing', reason: ok ? null : z && z.why || n && n.why || 'input non disponibile',
              meanNetEUR: ok ? z.g * capital / 100 : null, meanNetPct: ok ? z.g : null, probabilityProfitPct: ok ? z.v : null,
              medianNetEUR: ok ? z.median * capital / 100 : null, medianNetPct: ok ? z.median : null,
              p10NetEUR: ok ? z.p10 * capital / 100 : null, p10NetPct: ok ? z.p10 : null, p90NetEUR: ok ? z.p90 * capital / 100 : null, p90NetPct: ok ? z.p90 : null,
              input: ok ? { grossMedian: n.pgGrossMean * Math.exp(-z.den * z.den / 2), grossMean: n.pgGrossMean, taxBasis: n.pgMeanTaxBasis, sigma: z.den, capital, taxRate: n.tGain, taxScenario: n.pgTaxScenario, spread: n.pgSpread, quotedSpread: n.pgQuotedSpread, spreadObserved: n.pgSpreadObserved, buyFee: 1, sellFee: 1, deductibleFees: !x.etf, postTaxCost: z.postTaxCost } : null,
              details: ok ? exportSnapshot(z) : null };
          } catch (e) { pg[key] = { horizonYears: h, label, status: 'error', reason: String(e && e.message || e) }; }
        }
        const tk = liveTk.get(isin), p = perf[isin];
        righe.push({ isin, assetType: entry.type, name: r.name || r['core.shortName'] || r['instrument.name'] || null, capitalEUR: capital, modelVersion: window.__trsortNetUi.version,
          predictiveValidation: 'not_validated', calculatedAt, sourceNames: entry.sources, quoteMarketTimestamp: tk && tk.tt || null, quoteRetrievedAt: tk && tk.t || null, performanceRetrievedAt: p && p.t || null,
          dailyChange, liveExecutableQuote: exportSnapshot(pgExecutableQuotes.get(isin)), liveMargin: exportSnapshot(pgLiveScenario(r, pgSelectedH(), calculatedAt)), livePricePerformance: Object.fromEntries([7/365.25,1/12,.25,1,3].map(h => [h, exportSnapshot(pgLiveScenario(r,h,calculatedAt))])), dataQuality: qualityFlags(r), historicalPerformanceStatus: Object.fromEntries(['y3', 'y5'].map((key) => [key, historyQuarantine(r, key, p, trC[isin]) || 'not_rejected_by_history_guard'])),
          raw: r, rawVariants: entry.variants.map(({ source, retrievedAt, raw }) => ({ source, retrievedAt, raw })), indicators, indicatorStatus, indicatorSortKeys, indicatorDetails, pg,
          inputs: { m2In: x, ra, perf: exportSnapshot(p), liveQuote: exportSnapshot(tk), trend: exportSnapshot(trC[isin]), etfHistory: exportSnapshot(etfH[isin]), etfLookthrough: exportSnapshot(etfLtC[isin]), external: exportSnapshot(estC[isin]), analysts: exportSnapshot(fwdC[isin]) } });
        if (performance.now() - yielded > 20) { text('Calcolo CSV ' + righe.length + '/' + byIsin.size + '…'); await respiro(); yielded = performance.now(); }
      }
      const collisionIndices = new Map(righe.map((r,i) => [r.isin,i]));
      for (const row of cryptoExport.rows) {
        if (PG_CAP !== capital || cryptoTax !== cryptoExportTax) throw new Error('Capitale o fiscalità cambiati durante esportazione');
        const result = cryptoExportRow(row, capital, cryptoExportTax, Date.now());
        if (collisionIndices.has(row.isin)) {
          const index = collisionIndices.get(row.isin), other = righe[index];
          result.alternateReportedAsset = [other];
          errors.push('Identità in più cataloghi per ' + row.isin + ': conservate entrambe le rappresentazioni');
          righe[index] = result;
        } else righe.push(result);
        if (performance.now() - yielded > 20) { await respiro(); yielded = performance.now(); }
      }
      metadata.snapshotFinishedAt = Date.now(); metadata.uniqueISIN = righe.length;
      metadata.countsByType = righe.reduce((a, r) => { a[r.assetType] = (a[r.assetType] || 0) + 1; return a; }, {});
      try { metadata.model.sourceCodeSHA256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(metadata.model.sourceCode))))).map((b) => b.toString(16).padStart(2, '0')).join(''); } catch (e) { metadata.model.sourceCodeSHA256 = null; }
      const id = 'exp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
      text('Salvataggio CSV…');
      response = await new Promise((resolve, reject) => {
        let timer = null;
        const armTimeout = () => {
          clearTimeout(timer);
          timer = setTimeout(() => { removeEventListener('message', receive); reject(new Error('Host locale: nessuna conferma o avanzamento da 10 minuti; controlla la cartella esportazioni prima di ripetere')); }, 600000);
        };
        const receive = (ev) => {
          const d = ev.data && ev.data.__trsortDatiR;
          if (ev.source !== window || ev.origin !== location.origin || !d || d.id !== id) return;
          if (d.progress) {
            armTimeout();
            if (d.progress.phase === 'finish') text('Creazione CSV/JSON…');
            else if (Number.isInteger(d.progress.rows) && d.progress.rows >= 0) text('Salvataggio CSV ' + d.progress.rows + '/' + righe.length + '…');
            return;
          }
          if (!d.r || typeof d.r.ok !== 'boolean') return;
          clearTimeout(timer); removeEventListener('message', receive); resolve(d.r);
        };
        addEventListener('message', receive);
        armTimeout();
        window.postMessage({ __trsortDati: { kind: 'complete-screener-export', id, metadata, righe } }, location.origin);
      });
      if (!response || !response.ok) throw new Error(response && response.err || 'Salvataggio non confermato');
      if (button) { button.textContent = 'CSV salvato · ' + response.righe; button.title = response.csvPath + '\n' + response.jsonPath + '\n' + (metadata.completeAvailableEndpoints ? 'Endpoint disponibili caricati per intero; catalogo globale non certificato.' : 'COPERTURA PARZIALE: consulta metadata/errori nel file.'); }
      window.__trsortLastCompleteExport = response;
      return response;
    } catch (e) {
      const err = String(e && e.message || e);
      if (button) { button.textContent = 'CSV: riprova'; button.title = err; }
      window.__trsortLastCompleteExport = { ok: false, err };
      return { ok: false, err };
    } finally { completeExportBusy = false; if (button) button.disabled = false; }
  }
  window.__trsortEsportaCompleto = () => exportCompleteScreener(document.querySelector('[data-complete-export]'));

  let expT = 0;
  async function esportaEtf() {
    if (Date.now() - expT < 25 * 60e3 || /iPhone|iPad|Android/i.test(navigator.userAgent) || !etfCUso()) return 0;
    expT = Date.now();
    const validi = etfC.rows.filter((r) => m2EtfOk(r, selH)), righe = [];
    if (validi.length >= etfSecN) m2EtfSec(validi);
    const corte = (n) => (n && n.P ? n.P.map(([k, v]) => [String(k).slice(0, 70), v]) : null);
    let pezzo = performance.now();
    for (const r of etfC.rows) {
      const id = String(r.isin || r.id);
      try {
        const n = [0.5, 1, 3, 5].map((h) => m2Net(r, h)), es = raStima(r) || {}, cs = convScore(r);
        righe.push({ r, valido: etfStatic(r), perf: perf[id] || null, trend: trC[id] || null, lt: etfLtC[id] || null, etfH: etfH[id] || null,
          netto: n.map((x) => (x ? x.net : null)), voci1: corte(n[1]), voci5: corte(n[3]), rialzo: es.Tot === undefined ? null : es.Tot, conv: cs ? [cs.sc, cs.wpct, !!cs.evita] : null });
      } catch (e) { righe.push({ r: { isin: id, name: r.name }, errore: String((e && e.message) || e).slice(0, 100) }); }
      if (performance.now() - pezzo > 12) { await respiro(); pezzo = performance.now(); }
    }
    window.postMessage({ __trsortDati: { t: Date.now(), orizzonte: selH, elencoDel: etfC.t, aMano: convMan, righe } }, location.origin);
    return righe.length;
  }
  window.__trsortEsporta = () => { expT = 0; return esportaEtf(); };
  // anche senza accesso: l'elenco e i valori sono salvati nel browser
  setTimeout(() => { etfCPronto.then(() => esportaEtf()).catch(() => { /* al prossimo giro di verifica */ }); }, 45e3);
  /* ---------- PREFERITI OSSERVATI (richiesta 9/12/2026) ----------
     Regola unica: variazione giornaliera nativa strettamente >1%. Nessuna stima
     prospettica decide la membership. Le voci preesistenti restano manuali.
     Il registro di ownership richiede POST riuscita E successiva GET ufficiale.
     Se l'esito è incerto, la voce non potrà mai essere rimossa automaticamente. */
  const WL_API = 'https://api.traderepublic.com/api-gateway/watchlists/api/v2/watchlists';
  const PREF = { scrive: true, toglie: true, ogni: 60 * 60e3, snapshotEvery: 60e3 };
  let prefAttested = null, prefBusy = false, prefSnapshotBusy = false, prefQuoteBusy = false, prefUlt = 0, prefRap = null;
  let prefCatalog = { rows: new Map(), coverage: {}, at: 0 }, prefLastSnapshot = null, prefSnapshotSequence = 0, prefAuthBlocked = false;
  const prefEmitterId = Math.random().toString(36).slice(2);
  function prefLeggi(k, vuoto) { try { const v = JSON.parse(localStorage.getItem(k)); return v === null ? vuoto : v; } catch (_) { return vuoto; } }
  function prefScrivi(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (_) { return false; } }
  function prefSessionOK() { return !/^\/login(?:\/|$)/.test(location.pathname) && !!ws && ws.readyState === 1; }
  let prefPanelEpoch = 0, prefCatalogLoad = null;
  function prefClearSession() { prefAttested = null; prefLastSnapshot = null; prefPanelEpoch++; }
  // An authenticated list response can lack its pagination contract. We may
  // still report individual members whose identity is visible in the official
  // widget. This function is not used by the importer or the ownership ledger.
  // The exact native card is allowed outside the viewport: the 20-item
  // watchlist may scroll horizontally or vertically in its own container.
  // The generic-region fallback retains its stricter hit-test below.
  function prefPanelInspect() {
    const status={version:'5.4.13',mode:null,pageHidden:document.hidden,cardNodes:0,renderedCards:0,exactTitles:0,
      memberCandidates:0,members:0,stage:'start'};
    const done=(stage,sample=null)=>({status:{...status,stage},sample});
    if (!prefSessionOK() || prefAuthBlocked) return done('session_unavailable');
    if (location.origin !== 'https://app.traderepublic.com' ||
        !/^\/boards\/[A-Za-z0-9_-]+\/?$/.test(location.pathname)) return done('board_inactive');
    const named=value=>/^\s*(preferiti|favou?rites?)\s*$/i.test(value || '');
    const regions='.widgetContainer__content,section,[role="region"],[role="group"],[role="list"],[role="table"],[role="grid"]';
    const headings='h1,h2,h3,h4,h5,h6,header,[role="heading"]';
    const rendered=e=>{
      if (!e?.isConnected || !e.getClientRects().length || e.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
      const rect=e.getBoundingClientRect();
      if (!(rect.width>0 && rect.height>0)) return false;
      for(let node=e;node?.nodeType===1;node=node.parentElement){
        const style=getComputedStyle(node);
        if (style.display==='none' || style.visibility!=='visible' || Number(style.opacity)===0) return false;
      }
      return true;
    };
    const visible=e=>{
      if (!e?.getClientRects().length || e.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
      const style=getComputedStyle(e);
      if (style.visibility!=='visible' || style.display==='none' || Number(style.opacity)===0) return false;
      const b=e.getBoundingClientRect();
      const left=Math.max(0,b.left),right=Math.min(innerWidth,b.right);
      const top=Math.max(0,b.top),bottom=Math.min(innerHeight,b.bottom);
      if (left>=right || top>=bottom) return false;
      const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
      return hit && e.contains(hit);
    };
    const exactLabel=e=>named(e.getAttribute('aria-label')) ||
      named((e.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id=>document.getElementById(id)?.innerText || '').join(' '));
    const nativeCards=[...document.querySelectorAll('.widget-container.widget-container--has-flush.widgetWatchlist')];
    status.cardNodes=nativeCards.length;
    let panels,shown;
    if(nativeCards.length){
      status.mode='native';
      const active=nativeCards.filter(rendered);
      status.renderedCards=active.length;
      if(active.length!==1) return done(active.length?'ambiguous_native_cards':'native_card_not_rendered');
      const titles=[...active[0].querySelectorAll('h1.typography.widgetTitle')].filter(e=>rendered(e) && named(e.innerText));
      status.exactTitles=titles.length;
      if(titles.length!==1) return done('native_title_not_exact');
      panels=active;shown=rendered;
    }else{
      status.mode='generic';
      // A hidden board can only use the exact, rendered native watchlist card.
      if(document.hidden)return done('generic_panel_hidden');
      const matches=[...document.querySelectorAll(regions)].filter(e=>visible(e) && (exactLabel(e) ||
        [...e.querySelectorAll(headings)].some(h=>h.closest(regions)===e && visible(h) && named(h.innerText))));
      panels=matches.filter(e=>!matches.some(other=>other!==e && e.contains(other)));
      if(panels.length!==1) return done(panels.length?'ambiguous_generic_panels':'generic_panel_not_found');
      shown=visible;
    }
    const panel=panels[0];
    if(panel.querySelector('input[type="password"],input[type="tel"],.widgetScreener,.brokeragePortfolioView') ||
       [...panel.querySelectorAll(headings)].some(h=>shown(h) && /^\s*(portafoglio|screener|saldo|ordini|conto titoli|portfolio|balance|orders)\s*$/i.test(h.innerText)))
      return done('forbidden_widget');
    const members=new Map(),validIsin=s=>/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(s || '');
    const candidates=[...panel.querySelectorAll('[data-isin],a[href]')];
    status.memberCandidates=candidates.length;
    for(const e of candidates){
      if(!shown(e))continue;
      const link=e.closest('a[href]');
      let linked=null;
      if(link){
        const url=new URL(link.href,location.origin);
        if(url.origin!==location.origin)continue;
        linked=url.pathname.split('/').filter(Boolean).at(-1);
      }
      const explicit=e.getAttribute('data-isin'),isin=explicit || linked;
      if(!validIsin(isin) || validIsin(linked) && explicit && explicit!==linked)continue;
      const name=(e.getAttribute('aria-label') || link?.getAttribute('aria-label') || e.innerText || '').split('\n')[0].trim();
      members.set(isin,{isin,name:name || isin});
    }
    status.members=members.size;
    if(!members.size)return done('no_rendered_members');
    return done('visible_sample',{id:'panel-'+prefEmitterId+'-'+prefPanelEpoch,nome:'Preferiti',visibleSample:true,completa:false,
      items:[...members.values()],total:null,pages:null,checkedAt:Date.now()});
  }
  function prefVisiblePanel() { return prefPanelInspect().sample; }
  // Counts and decision stage only: no ISIN, list ID or account data.
  window.__trsortPrefPanelStatus=()=>prefPanelInspect().status;
  async function prefListForObservation() {
    try { return await prefLista(); }
    catch (error) {
      // Only a successful authenticated HTTP read with a recognized list
      // shape can attach the visible panel to the current session.
      if (error.code !== 'favorites_membership_unattested') throw error;
      const sample = prefVisiblePanel();
      if (!sample) throw error;
      return sample;
    }
  }
  async function wlReq(path, method, body) {
    if (!prefSessionOK()) { prefClearSession(); throw new Error('Preferiti: accesso richiesto'); }
    const hd = new Headers(wlHdr || ultimiHdr || {});
    if (body) hd.set('content-type', 'application/json'); else hd.delete('content-type');
    const r = await nativeFetch.call(window, WL_API + path, { method: method || 'GET', credentials: 'include', headers: hd, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) {
      if ([401,403].includes(r.status)) { prefAuthBlocked = true; prefClearSession(); }
      const e = new Error('Preferiti ' + (method || 'GET') + ' HTTP ' + r.status); e.stato = r.status;
      try { e.corpo = String(await r.text()).slice(0, 160); } catch (_) { /* empty response */ }
      throw e;
    }
    if (!prefSessionOK()) throw new Error('Sessione cambiata durante la lettura dei Preferiti');
    prefAuthBlocked = false; // authenticated native response; a socket outage alone is not an auth failure
    if (method && method !== 'GET') return null;
    const data = await r.json();
    // Only server-supplied continuation URLs are followed. Opaque cursor-only
    // schemas are deliberately rejected until their native protocol is observed.
    const link = r.headers?.get?.('link');
    if (link && data && !Array.isArray(data)) {
      const next = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(link);
      if (next) Object.defineProperty(data, '__nativeNextURL', {value:next[1], enumerable:false});
    }
    return data;
  }
  function prefNextPath(page, path) {
    const native = page && (page.__nativeNextURL || page.links?.next || page._links?.next || page.next);
    const value = typeof native === 'string' ? native : native?.href;
    if (!value) return null;
    const current = new URL(WL_API + path), next = new URL(value, current);
    if (next.origin !== current.origin || next.pathname !== current.pathname || next.username || next.password || next.hash)
      throw new Error('Paginazione Preferiti: destinazione non corrispondente all’endpoint ufficiale');
    return next.pathname.slice(new URL(WL_API).pathname.length) + next.search;
  }
  async function prefPages(path, listRoot = false) {
    const rows = new Map(), visited = new Set(); let declared = null, complete = false, pages = 0;
    while (path !== null) {
      if (visited.has(path)) throw new Error('Paginazione Preferiti ripetuta');
      visited.add(path);
      const page = await wlReq(path); pages++;
      const items = Array.isArray(page) && listRoot ? page : page?.items || (listRoot ? page?.data : null);
      if (!Array.isArray(items)) throw new Error('Formato elenco Preferiti non verificato');
      const total = page?.total;
      if (total !== undefined && total !== null) {
        if (!Number.isSafeInteger(Number(total)) || Number(total) < 0 || declared !== null && declared !== Number(total))
          throw new Error('Conteggio Preferiti incoerente durante paginazione');
        declared = Number(total);
      }
      for (const item of items) {
        const id = item && String(listRoot ? item.id || '' : item.isin || '');
        if (!id || !listRoot && !/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(id)) throw new Error('Identità non leggibile nei Preferiti');
        if (rows.has(id)) throw new Error('Elemento duplicato durante paginazione Preferiti');
        rows.set(id, item);
      }
      const next = prefNextPath(page, path);
      if (next) { path = next; continue; }
      const opaque = page && (page.cursor || page.nextCursor || page.nextPageToken || page.hasNext === true || page.hasMore === true);
      if (opaque || declared !== null && rows.size !== declared) throw new Error('Preferiti incompleti: continuazione nativa non verificata');
      complete = declared !== null && rows.size === declared || listRoot && Array.isArray(page) ||
        page?.hasNext === false || page?.hasMore === false || Object.prototype.hasOwnProperty.call(page || {}, 'cursor') && page.cursor === null;
      if (!complete) throw Object.assign(new Error('Preferiti: fine paginazione non attestata'), {code:'favorites_membership_unattested'});
      path = null;
    }
    return { rows: [...rows.values()], total:declared, complete, pages, checkedAt:Date.now() };
  }
  async function prefLista() {
    const lists = await prefPages('', true);
    const manual = lists.rows.filter(x => x.type === 'MANUAL' && !(x.rank < 0));
    const exact = manual.filter(x => /^\s*(preferiti|favou?rites?)\s*$/i.test(String(x.name || '')));
    const previous = prefAttested && manual.find(x => String(x.id) === prefAttested.id);
    if (prefAttested && !previous) prefClearSession();
    const list = previous || (exact.length === 1 ? exact[0] : null);
    if (!list) throw new Error(exact.length > 1 ? 'Più elenchi Preferiti: identità ambigua' : 'Elenco nativo Preferiti non identificato');
    const id = String(list.id);
    if (!/^[A-Za-z0-9-]+$/.test(id)) throw new Error('Identificativo Preferiti non valido');
    const page = await prefPages('/' + id + '/items?pageSize=1000');
    prefAttested = {id, name:String(list.name || ''), at:page.checkedAt};
    return {id, nome:prefAttested.name, items:page.rows, completa:page.complete, checkedAt:page.checkedAt, total:page.total, pages:page.pages};
  }
  function prefAboveOne(d, now = Date.now()) {
    if (!d || d.status !== 'fresh' || d.source !== 'Trade Republic ticker.last / ticker.pre' ||
        !d.exchange || !/^[A-Z]{3}$/.test(d.currency || '') || !Number.isSafeInteger(d.tradeAt) || !Number.isSafeInteger(d.receivedAt) || d.tradeAt > d.receivedAt || d.receivedAt > now ||
        now - d.tradeAt > 120000 || berGiorno(d.tradeAt) !== berGiorno(now)) return null;
    const dec = x => {
      const s=String(x).trim(); if(s.length>80)return null;
      const m=/^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(s); if(!m)return null;
      const scale=(m[2]||'').length-Number(m[3]||0); if(!Number.isSafeInteger(scale)||Math.abs(scale)>40)return null;
      let n=BigInt(m[1]+(m[2]||'')), den=1n;
      if(scale>=0)den=10n**BigInt(scale);else n*=10n**BigInt(-scale);
      return n>0n && Number.isFinite(Number(s)) ? [n,den] : null;
    };
    if (d.lastPriceDecimal != null && Number(d.lastPriceDecimal)!==Number(d.lastPrice) ||
        d.previousCloseDecimal != null && Number(d.previousCloseDecimal)!==Number(d.previousClose)) return null;
    const a=dec(d.lastPriceDecimal ?? d.lastPrice), b=dec(d.previousCloseDecimal ?? d.previousClose);
    if (!a || !b) return null;
    return a[0] * 100n * b[1] > b[0] * 101n * a[1];
  }
  function prefLedger(list) {
    const key = 'trsort.pref.observed.v1.' + list.id;
    let ledger = prefLeggi(key, null);
    if (!ledger || ledger.schema !== 1 || ledger.listId !== list.id || typeof ledger.entries !== 'object')
      ledger = {schema:1,listId:list.id,createdAt:Date.now(),entries:{}};
    const present = new Set(list.items.map(x => String(x.isin)));
    for (const [isin, item] of Object.entries(ledger.entries)) {
      const owned = item && item.state === 'automated' && item.beforeAbsent === true &&
        Number.isSafeInteger(item.acknowledgedAt) && Number.isSafeInteger(item.confirmedAt) &&
        item.acknowledgedAt <= item.confirmedAt && item.confirmedAt <= list.checkedAt;
      if (!item || item.state === 'automated' && !owned) { ledger.entries[isin] = {state:present.has(isin)?'protected':'uncertain',at:list.checkedAt}; continue; }
      if (item.state === 'automated' && !present.has(isin)) ledger.entries[isin] = {state:'user_removed',at:list.checkedAt};
      else if (item.state === 'user_removed' && present.has(isin)) ledger.entries[isin] = {state:'protected',at:list.checkedAt};
      else if (item.state === 'pending') ledger.entries[isin] = {...item,state:'uncertain'};
    }
    for (const isin of present) if (!ledger.entries[isin] || ledger.entries[isin].state === 'auto_removed')
      ledger.entries[isin] = {state:'protected',at:list.checkedAt};
    if (!prefScrivi(key,ledger)) throw new Error('Memoria Preferiti non disponibile: modifiche sospese');
    return {key,ledger};
  }
  function prefAssetClass(row, catalogClass) {
    const explicit = [row?.assetType,row?.instrumentType,row?.productType,row?.etfType].filter(x => typeof x === 'string').map(x => x.toUpperCase());
    for (const c of ['ETC','ETN','CERTIFICATE','DERIVATIVE']) if (explicit.includes(c)) return c;
    const known = typeof algRecords !== 'undefined' && algRecords.get(String(row?.isin || row?.id || ''));
    if (['ETC','ETN'].includes(known?.excludedAssetClass)) return known.excludedAssetClass;
    return catalogClass || 'unknown';
  }
  async function prefInventory() {
    const rows = new Map(), coverage = {completeGlobalBrokerCatalog:false, sources:[], errors:[]};
    const add = (r, cls, source) => { const isin=String(r?.isin || r?.id || ''); if (/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin))
      rows.set(isin,{isin,name:String(r.name || r['core.shortName'] || isin).slice(0,180),assetClass:prefAssetClass(r,cls),classSource:source,row:r}); };
    await Promise.all([loadSelList(),etfCPronto]);
    const id = raScreener();
    if (id) {
      try {
        const result=await fullStockResponse(id,API+'/'+id+'/items/query',[],ultimiHdr), page=await result.json();
        if (!Array.isArray(page.items) || page.cursor) throw new Error('Endpoint azioni incompleto');
        for (const r of page.items) add(r,'stock','Trade Republic stock screener, unfiltered');
        coverage.sources.push({assetClass:'stock',source:'Trade Republic stock screener, unfiltered',received:page.items.length,completeEndpoint:true,brokerCatalogTotal:null,checkedAt:Date.now()});
      } catch(e) { coverage.errors.push('Azioni: '+String(e.message || e)); }
    } else coverage.errors.push('Azioni: screener non identificato');
    const etfs=etfC && (etfC.allRows || etfC.rows) || [];
    for (const r of etfs) add(r,'ETF','Trade Republic ETF screener');
    coverage.sources.push({assetClass:'ETF',source:'Trade Republic ETF screener',received:etfs.length,declaredTotal:etfC?.sourceTotal ?? null,
      completeEndpoint:!!(etfC?.complete && etfC?.allRows && etfC.allRows.length===etfC.sourceReceived && etfC.sourceReceived===etfC.sourceTotal),checkedAt:etfC?.t ?? null});
    try { const c=await cryptoExportCatalog(); for(const r of c.rows) add(r,'crypto',c.coverage.source); coverage.sources.push({...c.coverage,assetClass:'crypto',dailyEvidence:'missing: native daily/24h reference not validated'}); }
    catch(e) { coverage.errors.push('Crypto: '+String(e.message || e)); }
    prefCatalog={rows,coverage,at:Date.now()}; return prefCatalog;
  }
  async function prefRefreshTicker(item) {
    if (!prefSessionOK() || item.assetClass === 'crypto') return;
    const isin=item.isin, known=pgQuoteMetadata.get(isin), old=dailyTickerRecords.get(isin);
    let home=known?.payload || null, exchange=old?.exchange || home?.exchangeId;
    if (!exchange || !home || Date.now()-(known?.t || 0)>3600e3) {
      const h=await q({type:'homeInstrumentExchange',id:isin},5000);
      if (h?.exchangeId) { home={exchangeId:h.exchangeId,currencyId:h.currencyId,currency:h.currency}; exchange=h.exchangeId; pgQuoteMetadata.set(isin,{t:Date.now(),payload:home}); }
    }
    if (!exchange) return;
    const ticker=await q({type:'ticker',id:isin+'.'+exchange},5000), receivedAt=Date.now();
    if (!ticker || !prefSessionOK()) return;
    captureDailyTicker(isin,ticker,exchange,receivedAt,home?.exchangeId===exchange?home:null);
    recordObservedTick(isin,ticker,exchange,receivedAt);
  }
  function prefObservations(isin, now) {
    const s=observedTicks.get(isin); if(!s) return [];
    const d=dailyTickerEvidence({isin},now), end=Number.isSafeInteger(d.tradeAt)?d.tradeAt:now, target=end-30*60e3;
    const selected=new Set(), before=regCerca(s.times,target), latest=regCerca(s.times,now);
    if(before>=0 && target-s.times[before]<=90000)selected.add(before);
    if(latest>=0 && now-s.times[latest]<=120000)selected.add(latest);
    const out=[];
    for(const i of [...selected].sort((a,b)=>a-b)) if(s.times[i]<=now && Number.isSafeInteger(s.receivedTimes?.[i]) && s.receivedTimes[i]<=now)
      out.push({time:s.times[i],price:s.prices[i],receivedAt:s.receivedTimes[i],exchange:s.ex,currency:s.currency,source:'Trade Republic ticker.last',basis:'last_trade'});
    return out;
  }
  function prefPublish(list, error) {
    const now=Date.now(), instruments=[];
    if(prefLastSnapshot?.capturedAt===now)return prefLastSnapshot; // never manufacture a later timestamp
    if(list) for(const member of list.items) {
      const isin=String(member.isin), known=prefCatalog.rows.get(isin), row=known?.row || {isin};
      instruments.push({isin,name:known?.name || String(member['core.shortName'] || member.name || isin),assetClass:known?.assetClass || 'unknown',classSource:known?.classSource || null,
        daily:dailyTickerEvidence(row,now),observations:prefObservations(isin,now)});
    }
    const snapshot={schema:1,id:'fav-'+now+'-'+(++prefSnapshotSequence)+'-'+prefEmitterId,kind:'favorites-observed-snapshot',capturedAt:now,source:list?.visibleSample?'Trade Republic visible Favorites panel':'Trade Republic authenticated watchlist API v2',sourcePath:location.pathname,
      status:list?'verified':'blocked',sourceStatus:list?'available':(/^\/login(?:\/|$)/.test(location.pathname)||prefAuthBlocked?'blocked_auth':'source_unavailable'),reason:error || null,
      favoritesSource:list?{listId:list.id,listName:list.nome,items:list.items.map(x=>String(x.isin)),checkedAt:list.checkedAt,statusVerified:true,authenticated:true,identityVerified:true,identityBasis:list.visibleSample?'visible instrument identities in a labelled native Favorites panel':'exact native name or ID attested in current session',complete:list.completa,total:list.total,pages:list.pages}:null,
      coverage:{...prefCatalog.coverage,catalogCheckedAt:prefCatalog.at || null,members:instruments.length,freshDaily:instruments.filter(x=>x.daily.status==='fresh').length,
        staleDaily:instruments.filter(x=>x.daily.status==='stale').length,missingDaily:instruments.filter(x=>x.daily.status==='missing').length,priceBasis:'Observed native last trades; no inferred legacy register currency or receipt timestamps'},
      importStatus:prefRap,instruments};
    prefLastSnapshot=snapshot;
    try { window.postMessage({__trsortFavorites:snapshot},location.origin); } catch(_) { /* navigation */ }
    return snapshot;
  }
  async function prefRefreshMembers(list) {
    if(prefQuoteBusy)return;
    prefQuoteBusy=true;
    try {
      if (list.visibleSample && (!prefCatalog.at || Date.now()-prefCatalog.at>=PREF.ogni)) {
        if (!prefCatalogLoad) prefCatalogLoad = prefInventory().finally(()=>{prefCatalogLoad=null;});
        await prefCatalogLoad;
      }
      let cursor=0;
      const work=async()=>{while(cursor<list.items.length && prefSessionOK()){
        const member=list.items[cursor++], item=prefCatalog.rows.get(String(member.isin)) || {isin:String(member.isin),assetClass:'unknown'};
        try{await prefRefreshTicker(item);}catch(_){/* missing remains missing */} await sleep(50);
      }};
      await Promise.all([work(),work(),work()]);
      // A slow ticker batch must not delay the separate minute-by-minute GET.
      // The final receipt also has its own actual membership observation time.
      if(prefSessionOK())prefPublish(await prefListForObservation());
    } catch(e) { prefPublish(null,String(e.message || e)); }
    finally {prefQuoteBusy=false;}
  }
  async function prefSnapshot() {
    if(prefSnapshotBusy || !isLeader || /iPhone|iPad|Android/i.test(navigator.userAgent)) return;
    prefSnapshotBusy=true;
    try {
      if(!prefSessionOK()) { prefClearSession(); prefPublish(null,'Accesso richiesto o connessione nativa non disponibile'); return; }
      const list=await prefListForObservation(); prefPublish(list);
      // Quote acquisition continues independently; all missing/stale records keep
      // their real timestamps in the next membership receipt.
      prefRefreshMembers(list).catch(()=>{prefQuoteBusy=false;});
    } catch(e) { prefPublish(null,String(e.message || e)); }
    finally {prefSnapshotBusy=false;}
  }
  async function prefUnGiro() {
    const startedAt=Date.now(), list=await prefLista();
    const last=prefLeggi('trsort.pref.observed.last.'+list.id,0);
    if(startedAt-last<PREF.ogni) return false;
    const {key,ledger}=prefLedger(list), present=new Set(list.items.map(x=>String(x.isin)));
    const inventory=await prefInventory(), report={startedAt,finishedAt:null,listId:list.id,rule:'daily_native_strictly_above_1_percent',scanned:0,planned:inventory.rows.size,added:0,removed:0,missing:0,uncertain:0,errors:[],complete:false};
    prefRap=report;
    if(!prefScrivi('trsort.pref.observed.last.'+list.id,startedAt)) throw new Error('Impossibile salvare ciclo Preferiti');
    let cursor=0, stopped=false, writing=Promise.resolve(); const catalog=[...inventory.rows.values()];
    const save=()=>{if(!prefScrivi(key,ledger)){stopped=true;throw new Error('Memoria ownership non disponibile');}};
    const mutate=async(item)=>{
      if(stopped || !prefSessionOK() || prefAttested?.id!==list.id) return;
      const above=prefAboveOne(dailyTickerEvidence(item.row),Date.now());
      if(above===null){report.missing++;return;}
      const entry=ledger.entries[item.isin], state=entry?.state;
      const add=above && !present.has(item.isin) && !['protected','pending','uncertain','user_removed'].includes(state);
      const remove=!above && present.has(item.isin) && state==='automated';
      if(!add && !remove)return;
      // Re-read official membership immediately before any write. Manual changes
      // found here override our plan; a changed list can never inherit a DELETE.
      const before=await prefLista(); if(before.id!==list.id)throw new Error('Elenco Preferiti cambiato');
      const isPresent=before.items.some(x=>x.isin===item.isin);
      if(add && isPresent){present.add(item.isin);ledger.entries[item.isin]={state:'protected',at:before.checkedAt};save();return;}
      if(remove && !isPresent){present.delete(item.isin);ledger.entries[item.isin]={state:'user_removed',at:before.checkedAt};save();return;}
      if(prefAboveOne(dailyTickerEvidence(item.row),Date.now())!==above)return;
      ledger.entries[item.isin]={state:'pending',operation:add?'add':'remove',beforeAbsent:!isPresent,at:Date.now()};save();
      try{
        await wlReq('/'+list.id+'/items'+(add?'':'/'+item.isin),add?'POST':'DELETE',add?{instrument_id:item.isin,item_rank:-1}:null);
        const acknowledgedAt=Date.now(), after=await prefLista();
        if(after.id!==list.id)throw new Error('Elenco cambiato dopo modifica');
        const confirmed=after.items.some(x=>x.isin===item.isin);
        if(confirmed!==add)throw new Error('Modifica non confermata da GET ufficiale');
        ledger.entries[item.isin]={state:add?'automated':'auto_removed',beforeAbsent:!isPresent,acknowledgedAt,confirmedAt:after.checkedAt};
        if(add){present.add(item.isin);report.added++;}else{present.delete(item.isin);report.removed++;} save();
      }catch(e){ledger.entries[item.isin]={...ledger.entries[item.isin],state:'uncertain'};report.uncertain++;save();throw e;}
    };
    const work=async()=>{while(cursor<catalog.length && !stopped && prefSessionOK()){
      const item=catalog[cursor++];
      try{
        await prefRefreshTicker(item); report.scanned++;
        const job=writing.then(()=>mutate(item));writing=job.catch(()=>{});await job;
      }catch(e){report.errors.push({isin:item.isin,error:String(e.message || e).slice(0,160)});
        if([401,403,405,429].includes(e.stato) || e.stato===422 && /too-many/i.test(e.corpo || ''))stopped=true;
      }
      await sleep(75);
    }};
    await Promise.all([work(),work(),work()]);await writing;
    report.finishedAt=Date.now();report.scanComplete=!stopped && report.scanned===report.planned;report.complete=report.scanComplete && !report.errors.length && !report.uncertain;report.coverage=inventory.coverage;
    if(report.added || report.removed)try{qClient()?.invalidateQueries({predicate:x=>/watchlist/i.test(JSON.stringify(x.queryKey || ''))});}catch(_){}
    prefPublish(await prefLista()); return true;
  }
  async function prefGiro() {
    if(/iPhone|iPad|Android/i.test(navigator.userAgent) || prefBusy || !isLeader || !prefSessionOK() || Date.now()-prefUlt<PREF.ogni) return;
    if(!navigator.locks){prefRap={at:Date.now(),error:'Lock interscheda non disponibile: modifiche sospese'};return;}
    prefBusy=true;prefUlt=Date.now();
    try{
      const ran=await navigator.locks.request('trsort-pref',{ifAvailable:true},lock=>lock?prefUnGiro():false);
      if(!ran)prefUlt=Date.now()-PREF.ogni+60000;
    }catch(e){prefRap={at:Date.now(),error:String(e.message || e)};prefUlt=Date.now()-PREF.ogni+180000;prefPublish(null,prefRap.error);}
    finally{prefBusy=false;}
  }
  setInterval(()=>{prefGiro().catch(()=>{prefBusy=false;});},30000);
  setInterval(()=>{prefSnapshot().catch(()=>{prefSnapshotBusy=false;});},PREF.snapshotEvery);
  window.__trsortPref=()=>prefRap;
  window.__trsortFavorites=()=>prefLastSnapshot;
  let stLast = Date.now() - ST_EVERY + 3 * 60e3; // prima verifica 3 minuti dopo l'apertura
  setInterval(() => {
    if (isLeader) { m2Calibrate(); esportaEtf().catch(() => { /* al prossimo giro */ }); } // calibrazione una volta al giorno, dati ETF ogni 25 minuti
    if (!isLeader || stBusy || Date.now() - stLast < ST_EVERY) return;
    stLast = Date.now();
    const run = () => {
      selfTest().catch((e) => {
        const rep = { t: Date.now(), ok: false, err: 1, warn: 0, checks: [['Verifica automatica', 'err', 'errore del programma: ' + String((e && e.message) || e).slice(0, 200)]] };
        try { localStorage.setItem('trsort.selftest', JSON.stringify(rep)); window.postMessage({ __trsortTest: rep }, location.origin); } catch (x) { /* niente */ }
      });
    };
    if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 20000 }); else setTimeout(run, 0);
  }, 60000);
  let trUltimo = 0;
  /* BARRA DI SCORRIMENTO ORIZZONTALE (utente 9/12/2026: «Aggiungi barra scorrimento orizzontale sezione azioni
     selezioni 2»). Per ogni Screener visibile si cerca il contenitore che fa scorrere di lato le righe (primo antenato di
     una cella con contenuto piu largo della vista); se Trade Republic non mostra una barra utilizzabile per quella
     tabella, se ne mette una fissata al suo bordo basso (o al fondo dello schermo se la tabella e piu alta). Scorrere la
     barra sposta righe e intestazioni; scorrere le righe (rotella, touchpad) sposta la barra. */
  const HB = new Map(); // contenitore delle righe -> { bar, inner, head }
  const hbVis = (e) => { if (!e || !e.isConnected) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
  function hbScroller(da, stop) {
    for (let e = da && da.parentElement; e && e !== stop && e !== document.body; e = e.parentElement) {
      if (e.scrollWidth > e.clientWidth + 4 && getComputedStyle(e).overflowX !== 'visible') return e;
    }
    return null;
  }
  // la barra di Trade Republic per questa tabella si vede ed e utilizzabile (tabella ETF, grazie allo stile sopra)
  function hbNativa(w, sc) {
    for (const f of w.querySelectorAll('.data-table__fake-h-scroll')) {
      if (!hbVis(f) || f.offsetHeight < 10 || f.scrollWidth <= f.clientWidth + 4) continue;
      const t = f.closest('.data-table');
      if (!t || t.contains(sc)) return true;
    }
    return false;
  }
  // per ogni Screener visibile: [widget, contenitore delle righe o null]
  function hbTabelle() {
    const out = [];
    // Screener a schermo intero: il widget della bacheca resta sotto il dialogo; conta solo quello del dialogo
    const dlg = document.querySelectorAll('.gridDialog__widget .widgetScreener');
    for (const w of dlg.length ? dlg : document.querySelectorAll('.widgetScreener')) {
      if (!hbVis(w)) continue;
      let sc = null, vista = false, giri = 0;
      const prov = new Set(); // una prova per colonna: le celle della colonna bloccata vengono tutte prima delle altre
      for (const c of w.querySelectorAll('[role="gridcell"][data-column-id]')) {
        if (++giri > 3000) break;
        const k = c.getAttribute('data-column-id');
        if (prov.has(k)) continue;
        if (!hbVis(c)) continue;
        vista = true; prov.add(k);
        sc = hbScroller(c, w);
        if (sc || prov.size >= 40) break;
      }
      if (vista) out.push([w, sc]);
    }
    return out;
  }
  function hBarTick() {
    const vivi = new Set();
    if (!document.hidden) for (const [w, sc] of hbTabelle()) {
      if (!sc || hbNativa(w, sc)) continue;
      vivi.add(sc);
      let o = HB.get(sc);
      if (!o) {
        const bar = document.createElement('div'), inner = document.createElement('div');
        bar.className = 'trsort-hbar'; bar.title = 'Scorri le colonne a destra e a sinistra';
        bar.appendChild(inner); document.body.appendChild(bar);
        o = { bar, inner, head: null };
        bar.addEventListener('scroll', () => {
          if (Math.abs(sc.scrollLeft - bar.scrollLeft) > 1) sc.scrollLeft = bar.scrollLeft;
          if (o.head && Math.abs(o.head.scrollLeft - bar.scrollLeft) > 1) o.head.scrollLeft = bar.scrollLeft;
        }, { passive: true });
        sc.addEventListener('scroll', () => { if (Math.abs(bar.scrollLeft - sc.scrollLeft) > 1) bar.scrollLeft = sc.scrollLeft; }, { passive: true });
        HB.set(sc, o);
        hbAscolta();
      }
      o.w = w;
      // intestazioni in un contenitore a parte (tabella a sezioni): scorrono insieme alle righe
      const hc = [...w.querySelectorAll('[role="columnheader"][data-column-id]')].find((h) => !sc.contains(h) && hbVis(h) && hbScroller(h, w));
      const head = hc ? hbScroller(hc, w) : null;
      o.head = head && head !== sc && !head.contains(sc) ? head : null;
      const b = o.bar;
      hbPosa(sc, o);
      b.style.display = 'block';
      // corsa della barra = corsa delle righe, qualunque sia la larghezza della barra
      o.inner.style.width = Math.max(1, sc.scrollWidth - sc.clientWidth + b.clientWidth) + 'px';
      if (Math.abs(b.scrollLeft - sc.scrollLeft) > 1) b.scrollLeft = sc.scrollLeft;
    }
    for (const [sc, o] of HB) {
      if (vivi.has(sc)) continue;
      if (!sc.isConnected) { o.bar.remove(); HB.delete(sc); } else o.bar.style.display = 'none';
    }
  }
  // posizione: sotto le righe se nel widget e sullo schermo c'e posto, altrimenti sul bordo basso visibile delle righe
  function hbPosa(sc, o) {
    const r = sc.getBoundingClientRect(), wr = o.w ? o.w.getBoundingClientRect() : r;
    const left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth), lim = Math.min(wr.bottom, innerHeight);
    const top = r.bottom + 16 <= lim ? r.bottom : Math.min(r.bottom, lim) - 16;
    const b = o.bar;
    b.style.left = left + 'px'; b.style.width = Math.max(40, right - left) + 'px'; b.style.top = Math.max(0, top) + 'px';
  }
  // scorrimento verticale e ridimensionamento: la barra segue subito la tabella (non solo al giro dei 0,7 s)
  let hbAsc = false, hbRaf = 0;
  function hbAscolta() {
    if (hbAsc) return;
    hbAsc = true;
    const go = () => {
      if (hbRaf) return;
      hbRaf = requestAnimationFrame(() => {
        hbRaf = 0;
        for (const [sc, o] of HB) { if (o.bar.style.display === 'block' && sc.isConnected) { try { hbPosa(sc, o); } catch (e) { /* al giro dopo */ } } }
      });
    };
    addEventListener('scroll', go, { capture: true, passive: true });
    addEventListener('resize', go, { passive: true });
  }
  // stato per la verifica: [scheda, barra]
  function hbStato() {
    return hbTabelle().map(([w, sc]) => {
      const i = w.querySelector('[role="radiogroup"] input[type="radio"]:checked'), lab = i && (i.closest('label') || i.parentElement);
      const nome = ((lab && lab.textContent) || 'scheda').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!sc) return [nome, 'non serve (tutte le colonne in vista)'];
      if (hbNativa(w, sc)) return [nome, 'barra di Trade Republic'];
      const o = HB.get(sc);
      return [nome, o && o.bar.style.display === 'block' && o.bar.offsetHeight >= 10 && hbVis(o.bar) ? 'barra dell\'estensione' : 'MANCA'];
    });
  }
  const tick = prof('tick', () => {
    addStyle();
    if (Date.now() - lastScan > 2000) {
      lastScan = Date.now();
      collectLive();
      leaderTick();
      srvRefresh();
      try { viewSync(); } catch (e) { /* al prossimo giro */ }
      const r0 = document.querySelector('[data-row-id]');
      const sig = location.pathname + '|' + document.querySelectorAll('[role="columnheader"]').length + '|' + (r0 ? r0.getAttribute('data-row-id') : '');
      if (sig !== astSig || Date.now() - astScanT > 10000 || astCache.some((a) => a.isUnmounted)) { astSig = sig; astScanT = Date.now(); astCache = findASTs(); }
      astCache.forEach(getState);
      astCache.forEach((a) => { try { syncServer(a); } catch (e) { /* riprova al giro dopo */ } });
      astCache.forEach((a) => { try { ensureColumns(a); } catch (e) { /* riprova al giro dopo */ } });
      {
        const vis = new Set([...document.querySelectorAll('.widgetScreener [role="radiogroup"] input[type="radio"]:checked')].map((i) => i.value));
        const isVis = (a) => { const id = sid(a); return !!id && vis.has(id.replace(/^w-/, '')); };
        rowByIsin.clear();
        for (const a of [...astCache.filter((a) => !isVis(a)), ...astCache.filter(isVis)]) if (!a.isUnmounted) for (const r of baseRows(a)) rowByIsin.set(String(r.isin || r.id), r);
      }
      updateButton();
      perfRun();
      // le performance hanno la precedenza, ma gli andamenti non restano fermi oltre un minuto
      if (!perfBusy || Date.now() - trUltimo > 60000) { trUltimo = Date.now(); trendRun(); }
      if (Date.now() - raGiro > 60e3) { raGiro = Date.now(); raRun().catch(() => {}); } // stime di analisti e titoli contenuti
      try { selTick(); } catch (e) { /* riprova al giro dopo */ }
      try { riaTick(); } catch (e) { /* riprova al giro dopo */ }
      try { statusTitle(); } catch (e) { /* riprova al giro dopo */ }
    }
    if (!isLeader && Date.now() - perfSaved > 30000) {
      savePerf();
      if (mergeEtfH()) etfHDirty = true;
    }
    if (Date.now() - lastLiveSort > 60000) {
      lastLiveSort = Date.now();
      if (!perfBusy) savePerf();
      for (const [ast, st] of state) {
        const k = st.key;
        if (k && (liveIds.has(k) || SORT_AS[k] || PERF_IDS.has(k))) applyView(ast, true);
      }
    }
    pgSyncStreams();
    const pgLiveActive = [...state].some(([a, st]) => !a.isUnmounted && /^pg(?:LiveMargin|1w|1m|3m|1y|3y|5y)$/.test(st.key || ''));
    if ((perfDirty || etfHDirty) && Date.now() - lastPerfApply > (pgLiveActive ? 1500 : 8000)) {
      perfDirty = false;
      etfHDirty = false;
      lastPerfApply = Date.now();
      for (const [ast, st] of state) {
        const k = st.key;
        if ((k && (PERF_IDS.has(k) || k === 'change' || k === 'sparkline')) || isSelEtf(ast) || isSelStockAst(ast) || activeFilters(st).some(([id]) => PERF_IDS.has(id) || id === 'change' || id === 'convLive')) applyView(ast, true);
      }
      // azioni selezione 2: punteggio percentile ricalcolato sull'universo con i dati live (al massimo ogni 60 s, a pagina libera)
      if (m2ScItems && Date.now() - m2ScLive > 60000) {
        m2ScLive = Date.now();
        const run = () => { try { m2StockList(m2ScItems, selH); paintPerf(); } catch (e) { /* al prossimo giro */ } };
        if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 5000 }); else setTimeout(run, 0);
      }
      paintPerf();
    }
    for (const [ast, st] of state) {
      if (ast.isUnmounted) { state.delete(ast); continue; }
      registerLive(ast, st);
      if (!inUseAst(ast, st)) continue;
      if (ast.props.rows !== st.view) applyView(ast);
      if (!document.hidden && !loads.has(ast) && (isSelEtf(ast) || riaEtfIntera(ast) ? etfCLetta && !etfCFresh() : baseRows(ast).length < total(ast)) && Date.now() - (lastTry.get(ast) || 0) > 20000) loadAll(ast);
      mark(ast, st);
    }
    refreshCount();
    try { hBarTick(); } catch (e) { /* riprova al giro dopo */ }
  });
  window.__trsortProf = (reset) => { const o = {}; for (const k in PROF) o[k] = Math.round(PROF[k].ms) + 'ms/' + PROF[k].n + ' max ' + Math.round(PROF[k].max); if (reset) for (const k in PROF) delete PROF[k]; return o; };
  if (etfC && Array.isArray(etfC.rows)) m2EtfSec(etfC.rows);
  // la lista letta da IndexedDB arriva un attimo dopo l'avvio: le schede aperte si completano subito
  etfCPronto.then(() => {
    if (!etfCOk(etfC)) return;
    m2EtfSec(etfC.rows);
    m2Bump++;
    for (const [ast] of state) if (!ast.isUnmounted && (isSelEtf(ast) || isRiaEtf(ast))) applyView(ast, true);
  });
  // Crypto: independent from equity fundamentals and the 252-session stock volatility.
  // Conditional, uncalibrated model. Explicit priors/decay, no promise of stable profit.
  const CRYPTO_MODEL_VERSION = 'crypto-shrinkage-walkforward-2026-12-10.1';
  const CRYPTO_YEAR_MS = 365.25 * 86400000;
  const cryptoModelMemo = new WeakMap();
  function cryptoModelSeries(history, now) {
    if (!Array.isArray(history)) return [];
    const days = new Map();
    for (const p of history) {
      const x = Number(p && p.x), c = Number(p && p.c);
      if (!Number.isFinite(x) || !Number.isFinite(c) || !(c > 0) || !(x > 0) || x > now + 60000) continue;
      const day = Math.floor(x / 86400000), old = days.get(day);
      if (!old || x > old.x) days.set(day, { x, c });
    }
    return [...days.values()].sort((a, b) => a.x - b.x);
  }
  function cryptoFit(points) {
    if (!points || points.length < 26) return null;
    const last = points[points.length - 1].x;
    // Choose the longest sufficiently covered window. Weekly native bars need
    // roughly three quarters of their expected observations, as well as a
    // 95% calendar span and no gap longer than 32 days. Older prices are never
    // silently substituted for a missing recent year.
    const windows = [5, 3, 1, 0.5].map((years) => {
      const a = points.filter((p) => p.x >= last - years * CRYPTO_YEAR_MS);
      const T = a.length > 1 ? (a[a.length - 1].x - a[0].x) / CRYPTO_YEAR_MS : 0;
      const minimum = Math.max(26, Math.ceil(years * 52 * 0.75));
      const coherent = a.every((p, i) => !i ||
        p.x > a[i - 1].x && p.x - a[i - 1].x <= 32 * 86400000 &&
        Number.isFinite(Math.log(p.c / a[i - 1].c)) &&
        Math.abs(Math.log(p.c / a[i - 1].c)) <= Math.log(100));
      return { years, a, T, minimum, usable: a.length >= minimum && T >= years * 0.95 && coherent };
    });
    const chosen = windows.find((w) => w.usable);
    if (!chosen) return null;
    const { a, T } = chosen;
    const increments = [];
    for (let i = 1; i < a.length; i++) {
      const dt = (a[i].x - a[i - 1].x) / CRYPTO_YEAR_MS;
      if (!(dt > 0) || dt > 32 / 365.25) return null;
      const lr = Math.log(a[i].c / a[i - 1].c);
      // Do not remove crypto crashes or integer-ratio rallies as equity splits.
      if (!Number.isFinite(lr) || Math.abs(lr) > Math.log(100)) return null;
      increments.push({ lr, dt, x: a[i].x });
    }
    const logDrift = increments.reduce((s, p) => s + p.lr, 0) / T;
    const variance = increments.reduce((s, p) => s + (p.lr - logDrift * p.dt) ** 2, 0) / T;
    let ewNum = 0, ewDen = 0;
    for (const p of increments) {
      const weight = Math.exp(-Math.LN2 * (last - p.x) / (90 * 86400000));
      ewNum += weight * (p.lr - logDrift * p.dt) ** 2;
      ewDen += weight * p.dt;
    }
    const recentVariance = ewDen > 0 ? ewNum / ewDen : variance;
    const vol = Math.sqrt(Math.max(variance, recentVariance));
    const meanRate = logDrift + variance / 2;
    const se2 = variance / T, priorVariance = 0.25 ** 2;
    const weight = priorVariance / (priorVariance + se2);
    const mean = meanRate * weight;
    const posteriorVariance = se2 * weight;
    let peak = 0, drawdown = 0;
    for (const p of a) { peak = Math.max(peak, p.c); drawdown = Math.max(drawdown, 1 - p.c / peak); }
    return { mean, meanRate, weight, posteriorVariance, vol, variance, recentVariance,
      windowYears: chosen.years, availableWindows: windows.filter((w) => w.usable).map((w) => w.years),
      minimumObservations: chosen.minimum, observations: a.length, spanYears: T,
      maxDrawdown: drawdown, start: a[0].x, end: last };
  }
  function cryptoWalkForward(points) {
    // Non-overlapping 28-day holdouts; each prediction uses only its training prefix.
    let lossModel = 0, lossBaseline = 0, folds = 0;
    const decay = 0.5;
    let nextAt = points[0].x + CRYPTO_YEAR_MS;
    for (let i = 60; i < points.length - 1; i++) {
      if (points[i].x < nextAt) continue;
      let j = i + 1;
      while (j < points.length && points[j].x < points[i].x + 28 * 86400000) j++;
      if (j === points.length) break;
      const fit = cryptoFit(points.slice(0, i + 1));
      if (!fit) continue;
      const h = (points[j].x - points[i].x) / CRYPTO_YEAR_MS;
      const predicted = Math.expm1(fit.mean * decay * (1 - Math.exp(-h / decay)));
      const actual = points[j].c / points[i].c - 1;
      if (!Number.isFinite(predicted) || !Number.isFinite(actual)) continue;
      lossModel += (actual - predicted) ** 2;
      lossBaseline += actual ** 2;
      folds++;
      nextAt = points[j].x;
      i = j - 1;
    }
    const improvement = lossBaseline > 0 ? 1 - lossModel / lossBaseline : null;
    const enabled = folds >= 8 && improvement !== null && improvement >= 0.05;
    return { folds, meanSquaredError: folds ? lossModel / folds : null,
      baselineMeanSquaredError: folds ? lossBaseline / folds : null,
      improvement, signalEnabled: enabled,
      meaning: 'Walk-forward selection check, not independent probability calibration' };
  }
  function cryptoForecast(row, h, capital, options = {}) {
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const no = (reason) => ({ status: 'unavailable', reason, modelVersion: CRYPTO_MODEL_VERSION });
    if (!row || !Number.isFinite(h) || h <= 0 || !Number.isFinite(capital) || capital <= 2) return no('Capitale o orizzonte non validi');
    const taxRate = options.taxRate;
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1) return no('Aliquota fiscale crypto non confermata');
    const price = Number(row.price), quoteAt = Number(row.quoteAt), bid = Number(row.bid), ask = Number(row.ask);
    if (!(price > 0) || !Number.isFinite(price) || !(quoteAt > 0) || !Number.isFinite(quoteAt) || quoteAt > now + 60000 || now - quoteAt > 2 * 60000) return no('Quotazione crypto mancante, scaduta o futura');
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || !(bid > 0) || ask < bid) return no('Spread bid/ask osservato non disponibile');
    const freshTime = (t) => Number.isFinite(t) && t > 0 && t <= now + 60000 && now - t <= 2 * 60000;
    if (!freshTime(row.bidAt) || !freshTime(row.askAt) || Math.abs(row.bidAt - row.askAt) > 60000) return no('Orari bid/ask mancanti, scaduti o non allineati');
    if (![row.quoteCurrency, row.bidCurrency, row.askCurrency, row.historyCurrency].every((c) => c === 'EUR')) return no('Valuta EUR di quotazioni e storico non verificata');
    if (typeof row.quoteExchange !== 'string' || !row.quoteExchange || row.historyExchange !== row.quoteExchange) return no('Borsa di quotazioni e storico non congruente');
    const markPrice = (ask + bid) / 2, markAt = Math.min(row.bidAt, row.askAt);
    const quotedSpread = (ask - bid) / markPrice;
    const spread = 1 - bid / ask; // actual buy-at-ask/sell-at-bid round-trip loss
    if (!(spread >= 0 && spread < 1)) return no('Spread bid/ask non valido');
    if (!Array.isArray(row.history)) return no('Storico non disponibile');
    const historyKey = row.history, lastRaw = historyKey[historyKey.length - 1] || {};
    const firstRaw = historyKey[0] || {};
    const fingerprint = [markPrice, markAt, row.historyRetrievedAt, historyKey.length,
      firstRaw.x, firstRaw.c, lastRaw.x, lastRaw.c, Math.floor(now / 60000)].join('|');
    let cached = cryptoModelMemo.get(historyKey);
    if (!cached || cached.fingerprint !== fingerprint) {
      const historical = cryptoModelSeries(historyKey, now), historyEnd = historical.length ? historical[historical.length - 1].x : null;
      const points = cryptoModelSeries([...historical, { x: markAt, c: markPrice }], now);
      const fit = historyEnd && now - historyEnd <= 14 * 86400000 ? cryptoFit(points) : null;
      cached = { fingerprint, points, fit, historyEnd, validation: fit ? cryptoWalkForward(points) : null };
      cryptoModelMemo.set(historyKey, cached);
    }
    const { points, fit, validation } = cached;
    if (points.length < 26 || now - points[points.length - 1].x > 14 * 86400000) return no('Storico insufficiente o non recente');
    if (!fit) return no('Storico insufficiente: servono almeno sei mesi coperti, osservazioni coerenti e nessun buco oltre 32 giorni');
    // Historical drift only enters when it beats the same zero-return baseline in holdouts.
    const meanRate = validation.signalEnabled ? fit.mean : 0;
    const decayYears = 0.5, exposure = decayYears * (1 - Math.exp(-h / decayYears));
    const uncertainty = fit.posteriorVariance * exposure * exposure;
    const sigma = Math.sqrt(fit.vol * fit.vol * h + uncertainty);
    const annualStamp = Number.isFinite(options.annualStamp) ? options.annualStamp : 0.002;
    if (annualStamp < 0 || annualStamp > 0.1) return no('Ipotesi di bollo non valida');
    const grossMean = Math.exp(meanRate * exposure);
    // Simplified bollo/IVCA provision on initial capital, charged once after capital-gains tax.
    // Actual wealth-tax base/average balances require the broker's tax statement.
    const postTaxCost = annualStamp * h;
    const grossMedian = grossMean * Math.exp(-sigma * sigma / 2);
    const result = pgNetDistribution({ grossMedian, taxBasis: 1, sigma, capital, taxRate,
      spread, buyFee: 1, sellFee: 1, deductibleFees: options.deductibleFees === true, postTaxCost });
    if (!result) return no('Distribuzione non calcolabile per questi dati');
    const expected = result.meanNet * 100, p10 = result.p10Net * 100;
    const relativeRisk = fit.vol <= 0.4 ? 'Volatilità relativamente bassa' : fit.vol <= 0.8 ? 'Volatilità elevata' : 'Volatilità molto elevata';
    let peak = 0, fullDrawdown = 0;
    for (const p of points) { peak = Math.max(peak, p.c); fullDrawdown = Math.max(fullDrawdown, 1 - p.c / peak); }
    return { status: 'conditional_uncalibrated', reason: null, modelVersion: CRYPTO_MODEL_VERSION,
      pricePerformancePct: (grossMean * markPrice / ask - 1) * 100,
      pricePerformanceBasis: 'Cumulativa condizionata: prezzo mid futuro atteso / ask attuale - 1; tasse e commissioni escluse; non calibrata',
      meanNetPct: expected, meanNetEUR: result.meanNetEur, probabilityProfitPct: result.probabilityProfit * 100,
      medianNetPct: result.medianNet * 100, medianNetEUR: result.medianNetEur,
      p10NetPct: p10, p10NetEUR: result.p10Net * capital, p90NetPct: result.p90Net * 100,
      volatilityPct: fit.vol * 100, maxDrawdownPct: fullDrawdown * 100,
      drawdownWindow: { start: points[0].x, end: points[points.length - 1].x, scope: 'Tutto lo storico disponibile, incluso ultimo mid bid/ask' },
      spreadPct: quotedSpread * 100, quotedSpreadPct: quotedSpread * 100, roundTripCostPct: spread * 100,
      liquidity: 'Volume/profondità non disponibili: lo spread non certifica la liquidità',
      stability: relativeRisk + '; nessun guadagno stabile garantito',
      source: { provider: 'Trade Republic', quoteAt, bidAt: row.bidAt, askAt: row.askAt, markPrice, markAt,
        currency: 'EUR', exchange: row.quoteExchange, historyRetrievedAt: row.historyRetrievedAt || null,
        historyStart: points[0].x, historyEnd: cached.historyEnd, observations: points.length },
      model: { method: 'Longest covered 0.5/1/3/5-year history + shrinkage toward zero + time-decaying drift selected by walk-forward + conditional lognormal payoff',
        calibrated: false, fit, validation, meanRateUsed: meanRate, decayYears, sigma, grossMean, annualStamp,
        postTaxCostFraction: postTaxCost, stampProvisionEUR: postTaxCost * capital, expectedCapitalGainsTaxEUR: result.expectedTax * capital,
        stampBasis: 'Capitale iniziale costante × aliquota annua × anni; accantonamento semplificato, non rendiconto fiscale',
        roundTripSpreadFraction: spread, quotedMidSpreadFraction: quotedSpread,
        taxRate, capital, horizonYears: h, commissionBuy: 1, commissionSell: 1,
        feesDeductible: options.deductibleFees === true, priorAnnualDriftSD: 0.25,
        riskEWMAHalfLifeDays: 90, annualizationDays: 365.25, calculatedAt: now,
        assumptions: 'Long-horizon drift reverts to zero; lognormal tails can understate crypto crashes. No staking income, no loss-credit carryforward, no liquidity guarantee.' } };
  }

  // Scheda crypto locale allo Screener: nessuna scrittura a watchlist o ordini del broker.
  const CRYPTO_UI_VERSION = 'crypto-algsto-2026-12-10.1';
  const CRYPTO_TAX_SOURCE = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2024-12-30;207!vig=2026-12-09~art1';
  const CRYPTO_HOLDING_TAX_SOURCE = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legge:2011-12-06;201!vig=2026-12-09~art19';
  const CRYPTO_UI_H = [[7 / 365.25, '7 giorni'], [1 / 12, '1 mese'], [0.25, '3 mesi'], [0.5, '6 mesi'], [1, '1 anno'], [3, '3 anni'], [5, '5 anni']];
  const CRYPTO_PRICE_H = [[1 / 12, '1M'], [0.25, '3M'], [0.5, '6M'], [1, '1A'], [3, '3A']];
  const cryptoRows = new Map();
  let cryptoCatalog = { complete: false, count: 0, t: 0 }, cryptoActiveWidget = null, cryptoPanel = null;
  let cryptoBusy = false, cryptoLastRun = 0, cryptoPaintAt = 0, cryptoPaintVersion = 0, cryptoPaintedVersion = -1;
  let cryptoPaintCapital = null;
  let cryptoHorizon = 4, cryptoTax = 0.33, cryptoError = '', cryptoLoaded = false;
  try { const v = localStorage.getItem('trsort.crypto.tax'); if (v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1) cryptoTax = Number(v); } catch (e) { /* memoria disponibile */ }
  function cryptoDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('trsort-crypto', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('coins');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function cryptoCacheLoad() {
    try {
      const db = await cryptoDb();
      const values = await new Promise((resolve, reject) => { const r = db.transaction('coins').objectStore('coins').getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
      db.close();
      for (const r of values || []) {
        if (r && r.__catalog) cryptoCatalog = r.__catalog;
        else if (r && /^XF000/.test(r.isin || '')) cryptoRows.set(r.isin, r);
      }
    } catch (e) { cryptoError = 'Cache crypto non disponibile: ' + String(e && e.message || e); }
    cryptoLoaded = true; cryptoPaintVersion++;
  }
  async function cryptoCacheSave(row, key) {
    try {
      const db = await cryptoDb();
      await new Promise((resolve, reject) => { const tx = db.transaction('coins', 'readwrite'); tx.objectStore('coins').put(row, key || row.isin); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
      db.close();
    } catch (e) { cryptoError = 'Salvataggio cache crypto non riuscito: ' + String(e && e.message || e); }
  }
  async function cryptoFetchCatalog() {
    const found = new Map(), pages = new Set();
    for (let page = 1; ; page++) {
      const response = await q({ type: 'neonSearch', data: { q: '', page, pageSize: 50, filter: [{ key: 'type', value: 'crypto' }, { key: 'jurisdiction', value: 'IT' }] } }, 10000);
      if (!response || !Array.isArray(response.results)) throw new Error('Catalogo crypto incompleto: pagina ' + page + ' senza risposta');
      const results = response.results;
      if (!results.length) return [...found.values()];
      const signature = results.map((r) => String(r && r.isin || '')).join('|');
      if (pages.has(signature)) throw new Error('Catalogo crypto incompleto: pagina ripetuta');
      pages.add(signature);
      const before = found.size;
      for (const r of results) if (r && /^XF000/.test(String(r.isin || ''))) found.set(String(r.isin), { isin: String(r.isin), name: String(r.name || r.shortName || r.isin), assetType: 'crypto' });
      if (found.size === before) throw new Error('Catalogo crypto incompleto: nessun avanzamento tra le pagine');
    }
  }
  function cryptoCurrencyEvidence(entries) {
    const fields = [], currencies = new Set(); let invalid = false;
    for (const [source, payload] of entries) for (const field of ['currencyId', 'currency']) {
      const raw = payload && payload[field];
      if (raw === undefined || raw === null) continue;
      // Observed native homeInstrumentExchange schema (09/12/2026): currency:{id:'EUR',name:...}.
      // This metadata is admitted only by the caller's exact ISIN + exchange match.
      const nested = field === 'currency' && typeof raw === 'object' && !Array.isArray(raw);
      const code = nested ? raw.id : raw;
      if (typeof code !== 'string' || !/^[A-Z]{3}$/.test(code.trim().toUpperCase())) { invalid = true; continue; }
      const value = code.trim().toUpperCase(); fields.push({ source, field: nested ? 'currency.id' : field, value }); currencies.add(value);
    }
    return { currency: !invalid && currencies.size === 1 ? [...currencies][0] : null, fields, conflict: invalid || currencies.size > 1 };
  }
  function cryptoResponseExchange(payload, requested) {
    const observed = [payload && payload.exchangeId, payload && payload.exchange].filter((v) => v !== undefined && v !== null);
    return observed.every((v) => typeof v === 'string' && v === requested) ? requested : null;
  }
  function cryptoVerifiedExchange(payload, requested, home) {
    const observed = [payload && payload.exchangeId, payload && payload.exchange].filter((v) => v !== undefined && v !== null);
    return (observed.length ? observed.every((v) => typeof v === 'string' && v === requested) : home?.exchangeId === requested) ? requested : null;
  }
  async function cryptoFetchRow(row, force = false) {
    const now = Date.now();
    let exchange = row.exchange || 'TIB';
    let ticker = await q({ type: 'ticker', id: row.isin + '.' + exchange }, 6000);
    let home = row.homeExchangeMetadata && now - row.homeExchangeMetadata.retrievedAt < 3600e3 ? row.homeExchangeMetadata.payload : null;
    if (!home || !ticker || !ticker.last) {
      home = await q({ type: 'homeInstrumentExchange', id: row.isin }, 5000);
      if (home && typeof home.exchangeId === 'string') row.homeExchangeMetadata = { source: 'Trade Republic homeInstrumentExchange', requestId: row.isin, retrievedAt: Date.now(), payload: { exchangeId: home.exchangeId, currencyId: home.currencyId, currency: home.currency } };
    }
    if ((!ticker || !ticker.last) && home && home.exchangeId && home.exchangeId !== exchange) {
      exchange = home.exchangeId; ticker = await q({ type: 'ticker', id: row.isin + '.' + exchange }, 6000);
    }
    const sameExchangeMetadata = home && home.exchangeId === exchange ? home : null;
    if (!ticker || !ticker.last || !cryptoVerifiedExchange(ticker, exchange, sameExchangeMetadata)) {
      row.quoteCurrency = null; row.bidCurrency = null; row.askCurrency = null;
      row.quoteProvenance = null; row.nativeBook = null;
    }
    if (ticker && ticker.last && cryptoVerifiedExchange(ticker, exchange, sameExchangeMetadata)) {
      const px = Number(ticker.last.price), time = Number(ticker.last.time);
      if (Number.isFinite(px) && px > 0 && Number.isFinite(time) && time > 1e12 && time <= now + 60000 && (!row.quoteAt || time >= row.quoteAt)) {
        row.price = px; row.quoteAt = time; row.quoteRetrievedAt = now;
        const bid = Number(ticker.bid && ticker.bid.price), ask = Number(ticker.ask && ticker.ask.price);
        const bidAt = Number(ticker.bid && ticker.bid.time), askAt = Number(ticker.ask && ticker.ask.time);
        row.bid = Number.isFinite(bid) && bid > 0 ? bid : null;
        row.ask = Number.isFinite(ask) && ask >= bid && ask > 0 ? ask : null;
        row.bidAt = Number.isFinite(bidAt) && bidAt > 1e12 ? bidAt : null;
        row.askAt = Number.isFinite(askAt) && askAt > 1e12 ? askAt : null;
        const observedNonnegative = (value) => value !== null && value !== undefined && value !== '' &&
          Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
        const nativeSize = (side) => {
          const part = ticker[side];
          if (!part || typeof part !== 'object') return null;
          for (const field of ['size', 'quantity']) if (Object.prototype.hasOwnProperty.call(part, field))
            return { field, value: observedNonnegative(part[field]) };
          return null;
        };
        row.nativeBook = { source: 'Trade Republic ticker', requestId: row.isin + '.' + exchange,
          exchange, retrievedAt: now,
          qualityId: typeof ticker.qualityId === 'string' ? ticker.qualityId : null,
          quality: typeof ticker.quality === 'string' ? ticker.quality : null,
          marketOpen: typeof ticker.marketOpen === 'boolean' ? ticker.marketOpen : null,
          bidSize: nativeSize('bid'), askSize: nativeSize('ask'),
          bidDepthEUR: observedNonnegative(ticker.bidDepthEUR),
          askDepthEUR: observedNonnegative(ticker.askDepthEUR) };
        const evidence = {};
        for (const side of ['last', 'bid', 'ask']) evidence[side] = cryptoCurrencyEvidence([['ticker.' + side, ticker[side]], ['ticker', ticker], ['homeInstrumentExchange:' + exchange, sameExchangeMetadata]]);
        row.quoteCurrency = evidence.last.currency; row.bidCurrency = evidence.bid.currency; row.askCurrency = evidence.ask.currency;
        row.quoteExchange = exchange; row.exchange = exchange;
        row.quoteProvenance = { source: 'Trade Republic ticker', requestId: row.isin + '.' + exchange, responseExchange: ticker.exchangeId || ticker.exchange || null, retrievedAt: now, currencyEvidence: evidence };
      }
    }
    const historyCompatible = row.historyExchange === exchange && row.historyCurrency === 'EUR';
    const historyDue = !historyCompatible || !Array.isArray(row.history) || !row.history.length || now - (row.historyRetrievedAt || 0) > 24 * 3600e3;
    if (historyDue && (force || !row.historyCheckedAt || now - row.historyCheckedAt >= 5 * 60000)) {
      // Richieste grezze sulla STESSA borsa: niente fallback di borsa nascosto in aggr o pulizia dei crolli crypto.
      const ranges = ['5y', '1y'];
      const responses = await Promise.all(ranges.map((range) => q({ type: 'aggregateHistoryLight', range, id: row.isin + '.' + exchange }, 10000)));
      const points = new Map(), provenance = [];
      responses.forEach((response, i) => {
        if (!response || !Array.isArray(response.aggregates) || !cryptoVerifiedExchange(response, exchange, sameExchangeMetadata)) return;
        const evidence = cryptoCurrencyEvidence([['aggregateHistoryLight:' + ranges[i], response], ['homeInstrumentExchange:' + exchange, sameExchangeMetadata]]);
        if (evidence.currency !== 'EUR') return;
        provenance.push({ source: 'Trade Republic aggregateHistoryLight', requestId: row.isin + '.' + exchange, range: ranges[i], responseExchange: response.exchangeId || response.exchange || null, currencyEvidence: evidence, retrievedAt: Date.now() });
        for (const point of response.aggregates) {
          const x = Number(point && point.time), c = Number(point && point.close);
          if (Number.isFinite(x) && x > 0 && x <= now + 60000 && Number.isFinite(c) && c > 0) points.set(x, { x, c });
        }
      });
      if (points.size) {
        row.history = [...points.values()].sort((a, b) => a.x - b.x); row.historyRetrievedAt = Date.now();
        row.historyExchange = exchange; row.historyCurrency = 'EUR'; row.historyProvenance = provenance;
      } else if (!historyCompatible) {
        row.history = []; row.historyExchange = null; row.historyCurrency = null; row.historyProvenance = [];
      }
      row.historyCheckedAt = Date.now();
    }
    row.checkedAt = Date.now(); cryptoPaintVersion++;
    await cryptoCacheSave(row);
  }
  async function cryptoRefresh(force = false) {
    if (cryptoBusy || !cryptoLoaded || !cryptoActiveWidget || document.hidden) return;
    if (!ensureWs()) { cryptoError = 'Connessione dati Trade Republic in attesa'; cryptoPaintVersion++; return; }
    if (!force && Date.now() - cryptoLastRun < 20000) return;
    cryptoBusy = true; cryptoLastRun = Date.now(); cryptoError = ''; cryptoPaintVersion++;
    try {
      if (force || !cryptoCatalog.complete || Date.now() - (cryptoCatalog.t || 0) > 6 * 3600e3) {
        const catalog = await cryptoFetchCatalog(), ids = new Set(catalog.map((r) => r.isin));
        for (const r of catalog) cryptoRows.set(r.isin, Object.assign({}, cryptoRows.get(r.isin) || {}, r));
        cryptoCatalog = { complete: true, count: catalog.length, t: Date.now(), isins: [...ids], source: 'Trade Republic neonSearch crypto, jurisdiction IT', endpointOnly: true };
        await cryptoCacheSave({ __catalog: cryptoCatalog }, '__catalog'); cryptoPaintVersion++;
      }
      const rows = [...cryptoRows.values()].filter((r) => !cryptoCatalog.isins || cryptoCatalog.isins.includes(r.isin));
      let next = 0;
      const worker = async () => { while (next < rows.length && cryptoActiveWidget) { const row = rows[next++]; try { await cryptoFetchRow(row, force); } catch (e) { row.error = String(e && e.message || e); cryptoPaintVersion++; } } };
      await Promise.all([worker(), worker(), worker()]);
    } catch (e) { cryptoCatalog.complete = false; cryptoError = String(e && e.message || e); }
    finally { cryptoBusy = false; cryptoPaintVersion++; }
  }
  function cryptoRank(rows, h, capital, taxRate, now = Date.now()) {
    return rows.map((row) => {
      let result;
      try { result = typeof cryptoForecast === 'function' ? cryptoForecast(row, h, capital, { taxRate, now }) : { status: 'unavailable', reason: 'Modello crypto non disponibile' }; }
      catch (e) { result = { status: 'error', reason: String(e && e.message || e) }; }
      return { row, result };
    }).sort((a, b) => {
      const av = a.result && a.result.meanNetEUR, bv = b.result && b.result.meanNetEUR;
      if (Number.isFinite(av) && Number.isFinite(bv)) return bv - av || a.row.name.localeCompare(b.row.name, 'it');
      return Number.isFinite(av) ? -1 : Number.isFinite(bv) ? 1 : a.row.name.localeCompare(b.row.name, 'it');
    });
  }
  function cryptoClose() {
    if (cryptoActiveWidget) cryptoActiveWidget.classList.remove('trsortCryptoOpen');
    cryptoActiveWidget = null;
    if (cryptoPanel) cryptoPanel.hidden = true;
    if (location.hash === '#crypto-algsto') history.replaceState(history.state, '', location.pathname + location.search);
    document.body.classList.remove('trsortCryptoMode');
    document.querySelectorAll('[data-trsort-crypto-tab]').forEach((b) => b.setAttribute('aria-selected', 'false'));
  }
  function cryptoOpen(widget) {
    // The historical stock/ETF panel has a separate overlay and an auto-open
    // memory entry. Forget both when switching to the crypto tab.
    if (algActive) algClose();
    cryptoClose(); cryptoActiveWidget = widget; widget.classList.add('trsortCryptoOpen'); document.body.classList.add('trsortCryptoMode');
    cryptoPanel.hidden = false;
    if (location.hash !== '#crypto-algsto') history.replaceState(history.state, '', location.pathname + location.search + '#crypto-algsto');
    const tab = widget.querySelector('[data-trsort-crypto-tab]'); if (tab) tab.setAttribute('aria-selected', 'true');
    cryptoPaintVersion++; cryptoLayout(); cryptoPaint(); cryptoRefresh().catch(() => {});
  }
  function cryptoLayout() {
    if (!cryptoPanel || !cryptoActiveWidget) return;
    if (!cryptoActiveWidget.isConnected) { cryptoClose(); return; }
    const widgetRect = cryptoActiveWidget.getBoundingClientRect(), group = cryptoActiveWidget.querySelector('[role="radiogroup"]');
    const top = group ? group.getBoundingClientRect().bottom + 7 : widgetRect.top + 90;
    Object.assign(cryptoPanel.style, { top: Math.max(50, top) + 'px', left: Math.max(8, widgetRect.left + 8) + 'px', width: Math.max(320, Math.min(innerWidth - 16, widgetRect.width - 16)) + 'px', height: Math.max(220, innerHeight - top - 25) + 'px' });
  }
  function cryptoPaint() {
    if (!cryptoPanel || !cryptoActiveWidget || cryptoPaintedVersion === cryptoPaintVersion && cryptoPaintCapital === PG_CAP && Date.now() - cryptoPaintAt < 20000) return;
    cryptoPaintAt = Date.now(); cryptoPaintedVersion = cryptoPaintVersion; cryptoPaintCapital = PG_CAP;
    const rows = [...cryptoRows.values()].filter((r) => !cryptoCatalog.isins || cryptoCatalog.isins.includes(r.isin));
    const ranked = cryptoRank(rows, CRYPTO_UI_H[cryptoHorizon][0], PG_CAP, cryptoTax), calculated = ranked.filter((z) => Number.isFinite(z.result && z.result.meanNetEUR)).length;
    cryptoPanel.querySelector('[data-crypto-status]').textContent = (cryptoBusy ? 'Aggiornamento… ' : '') + rows.length + ' crypto · ' + calculated + ' stime disponibili · ' +
      (calculated ? 'classifica su ' + calculated + ' strumenti' : 'Nessuna classifica calcolabile') + ' · ' +
      (cryptoCatalog.complete ? 'catalogo endpoint completo' : 'catalogo non verificato') + (cryptoError ? ' · ' + cryptoError : '');
    const cap = cryptoPanel.querySelector('[data-crypto-capital]'); if (document.activeElement !== cap) cap.value = String(PG_CAP);
    const fmt = (v, suffix = '', digits = 2) => Number.isFinite(v) ? v.toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + suffix : 'n.d.';
    const body = cryptoPanel.querySelector('tbody'), fragment = document.createDocumentFragment();
    ranked.forEach(({ row, result: z }, index) => {
      const tr = el('tr');
      const stability = z && z.stability;
      const stabilityText = typeof stability === 'string' ? stability : stability && (stability.label || stability.description) || 'non verificata';
      const fit = z && z.model && z.model.fit, check = z && z.model && z.model.validation;
      const historical = fit ? (fit.windowYears === 0.5 ? '6 mesi' : fit.windowYears + (fit.windowYears === 1 ? ' anno' : ' anni')) + ' · ' + fit.observations + ' prezzi' : 'n.d.';
      const checked = check ? check.folds + ' verifiche · ' + (check.signalEnabled ? 'segnale ammesso' : 'segnale azzerato') : 'n.d.';
      const place = Number.isFinite(z && z.meanNetEUR) ? index + 1 : 'n.d.';
      const vals = [place, row.name, row.isin, fmt(row.price, row.quoteCurrency === 'EUR' ? ' €' : row.quoteCurrency ? ' ' + row.quoteCurrency : ' (valuta n.d.)', 4), fmt(z && z.meanNetEUR, ' €'), fmt(z && z.meanNetPct, '%'), fmt(z && z.probabilityProfitPct, '%'), fmt(z && z.p10NetPct, '%'), fmt(z && z.volatilityPct, '%'), fmt(z && z.maxDrawdownPct, '%'), fmt(z && z.spreadPct, '%'), stabilityText, row.quoteAt ? new Date(row.quoteAt).toLocaleString('it-IT') : 'n.d.', historical, checked];
      for (const [h] of CRYPTO_PRICE_H) { let projection = null; try { projection = cryptoForecast(row, h, PG_CAP, { taxRate: cryptoTax }); } catch (e) { /* n.d. */ } vals.push(fmt(projection && projection.pricePerformancePct, '%')); }
      vals.forEach((value, i) => { const td = el('td', { textContent: String(value) }); if (i === 4 || i === 5) td.style.color = Number.isFinite(z && z.meanNetEUR) ? z.meanNetEUR >= 0 ? '#087b36' : '#c32626' : ''; tr.appendChild(td); });
      tr.title = row.isin + ' · ' + (z && z.reason || 'Stima condizionata al modello, non garanzia') + '\nFonte prezzi: Trade Republic ' + (row.quoteExchange || '') + ' · valuta ' + (row.quoteCurrency || 'non verificata') + '\nBid/ask: ' + (row.bidAt ? new Date(row.bidAt).toISOString() : 'ora n.d.') + ' / ' + (row.askAt ? new Date(row.askAt).toISOString() : 'ora n.d.') + '\nStorico: ' + (row.historyExchange || 'borsa non verificata') + ' · ' + (row.historyCurrency || 'valuta non verificata') + '\nStorico acquisito: ' + (row.historyRetrievedAt ? new Date(row.historyRetrievedAt).toLocaleString('it-IT') : 'n.d.') + '\nFinestra ribasso: ' + (z && z.drawdownWindow ? new Date(z.drawdownWindow.start).toLocaleDateString('it-IT') + '–' + new Date(z.drawdownWindow.end).toLocaleDateString('it-IT') : 'n.d.') + '\nLiquidità: ' + (z && z.liquidity || 'volume e profondità non verificati') + '\n' + JSON.stringify(z && z.model || {});
      fragment.appendChild(tr);
    });
    body.replaceChildren(fragment);
  }
  function cryptoEnsurePanel() {
    if (cryptoPanel) return;
    const style = el('style', { id: 'trsort-crypto-style', textContent: `
      [data-trsort-crypto-tab] {border:1px solid #c5d6e8;border-radius:6px;padding:5px 12px;white-space:nowrap;cursor:pointer;background:#eef5fc;color:#124a77;font:12px sans-serif;}
      [data-trsort-crypto-tab][aria-selected="true"] {background:#1767a6;color:#fff;font-weight:bold;}
      #trsort-crypto-panel {position:fixed;z-index:99997;background:white;color:#182533;border:1px solid #cbd6df;border-radius:8px;box-shadow:0 3px 14px #0002;overflow:auto;font:12px sans-serif;}
      #trsort-crypto-panel[hidden] {display:none!important;}
      #trsort-crypto-panel .crypto-controls {position:sticky;top:0;background:#f4f8fc;z-index:2;padding:10px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;border-bottom:1px solid #d5e0e9;}
      #trsort-crypto-panel label {display:flex;gap:5px;align-items:center;}
      #trsort-crypto-panel input {width:90px;padding:5px;border:1px solid #b6c5d2;border-radius:4px;}
      #trsort-crypto-panel select,#trsort-crypto-panel button {padding:5px;border:1px solid #b6c5d2;border-radius:4px;background:white;color:#18324b;}
      #trsort-crypto-panel p {margin:8px 12px;line-height:1.5;}
      #trsort-crypto-panel table {width:100%;border-collapse:collapse;white-space:nowrap;}
      #trsort-crypto-panel th,#trsort-crypto-panel td {padding:9px 10px;text-align:right;border-bottom:1px solid #e8edf2;}
      #trsort-crypto-panel th {background:#edf3f8;color:#284b69;}
      #trsort-crypto-panel th:nth-child(2),#trsort-crypto-panel td:nth-child(2),#trsort-crypto-panel td:nth-child(3){text-align:left;}
      .trsortCryptoMode #trsort-sel,.trsortCryptoMode #trsort-ria,.trsortCryptoMode .trsort-hbar {visibility:hidden;}
    ` });
    document.head.appendChild(style);
    cryptoPanel = el('section', { id: 'trsort-crypto-panel', hidden: true }); cryptoPanel.setAttribute('aria-label', 'crypto algsto');
    const controls = el('div', { className: 'crypto-controls' }); controls.appendChild(el('strong', { textContent: 'crypto algsto · stime storiche non calibrate' }));
    const horizon = el('select', { title: 'Orizzonte della classifica' }); CRYPTO_UI_H.forEach(([, label], i) => horizon.appendChild(el('option', { value: String(i), textContent: label, selected: i === cryptoHorizon })));
    horizon.onchange = () => { cryptoHorizon = Number(horizon.value); cryptoPaintVersion++; cryptoPaint(); }; controls.appendChild(horizon);
    const cap = el('input', { type: 'number', min: '10', max: '1000000000', value: String(PG_CAP) }); cap.setAttribute('data-crypto-capital', '1'); cap.setAttribute('aria-label', 'Capitale crypto in euro');
    cap.onchange = () => { if (!setPgCapital(cap.value)) { cap.setCustomValidity('Capitale tra 10 e 1.000.000.000 euro'); cap.reportValidity(); } else { cap.setCustomValidity(''); cryptoPaintVersion++; cryptoPaint(); } };
    controls.appendChild(el('label', {}, ['Capitale €', cap]));
    const tax = el('input', { type: 'number', min: '0', max: '100', step: '0.1', value: cryptoTax === null ? '' : String(cryptoTax * 100), placeholder: 'da confermare', title: 'Aliquota scenario applicata a tutte le crypto. Italia: 33% per crypto ordinarie dal 1 gennaio 2026. Il 26% è riservato ai token di moneta elettronica in euro con i requisiti normativi: modifica solo dopo verifica del singolo token.' }); tax.setAttribute('aria-label', 'Aliquota crypto sulle plusvalenze percento');
    tax.onchange = () => { const value = tax.value.trim() === '' ? null : Number(tax.value) / 100; if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1)) { tax.setCustomValidity('Aliquota tra 0 e 100%'); tax.reportValidity(); tax.value = cryptoTax === null ? '' : String(cryptoTax * 100); return; } tax.setCustomValidity(''); cryptoTax = value; try { if (value === null) localStorage.removeItem('trsort.crypto.tax'); else localStorage.setItem('trsort.crypto.tax', String(value)); } catch (e) { /* memoria */ } cryptoPaintVersion++; cryptoPaint(); };
    controls.appendChild(el('label', {}, ['Aliquota scenario % (tutte)', tax]));
    const refresh = el('button', { type: 'button', textContent: 'Aggiorna dati' }); refresh.onclick = () => cryptoRefresh(true); controls.appendChild(refresh);
    const close = el('button', { type: 'button', textContent: 'Torna allo screener' }); close.onclick = cryptoClose; controls.appendChild(close);
    cryptoPanel.appendChild(controls);
    cryptoPanel.appendChild(el('p', {}, ['Fiscalità predefinita: 33% per crypto ordinarie dal 01/01/2026. Il 26% per specifici token di moneta elettronica in euro richiede verifica del token; nessuna eccezione applicata automaticamente. ', el('a', { href: CRYPTO_TAX_SOURCE, target: '_blank', rel: 'noopener noreferrer', textContent: 'Fonte: L. 207/2024, art. 1 comma 24 (vigente al 09/12/2026)' })]));
    cryptoPanel.appendChild(el('p', {}, ['Bollo oppure IVCA: ipotesi 0,2% annuo sul capitale iniziale, proporzionata al periodo e senza doppio addebito. Nessun beneficio fiscale ipotizzato sulle commissioni. Le proiezioni future assumono regole fiscali invariate. ', el('a', { href: CRYPTO_HOLDING_TAX_SOURCE, target: '_blank', rel: 'noopener noreferrer', textContent: 'Fonte: D.L. 201/2011 art. 19, commi 18–20' })]));
    cryptoPanel.appendChild(el('p', { textContent: 'Solo le stime disponibili sono classificate per guadagno netto atteso decrescente; le altre righe restano n.d. Il modello usa la finestra storica verificata più lunga fra 1, 3 e 5 anni (altrimenti 6 mesi) e verifica il segnale con periodi passati successivi separati. Se il confronto con prezzo invariato non supera la soglia, il rialzo medio stimato viene azzerato. Rischio e stabilità sono relativi: nessun guadagno stabile o garantito. Stime non calibrate; 3 e 5 anni sono scenari condizionati. Imposta e costi sono ipotesi esplicite; senza dati sufficienti: n.d. Lo spread è osservato, volume e profondità non sono verificati.' }));
    cryptoPanel.appendChild(el('p', { textContent: 'Performance prezzo 1M/3M/6M/1A/3A: stima cumulativa condizionata dal prezzo ask di acquisto al prezzo mid futuro atteso, prima di tasse e commissioni. Modello crypto separato e non calibrato. Le colonne del netto includono invece costi e imposte. Una nuova quotazione ricalcola i risultati; oltre due minuti il netto diventa n.d.' }));
    const status = el('p'); status.setAttribute('data-crypto-status', '1'); cryptoPanel.appendChild(status);
    const table = el('table'), head = el('thead'), hr = el('tr');
    ['#', 'Crypto', 'ISIN', 'Prezzo', 'Netto atteso € ↓', 'Netto %', 'Prob. guadagno', '10° percentile netto', 'Volatilità annua', 'Ribasso max storico disponibile', 'Spread', 'Stabilità relativa', 'Ora quotazione', 'Storico nel fit', 'Verifica passata', ...CRYPTO_PRICE_H.map(([, label]) => 'Performance prezzo attesa ' + label + ' %')].forEach((name) => hr.appendChild(el('th', { textContent: name })));
    head.appendChild(hr); table.appendChild(head); table.appendChild(el('tbody')); cryptoPanel.appendChild(table); document.body.appendChild(cryptoPanel);
    ['click', 'mousedown', 'keydown', 'wheel'].forEach((event) => cryptoPanel.addEventListener(event, (ev) => ev.stopPropagation()));
  }
  function cryptoUiTick() {
    if (!location.pathname.startsWith('/boards/')) { cryptoClose(); return; }
    cryptoEnsurePanel();
    for (const widget of document.querySelectorAll('.widgetScreener')) {
      const group = widget.querySelector('.trsortAlgstoTabs') || widget.querySelector('[role="radiogroup"]');
      if (!group) continue;
      let button = widget.querySelector('[data-trsort-crypto-tab]');
      if (!button) {
        button = el('button', { type: 'button', textContent: 'crypto algsto' });
        button.setAttribute('data-trsort-crypto-tab', '1'); button.setAttribute('role', 'tab'); button.setAttribute('aria-selected', 'false');
        button.onclick = (event) => { event.stopPropagation(); cryptoOpen(widget); };
        widget.addEventListener('click', (event) => {
          if (cryptoActiveWidget === widget && !event.target.closest('[data-trsort-crypto-tab]') &&
            event.target.closest('[role="tab"],[role="radio"],label,input[type="radio"]')) cryptoClose();
        });
      }
      if (button.parentElement !== group) group.appendChild(button);
    }
    if (location.hash === '#crypto-algsto' && !cryptoActiveWidget) {
      const widget = document.querySelector('.widgetScreener [role="radiogroup"]')?.closest('.widgetScreener');
      if (widget) cryptoOpen(widget);
    }
    if (cryptoActiveWidget) { cryptoLayout(); cryptoPaint(); cryptoRefresh().catch(() => {}); }
  }
// Source shared by the standalone CommonJS validator and the screener IIFE.
const ALGSTO_ENGINE = (() => {
  'use strict';
  const modelId = 'algsto-whs-eur-1.0.0';
  const DAY = 86400000, YEAR = DAY * 365.25, bins = 48;
  const horizon = { '1w':[5,1,7/365.25], '3m':[63,13,.25], '6m':[126,26,.5], '1y':[252,52,1] };
  const windows = [[1,.25],[3,.35],[5,.4]];
  const finite = Number.isFinite;
  const no = (code, reason) => ({status:'unavailable',modelId,code,reason});
  const time = x => typeof x === 'string' ? Date.parse(x) : x;
  const sum = a => a.reduce((v,x)=>v+x,0);
  function lastAt(times,cut,limit=times.length-1) {
    let lo=0, hi=Math.min(times.length,limit+1);
    while(lo<hi){const mid=(lo+hi)>>1;if(times[mid]<=cut)lo=mid+1;else hi=mid;}
    return lo-1;
  }
  function terminalIndex(hist,origin,key,limit=hist.times.length-1) {
    const {times,cadence}=hist;
    if(!horizon[key] || !Number.isInteger(origin) || origin<0 || origin>=limit || limit>=times.length)return -1;
    if(cadence==='daily'){
      const index=origin+horizon[key][0], targetDays=horizon[key][2]*365.25;
      if(index>limit || Math.abs((times[index]-times[origin])/DAY-targetDays)>Math.max(4,.08*targetDays))return -1;
      return index;
    }
    const target=times[origin]+horizon[key][1]*7*DAY;
    const before=lastAt(times,target,limit),after=before+1;
    const near=after<=limit&&target-times[before]>times[after]-target?after:before;
    return near>origin&&Math.abs(times[near]-target)<=2*DAY?near:-1;
  }
  function prepare(input) {
    if (!input || input.currency!=='EUR') return no('currency','Storico in EUR non verificato');
    if (!['daily','weekly'].includes(input.cadence||'daily')) return no('cadence','Frequenza della serie non supportata');
    const raw=input.priceBasis==='unadjusted_price' && input.splitCoverage==='observed' && Array.isArray(input.splits);
    const native=['native_price_observed','provider_price_observed'].includes(input.priceBasis);
    if (native && ((input.priceBasis==='native_price_observed'&&!input.exchange)||
        (input.priceBasis==='provider_price_observed'&&!input.historySource&&!input.source)||
        (input.dividendCoverage==='observed'&&input.cashEventsVerified!==true)||
        (input.dividendCoverage==='accumulating'&&input.accumulationVerified!==true)))
      return no('native_basis','Fonte dello storico o trattamento delle distribuzioni non documentati');
    if (!native && !raw && input.priceBasis!=='split_adjusted_price') return no('price_basis','Rettifiche split o base di prezzo non verificate');
    if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(input.isin||'')) return no('identity','Identità ISIN non verificata');
    if (!Array.isArray(input.bars)) return no('history','Storico assente');
    const cadence=input.cadence||'daily', annual=cadence==='daily'?252:52, feature=cadence==='daily'?63:13;
    const dividendCoverage=input.dividendCoverage||'unknown';
    if (!['unknown','observed','accumulating'].includes(dividendCoverage) || dividendCoverage==='observed'&&!Array.isArray(input.dividends))
      return no('distribution_basis','Copertura delle distribuzioni non documentata');
    const splitEvents=(raw?input.splits:[]).map(x=>({t:time(x.t),ratio:x.ratio})).sort((a,b)=>a.t-b.t);
    if (splitEvents.some(x=>!finite(x.t))) return no('split_dates','Date degli split mancanti');
    const series=input.bars.map(x=>Array.isArray(x)?{t:time(x[0]),close:x[1],verifiedMove:false}:{t:time(x.t),close:x.close,verifiedMove:x.verifiedMove===true}).sort((a,b)=>a.t-b.t);
    const unique=[];
    for(const bar of series) {
      const prev=unique[unique.length-1];
      if(prev && prev.t===bar.t) {
        if(prev.close!==bar.close)prev.conflicted=true;
      } else unique.push(bar);
    }
    const times=[],close=[],reference=[],bad=[],vol=[],momentum=[],logSum=[0],squareSum=[0],factors=[],segmentStart=[];
    let si=0, factor=1, flags=0, segment=0;
    for(const bar of unique) {
      if(!finite(bar.t)) return no('bar_time','Orario di disponibilità della chiusura mancante');
      const i=times.length;
      while(si<splitEvents.length && splitEvents[si].t<=bar.t) {
        const split=splitEvents[si++];factor=finite(split.ratio)&&split.ratio>0?factor*split.ratio:NaN;
      }
      const p=bar.close*factor, good=!bar.conflicted&&finite(bar.close)&&bar.close>0&&finite(p)&&p>0;
      const lr=i&&good&&close[i-1]>0?Math.log(p/close[i-1]):0;
      const gap=i&&bar.t-times[i-1]>(cadence==='daily'?12:20)*DAY;
      // Native price-only history can contain unverified corporate actions.
      // Resume entirely AFTER a suspect break; never infer or repair a split.
      const magnitude=Math.exp(Math.abs(lr));
      const splitLike=native && !bar.verifiedMove && (magnitude>=1.35 ||
        magnitude>=1.21 && [1.25,4/3].some(r=>Math.abs(Math.log(magnitude/r))<=.035));
      if(!good || i&&(!(close[i-1]>0)||gap||(Math.abs(lr)>Math.log(3)&&!bar.verifiedMove)||splitLike)){
        flags++;
        if(native)segment=i;
      }
      segmentStart.push(segment);
      times.push(bar.t);reference.push(bar.close);close.push(good?p:NaN);bad.push(flags);factors.push(factor);
      logSum.push(logSum[i]+lr);squareSum.push(squareSum[i]+lr*lr);
      if(i>=feature && good && close[i-feature]>0 && bad[i]===bad[i-feature]) {
        const m=(logSum[i+1]-logSum[i-feature+1])/feature;
        const variance=(squareSum[i+1]-squareSum[i-feature+1])/feature-m*m;
        const sd=Math.sqrt(Math.max(0,variance));vol.push(sd);
        const short=cadence==='daily'?21:4;
        momentum.push(Math.max(-3,Math.min(3,Math.log(p/close[i-short])/Math.max(.0001,sd*Math.sqrt(short)))));
      } else {vol.push(null);momentum.push(null);}
    }
    const dividends=(input.dividends||[]).map(x=>Array.isArray(x)?{t:time(x[0]),amount:x[1]}:{t:time(x.t),amount:x.amountEUR}).sort((a,b)=>a.t-b.t);
    if(dividends.some(x=>!finite(x.t)))return no('dividend_dates','Data della distribuzione mancante');
    return {status:'prepared',modelId,isin:input.isin,cadence,annual,feature,times,close,reference,bad,vol,momentum,factors,
      dividendCoverage,dividends,splitEvents,segmentStart,exchange:input.exchange||null,priceBasis:input.priceBasis,historySource:input.historySource||input.source||null};
  }

  // Bins contain conditional means, not single percentile representatives.
  // This preserves the distribution mean and bounds the browser payload.
  function compress(scenarios) {
    scenarios.sort((a,b)=>a.r-b.r);
    const results=[];let mass=0, value=0;
    for(const scenario of scenarios) {
      let w=scenario.w;
      while(w>1e-14) {
        const part=Math.min(w,1/bins-mass);value+=part*scenario.r;mass+=part;w-=part;
        if(mass>=1/bins-1e-14){results.push(value/mass);mass=0;value=0;}
      }
    }
    if(mass>1e-10)results.push(value/mass);
    return results.map(n=>Number(n.toPrecision(10)));
  }
  function fit(hist,key,opts={}) {
    if(!hist || hist.status!=='prepared')return hist?.status==='unavailable'?hist:no('history','Storico non preparato');
    const asOf=time(opts.asOf);if(!finite(asOf)||!horizon[key])return no('horizon','Data o durata non valida');
    const {times,close,reference,vol,momentum,bad,annual,feature,cadence}=hist;
    const end=lastAt(times,asOf), h=horizon[key][cadence==='daily'?0:1];
    if(end<feature+h+8 || !(reference[end]>0) || !finite(vol[end]))return no('support','Storico recente insufficiente o discontinuo');
    const first=hist.segmentStart[end]||0;
    const today=times[end], totalYears=(today-times[first])/YEAR;
    const pools=[],windowCoverage=[];
    for(const [years,prior] of windows) {
      const covered=totalYears>=years*.95;
      if(!covered){windowCoverage.push({years,used:false,origins:0});continue;}
      const start=Math.max(first+feature,lastAt(times,today-years*YEAR-1)+1);
      const pool=[];
      for(let origin=start;origin<end;origin++) {
        const t=terminalIndex(hist,origin,key,end);
        if(t<0 || vol[origin]===null || bad[t]!==bad[origin] || !(close[origin]>0))continue;
        const r=close[t]/close[origin];
        if(!(r>0)||!finite(r))continue;
        const distance=Math.abs(Math.log((vol[origin]+.0001)/(vol[end]+.0001)))+
          .25*Math.abs(momentum[origin]-momentum[end]);
        const age=(today-times[t])/YEAR;
        pool.push({origin,r,w:Math.pow(.5,age/2)*(.35+.65/(1+distance))});
      }
      const used=pool.length>=8;
      windowCoverage.push({years,used,origins:pool.length});
      if(used)pools.push({years,prior,pool,mass:sum(pool.map(s=>s.w))});
    }
    if(!pools.length)return first>0
      ? no('native_break','Storico comparabile dopo una discontinuità insufficiente per questa durata')
      : no('windows','Nessuna finestra storica con almeno otto orizzonti conclusi e confrontabili');
    // Overlapping lookback pools reference the SAME historical origin.
    const normalized=sum(pools.map(p=>p.prior)), weights=new Map();
    for(const p of pools)for(const e of p.pool){
      const w=e.w/p.mass*p.prior/normalized, prior=weights.get(e.origin);
      if(prior)prior.w+=w;else weights.set(e.origin,{r:e.r,w});
    }
    const scenarios=[...weights.values()];
    const eff=1/(sum(scenarios.map(s=>s.w*s.w))*h);
    const rawMean=sum(scenarios.map(s=>s.r*s.w)), shrink=eff/(eff+8);
    const target=1+shrink*(rawMean-1);
    for(const s of scenarios)s.r*=target/rawMean;
    let dividendYield=0, incomeCoverage=hist.dividendCoverage;
    if(incomeCoverage==='accumulating'&&hist.dividends.some(x=>x.t<=today&&x.amount>0))incomeCoverage='unknown';
    if(incomeCoverage==='observed') {
      let invalid=false;
      for(const p of pools){
        let yieldSum=0;
        for(const d of hist.dividends){
          if(d.t>today)break;
          if(d.t<=today-p.years*YEAR)continue;
          const i=lastAt(times,d.t-1);
          if(i<0||!(reference[i]>0)||!finite(d.amount)||d.amount<0){invalid=true;break;}
          let scale=1;
          if(hist.priceBasis==='unadjusted_price')
            for(const split of hist.splitEvents)if(split.t>times[i]&&split.t<=d.t)scale*=split.ratio;
          yieldSum+=d.amount*scale/reference[i];
        }
        dividendYield+=p.prior/normalized*yieldSum/p.years*horizon[key][2];
      }
      if(invalid||!finite(dividendYield)){dividendYield=0;incomeCoverage='unknown';}
    }
    const factors=compress(scenarios);
    if(factors.length!==bins||factors.some(r=>!(r>0)||!finite(r)))return no('distribution','Distribuzione non disponibile');
    return {status:'available',modelId,isin:hist.isin,key,horizonId:key,cadence,stepCount:h,horizonSessions:cadence==='daily'?h:null,
      yearsUsed:pools.map(p=>p.years),windowCoverage,historyAt:today,historyCount:end+1,fitAt:asOf,
      referenceCloseEUR:reference[end],priceBasis:hist.priceBasis,historyExchange:hist.exchange,segmentStartAt:times[first],historySource:hist.historySource,assetType:opts.assetType||null,
      effectiveBlocks:+eff.toFixed(2),quality:['native_price_observed','provider_price_observed'].includes(hist.priceBasis)?'native_adjustments_unverified':eff<4?'limited':'historical_uncalibrated',factors,dividendYield,
      dividendCoverage:incomeCoverage,incomeBasis:incomeCoverage==='unknown'?'price_only':'price_plus_cash_dividends'};
  }

  function basis(f,opts) {
    if(!f || f.status!=='available')return f?.status==='unavailable'?f:no('fit','Stima storica non disponibile');
    const asOf=time(opts.asOf),capital=opts.capital,assetType=opts.assetType||f.assetType;
    if(f.modelId!==modelId||!horizon[f.key]||!Array.isArray(f.factors)||f.factors.length!==bins||
       f.factors.some(x=>!(x>0)||!finite(x))||!finite(f.dividendYield)||f.dividendYield<0||!finite(f.historyAt)||
       !finite(f.fitAt)||!(f.referenceCloseEUR>0)||!finite(f.referenceCloseEUR))return no('fit_integrity','Record modello incompleto o incompatibile');
    if(!finite(asOf)||asOf<f.fitAt||asOf<f.historyAt||asOf-f.historyAt>(f.cadence==='weekly'?12:7)*DAY)return no('fit_stale','Storico scaduto, futuro o non ancora disponibile alla data richiesta');
    if(!(capital>2)||!finite(capital)||!['stock','etf'].includes(assetType)||f.assetType&&assetType!==f.assetType)
      return no('investment','Capitale o tipo di strumento non coerente');
    let bid,ask,quoteAt,exchange,valuation;
    if(opts.mode==='backtest'||opts.mode==='last_close'){
      const spread=opts.spreadBps/10000;
      if(!finite(opts.spreadBps)||spread<0||spread>=2)return no('spread','Spread di scenario richiesto');
      bid=f.referenceCloseEUR*(1-spread/2);ask=f.referenceCloseEUR*(1+spread/2);
      quoteAt=f.historyAt;exchange=null;valuation=opts.mode;
    }else{
      const q=opts.quote;
      if(opts.marketOpen===false||!q||q.currency!=='EUR'||!q.exchange||!finite(q.bid)||!finite(q.ask)||!(q.bid>0)||q.ask<q.bid)
        return no('quote','Bid/ask EUR eseguibili non verificati');
      if(![q.bidAt,q.askAt].every(t=>finite(t)&&t<=asOf&&asOf-t<=120000)||Math.abs(q.bidAt-q.askAt)>60000)
        return no('quote_stale','Bid e ask scaduti, futuri o non sincronizzati');
      if((q.isin&&q.isin!==f.isin)||(f.historyExchange&&q.exchange!==f.historyExchange&&q.isin!==f.isin))return no('identity','ISIN della quotazione non coerente');
      ({bid,ask,exchange}=q);quoteAt=Math.min(q.bidAt,q.askAt);valuation='live';
      if(Math.abs(Math.log((bid+ask)/2/f.referenceCloseEUR))>Math.log(1.25))return no('scale','Scarto oltre la soglia del 25% dalla chiusura in EUR: verificare scala, split e identità');
    }
    return {status:'available',asOf,capital,assetType,bid,ask,quoteAt,exchange,valuation,mid:(bid+ask)/2};
  }
  function payoff(f,b,future,dividend) {
    const qty=(b.capital-1)/b.ask,proceeds=qty*future*b.bid/b.mid;
    const taxable=proceeds-(b.assetType==='stock'?b.capital+1:b.capital-1);
    const gainTax=.26*Math.max(0,taxable), stamp=qty*future*.002*horizon[f.key][2];
    const netPriceOnly=proceeds-1-gainTax-stamp-b.capital;
    const netDividend=qty*dividend*(b.assetType==='stock'?.85*.74:.74);
    return {netPriceOnly,net:netPriceOnly+netDividend};
  }
  function price(f,opts={}) {
    const b=basis(f,opts);if(b.status!=='available')return b;
    const future=f.factors.map(s=>s*b.mid),targetPriceEUR=sum(future)/bins;
    const dv=b.mid*f.dividendYield;
    const net=[],priceOnly=[];
    for(const v of future){const r=payoff(f,b,v,dv);net.push(r.net);priceOnly.push(r.netPriceOnly);}
    function metrics(array) {
      array.sort((a,b)=>a-b);
      const mean=sum(array)/bins,tail=array[Math.ceil(.1*bins)-1];
      return [mean,100*mean/b.capital,100*array.filter(x=>x>0).length/bins,tail,100*tail/b.capital];
    }
    const [meanNetEUR,meanNetPct,probabilityProfitPct,p10NetEUR,p10NetPct]=metrics(net);
    const [meanNetPriceOnlyEUR,meanNetPriceOnlyPct,probabilityProfitPriceOnlyPct,p10NetPriceOnlyEUR,p10NetPriceOnlyPct]=metrics(priceOnly);
    return {status:'available',modelId,isin:f.isin,key:f.key,priceBasis:f.priceBasis,historyExchange:f.historyExchange,referenceCloseEUR:f.referenceCloseEUR,valuation:b.valuation,quality:f.quality,cadence:f.cadence,
      yearsUsed:f.yearsUsed,windowCoverage:f.windowCoverage,stepCount:f.stepCount,historyCount:f.historyCount,historyAt:f.historyAt,
      effectiveBlocks:f.effectiveBlocks,entryAsk:b.ask,quoteAt:b.quoteAt,currency:'EUR',exchange:b.exchange,capitalEUR:b.capital,
      incomeBasis:f.incomeBasis,dividendCoverage:f.dividendCoverage,grossCashDividendEURPerShare:dv,
      targetPriceEUR,priceReturnPct:(targetPriceEUR/b.ask-1)*100,meanNetEUR,meanNetPct,probabilityProfitPct,p10NetEUR,p10NetPct,
      meanNetPriceOnlyEUR,meanNetPriceOnlyPct,probabilityProfitPriceOnlyPct,p10NetPriceOnlyEUR,p10NetPriceOnlyPct};
  }
  function realized(f,opts,terminalMidEUR,grossDividendsEURPerShare=0) {
    const b=basis(f,opts);if(b.status!=='available')return b;
    if(!finite(terminalMidEUR)||!(terminalMidEUR>0)||!finite(grossDividendsEURPerShare)||grossDividendsEURPerShare<0)
      return no('outcome','Prezzo finale o distribuzioni non verificati');
    const v=payoff(f,b,terminalMidEUR,grossDividendsEURPerShare);
    return {status:'available',netEUR:v.net,netPct:v.net/b.capital*100,netPriceOnlyEUR:v.netPriceOnly,
      netPriceOnlyPct:v.netPriceOnly/b.capital*100,priceReturnPct:(terminalMidEUR/b.ask-1)*100};
  }
  function baseline(f,opts={}) {
    if(!f || f.status!=='available')return f?.status==='unavailable'?f:no('fit','Stima storica non disponibile');
    const result=price({...f,factors:Array(bins).fill(1)},opts);
    return {...result,baselineId:'flat_mid_same_costs_and_estimated_cash'};
  }
  const estimate=(history,key,options)=>price(fit(history,key,options),options);
  const priceAtClose=(f,opts)=>price(f,{...opts,mode:'last_close'});
  return Object.freeze({modelId,horizons:Object.freeze(Object.keys(horizon)),prepare,terminalIndex,fit,price,priceAtClose,baseline,estimate,realized});
})();

  const ALGSTO_SEED = {"schema":1,"asOf":"2026-12-09T18:00:00Z","anchor":"2025-12-09","manifestUrl":"https://valfredalf-crypto.github.io/d-4-38/segnali/algsto/v1/snapshots/20261209T180000Z-r1/manifest.json","manifestSha256":"c3e790d9dfb00d6f73503f230dbc75a431d23f092a7a4243d2d2d43914c3f202","rows":{"AT00000FACC2":{"kind":"stock","name":"FACC","historySource":"Yahoo Finance · Deutsche Börse","priceBasis":"native_price_observed","exchange":"XFRA","identityEvidence":"ISIN, ticker, sede e valuta EUR da Deutsche Börse","currency":"EUR","historyDigest":"d44223ed96b05f8dc1b135c6afd0b71695d1377f4cac786189d885553a4c1e6a","fits":{"1w":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT00000FACC2","key":"1w","horizonId":"1w","cadence":"daily","stepCount":5,"horizonSessions":5,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":242},{"years":3,"used":true,"origins":733},{"years":5,"used":true,"origins":1238}],"historyAt":1796774399000,"historyCount":2526,"fitAt":1796839200000,"referenceCloseEUR":16.66,"priceBasis":"native_price_observed","historyExchange":"XFRA","segmentStartAt":1605052799000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":126.74,"quality":"native_adjustments_unverified","factors":[0.8683682794,0.9015101682,0.9219762647,0.9324339716,0.9394984207,0.9467150694,0.950666482,0.9542427837,0.9580975213,0.9620433509,0.9649165102,0.9688229461,0.9718315934,0.9748475973,0.9775781032,0.9804502287,0.9836460187,0.9853236951,0.9871488296,0.9894535546,0.9914526666,0.9942005534,0.9963915827,0.9977882668,1.000268078,1.002601238,1.005085115,1.008745612,1.011789278,1.014998767,1.018100907,1.021061166,1.024274646,1.027565367,1.031292114,1.035693487,1.040521631,1.046091711,1.052229053,1.059538678,1.066840429,1.074986509,1.083660325,1.090586592,1.100901048,1.113696352,1.128707645,1.200538332],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"3m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT00000FACC2","key":"3m","horizonId":"3m","cadence":"daily","stepCount":63,"horizonSessions":63,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":191},{"years":3,"used":true,"origins":693},{"years":5,"used":true,"origins":1204}],"historyAt":1796774399000,"historyCount":2526,"fitAt":1796839200000,"referenceCloseEUR":16.66,"priceBasis":"native_price_observed","historyExchange":"XFRA","segmentStartAt":1605052799000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":9.35,"quality":"native_adjustments_unverified","factors":[0.7500838465,0.7657661321,0.7792607928,0.7854632978,0.7959927646,0.8099629082,0.8245896526,0.8349567075,0.8478126296,0.8587174283,0.8687080083,0.8833187608,0.8933516474,0.9032926618,0.9181962055,0.9310482364,0.9447039272,0.9575831716,0.9664292254,0.9744363537,0.9900037348,1.008821549,1.023906509,1.040525537,1.069243131,1.08125532,1.092956099,1.105018214,1.116385891,1.131479819,1.139101256,1.148378416,1.157881809,1.169351162,1.177947106,1.186820319,1.197376062,1.207637483,1.216662086,1.224989816,1.232555455,1.240802636,1.256064219,1.266228425,1.280855774,1.298780424,1.32241347,1.397595769],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"6m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT00000FACC2","key":"6m","horizonId":"6m","cadence":"daily","stepCount":126,"horizonSessions":126,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":128},{"years":3,"used":true,"origins":630},{"years":5,"used":true,"origins":1141}],"historyAt":1796774399000,"historyCount":2526,"fitAt":1796839200000,"referenceCloseEUR":16.66,"priceBasis":"native_price_observed","historyExchange":"XFRA","segmentStartAt":1605052799000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":4.07,"quality":"native_adjustments_unverified","factors":[0.6586188169,0.7098117277,0.7373629396,0.7620505305,0.7870079836,0.8025894582,0.8161179735,0.8344448011,0.8462611772,0.8526737745,0.8648205086,0.8741047069,0.8882685478,0.8993416926,0.905675992,0.9118643856,0.9232240429,0.9352953548,0.9434924216,0.9528912922,0.964317286,0.975467933,0.9909307529,1.003251865,1.018420957,1.031856586,1.042664559,1.06044606,1.08143498,1.101022416,1.135633828,1.178636076,1.213170513,1.242665237,1.270804951,1.290143489,1.306663163,1.31903842,1.334529377,1.35302599,1.370572505,1.391185637,1.427174267,1.44312478,1.455680171,1.473294607,1.507800756,1.57527044],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"1y":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT00000FACC2","key":"1y","horizonId":"1y","cadence":"daily","stepCount":252,"horizonSessions":252,"yearsUsed":[3,5],"windowCoverage":[{"years":1,"used":false,"origins":2},{"years":3,"used":true,"origins":504},{"years":5,"used":true,"origins":1015}],"historyAt":1796774399000,"historyCount":2526,"fitAt":1796839200000,"referenceCloseEUR":16.66,"priceBasis":"native_price_observed","historyExchange":"XFRA","segmentStartAt":1605052799000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":2.66,"quality":"native_adjustments_unverified","factors":[0.584461947,0.6147839468,0.6276571024,0.640304209,0.6504193343,0.6643475993,0.6843002008,0.7066463028,0.7279208159,0.7401742644,0.7568656675,0.7790570023,0.7937052125,0.812284002,0.8329708531,0.8474165416,0.8672147072,0.8962061395,0.9273308844,0.9860840135,1.026540091,1.042170229,1.060226945,1.075198323,1.093219557,1.11162273,1.130967858,1.153031776,1.169255061,1.192954991,1.21997363,1.262929403,1.318700112,1.344123374,1.369973201,1.392592718,1.410367796,1.440034976,1.472721738,1.508795945,1.55690637,1.627092205,1.698719029,1.758900535,1.80443402,1.849975627,1.943220916,2.046813761],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"}},"replay":{"1w":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":-0.039938,"probabilityProfitPct":45.833333,"p10NetPct":-4.80238,"baselineNetPct":-0.243589,"incomeBasis":"price_only","endDate":"2025-12-16","observedNetPct":2.988705,"errorPp":-3.028643},"3m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":1.335684,"probabilityProfitPct":47.916667,"p10NetPct":-15.860542,"baselineNetPct":-0.2897,"incomeBasis":"price_only","endDate":"2026-03-13","observedNetPct":22.212466,"errorPp":-20.876783},"6m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":0.575427,"probabilityProfitPct":54.166667,"p10NetPct":-19.463155,"baselineNetPct":-0.33964,"incomeBasis":"price_only","endDate":"2026-06-15","observedNetPct":39.427504,"errorPp":-38.852077},"1y":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":-1.001276,"probabilityProfitPct":47.916667,"p10NetPct":-21.628269,"baselineNetPct":-0.43952,"incomeBasis":"price_only","endDate":"2026-12-08","observedNetPct":35.717105,"errorPp":-36.718382}}},"AT0000606306":{"kind":"stock","name":"Raiffeisen Bank International","historySource":"Yahoo Finance · Deutsche Börse","priceBasis":"native_price_observed","exchange":"XETR","identityEvidence":"ISIN, ticker, sede e valuta EUR da Deutsche Börse","currency":"EUR","historyDigest":"a5a056062b43afa9ffba480a8061dff89a5b4cc65ae2b6edb5bca505a632eefa","fits":{"1w":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000606306","key":"1w","horizonId":"1w","cadence":"daily","stepCount":5,"horizonSessions":5,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":242},{"years":3,"used":true,"origins":735},{"years":5,"used":true,"origins":1130}],"historyAt":1796774399000,"historyCount":2535,"fitAt":1796839200000,"referenceCloseEUR":58.55,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1645747199000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":124.83,"quality":"native_adjustments_unverified","factors":[0.8917462571,0.9226715504,0.9320942045,0.9401780336,0.9454383858,0.9524643553,0.958180853,0.9625845545,0.9674972273,0.9723226067,0.9756210536,0.9775591677,0.9796796842,0.9817777032,0.9833705358,0.9854390679,0.9885088858,0.9901679642,0.9930366029,0.9956964974,0.9978207839,1.000443776,1.002896918,1.005193381,1.00678157,1.008536693,1.010496439,1.01234004,1.015505654,1.018911759,1.021449273,1.024268347,1.026908622,1.029327647,1.032661722,1.036290906,1.040208979,1.04291979,1.046625181,1.051719223,1.056101829,1.060004786,1.065194092,1.07146068,1.079409565,1.09247867,1.119364827,1.164949325],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"3m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000606306","key":"3m","horizonId":"3m","cadence":"daily","stepCount":63,"horizonSessions":63,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":191},{"years":3,"used":true,"origins":695},{"years":5,"used":true,"origins":1092}],"historyAt":1796774399000,"historyCount":2535,"fitAt":1796839200000,"referenceCloseEUR":58.55,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1645747199000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":9.32,"quality":"native_adjustments_unverified","factors":[0.8047538904,0.8334459628,0.8482214415,0.865016085,0.8797719472,0.8914226323,0.9009260453,0.9132368111,0.9244513385,0.9387304295,0.94781745,0.954915522,0.9628669219,0.9709920883,0.9771915708,0.9834960178,0.9895494292,0.9995686796,1.011378612,1.020985406,1.029641062,1.035906299,1.044491971,1.050159555,1.05982639,1.069560546,1.084348977,1.093666425,1.103604652,1.113851623,1.123972775,1.136457382,1.146883002,1.162314214,1.173952471,1.182468654,1.197082987,1.207019114,1.214096048,1.224480794,1.240129531,1.248793658,1.264714532,1.280854368,1.307543496,1.333687544,1.373723555,1.419086884],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"6m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000606306","key":"6m","horizonId":"6m","cadence":"daily","stepCount":126,"horizonSessions":126,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":128},{"years":3,"used":true,"origins":632},{"years":5,"used":true,"origins":1029}],"historyAt":1796774399000,"historyCount":2535,"fitAt":1796839200000,"referenceCloseEUR":58.55,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1645747199000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":4.04,"quality":"native_adjustments_unverified","factors":[0.7068836532,0.7416877748,0.769839508,0.8007891973,0.8437470861,0.8907022983,0.9142881587,0.9373521634,0.9537169537,0.9764934483,0.9883612709,0.9990425042,1.006813177,1.017672173,1.026705017,1.034223539,1.046306654,1.055782387,1.062954873,1.071288458,1.083937504,1.094469106,1.103547788,1.117041784,1.128751628,1.14137976,1.155341035,1.16946766,1.179796164,1.190045824,1.196606611,1.199822412,1.206241528,1.216267442,1.223108919,1.228460618,1.233173603,1.2394895,1.244211736,1.250746857,1.263150101,1.278767913,1.30013196,1.33817979,1.376123834,1.403438708,1.441727163,1.478122797],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"1y":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000606306","key":"1y","horizonId":"1y","cadence":"daily","stepCount":252,"horizonSessions":252,"yearsUsed":[3,5],"windowCoverage":[{"years":1,"used":false,"origins":2},{"years":3,"used":true,"origins":506},{"years":5,"used":true,"origins":903}],"historyAt":1796774399000,"historyCount":2535,"fitAt":1796839200000,"referenceCloseEUR":58.55,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1645747199000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":2.58,"quality":"native_adjustments_unverified","factors":[0.7009028765,0.7310791942,0.7492680376,0.7808445743,0.8150952253,0.8332129612,0.8466321832,0.8618222341,0.8768580943,0.8953800177,0.9210776057,0.9430510971,0.9641150268,0.9786146216,1.000538904,1.015618074,1.039458856,1.072007237,1.087192956,1.104307107,1.122581915,1.13720424,1.152851656,1.167479572,1.190839478,1.211417616,1.224284429,1.24018346,1.253545982,1.267384238,1.279730026,1.290492621,1.303122078,1.312507157,1.324683241,1.336367676,1.347318059,1.363002852,1.382434237,1.406156908,1.443436268,1.480547751,1.50129245,1.518564769,1.538482457,1.550086832,1.577047788,1.660443128],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"}},"replay":{"1w":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":0.087057,"probabilityProfitPct":54.166667,"p10NetPct":-5.598308,"baselineNetPct":-0.243589,"incomeBasis":"price_only","endDate":"2025-12-16","observedNetPct":2.2745,"errorPp":-2.187443},"3m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":2.457292,"probabilityProfitPct":64.583333,"p10NetPct":-11.808757,"baselineNetPct":-0.2897,"incomeBasis":"price_only","endDate":"2026-03-13","observedNetPct":0.778464,"errorPp":1.678828},"6m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":2.424607,"probabilityProfitPct":66.666667,"p10NetPct":-19.143741,"baselineNetPct":-0.33964,"incomeBasis":"price_only","endDate":"2026-06-15","observedNetPct":29.515219,"errorPp":-27.090612},"1y":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":4.1805,"probabilityProfitPct":56.25,"p10NetPct":-13.669569,"baselineNetPct":-0.43952,"incomeBasis":"price_only","endDate":"2026-12-08","observedNetPct":43.528343,"errorPp":-39.347843}}},"AT0000730007":{"kind":"stock","name":"Andritz","historySource":"Yahoo Finance · Deutsche Börse","priceBasis":"native_price_observed","exchange":"XETR","identityEvidence":"ISIN, ticker, sede e valuta EUR da Deutsche Börse","currency":"EUR","historyDigest":"1a5c34bdcbdd22d6c866379c17b98d4542cc8b42b5442b48e377706abe195d5e","fits":{"1w":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000730007","key":"1w","horizonId":"1w","cadence":"daily","stepCount":5,"horizonSessions":5,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":242},{"years":3,"used":true,"origins":734},{"years":5,"used":true,"origins":1242}],"historyAt":1796774399000,"historyCount":2520,"fitAt":1796839200000,"referenceCloseEUR":84.1,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1481327999000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":128.45,"quality":"native_adjustments_unverified","factors":[0.9059423794,0.9316315035,0.9476467029,0.9551962977,0.9600791333,0.9652608106,0.9682557188,0.9705939961,0.9736201834,0.9765593029,0.9785573525,0.9802141195,0.981784338,0.9837865592,0.9858251546,0.987635813,0.9891488491,0.9913552766,0.9936408322,0.9953367216,0.9963581638,0.9981194085,1.000033654,1.002262749,1.00391934,1.00580152,1.007423447,1.009087128,1.011046396,1.013296753,1.015156956,1.016824,1.018825733,1.020307453,1.022239386,1.02383395,1.025917485,1.028374502,1.031038192,1.033928838,1.03693605,1.040673724,1.044748909,1.048866571,1.056097217,1.063739016,1.078158627,1.108764616],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"3m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000730007","key":"3m","horizonId":"3m","cadence":"daily","stepCount":63,"horizonSessions":63,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":191},{"years":3,"used":true,"origins":694},{"years":5,"used":true,"origins":1207}],"historyAt":1796774399000,"historyCount":2520,"fitAt":1796839200000,"referenceCloseEUR":84.1,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1481327999000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":9.64,"quality":"native_adjustments_unverified","factors":[0.7664490259,0.8350828403,0.8709627233,0.8892180784,0.9109538437,0.9234457325,0.9328879084,0.9414918907,0.9457213946,0.9538316876,0.9608726834,0.9669006492,0.9717656231,0.9756219084,0.9814920437,0.9865648027,0.9898886239,0.9940133653,0.9983628062,1.002496093,1.010062288,1.013966003,1.021233148,1.026745022,1.03102518,1.034801466,1.040091984,1.045647311,1.04898316,1.05369021,1.058762354,1.062812218,1.066511434,1.071332851,1.077346412,1.082522417,1.087437466,1.091959966,1.098125394,1.105698967,1.115461517,1.125617195,1.136527051,1.146173436,1.158955597,1.180740752,1.207272917,1.252503515],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"6m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000730007","key":"6m","horizonId":"6m","cadence":"daily","stepCount":126,"horizonSessions":126,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":128},{"years":3,"used":true,"origins":631},{"years":5,"used":true,"origins":1144}],"historyAt":1796774399000,"historyCount":2520,"fitAt":1796839200000,"referenceCloseEUR":84.1,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1481327999000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":4.23,"quality":"native_adjustments_unverified","factors":[0.7319980949,0.7902637282,0.8268224213,0.8704988799,0.8919383909,0.9086582813,0.9203606631,0.9311639697,0.9413889112,0.9514462212,0.9599501237,0.9658835569,0.970377363,0.9764334786,0.9812220034,0.986250424,0.9928322992,0.9992786578,1.0057713,1.012424342,1.019600358,1.023738495,1.028269423,1.034474293,1.041164362,1.044323979,1.048525728,1.053989102,1.058428925,1.063177666,1.067578005,1.075122873,1.083292115,1.088879117,1.09626905,1.106042564,1.112646711,1.122012018,1.131790742,1.141875256,1.153756083,1.160572439,1.168737219,1.180511378,1.205730581,1.236458926,1.27121708,1.315746031],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"1y":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000730007","key":"1y","horizonId":"1y","cadence":"daily","stepCount":252,"horizonSessions":252,"yearsUsed":[3,5],"windowCoverage":[{"years":1,"used":false,"origins":2},{"years":3,"used":true,"origins":505},{"years":5,"used":true,"origins":1018}],"historyAt":1796774399000,"historyCount":2520,"fitAt":1796839200000,"referenceCloseEUR":84.1,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1481327999000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":2.7,"quality":"native_adjustments_unverified","factors":[0.7832918169,0.8110875349,0.8248489495,0.8337796949,0.8465938859,0.8540061777,0.8632807709,0.8752166744,0.8862874051,0.8986595766,0.9119467652,0.9205080453,0.9317323063,0.945093217,0.9563419501,0.9684427817,0.9789993066,0.9909248526,1.002538531,1.012304762,1.023212284,1.030556607,1.037079629,1.046750811,1.053898973,1.061714946,1.072775471,1.083835858,1.097065034,1.10660968,1.121335927,1.129766936,1.138543702,1.143873464,1.151796718,1.15938942,1.163399329,1.167204227,1.173466111,1.18092452,1.188229497,1.196237529,1.205246761,1.21619036,1.228695714,1.246417289,1.257102661,1.317355462],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"}},"replay":{"1w":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":-0.317764,"probabilityProfitPct":50,"p10NetPct":-3.840021,"baselineNetPct":-0.243589,"incomeBasis":"price_only","endDate":"2025-12-16","observedNetPct":0.337891,"errorPp":-0.655655},"3m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":0.161978,"probabilityProfitPct":54.166667,"p10NetPct":-12.251869,"baselineNetPct":-0.2897,"incomeBasis":"price_only","endDate":"2026-03-13","observedNetPct":-0.913015,"errorPp":1.074993},"6m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":0.252448,"probabilityProfitPct":52.083333,"p10NetPct":-17.551611,"baselineNetPct":-0.33964,"incomeBasis":"price_only","endDate":"2026-06-15","observedNetPct":17.465783,"errorPp":-17.213335},"1y":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":-0.081569,"probabilityProfitPct":47.916667,"p10NetPct":-13.036735,"baselineNetPct":-0.43952,"incomeBasis":"price_only","endDate":"2026-12-08","observedNetPct":22.749631,"errorPp":-22.8312}}},"AT0000746409":{"kind":"stock","name":"VERBUND","historySource":"Yahoo Finance · Deutsche Börse","priceBasis":"native_price_observed","exchange":"XETR","identityEvidence":"ISIN, ticker, sede e valuta EUR da Deutsche Börse","currency":"EUR","historyDigest":"d0d7b000702ec015f3dcae801de5b7f94bb39c668e1a835e04213852405d5fe3","fits":{"1w":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000746409","key":"1w","horizonId":"1w","cadence":"daily","stepCount":5,"horizonSessions":5,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":242},{"years":3,"used":true,"origins":732},{"years":5,"used":true,"origins":1242}],"historyAt":1796774399000,"historyCount":2531,"fitAt":1796839200000,"referenceCloseEUR":72.35,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1481327999000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":128.61,"quality":"native_adjustments_unverified","factors":[0.9123231226,0.9419037712,0.9533291068,0.9578687977,0.9612922397,0.964739546,0.9672392216,0.9702734773,0.9727425646,0.9748669132,0.9767721703,0.9793402808,0.9815540002,0.9831636522,0.9848924729,0.9869319729,0.9885937814,0.9903827584,0.9923872284,0.9944214679,0.9963359149,0.9982464921,1.000326192,1.001846316,1.003178146,1.004985551,1.00643614,1.007793445,1.009186762,1.010795385,1.013073165,1.014879386,1.01611575,1.017275919,1.018673522,1.020107439,1.022327972,1.024283915,1.026288987,1.028600157,1.031495608,1.034341065,1.037970006,1.041003731,1.044961387,1.049441528,1.056516797,1.077259917],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"3m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000746409","key":"3m","horizonId":"3m","cadence":"daily","stepCount":63,"horizonSessions":63,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":191},{"years":3,"used":true,"origins":694},{"years":5,"used":true,"origins":1209}],"historyAt":1796774399000,"historyCount":2531,"fitAt":1796839200000,"referenceCloseEUR":72.35,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1481327999000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":9.52,"quality":"native_adjustments_unverified","factors":[0.7755233264,0.8303062047,0.8490107585,0.866997003,0.8841688075,0.9000267754,0.9065271037,0.9105789464,0.9154557821,0.9201765692,0.9252219147,0.9301033082,0.9353904504,0.9392431683,0.9430022582,0.9481857045,0.9539761122,0.9586413496,0.9631565281,0.9686538116,0.9733203293,0.9790459014,0.9840073382,0.988207093,0.9944110119,0.9991606427,1.004225463,1.010098329,1.01343658,1.016124709,1.021791766,1.028994648,1.036416704,1.044844369,1.052056787,1.059860957,1.070794902,1.084503138,1.099815479,1.106427681,1.118519368,1.127547767,1.145562656,1.164579499,1.179316509,1.189570662,1.213968138,1.278362762],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"6m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000746409","key":"6m","horizonId":"6m","cadence":"daily","stepCount":126,"horizonSessions":126,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":128},{"years":3,"used":true,"origins":631},{"years":5,"used":true,"origins":1146}],"historyAt":1796774399000,"historyCount":2531,"fitAt":1796839200000,"referenceCloseEUR":72.35,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1481327999000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":4.13,"quality":"native_adjustments_unverified","factors":[0.8036613874,0.8632694916,0.8774237931,0.8869938377,0.8943094967,0.9006744087,0.906871007,0.9110869438,0.9140793266,0.9173699819,0.9198571365,0.9237894238,0.9280401725,0.9314257187,0.9337774287,0.9367815431,0.9410333223,0.9449024094,0.9484249837,0.9516275859,0.9546032434,0.9582618735,0.9606213677,0.9647094748,0.9684523039,0.9710862756,0.9747540224,0.9775810841,0.9812178993,0.9859513064,0.9897092915,0.9951244516,1.00025505,1.008994688,1.022403565,1.030866948,1.04023088,1.055472325,1.076876193,1.090722928,1.109994441,1.133602083,1.163850871,1.179273866,1.193340785,1.206634386,1.228943933,1.263027258],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"},"1y":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"AT0000746409","key":"1y","horizonId":"1y","cadence":"daily","stepCount":252,"horizonSessions":252,"yearsUsed":[3,5],"windowCoverage":[{"years":1,"used":false,"origins":2},{"years":3,"used":true,"origins":505},{"years":5,"used":true,"origins":1020}],"historyAt":1796774399000,"historyCount":2531,"fitAt":1796839200000,"referenceCloseEUR":72.35,"priceBasis":"native_price_observed","historyExchange":"XETR","segmentStartAt":1481327999000,"historySource":"Yahoo Finance · Deutsche Börse","assetType":"stock","effectiveBlocks":2.72,"quality":"native_adjustments_unverified","factors":[0.7676134211,0.8432145977,0.857667351,0.8668738196,0.8732711285,0.8795434461,0.8843379624,0.8899819733,0.8943239637,0.8975147043,0.9013214746,0.9040898433,0.9083334517,0.911771818,0.9165892173,0.9203113195,0.924040757,0.9279084494,0.933310704,0.936176647,0.9411103362,0.9451011438,0.9484613906,0.9535002454,0.9580208241,0.9631614391,0.969110724,0.9762223071,0.9805646458,0.9882446484,0.9958843002,1.00568484,1.013032111,1.021958507,1.030837078,1.039972052,1.050876615,1.06476194,1.079122865,1.087754969,1.097644106,1.105977898,1.119494763,1.130385338,1.14864596,1.168176402,1.188341777,1.221416508],"dividendYield":0,"dividendCoverage":"unknown","incomeBasis":"price_only"}},"replay":{"1w":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":-0.670718,"probabilityProfitPct":45.833333,"p10NetPct":-4.330729,"baselineNetPct":-0.243589,"incomeBasis":"price_only","endDate":"2025-12-16","observedNetPct":-3.798568,"errorPp":3.12785},"3m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":-2.027057,"probabilityProfitPct":37.5,"p10NetPct":-9.73002,"baselineNetPct":-0.2897,"incomeBasis":"price_only","endDate":"2026-03-13","observedNetPct":2.226376,"errorPp":-4.253433},"6m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":-2.564673,"probabilityProfitPct":31.25,"p10NetPct":-11.73676,"baselineNetPct":-0.33964,"incomeBasis":"price_only","endDate":"2026-06-15","observedNetPct":-10.205076,"errorPp":7.640403},"1y":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":-3.19396,"probabilityProfitPct":33.333333,"p10NetPct":-14.730129,"baselineNetPct":-0.43952,"incomeBasis":"price_only","endDate":"2026-12-08","observedNetPct":10.350704,"errorPp":-13.544664}}},"DE0002635265":{"kind":"etf","name":"Pfandbriefe EUR (Dist)","historySource":"justETF · prezzi e distribuzioni in EUR","priceBasis":"provider_price_observed","exchange":null,"identityEvidence":"ISIN esatto nel profilo o nella richiesta justETF","currency":"EUR","historyDigest":"f76e01c5a87e36254ba7d5cec9435b6af112fd109dde2145f951fa564ec265c9","fits":{"1w":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635265","key":"1w","horizonId":"1w","cadence":"weekly","stepCount":1,"horizonSessions":null,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":52},{"years":3,"used":true,"origins":156},{"years":5,"used":true,"origins":260}],"historyAt":1796428799000,"historyCount":1149,"fitAt":1796839200000,"referenceCloseEUR":95.54,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1102118399000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":133.05,"quality":"native_adjustments_unverified","factors":[0.9888230206,0.9914871129,0.9929368535,0.9943099201,0.9950532649,0.9955612691,0.9957851115,0.9959925661,0.9962919598,0.9964841558,0.9968846384,0.9972633758,0.9975704914,0.997728754,0.9980358359,0.9983393475,0.9987184508,0.9988874699,0.9990590619,0.9991841438,0.9993841309,0.9997474425,0.9999013534,1.000003793,1.000231543,1.000400559,1.000522863,1.00072698,1.000950843,1.001240926,1.00133844,1.001459364,1.001633349,1.001867904,1.002123034,1.002316114,1.002815967,1.003019269,1.003119316,1.00327949,1.003624872,1.003950358,1.004414669,1.005075732,1.005439941,1.006056617,1.006669968,1.00991688],"dividendYield":0.00027636530430993325,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"3m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635265","key":"3m","horizonId":"3m","cadence":"weekly","stepCount":13,"horizonSessions":null,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":40},{"years":3,"used":true,"origins":144},{"years":5,"used":true,"origins":248}],"historyAt":1796428799000,"historyCount":1149,"fitAt":1796839200000,"referenceCloseEUR":95.54,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1102118399000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":9.38,"quality":"native_adjustments_unverified","factors":[0.9521211882,0.9739234334,0.9797946786,0.9820210456,0.9832683164,0.9856849484,0.9883771334,0.9897034351,0.9908834336,0.9912698315,0.9916324842,0.9919639023,0.9923769203,0.9931939384,0.9939730503,0.9941356288,0.994554092,0.9948734387,0.9953006316,0.99562537,0.9967000444,0.9972207047,0.997687152,0.9981922256,0.9986223277,0.9987263385,0.9991941248,0.9999833726,1.000403426,1.001387066,1.001813618,1.002025438,1.002466115,1.002632675,1.002985117,1.004098268,1.004996658,1.005314888,1.00598494,1.006768428,1.007678445,1.009593282,1.011969778,1.014634527,1.016059782,1.020935564,1.024567473,1.03222034],"dividendYield":0.0036050866928286833,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"6m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635265","key":"6m","horizonId":"6m","cadence":"weekly","stepCount":26,"horizonSessions":null,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":27},{"years":3,"used":true,"origins":131},{"years":5,"used":true,"origins":235}],"historyAt":1796428799000,"historyCount":1149,"fitAt":1796839200000,"referenceCloseEUR":95.54,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1102118399000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":4.13,"quality":"native_adjustments_unverified","factors":[0.9298036177,0.9718414156,0.9823840792,0.9834515143,0.9842891188,0.9847702766,0.9852416575,0.985551835,0.9861998132,0.9868728368,0.987108249,0.9881499976,0.9885082279,0.9893191643,0.9897732801,0.9899784033,0.9907671291,0.9915832041,0.9918894464,0.9923873142,0.9931855757,0.9934686755,0.9939821513,0.9956223856,0.997942294,0.9985364348,0.9993484535,1.000382459,1.002043608,1.003441389,1.004461887,1.005105957,1.005516947,1.006297083,1.007530197,1.00864532,1.009112734,1.010232085,1.011394351,1.013461461,1.014995432,1.017216127,1.020734406,1.02419814,1.026387072,1.029678354,1.034052226,1.038457064],"dividendYield":0.0072101733856573666,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"1y":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635265","key":"1y","horizonId":"1y","cadence":"weekly","stepCount":52,"horizonSessions":null,"yearsUsed":[3,5],"windowCoverage":[{"years":1,"used":false,"origins":1},{"years":3,"used":true,"origins":105},{"years":5,"used":true,"origins":209}],"historyAt":1796428799000,"historyCount":1149,"fitAt":1796839200000,"referenceCloseEUR":95.54,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1102118399000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":2.73,"quality":"native_adjustments_unverified","factors":[0.8860543883,0.9368503107,0.96489455,0.9687221749,0.9701611076,0.9718505347,0.9750375537,0.977170408,0.9799173304,0.983630121,0.9855037004,0.9863418675,0.9874407078,0.9886637594,0.9899117033,0.9902072619,0.9905686383,0.9913463313,0.9928382766,0.9970383685,0.9997310531,1.002432605,1.004073613,1.005413532,1.00666026,1.007417588,1.007950206,1.008882941,1.009439477,1.009923501,1.010763107,1.011799959,1.013100702,1.013961227,1.014855472,1.017665592,1.020105391,1.021687556,1.024757398,1.027568816,1.029559734,1.030916044,1.032465936,1.034606125,1.036047591,1.039022185,1.041600777,1.051631855],"dividendYield":0.013228997399746764,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"}},"replay":{"1w":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":-0.233563,"probabilityProfitPct":20.833333,"p10NetPct":-0.691372,"baselineNetPct":-0.227385,"incomeBasis":"price_plus_cash_dividends","endDate":"2025-12-12","observedNetPct":-0.561838,"errorPp":0.328275},"3m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":-0.042856,"probabilityProfitPct":50,"p10NetPct":-1.114393,"baselineNetPct":-0.078331,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-03-06","observedNetPct":-0.142084,"errorPp":0.099229},"6m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":0.10124,"probabilityProfitPct":72.916667,"p10NetPct":-1.357099,"baselineNetPct":0.083099,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-06-05","observedNetPct":-0.590476,"errorPp":0.691717},"1y":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":0.163344,"probabilityProfitPct":81.25,"p10NetPct":-7.019328,"baselineNetPct":0.303159,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-12-04","observedNetPct":-0.814469,"errorPp":0.977813}}},"DE0002635299":{"kind":"etf","name":"STOXX Europe Dividend 30 EUR (Dist)","historySource":"justETF · prezzi e distribuzioni in EUR","priceBasis":"provider_price_observed","exchange":null,"identityEvidence":"ISIN esatto nel profilo o nella richiesta justETF","currency":"EUR","historyDigest":"7814502982d17aa6e6b032b3a0889da3d63b3648f25089881f81ebe30280d890","fits":{"1w":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635299","key":"1w","horizonId":"1w","cadence":"weekly","stepCount":1,"horizonSessions":null,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":52},{"years":3,"used":true,"origins":156},{"years":5,"used":true,"origins":260}],"historyAt":1796428799000,"historyCount":1127,"fitAt":1796839200000,"referenceCloseEUR":26.2,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1584143999000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":138.39,"quality":"native_adjustments_unverified","factors":[0.933831464,0.9599982451,0.9696856247,0.974599327,0.9786945396,0.9829054603,0.986962777,0.9885332036,0.9897406208,0.9908599396,0.9916135319,0.9923760307,0.9941323493,0.9951717281,0.995973665,0.9963896877,0.9970626284,0.9985586669,0.9994163883,1.000056521,1.001131794,1.002566389,1.003439138,1.004138072,1.00468691,1.005579193,1.006661113,1.007282511,1.007979807,1.008919782,1.009857375,1.010462652,1.012044077,1.013233595,1.013877964,1.014423441,1.015311074,1.016297734,1.017355082,1.019049824,1.021744202,1.023585502,1.024824795,1.02676667,1.027831816,1.028940412,1.034544826,1.043114014],"dividendYield":0.0010812630008086351,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"3m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635299","key":"3m","horizonId":"3m","cadence":"weekly","stepCount":13,"horizonSessions":null,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":40},{"years":3,"used":true,"origins":144},{"years":5,"used":true,"origins":248}],"historyAt":1796428799000,"historyCount":1127,"fitAt":1796839200000,"referenceCloseEUR":26.2,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1584143999000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":9.73,"quality":"native_adjustments_unverified","factors":[0.8924189653,0.9292762228,0.9358552752,0.9444115761,0.9473788289,0.9515552249,0.9563691825,0.9634691489,0.9687993381,0.9756770975,0.9792514643,0.9830810328,0.9868028647,0.9909969482,0.993557821,0.9982900141,0.9999546299,1.002425799,1.007016212,1.010314612,1.013354844,1.015866714,1.017580935,1.019945819,1.025325634,1.028543256,1.033250974,1.036262831,1.037841589,1.040048016,1.041320503,1.044283931,1.046251882,1.050247813,1.053969921,1.055210376,1.056811968,1.058391186,1.063414389,1.069052014,1.075828763,1.082942074,1.089882155,1.101019976,1.104077571,1.108192334,1.116689519,1.147145373],"dividendYield":0.014104689680191214,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"6m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635299","key":"6m","horizonId":"6m","cadence":"weekly","stepCount":26,"horizonSessions":null,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":27},{"years":3,"used":true,"origins":131},{"years":5,"used":true,"origins":235}],"historyAt":1796428799000,"historyCount":1127,"fitAt":1796839200000,"referenceCloseEUR":26.2,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1584143999000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":4.17,"quality":"native_adjustments_unverified","factors":[0.8139164924,0.8789032696,0.9030897647,0.919579482,0.9262070873,0.945486609,0.9526115445,0.9588060067,0.9646430843,0.9705806836,0.9797800837,0.9827648322,0.9876385734,0.9928170716,0.9956718886,0.9981869302,1.001792211,1.006497239,1.009456184,1.018268992,1.022650409,1.027326782,1.032335246,1.038426621,1.04166558,1.043534328,1.046677913,1.052560316,1.059861899,1.061119749,1.062038188,1.06541727,1.068979759,1.071667473,1.076113548,1.085427067,1.091548328,1.098378592,1.100217763,1.103024101,1.107473025,1.108430591,1.109116999,1.115979935,1.122555842,1.141374058,1.155098214,1.170255751],"dividendYield":0.02820937936038243,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"1y":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635299","key":"1y","horizonId":"1y","cadence":"weekly","stepCount":52,"horizonSessions":null,"yearsUsed":[3,5],"windowCoverage":[{"years":1,"used":false,"origins":1},{"years":3,"used":true,"origins":105},{"years":5,"used":true,"origins":209}],"historyAt":1796428799000,"historyCount":1127,"fitAt":1796839200000,"referenceCloseEUR":26.2,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1584143999000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":2.72,"quality":"native_adjustments_unverified","factors":[0.7760002158,0.8116365143,0.844362941,0.8708584824,0.8850564329,0.8957670229,0.9101310575,0.9172728693,0.9283370825,0.9388634077,0.9525002343,0.9711698073,1.003917661,1.014630942,1.025950813,1.036181686,1.046468621,1.050892989,1.056378938,1.058375667,1.065224236,1.068975357,1.072025662,1.07672012,1.081261705,1.085565882,1.088507032,1.091167588,1.092091503,1.096850447,1.104343263,1.108168247,1.1108159,1.112174863,1.114175167,1.115557922,1.118302255,1.122286959,1.128049974,1.129859157,1.136702283,1.141668867,1.148583388,1.160613088,1.173085694,1.1885835,1.194680937,1.215627527],"dividendYield":0.057519463656770575,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"}},"replay":{"1w":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":-0.118421,"probabilityProfitPct":58.333333,"p10NetPct":-2.72374,"baselineNetPct":-0.161431,"incomeBasis":"price_plus_cash_dividends","endDate":"2025-12-12","observedNetPct":0.145489,"errorPp":-0.263909},"3m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":1.854462,"probabilityProfitPct":68.75,"p10NetPct":-4.652772,"baselineNetPct":0.782015,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-03-06","observedNetPct":4.884179,"errorPp":-3.029718},"6m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":3.103515,"probabilityProfitPct":68.75,"p10NetPct":-7.671044,"baselineNetPct":1.803789,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-06-05","observedNetPct":13.08091,"errorPp":-9.977395},"1y":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":4.681146,"probabilityProfitPct":70.833333,"p10NetPct":-9.985924,"baselineNetPct":3.846613,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-12-04","observedNetPct":18.66087,"errorPp":-13.979724}}},"DE0002635307":{"kind":"etf","name":"STOXX Europe 600 EUR (Dist)","historySource":"Yahoo Finance · storico rettificato per split","priceBasis":"split_adjusted_price","exchange":"XETRA","identityEvidence":"Deutsche Börse ISIN, ticker e sede coincidono","currency":"EUR","historyDigest":"663622e0e08e40cb6fa80c43a2c2a991fc800a79de74aefb555cd93a7b249938","fits":{"1w":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635307","key":"1w","horizonId":"1w","cadence":"daily","stepCount":5,"horizonSessions":5,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":242},{"years":3,"used":true,"origins":736},{"years":5,"used":true,"origins":1246}],"historyAt":1796774399000,"historyCount":2540,"fitAt":1796839200000,"referenceCloseEUR":64.9000015258789,"priceBasis":"split_adjusted_price","historyExchange":"XETRA","segmentStartAt":1481241599000,"historySource":"Yahoo Finance · storico rettificato per split","assetType":"etf","effectiveBlocks":128.14,"quality":"historical_uncalibrated","factors":[0.9405428448,0.9632955837,0.9711402944,0.9757364128,0.9803963574,0.9835271326,0.9850903922,0.9867570274,0.9883075839,0.989587393,0.9912854139,0.9920946571,0.9928549518,0.9942075867,0.9953611195,0.9959493817,0.9967179695,0.9975657905,0.998338477,0.9992281759,1.000144945,1.001185745,1.002348909,1.003324205,1.003970864,1.004837659,1.005606366,1.006102809,1.00665079,1.007334212,1.008012933,1.00869715,1.009486401,1.010550058,1.011531666,1.012331049,1.013055113,1.013940802,1.01565711,1.016934572,1.017844083,1.018822087,1.020226117,1.022150616,1.024370931,1.027918271,1.031395667,1.047560532],"dividendYield":0.0005181500229478781,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"3m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635307","key":"3m","horizonId":"3m","cadence":"daily","stepCount":63,"horizonSessions":63,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":191},{"years":3,"used":true,"origins":696},{"years":5,"used":true,"origins":1211}],"historyAt":1796774399000,"historyCount":2540,"fitAt":1796839200000,"referenceCloseEUR":64.9000015258789,"priceBasis":"split_adjusted_price","historyExchange":"XETRA","segmentStartAt":1481241599000,"historySource":"Yahoo Finance · storico rettificato per split","assetType":"etf","effectiveBlocks":9.48,"quality":"historical_uncalibrated","factors":[0.9187747338,0.9445531053,0.9553721451,0.9613642677,0.9649863525,0.9675453981,0.9706557853,0.9743455348,0.9766127694,0.9782673071,0.9797952562,0.9819904905,0.9841391981,0.9857976797,0.9869135516,0.989154687,0.9904125911,0.9925907804,0.9942831331,0.9957597111,0.9980057232,1.000149454,1.002134343,1.004956601,1.007720978,1.009896855,1.014024382,1.018586684,1.021051874,1.023888036,1.026746234,1.028767354,1.030692606,1.033176103,1.035023611,1.03846743,1.042779444,1.046352804,1.050420591,1.054646461,1.057680856,1.060194808,1.062593927,1.068170757,1.076083054,1.085023941,1.09313527,1.114119877],"dividendYield":0.006759081995775445,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"6m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635307","key":"6m","horizonId":"6m","cadence":"daily","stepCount":126,"horizonSessions":126,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":128},{"years":3,"used":true,"origins":633},{"years":5,"used":true,"origins":1148}],"historyAt":1796774399000,"historyCount":2540,"fitAt":1796839200000,"referenceCloseEUR":64.9000015258789,"priceBasis":"split_adjusted_price","historyExchange":"XETRA","segmentStartAt":1481241599000,"historySource":"Yahoo Finance · storico rettificato per split","assetType":"etf","effectiveBlocks":4.17,"quality":"historical_uncalibrated","factors":[0.8702893634,0.9234131529,0.9413220956,0.9526183885,0.9638288591,0.9697426079,0.973207714,0.9765747842,0.9811727012,0.9851976381,0.9880242185,0.9917001056,0.9950045043,0.9977782231,1.001014723,1.003813007,1.007197955,1.008768197,1.011302169,1.01351218,1.016644505,1.01964398,1.021273006,1.02284154,1.025102535,1.027130125,1.028553327,1.030873648,1.033352505,1.034477184,1.035856896,1.037990912,1.039648953,1.042127219,1.044980384,1.047937269,1.050722267,1.05346866,1.055577222,1.057947209,1.059910937,1.062774968,1.065310031,1.068762337,1.073050903,1.08261738,1.093077226,1.128080451],"dividendYield":0.01351816399155089,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"1y":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0002635307","key":"1y","horizonId":"1y","cadence":"daily","stepCount":252,"horizonSessions":252,"yearsUsed":[3,5],"windowCoverage":[{"years":1,"used":false,"origins":2},{"years":3,"used":true,"origins":507},{"years":5,"used":true,"origins":1022}],"historyAt":1796774399000,"historyCount":2540,"fitAt":1796839200000,"referenceCloseEUR":64.9000015258789,"priceBasis":"split_adjusted_price","historyExchange":"XETRA","segmentStartAt":1481241599000,"historySource":"Yahoo Finance · storico rettificato per split","assetType":"etf","effectiveBlocks":2.73,"quality":"limited","factors":[0.8684430873,0.9352194823,0.9571683184,0.9661909234,0.9701787461,0.9734615154,0.9767691049,0.9805712886,0.9844545269,0.9873866944,0.9909733949,0.9937344849,0.9971323989,1.001346183,1.004580732,1.00839444,1.01200601,1.016709426,1.020083574,1.022560112,1.024696944,1.026749987,1.029473273,1.03126336,1.033537231,1.035549319,1.038209582,1.040646286,1.042692114,1.04502282,1.046786083,1.048329285,1.049930264,1.052162733,1.056406384,1.059321599,1.062244441,1.066350532,1.070139258,1.073474094,1.078100149,1.082832281,1.086474109,1.091617881,1.095066124,1.102567909,1.114235442,1.150671617],"dividendYield":0.02731720176136632,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"}},"replay":{"1w":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":-0.236276,"probabilityProfitPct":54.166667,"p10NetPct":-2.410995,"baselineNetPct":-0.205326,"incomeBasis":"price_plus_cash_dividends","endDate":"2025-12-16","observedNetPct":0.058705,"errorPp":-0.294981},"3m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":0.842827,"probabilityProfitPct":62.5,"p10NetPct":-3.493053,"baselineNetPct":0.209421,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-03-13","observedNetPct":2.329037,"errorPp":-1.48621},"6m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":1.383021,"probabilityProfitPct":64.583333,"p10NetPct":-4.417927,"baselineNetPct":0.658602,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-06-15","observedNetPct":8.448545,"errorPp":-7.065524},"1y":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-09","predictedNetPct":2.750752,"probabilityProfitPct":85.416667,"p10NetPct":-2.592839,"baselineNetPct":1.552606,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-12-08","observedNetPct":11.44382,"errorPp":-8.693068}}},"DE0005933923":{"kind":"etf","name":"MDAX EUR (Acc)","historySource":"justETF · prezzi e distribuzioni in EUR","priceBasis":"provider_price_observed","exchange":null,"identityEvidence":"ISIN esatto nel profilo o nella richiesta justETF","currency":"EUR","historyDigest":"82f7f42f70e5a1d4ca25f869ecab36f68f72dcfa155228983b7aa551fafe0e01","fits":{"1w":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0005933923","key":"1w","horizonId":"1w","cadence":"weekly","stepCount":1,"horizonSessions":null,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":52},{"years":3,"used":true,"origins":156},{"years":5,"used":true,"origins":260}],"historyAt":1796428799000,"historyCount":1338,"fitAt":1796839200000,"referenceCloseEUR":247.46,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1584143999000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":135.15,"quality":"native_adjustments_unverified","factors":[0.9297867798,0.9447507989,0.9615692159,0.9654901016,0.9673301903,0.9708199262,0.9739549911,0.9761144037,0.97787879,0.9790850446,0.9811847652,0.9817499702,0.9839519286,0.9865631232,0.9880891135,0.9891018928,0.9911867196,0.9916617578,0.9931250867,0.9946101878,0.9957243144,0.9980442494,0.998651574,1.000366315,1.001575473,1.002364132,1.003831804,1.00516512,1.005860093,1.008197039,1.00965786,1.011925654,1.013318718,1.015520036,1.016534081,1.01789081,1.019717601,1.021250432,1.022220218,1.023872796,1.027656378,1.028963162,1.033024476,1.036684651,1.038807826,1.043910584,1.049658529,1.056648404],"dividendYield":0,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"3m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0005933923","key":"3m","horizonId":"3m","cadence":"weekly","stepCount":13,"horizonSessions":null,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":40},{"years":3,"used":true,"origins":144},{"years":5,"used":true,"origins":248}],"historyAt":1796428799000,"historyCount":1338,"fitAt":1796839200000,"referenceCloseEUR":247.46,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1584143999000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":9.39,"quality":"native_adjustments_unverified","factors":[0.8616174265,0.8942614294,0.901513901,0.9109358475,0.9168633362,0.9259704203,0.9315525569,0.9372989219,0.9421654819,0.9432280758,0.9436260452,0.9469131409,0.9501414412,0.950767936,0.9563506875,0.9599160272,0.9628822868,0.9740050944,0.9796328299,0.9819496771,0.9849194182,0.9869362668,0.988994215,0.9915391124,0.9937958178,0.9965544057,0.9986730812,1.001518087,1.006506531,1.013077021,1.018158161,1.024810588,1.031171649,1.034438218,1.037544154,1.042467832,1.045545263,1.04945372,1.052317384,1.060940379,1.076873133,1.081587668,1.089801587,1.097046458,1.106298916,1.129350226,1.140346073,1.193084068],"dividendYield":0,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"6m":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0005933923","key":"6m","horizonId":"6m","cadence":"weekly","stepCount":26,"horizonSessions":null,"yearsUsed":[1,3,5],"windowCoverage":[{"years":1,"used":true,"origins":27},{"years":3,"used":true,"origins":131},{"years":5,"used":true,"origins":235}],"historyAt":1796428799000,"historyCount":1338,"fitAt":1796839200000,"referenceCloseEUR":247.46,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1584143999000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":4.13,"quality":"native_adjustments_unverified","factors":[0.7862750747,0.875553222,0.8860362408,0.9094345017,0.9229913743,0.9277283142,0.9356443393,0.9414174745,0.9466011883,0.9546105657,0.9616315172,0.9643037446,0.9664151951,0.9681678573,0.9693986756,0.9737534902,0.9777493071,0.9790271703,0.9825468228,0.987523982,0.9890195516,0.9901496739,0.9940319851,1.001121606,1.004813727,1.006687468,1.00960221,1.013864145,1.01746741,1.021703557,1.024088316,1.028165534,1.034874769,1.044116809,1.049296116,1.052014674,1.05787014,1.068665723,1.074483827,1.076978602,1.084395402,1.095597881,1.097948655,1.101349047,1.112621816,1.131815311,1.158301903,1.194622537],"dividendYield":0,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"},"1y":{"status":"available","modelId":"algsto-whs-eur-1.0.0","isin":"DE0005933923","key":"1y","horizonId":"1y","cadence":"weekly","stepCount":52,"horizonSessions":null,"yearsUsed":[3,5],"windowCoverage":[{"years":1,"used":false,"origins":1},{"years":3,"used":true,"origins":105},{"years":5,"used":true,"origins":209}],"historyAt":1796428799000,"historyCount":1338,"fitAt":1796839200000,"referenceCloseEUR":247.46,"priceBasis":"provider_price_observed","historyExchange":null,"segmentStartAt":1584143999000,"historySource":"justETF · prezzi e distribuzioni in EUR","assetType":"etf","effectiveBlocks":2.7,"quality":"native_adjustments_unverified","factors":[0.7811297022,0.8557950627,0.8798446888,0.8969415789,0.9057871067,0.9199337786,0.9312159939,0.9373561269,0.9412734156,0.9439564791,0.9473791186,0.9553227588,0.9660300017,0.9677884914,0.9741558844,0.9772023682,0.9791784401,0.9832781796,0.9875850702,0.9913257353,0.9938947185,0.9979167017,0.9983991515,1.001271227,1.005251798,1.011053065,1.020708155,1.026258845,1.028503455,1.031678327,1.036445754,1.037599643,1.049524416,1.058362381,1.06147375,1.069422825,1.077089131,1.082717788,1.093453311,1.102328096,1.112974526,1.120003973,1.122733591,1.133177425,1.15306165,1.165728108,1.180463126,1.210925887],"dividendYield":0,"dividendCoverage":"observed","incomeBasis":"price_plus_cash_dividends"}},"replay":{"1w":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":-0.416949,"probabilityProfitPct":45.833333,"p10NetPct":-3.495623,"baselineNetPct":-0.243589,"incomeBasis":"price_plus_cash_dividends","endDate":"2025-12-12","observedNetPct":0.453662,"errorPp":-0.870611},"3m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":-0.312033,"probabilityProfitPct":54.166667,"p10NetPct":-8.344273,"baselineNetPct":-0.2897,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-03-06","observedNetPct":-1.149019,"errorPp":0.836986},"6m":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":-0.231164,"probabilityProfitPct":50,"p10NetPct":-9.065172,"baselineNetPct":-0.33964,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-06-05","observedNetPct":6.184392,"errorPp":-6.415556},"1y":{"originDate":"2025-12-09","status":"matured","observationDate":"2025-12-05","predictedNetPct":-1.144504,"probabilityProfitPct":50,"p10NetPct":-13.030244,"baselineNetPct":-0.43952,"incomeBasis":"price_plus_cash_dividends","endDate":"2026-12-04","observedNetPct":1.099984,"errorPp":-2.244488}}}},"cdnManifestUrl":"https://cdn.jsdelivr.net/gh/valfredalf-crypto/d-4-38@2c21eba3716c925281ad3796d6cd041383bbffdc/public/segnali/algsto/v1/snapshots/20261209T180000Z-r1/manifest.json","cdnIndexUrl":"https://cdn.jsdelivr.net/gh/valfredalf-crypto/d-4-38@algsto-data/public/segnali/algsto/v1/index.json"};
  // Algsto screener views. The public dataset contains historical model fits, never account data.
  const ALG_TABS = {stock:'azioni algsto', etf:'etfalgsto'};
  const ALG_PERIODS = [['1w','1 settimana'],['3m','3 mesi'],['6m','6 mesi'],['1y','1 anno']];
  const ALG_PAGE_SIZE = 25, algSeed = typeof ALGSTO_SEED !== 'undefined' ? ALGSTO_SEED : {};
  const algRecords = new Map(), algNative = {stock:new Map(), etf:new Map()}, algFits = new Map();
  const algFeed = {loaded:new Set(), total:null, busy:false, error:'', nextTry:0, revision:0};
  const algCatalog = {stock:{time:0,busy:false,error:''}, etf:{time:0,busy:false,error:''}};
  const algGroups = new WeakMap(), algAttempts = new Map(), algRecent = new Map();
  var algNativeCaptureReady = true; // Hoisted as undefined while the native screener initializes.
  let algActive = null, algPanel = null, algControls = null, algNativeBusy = false, algNativeNext = 0;
  const algMarketClock = new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const algNum = new Intl.NumberFormat('it-IT',{maximumFractionDigits:2});
  const algEUR = new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'});
  const algPrice = new Intl.NumberFormat('it-IT',{maximumSignificantDigits:7});
  const algDate = new Intl.DateTimeFormat('it-IT',{timeZone:'UTC',day:'2-digit',month:'2-digit',year:'numeric'});
  const algTime = new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
  const algKind = value => String(value || '').toLowerCase() === 'etf' ? 'etf' : ['stock','equity','share','azione'].includes(String(value || '').toLowerCase()) ? 'stock' : null;
  const algIsin = value => typeof value === 'string' && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(value);
  const algPct = v => Number.isFinite(v) ? algNum.format(v) + '%' : 'n.d.';
  const algEuros = v => Number.isFinite(v) ? algEUR.format(v) : 'n.d.';
  function algWhen(v, withTime = false) {
    const t = typeof v === 'string' ? Date.parse(v) : v;
    return Number.isFinite(t) && t > 0 ? (withTime ? algTime : algDate).format(t) : 'n.d.';
  }
  function algRemember(key, value) { try { localStorage.setItem('trsort.algsto.' + key, value); } catch (e) { /* in-memory controls still work */ } }
  function algRead(key, fallback) { try { return localStorage.getItem('trsort.algsto.' + key) || fallback; } catch (e) { return fallback; } }
  function algEntries(rows) {
    if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw Error('righe mancanti nel pacchetto');
    const entries = Object.entries(rows);
    if (entries.some(([id,r]) => !algIsin(id) || !r || !algKind(r.kind) || (r.isin && r.isin !== id))) throw Error('ISIN o categoria non coerenti nel pacchetto');
    return entries;
  }
  if (algSeed.rows) for (const [id,r] of algEntries(algSeed.rows)) algRecords.set(id,r);
  function algAssetUrl(relative, base) {
    const url = new URL(relative,base), source = new URL(base);
    if (url.protocol !== 'https:' || url.origin !== source.origin || !url.pathname.startsWith(new URL('.',source).pathname) || url.username || url.password || url.search || url.hash) throw Error('percorso del pacchetto non valido');
    return url.href;
  }
  let algDatabase;
  function algDB() {
    if(!algDatabase) algDatabase=new Promise(resolve=>{
      if(typeof indexedDB==='undefined'){resolve(null);return;}
      try {const req=indexedDB.open('trsort-algsto-data',1);req.onupgradeneeded=()=>req.result.createObjectStore('verified');req.onsuccess=()=>resolve(req.result);req.onerror=req.onblocked=()=>resolve(null);} catch {resolve(null);}
    });
    return algDatabase;
  }
  async function algStore(key,value) {
    try {
      const db=await algDB();if(!db)return null;
      return await new Promise(resolve=>{const tx=db.transaction('verified',value===undefined?'readonly':'readwrite'), store=tx.objectStore('verified');
        const req=value===undefined?store.get(key):store.put(value,key);let result=null;
        req.onsuccess=()=>{result=req.result;};tx.oncomplete=()=>resolve(result);tx.onerror=tx.onabort=()=>resolve(null);});
    } catch {return null;}
  }
  async function algReadLimited(stream, maxBytes) {
    const reader=stream.getReader(), chunks=[];
    let size=0;
    try {
      while(true) {
        const {done,value}=await reader.read();if(done)break;
        size+=value.byteLength;
        if(size>maxBytes){await reader.cancel();throw Error('dimensione del pacchetto eccedente');}
        chunks.push(value);
      }
    } finally {reader.releaseLock();}
    const bytes=new Uint8Array(size);
    let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    return bytes.buffer;
  }
  async function algCanonicalShard(bytes, maxBytes) {
    const decoder=new TextDecoder();
    const prefix=decoder.decode(new Uint8Array(bytes,0,Math.min(bytes.byteLength,80)));
    if(!/^\s*\{\s*"algstoGzip"\s*:/.test(prefix))return bytes;
    const envelope=JSON.parse(decoder.decode(bytes));
    if(typeof envelope.algstoGzip!=='string'||Object.keys(envelope).length!==1)throw Error('busta del pacchetto non valida');
    if(typeof DecompressionStream!=='function')throw Error('decompressione gzip non disponibile nel browser');
    const data=atob(envelope.algstoGzip), compressed=new Uint8Array(data.length);
    for(let i=0;i<data.length;i++)compressed[i]=data.charCodeAt(i);
    const decoded=new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
    return algReadLimited(decoded,maxBytes);
  }
  async function algReadAsset(url,expectedHash,expectedBytes,limit=16*1024*1024) {
    async function decode(bytes) {
      if (!bytes?.byteLength || bytes.byteLength>limit || (expectedBytes!=null&&bytes.byteLength!==expectedBytes))throw Error('dimensione del pacchetto non verificata');
      if(expectedHash) {const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
        if([...digest].map(n=>n.toString(16).padStart(2,'0')).join('')!==expectedHash.toLowerCase())throw Error('impronta SHA-256 non corrispondente');}
      return JSON.parse(new TextDecoder().decode(bytes));
    }
    if(expectedHash){const cached=await algStore('sha256:'+expectedHash);if(cached)try{return await decode(cached);}catch{/* re-fetch an invalid local cache entry */}}
    const response=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',cache:expectedHash?'default':'no-cache'});
    if(!response.ok)throw Error('HTTP '+response.status);
    const isShard=expectedBytes!=null && /\/rows-[\w-]+\.json$/.test(new URL(url).pathname);
    const canonicalLimit=Math.min(expectedBytes??limit,limit), wireLimit=isShard?Math.ceil(canonicalLimit*1.5)+512:limit;
    let bytes=response.body?await algReadLimited(response.body,wireLimit):await response.arrayBuffer();
    if(bytes.byteLength>wireLimit)throw Error('dimensione del pacchetto eccedente');
    if(isShard)bytes=await algCanonicalShard(bytes,canonicalLimit);
    const data=await decode(bytes);
    if(expectedHash) await algStore('sha256:'+expectedHash,bytes);
    return data;
  }
  async function algSnapshot(source,hash,replace,expected) {
    if(!/^[a-f0-9]{64}$/i.test(hash||''))throw Error('impronta manifest assente');
    const m=await algReadAsset(source,hash,null,1024*1024);
    if(m.schema!==1||!m.snapshotId||!Number.isFinite(Date.parse(m.asOf))||!Array.isArray(m.shards)||!m.shards.length||m.shards.length>2000)throw Error('manifest non valido');
    if(expected && (m.snapshotId!==expected.snapshotId || Date.parse(m.asOf)!==Date.parse(expected.asOf)))throw Error('versione manifest diversa dall’indice');
    if(typeof ALGSTO_ENGINE!=='undefined' && m.modelId!==ALGSTO_ENGINE.modelId)throw Error('versione del modello incompatibile');
    const jobs=m.shards.map(s=>{
      if(!s||!/^[a-f0-9]{64}$/i.test(s.sha256||'')||!Number.isSafeInteger(s.count)||s.count<0||!Number.isSafeInteger(s.size)||s.size<1||s.size>16*1024*1024)throw Error('integrità dei pacchetti non verificabile');
      return {...s,url:algAssetUrl(s.file,source)};
    });
    if(new Set(jobs.map(s=>s.url)).size!==jobs.length)throw Error('pacchetto duplicato nel manifest');
    const total=jobs.reduce((sum,s)=>sum+s.count,0);if(!replace)algFeed.total=total;
    const staged=new Map();let cursor=0;
    const worker=async()=>{
      while(algActive && !document.hidden && cursor<jobs.length){
        const s=jobs[cursor++],body=await algReadAsset(s.url,s.sha256,s.size);
        if(!body.rows||Object.keys(body.rows).length!==s.count)throw Error('conteggio righe non corrispondente');
        const entries=algEntries(body.rows);
        for(const [id,r] of entries){if(staged.has(id))throw Error('ISIN duplicato tra pacchetti');staged.set(id,r);}
        if(!replace){for(const [id,r] of entries)algRecords.set(id,r);algFeed.loaded.add(s.sha256);algFeed.revision++;algScheduleRanking();}
      }
    };
    const results=await Promise.allSettled([worker(),worker()]);
    const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;
    if(cursor<jobs.length || staged.size!==total)return false;
    algRecords.clear();for(const [id,r] of staged)algRecords.set(id,r);
    algFeed.complete=true;algFeed.total=total;algFeed.snapshot=m.snapshotId;algFeed.asOf=m.asOf;algFeed.hash=hash;
    algFeed.loaded=new Set(jobs.map(s=>s.sha256));algFeed.revision++;algScheduleRanking();
    await algStore('current',{source,hash,asOf:m.asOf,snapshotId:m.snapshotId});return true;
  }
  async function algLoadAssets() {
    const now=Date.now();if(!algActive||document.hidden||algFeed.busy||now<algFeed.nextTry||(!algSeed.cdnManifestUrl&&!algSeed.manifestUrl))return;
    const alreadyLoaded=algFeed.complete;
    algFeed.busy=true;algFeed.error='';
    try {
      if(!algFeed.complete) {
        const candidates=[...new Set([algSeed.cdnManifestUrl,algSeed.manifestUrl].filter(Boolean))].map(source=>({source,hash:algSeed.manifestSha256}));
        const saved=await algStore('current');
        if(saved && Date.parse(saved.asOf)>=Date.parse(algSeed.asOf) && /^[a-f0-9]{64}$/i.test(saved.hash||'') && /^[A-Za-z0-9._-]+$/.test(saved.snapshotId||'')) {
          const approved=candidates.map(x=>x.source);
          if(algSeed.cdnIndexUrl) approved.push(algAssetUrl('snapshots/'+saved.snapshotId+'/manifest.json',algSeed.cdnIndexUrl));
          if(approved.includes(saved.source))candidates.unshift({source:saved.source,hash:saved.hash});
        }
        let error=null;
        for(const item of candidates){try{if(await algSnapshot(item.source,item.hash,false))break;return;}catch(e){error=e;}}
        if(!algFeed.complete && error)throw error;
      } else if(algSeed.cdnIndexUrl) {
        const index=await algReadAsset(algSeed.cdnIndexUrl,null,null,32768), at=Date.parse(index.asOf);
        if(index.schema!==1||!Number.isFinite(at)||!/^[A-Za-z0-9._-]+$/.test(index.snapshotId||'')||index.manifest!=='snapshots/'+index.snapshotId+'/manifest.json'||!/^[a-f0-9]{64}$/i.test(index.manifestSha256||''))throw Error('indice aggiornamento non valido');
        if(at>=Date.parse(algFeed.asOf) && index.snapshotId!==algFeed.snapshot && index.manifestSha256!==algFeed.hash) await algSnapshot(algAssetUrl(index.manifest,algSeed.cdnIndexUrl),index.manifestSha256,true,index);
      }
      algFeed.nextTry=now+(algFeed.complete?(alreadyLoaded?5*60000:1000):10000);
    } catch(e) {algFeed.error='Aggiornamento storico non riuscito ('+String(e.message||e)+')';algFeed.nextTry=now+60000;}
    finally {algFeed.busy=false; if(algActive)algRender(algActive);}
  }
  function algStoreNative(kind, rows, supplement=false) {
    if(!algNativeCaptureReady)return;
    const target=algNative[kind], a=algActive?.kind===kind ? algActive : null;
    let structural=false, repriced=false;
    const price=value=>{
      const n=typeof value==='number'||typeof value==='string' && value.trim() ? Number(value) : NaN;
      return Number.isFinite(n) && n>0 ? n : null;
    };
    for(const row of rows || []) {
      const id=String(row && (row.isin||row.id)||'');
      if(!algIsin(id))continue;
      const old=target.get(id), known=algKind(algRecords.get(id)?.kind);
      if(known && known!==kind)continue;
      const label=[row['core.shortName'],row.name].find(v=>typeof v==='string' && v.trim() && v.trim()!==id)?.trim();
      const choose=(prior,value)=>supplement ? prior??value??null : value??prior??null;
      const name=choose(old?.name,label), current=choose(old?.['technical.quoteLastPriceToday'],price(row['technical.quoteLastPriceToday']));
      const base=choose(old?.price,price(row.price));
      if(old && old.name===name && old.price===base && old['technical.quoteLastPriceToday']===current)continue;
      // The Algsto adapter only consumes the displayed name and two scale references.
      // Keep native model fits and quote evidence in their own versioned stores.
      const native={isin:id,name,price:base,'technical.quoteLastPriceToday':current};
      target.set(id,native);
      if(!old || old.name!==name)structural=true;
      const entry=a?.byId?.get(id);
      if(entry){entry.native=native;repriced=true;}
    }
    if(structural){
      algRecent.delete(kind);
      if(a){a.catalogRevision=-1;a.fittedKey='';a.rankKey='';a.seq++;algScheduleRanking();}
    }else if(a?.mode==='live' && repriced)algScheduleRanking();
  }
  async function algLoadCatalog(kind) {
    const state=algCatalog[kind]; if (state.busy || Date.now()-state.time<1800000) return;
    state.busy=true; state.error='';
    try {
      if(kind==='stock') {
        if (m2ScItems) algStoreNative(kind,m2ScItems,true);
        for (const ent of fullC.values()) if (ent.items) algStoreNative(kind,ent.items,true);
        await loadSelList();
        const id=raScreener() || [...selList.map].find(([,x])=>x.type==='SCREENER')?.[0];
        if(!id) throw Error('screener azioni nativo non ancora disponibile');
        const response=await fullStockResponse(id,API+'/'+id+'/items/query',[],ultimiHdr), result=await response.json();
        if(!Array.isArray(result.items)||result.cursor) throw Error('catalogo azioni incompleto');
        algStoreNative(kind,result.items,true);
      } else {
        await etfCPronto;
        algStoreNative(kind,etfC?.allRows || etfC?.rows,true);
        for(const ast of astCache) if(!ast.isUnmounted && (isSelEtf(ast)||riaEtfIntera(ast))) {
          algStoreNative(kind,baseRows(ast),true);
          const received=etfReceived.get(ast); if(received?.rows) algStoreNative(kind,received.rows.values(),true);
        }
        if(!etfC?.complete) state.error='Copertura del catalogo ETF nativo parziale';
      }
    } catch(e) {state.error=String(e.message||e);}
    finally {state.time=Date.now();state.busy=false;if(algActive?.kind===kind)algRender(algActive);}
  }
  function algCatalogRows(kind) {
    const map=new Map();
    for(const [isin,rec] of algRecords) if(algKind(rec.kind)===kind) map.set(isin,{isin,name:rec.name||isin,kind});
    for(const [isin,row] of algNative[kind]) map.set(isin,{isin,name:row['core.shortName']||row.name||map.get(isin)?.name||isin,kind,native:row});
    return [...map.values()].sort((a,b)=>a.name.localeCompare(b.name,'it')||a.isin.localeCompare(b.isin));
  }
  function algExcluded(row) {
    const record=algRecords.get(row.isin);
    return row.kind==='etf' && ['ETC','ETN'].includes(record?.excludedAssetClass) ? (record.excludedAssetClass+' · '+(record.historyReason||'Titolo di debito escluso dalla classifica ETF')) : '';
  }
  function algFitsFor(row, h, basis) {
    const base=algRecords.get(row.isin), next=algFits.get(row.isin);
    if(algExcluded(row))return {fit:null,record:base};
    const fit=next?.fits?.[h], seeded=base?.fits?.[h];
    if(fit?.status==='available' && !(basis==='income' && seeded?.incomeBasis==='price_plus_cash_dividends' && fit.incomeBasis!=='price_plus_cash_dividends') && (!seeded || fit.historyAt > (seeded.historyAt||0))) return {fit,record:next};
    return {fit:seeded,record:base};
  }
  function algQuoteForRow(row, now, cached) {
    const quote=cached || pgExecutableQuote(row.native||{isin:row.isin},now);
    if(!quote.ok)return quote;
    if(!Number.isFinite(quote.bidAt) || !Number.isFinite(quote.askAt) || Math.max(quote.bidAt,quote.askAt)>now ||
       now-Math.min(quote.bidAt,quote.askAt)>PG_EXECUTABLE_MAX_AGE)
      return {ok:false,why:'Quotazione futura o scaduta'};
    if(quote.requestId && quote.requestId!==row.isin+'.'+quote.exchange)
      return {ok:false,why:'ISIN o sede della quotazione incoerenti'};
    return quote;
  }
  function algProject(row,h,mode,now,capital,basis) {
    const excluded=algExcluded(row);if(excluded)return {reason:excluded};
    const {fit,record}=algFitsFor(row,h,basis), quote=mode==='live'?algQuoteForRow(row,now):null;
    const engine=typeof ALGSTO_ENGINE==='undefined'?null:ALGSTO_ENGINE;
    if(!engine || !fit || fit.status!=='available') return {quote,fit,record,reason:fit?.reason || record?.historyReason || (!engine?'Motore non disponibile':'Storico utilizzabile insufficiente')};
    if(fit.isin!==row.isin || fit.horizonId!==h || fit.modelId!==engine.modelId) return {quote,record,reason:'ISIN, orizzonte o versione del fit incoerenti'};
    if(mode==='live' && !quote.ok) return {quote,fit,record,reason:quote.why};
    const options={asOf:now,capital,assetType:row.kind};
    const z=mode==='close' ? engine.priceAtClose(fit,{...options,spreadBps:20}) : engine.price(fit,{...options,marketOpen:true,quote:{...quote,isin:row.isin,currency:'EUR'}});
    return {quote,fit,record,z,reason:z?.reason || ''};
  }
  function algMetrics(z, basis) {
    if(!z || z.status!=='available') return null;
    const income=z.incomeBasis==='price_plus_cash_dividends';
    if(basis==='income' && !income) return null;
    const priceOnly=basis==='price'&&income;
    const values=priceOnly ? [z.meanNetPriceOnlyEUR,z.meanNetPriceOnlyPct,z.probabilityProfitPriceOnlyPct,z.p10NetPriceOnlyPct] : [z.meanNetEUR,z.meanNetPct,z.probabilityProfitPct,z.p10NetPct];
    return values.every(Number.isFinite) ? {eur:values[0],pct:values[1],prob:values[2],p10:values[3]} : null;
  }
  let algRankTimer = null;
  function algScheduleRanking(isin) {
    const a=algActive;
    if(!a?.byId || document.hidden || (isin && (a.mode!=='live' || !a.byId?.has(isin)))) return;
    if(a.busy) {a.pendingRank=true;return;}
    if(algRankTimer!==null) return;
    algRankTimer=setTimeout(()=>{
      algRankTimer=null;
      if(algActive && !document.hidden) algRank(algActive,Date.now());
    },180);
  }
  function algExpiry(a, at, now) {
    if(a.expiresAt===at)return;
    clearTimeout(a.expiryTimer);
    a.expiresAt=at;
    if(!Number.isFinite(at))return;
    a.expiryTimer=setTimeout(()=>{
      a.expiresAt=null;
      if(algActive===a && !document.hidden)algRank(a,Date.now());
    },Math.max(1,Math.min(2147483647,at-now)));
  }
  function algLiveQuotes(a, now) {
    const out=new Map();
    if(!marketOpen(now))return out;
    for(const [id,q] of pgExecutableQuotes) {
      const row=a.byId.get(id);
      if(!row || algExcluded(row) || !Number.isFinite(q.bidAt) || !Number.isFinite(q.askAt) ||
         Math.max(q.askAt,q.bidAt)>now || now-Math.min(q.askAt,q.bidAt)>PG_EXECUTABLE_MAX_AGE ||
         (q.requestId && q.requestId!==id+'.'+q.exchange))continue;
      // Preserve the actual last-evaluated inputs even when the source object is mutated in place.
      const native=row.native;
      out.set(id,JSON.stringify([q.bid,q.ask,q.bidAt,q.askAt,q.exchange,q.bidCurrency,q.askCurrency,
        q.previousClose,q.previousCloseAt,q.previousCloseCurrency,native && SN0(native,'technical.quoteLastPriceToday'),
        native && SN0(native,'price')]));
    }
    return out;
  }
  function algstoVisibleObservedIds() {
    if(!algActive || document.hidden)return [];
    return (algActive.pageRows || []).filter(r=>!algExcluded(r)).map(r=>r.isin);
  }
  function algstoQuoteIdsForStreams(now) {
    const a=algActive; if(!a || document.hidden) return [];
    const visible=algstoVisibleObservedIds(), offset=visible.length ? Math.floor(now/15000)*8%visible.length : 0;
    const page=Array.from({length:Math.min(8,visible.length)},(_,i)=>visible[(offset+i)%visible.length]);
    if(a.mode!=='live')return page;
    const pool=a.fitted || [];
    const start=pool.length ? Math.floor(now/15000)*4%pool.length : 0;
    for(let i=0;i<Math.min(4,pool.length);i++) {const row=pool[(start+i)%pool.length];if(!algExcluded(row))page.push(row.isin);}
    return [...new Set(page)];
  }
  async function algRank(a, now) {
    if(algActive!==a)return;
    if(a.busy){a.pendingRank=true;return;}
    const refreshCatalog=a.catalogRevision!==algFeed.revision;
    if(refreshCatalog) {
      a.rows=algCatalogRows(a.kind); a.byId=new Map(a.rows.map(r=>[r.isin,r])); a.catalogRevision=algFeed.revision;
    }
    const key=[a.catalogRevision,a.h,a.mode,a.basis,PG_CAP,algWhen(now)].join('|');
    const fresh=a.mode==='live'?algLiveQuotes(a,now):new Map();
    if(key===a.rankKey && now<a.nextFitAt && fresh.size===a.fresh?.size &&
       [...fresh].every(([id,signature])=>a.fresh.get(id)===signature)) return;
    const seq=++a.seq, budget=PG_CAP, mode=a.mode, h=a.h, basis=a.basis, open=marketOpen(now), day=algWhen(now);
    const rows=mode==='live'?[...fresh.keys()].map(id=>a.byId.get(id)):a.rows;
    a.busy=true;
    try {
      const ranked=[], results=new Map(); let slice=performance.now(), nextFitAt=Infinity, nextQuoteExpiry=Infinity, lastMarketAt=null;
      for(const row of rows) {
        const source=fresh.get(row.isin), {fit}=algFitsFor(row,h,basis);
        const until=fit?.historyAt+(fit?.cadence==='weekly'?12:7)*86400000+1;
        const ready=Math.max(fit?.fitAt,fit?.historyAt);
        if(ready>now)nextFitAt=Math.min(nextFitAt,ready);
        if(until>now)nextFitAt=Math.min(nextFitAt,until);
        const fitAllowed=now>=ready && now<until;
        const cache=a.cache.get(row.isin);
        let result=cache && cache.h===h && cache.mode===mode && cache.basis===basis && cache.budget===budget &&
          cache.fit===fit && cache.fitAllowed===fitAllowed && cache.close===fit?.referenceCloseEUR &&
          cache.historyAt===fit?.historyAt && cache.fitAt===fit?.fitAt && cache.source===source &&
          cache.row===row.native && cache.day===day && cache.open===open ? cache.result : null;
        if(!result) {
          try { result=algProject(row,h,mode,now,budget,basis); } catch { result={fit,reason:'Stima non disponibile per i dati ricevuti'}; }
          a.cache.set(row.isin,{h,mode,basis,budget,fit,fitAllowed,close:fit?.referenceCloseEUR,historyAt:fit?.historyAt,
            fitAt:fit?.fitAt,source,row:row.native,day,open,result});
        }
        results.set(row.isin,result);
        const metrics=algMetrics(result.z,basis);
        if(metrics) {
          ranked.push({row,net:metrics.eur});
          const stamp=result.quote?.ok && result.quote.quoteAt;
          if(mode==='live' && Number.isFinite(stamp)) {
            lastMarketAt=Math.max(lastMarketAt??0,stamp);
            nextQuoteExpiry=Math.min(nextQuoteExpiry,stamp+PG_EXECUTABLE_MAX_AGE+1);
          }
        }
        if(performance.now()-slice>=8) { await new Promise(resolve=>setTimeout(resolve,0)); if(algActive!==a || seq!==a.seq) return; slice=performance.now(); }
      }
      if(algActive!==a || seq!==a.seq) return;
      ranked.sort((x,y)=>y.net-x.net||x.row.isin.localeCompare(y.row.isin));
      a.ranks=new Map(ranked.map(({row},i)=>[row.isin,i+1]));
      a.ordered=[...ranked.map(x=>x.row),...a.rows.filter(r=>!a.ranks.has(r.isin))];
      const fittedKey=[a.catalogRevision,h,basis].join('|');
      if(fittedKey!==a.fittedKey){a.fitted=a.rows.filter(r=>algFitsFor(r,h,basis).fit?.status==='available');a.fittedKey=fittedKey;}
      a.lastMarketAt=lastMarketAt; a.nextFitAt=nextFitAt;
      algExpiry(a,Math.min(nextQuoteExpiry,nextFitAt),Date.now());
      a.results=results; a.rankKey=key; a.fresh=fresh; a.displayRevision++;
    } finally {
      a.busy=false;
      if(algActive===a) {
        algRender(a);
        if(a.pendingRank){a.pendingRank=false;algScheduleRanking();}
      }
    }
  }
  function algReference(r, h) {
    const replay=algRecords.get(r.isin)?.replay?.[h];
    if(!replay || !['available','matured'].includes(replay.status) || ![replay.predictedNetPct,replay.observedNetPct,replay.errorPp].every(Number.isFinite)) return {dates:'n.d.',prediction:'n.d.',actual:'n.d.',error:'n.d.',note:replay?.reason || replay?.status || 'Verifica non disponibile'};
    return {dates:algWhen(replay.originDate)+' → '+algWhen(replay.endDate),prediction:algPct(replay.predictedNetPct),actual:algPct(replay.observedNetPct),
      error:algNum.format(replay.errorPp)+' pp',note:'Scarto = netto previsto alla data di origine meno netto osservato alla scadenza. '+(replay.incomeBasis==='price_plus_cash_dividends'?'Comprende distribuzioni documentate.':replay.incomeBasis==='price_only'?'Solo prezzo.':'Base fiscale e distribuzioni secondo lo scenario storico.')};
  }
  function algHistoryLabel(fit,record) {
    const count=fit?.historyCount, date=algWhen(fit?.historyAt), cadence=fit?.cadence==='weekly'?'settim.':fit?.cadence==='daily'?'giorn.':'';
    const years=Array.isArray(fit?.yearsUsed)?fit.yearsUsed.join('/')+' anni':'';
    return [Number.isFinite(count)?count+' '+cadence:null,date==='n.d.'?null:date,years].filter(Boolean).join(' · ') || record?.historyReason || 'n.d.';
  }
  function algCells(a,row) {
    const rec=algRecords.get(row.isin), {fit,record}=algFitsFor(row,a.h,a.basis), reference=algReference(row,a.h);
    const excluded=algExcluded(row),result=a.results.get(row.isin) || {}, quote=a.mode==='live' && !excluded?algQuoteForRow(row,Date.now(),result.quote):null, z=a.mode==='live'&&!quote?.ok?null:result.z;
    const metrics=algMetrics(z,a.basis), origin=record?.historySource||fit?.historySource||'Fonte storica non disponibile';
    const current=a.mode==='live'?(quote?.ok?quote.ask:null):fit?.referenceCloseEUR;
    const time=a.mode==='live'?(quote?.ok?quote.askAt:null):fit?.historyAt;
    const quality=fit?.quality==='native_adjustments_unverified'?'Rettifiche aziendali non documentate':fit?.quality==='limited'?'Campione storico ridotto':'Stima storica non calibrata';
    const reason=excluded || result.reason || (a.mode==='live'&&!quote?.ok?quote?.why:null) || (a.basis==='income' && z?.incomeBasis==='price_only'?'Distribuzioni non documentate':fit?.reason) || (!metrics?'Storico o prezzo insufficienti':'');
    const status=reason || quality;
    return {values:[(metrics && a.ranks.get(row.isin))||'—',row.name,row.isin,Number.isFinite(current)?algPrice.format(current)+' €':'n.d.',a.mode==='live'?algWhen(time,true):!Number.isFinite(time)?'n.d.':(fit?.cadence==='weekly'?'Barra disponibile ':'Seduta ')+algWhen(time),
      Number.isFinite(z?.targetPriceEUR)?algPrice.format(z.targetPriceEUR)+' €':'n.d.',algPct(z?.priceReturnPct),algEuros(metrics?.eur),algPct(metrics?.pct),algPct(metrics?.prob),algPct(metrics?.p10),
      algHistoryLabel(fit,record),status,reference.dates,reference.prediction,reference.actual,reference.error],
      tips:{3:a.mode==='live'?'Ask Trade Republic · '+(quote?.exchange||'sede non attestata'):'Ultima chiusura storica in EUR · '+origin,4:a.mode==='live'?'Orario effettivo del bid/ask (Roma)':'Data della seduta o di disponibilità della barra in UTC. Orario effettivo dello scambio non disponibile.',
        5:'Prezzo medio stimato per il periodo selezionato. Origine: '+origin,11:origin+((fit?.historyExchange||record?.exchange)?' · '+(fit?.historyExchange||record.exchange):'')+' · '+(fit?.priceBasis||record?.priceBasis||'Base storica non disponibile')+' · '+quality,
        12:status+' · '+(z?.incomeBasis==='price_plus_cash_dividends'?'Distribuzioni documentate':'Dividendi ignoti o esclusi')+(a.mode==='close'?' · Spread di scenario ipotizzato 0,20%.':''),13:reference.note,14:reference.note,15:reference.note,16:reference.note}};
  }
  const ALG_OBS_START=11;
  const ALG_OBS_WINDOWS=[[15,'15 min'],[30,'30 min'],[60,'60 min'],[120,'120 min'],[720,'12 h']];
  const algObservedKeys=new WeakMap();
  function algPaintDaily(cell,row,now) {
    if(!cell)return;
    const daily=typeof dailyTickerEvidence==='function' && dailyTickerEvidence(row.native||{isin:row.isin},now);
    const valid=daily && Number.isFinite(daily.valuePct) && (daily.status==='fresh'||daily.status==='stale');
    const key=valid?[row.isin,daily.status,daily.valuePct,daily.tradeAt,daily.lastPrice,daily.previousClose,daily.currency,daily.exchange].join('|'):row.isin+'|missing';
    if(algObservedKeys.get(cell)===key)return;
    algObservedKeys.set(cell,key);
    if(!valid){cell.textContent='n.d.';cell.title='Variazione giornaliera in attesa di uno scambio e della chiusura precedente verificati.';return;}
    cell.style.whiteSpace='pre-line';
    cell.textContent=(daily.valuePct>0?'+':'')+algPct(daily.valuePct)+'\n'+(daily.status==='fresh'?'Live':'Ultimo dato')+' · '+algWhen(daily.tradeAt,true)+' · '+daily.exchange;
    cell.title='Trade Republic · Chiusura precedente '+daily.previousClose+' → ultimo scambio '+daily.lastPrice+' '+daily.currency;
  }
  function algPaintObserved(tr,row,now) {
    algPaintDaily(tr.children[ALG_OBS_START+ALG_OBS_WINDOWS.length],row,now);
    for(let i=0;i<ALG_OBS_WINDOWS.length;i++){
      const minutes=ALG_OBS_WINDOWS[i][0], cell=tr.children[ALG_OBS_START+i];
      if(!cell)continue;
      const o=typeof observedIntraday==='function' && !algExcluded(row) ? observedIntraday(row.native||{isin:row.isin},minutes,now) : null;
      const live=Number.isFinite(o?.v), sample=live ? o : o?.delayed || o?.lastVerified;
      const valid=Number.isFinite(sample?.v) && Number.isFinite(sample?.tNow) && Number.isFinite(sample?.tThen) && sample.tNow<=now && sample.tThen<sample.tNow && sample.pNow>0 && sample.pThen>0 && sample.ex && sample.currency;
      const key=valid ? [row.isin,live,sample.v,sample.pNow,sample.pThen,sample.tNow,sample.tThen,sample.ex,sample.currency,sample.source,sample.status].join('|') : [row.isin,o?.why || ''].join('|');
      if(algObservedKeys.get(cell)===key)continue;
      algObservedKeys.set(cell,key);
      if(!valid){cell.textContent='n.d.';cell.title=o?.why || 'Coppia di prezzi con orario, sede e valuta verificati non disponibile';continue;}
      const status=live ? 'Live' : o?.delayed ? 'Ultima barra' : 'Ultimo dato';
      const source=sample.source||'';
      const value=(sample.v>0?'+':'')+algPct(sample.v);
      cell.style.whiteSpace='pre-line';
      cell.textContent=value+'\n'+status+' · '+algWhen(sample.tNow,true)+' · '+sample.ex+(source && source!==sample.ex ? '\n'+source : '');
      cell.title=source+' · '+sample.ex+' · '+sample.currency+' · '+algWhen(sample.tThen,true)+' '+algPrice.format(sample.pThen)+' → '+algWhen(sample.tNow,true)+' '+algPrice.format(sample.pNow);
    }
  }
  function algRender(a) {
    if(algActive!==a || !algControls) return;
    const c=algControls, query=a.search.trim().toLocaleLowerCase('it');
    const key=[a.displayRevision,query,a.onlyRanked,a.order].join('|');
    if(a.pageKey!==key) { const shown=a.order==='asc'?[...a.ordered.slice(0,a.ranks.size).reverse(),...a.ordered.slice(a.ranks.size)]:a.ordered; a.matches=shown.filter(r=>(!a.onlyRanked||a.ranks.has(r.isin))&&(!query||r.isin.toLowerCase().includes(query)||r.name.toLocaleLowerCase('it').includes(query))); a.pageKey=key; }
    const pages=Math.max(1,Math.ceil(a.matches.length/ALG_PAGE_SIZE)); a.page=Math.min(a.page,pages-1);
    c.prev.disabled=a.page===0; c.next.disabled=a.page+1>=pages; c.page.textContent=(a.page+1)+' / '+pages;
    c.priceHeading.textContent=a.mode==='live'?'Acquisto live (ask)':'Ultima chiusura';c.timeHeading.textContent=a.mode==='live'?'Data e ora ask (Roma)':'Seduta / data barra';
    c.sort.textContent='Netto atteso € '+(a.order==='asc'?'↑':'↓');c.sort.parentElement.setAttribute('aria-sort',a.order==='asc'?'ascending':'descending');
    const coverage=(algFeed.complete?'Classificati ':'Classifica parziale: ')+a.ranks.size+' su '+a.rows.length+' strumenti caricati · '+a.matches.length+' risultati. ';
    const loading=algFeed.busy?'Caricamento storico verificato '+algRecords.size+(algFeed.total?' / '+algFeed.total:'')+'. ':'';
    let liveStatus='';
    if(a.mode==='live'){
      if(a.ranks.size && Number.isFinite(a.lastMarketAt))liveStatus='Ultima quotazione in classifica '+algMarketClock.format(a.lastMarketAt)+' (Roma). ';
      else if(!marketOpen(Date.now()))liveStatus='Fuori orario di negoziazione. Puoi consultare l’ultima chiusura in Prezzo di riferimento. ';
      else liveStatus='In attesa di quotazioni bid/ask EUR verificabili per gli strumenti con una stima. ';
    }
    const native=algCatalog[a.kind]; c.status.textContent=coverage+liveStatus+loading+(a.busy?'Calcolo in corso. ':'')+(algFeed.error||native.error||'')+(algFeed.asOf?' · Dataset '+algWhen(algFeed.asOf):'');
    c.status.title=algFeed.snapshot?'Snapshot '+algFeed.snapshot+' · SHA-256 '+algFeed.hash:'';
    c.basisNote.textContent=(a.mode==='live'?'Acquisto all’ask EUR con bid/ask attuali verificati. ':'Stime all’ultima chiusura disponibile, con spread ipotizzato dello 0,20%. ')+
      (a.basis==='price'?'Il confronto usa il solo prezzo dopo costi e imposte. Dividendi esclusi.':'Il confronto include solo le distribuzioni documentate o ETF ad accumulo.')+' Il P10 è il rendimento sotto cui cade il 10% degli esiti del modello.';
    a.pageRows=a.matches.slice(a.page*ALG_PAGE_SIZE,(a.page+1)*ALG_PAGE_SIZE);
    while(c.body.children.length>a.pageRows.length) c.body.lastElementChild.remove();
    a.pageRows.forEach((row,i)=>{
      let tr=c.body.children[i]; if(!tr) {tr=el('tr');c.body.appendChild(tr);}
      if(tr.dataset.algIsin!==row.isin) tr.dataset.algIsin=row.isin;
      const {values,tips}=algCells(a,row);
      while(tr.children.length<values.length+ALG_OBS_WINDOWS.length+1)tr.appendChild(el('td'));
      values.forEach((value,k)=>{const td=tr.children[k<ALG_OBS_START?k:k+ALG_OBS_WINDOWS.length+1],label=String(value),title=tips[k]||''; if(td.textContent!==label)td.textContent=label; if(td.title!==title)td.title=title;});
      algPaintObserved(tr,row,Date.now());
    });
    c.empty.hidden=!!a.pageRows.length; c.empty.textContent=query?'Nessun risultato per questa ricerca.':a.onlyRanked?'Nessuna stima disponibile con questi criteri.':'Catalogo non ancora disponibile.';
  }
  function algBars(response, isin, exchange, cadence, now, home) {
    if (!response || !cryptoResponseExchange(response,exchange) || home?.exchangeId!==exchange) return null;
    const currency=cryptoCurrencyEvidence([['aggregateHistoryLight',response],['homeInstrumentExchange',home]]).currency;
    if(currency!=='EUR') return null;
    const meta=response.metadata||response;
    const basis=meta.priceBasis==='split_adjusted_price' ? meta.priceBasis : meta.priceBasis==='unadjusted_price' && meta.splitCoverage==='observed' && Array.isArray(meta.splits) ? meta.priceBasis : 'native_price_observed';
    const bars=response.aggregates;
    if (!Array.isArray(bars)||bars.length<22) return null;
    const timestamps=bars.map(x=>Number(x.time));
    const gaps=timestamps.slice(1).map((t,i)=>t-timestamps[i]);
    if(gaps.some(g=>!Number.isFinite(g)||g<=0)) return null;
    const sorted=gaps.slice().sort((a,b)=>a-b), median=sorted[Math.floor(sorted.length/2)]/864e5;
    if(cadence==='weekly' ? median<5||median>9 : median<.8||median>1.5) return null;
    // The following bar proves the preceding bar has closed. Drop both incomplete boundaries.
    const complete=bars.slice(1,-1).map((b,i)=>({t:timestamps[i+2],close:Number(b.close)})).filter(b=>b.t<=now);
    if(complete.some(b=>!(b.close>0) || !Number.isFinite(b.close))) return null;
    return {isin,currency,exchange,cadence,priceBasis:basis,bars:complete,splitCoverage:meta.splitCoverage,
      historySource:'Trade Republic aggregateHistoryLight',splits:meta.splits,dividendCoverage:basis!=='native_price_observed' && meta.dividendCoverage==='observed'&&Array.isArray(meta.dividends)?'observed':'unknown',dividends:meta.dividends||[]};
  }
  // Transactions merge individual horizons. A short/incomplete response cannot
  // displace newer history already persisted by another visible board.
  function algMergeFitRecord(id,old,item) {
    if(!algIsin(id)||!algKind(item?.kind)||!item.fits||old&&old.kind!==item.kind)return old;
    const fits={...old?.fits};let changed=false;
    for(const [h] of ALG_PERIODS){
      const f=item.fits[h],prev=fits[h];
      if(f?.status!=='available'||f.isin!==id||f.horizonId!==h||f.modelId!==ALGSTO_ENGINE.modelId||
         !(f.historyAt>0&&f.historyAt<=Date.now())||!(f.referenceCloseEUR>0)||!Array.isArray(f.factors)||f.factors.length!==48)continue;
      if(prev){
        if(f.historyAt<prev.historyAt)continue;
        if(f.historyAt===prev.historyAt){
          const coverage=x=>Math.max(0,...(x.yearsUsed||[]));
          if(coverage(f)<coverage(prev) || coverage(f)===coverage(prev)&&f.cadence!==prev.cadence&&prev.cadence==='daily')continue;
          if(f.cadence===prev.cadence&&((f.fitAt||0)<=(prev.fitAt||0)||
             JSON.stringify({...f,fitAt:0})===JSON.stringify({...prev,fitAt:0})))continue;
        }
      }
      fits[h]=f;changed=true;
    }
    return changed?{...old,...item,fits}:old;
  }
  function algAdoptFit(id,item,notify=true) {
    const old=algFits.get(id),next=algMergeFitRecord(id,old,item);
    if(!next||old===next)return false;
    algFits.set(id,next);
    if(notify){algFeed.revision++;if(typeof algScheduleRanking==='function')algScheduleRanking();}
    return true;
  }
  const algFitNotice='trsort.algsto.native-updated';
  async function algPersistFit(id,item) {
    if(!algAdoptFit(id,item))return;
    const db=await algDB();if(!db)return;
    const key='native:'+ALGSTO_ENGINE.modelId+':'+id;
    try {
      const tx=db.transaction('verified','readwrite'),store=tx.objectStore('verified'),get=store.get(key);
      let merged=null,wrote=false;
      get.onsuccess=()=>{merged=algMergeFitRecord(id,get.result,algFits.get(id));if(merged&&merged!==get.result){store.put(merged,key);wrote=true;}};
      tx.oncomplete=()=>{
        if(merged)algAdoptFit(id,merged);
        if(wrote)try{localStorage.setItem(algFitNotice,JSON.stringify([id,Date.now(),Math.random()]));}catch{}
      };
    }catch{ /* The current tab has the verified calculation even without persistence. */ }
  }
  addEventListener('storage',async event=>{
    if(event.key!==algFitNotice||typeof ALGSTO_ENGINE==='undefined')return;
    try{const [id]=JSON.parse(event.newValue);if(algIsin(id))algAdoptFit(id,await algStore('native:'+ALGSTO_ENGINE.modelId+':'+id));}catch{}
  });
  let algRestoredNative=false;
  async function algReadNativeFits() {
    if(algRestoredNative || typeof ALGSTO_ENGINE==='undefined')return;algRestoredNative=true;
    try {
      const db=await algDB();if(!db)return;
      const prefix='native:'+ALGSTO_ENGINE.modelId+':',req=db.transaction('verified').objectStore('verified').openCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'));
      let changed=false;
      req.onsuccess=()=>{const it=req.result;if(!it){if(changed){algFeed.revision++;if(typeof algScheduleRanking==='function')algScheduleRanking();}return;}
        if(algAdoptFit(String(it.key).slice(prefix.length),it.value,false))changed=true;
        it.continue();};
    } catch { /* a private browser can continue with the bundled or network snapshot */ }
  }
  const algSeenSeries=new Map();
  function algNativeBarsFit(row,range,exchange,response,home,at) {
    const cadence=range==='5y'?'weekly':range==='1y'?'daily':null;
    if(!cadence||!observedPayloadMatches(row.isin,exchange,response))return;
    const series=algBars(response,row.isin,exchange,cadence,at,home);if(!series)return;
    const key=[row.isin,exchange,range].join('|'),signature=JSON.stringify(series);
    if(algSeenSeries.get(key)===signature)return;
    if(algSeenSeries.size>=64)algSeenSeries.delete(algSeenSeries.keys().next().value);
    algSeenSeries.set(key,signature);
    const history=ALGSTO_ENGINE.prepare(series),fits={};
    for(const [h] of ALG_PERIODS){const fit=ALGSTO_ENGINE.fit(history,h,{asOf:at,assetType:row.kind});if(fit?.status==='available')fits[h]=fit;}
    if(Object.keys(fits).length)algPersistFit(row.isin,{kind:row.kind,fits,historySource:'Trade Republic aggregateHistoryLight',exchange});
  }
  // Also consume charts the app is already receiving. Keep only the selected
  // category's instruments, match socket + subscription, and never request a chart here.
  const algChartSockets=new WeakMap(),algChartHomes=new Map(),algQueuedCharts=new Map();
  let algChartTimer=null,algOwnHistoryRequest=false;
  function algChartSubscription(socket,msg) {
    const map=algChartSockets.get(socket);
    if(map && msg.startsWith('unsub ')){map.delete(Number(msg.slice(6)));return;}
    if(algOwnHistoryRequest||!msg.startsWith('sub ')||!msg.includes('aggregateHistoryLight')||!algActive||document.hidden)return;
    const match=/^sub (\d+) (.+)$/.exec(msg);if(!match)return;
    const request=JSON.parse(match[2]);if(request.type!=='aggregateHistoryLight'||!['1y','5y'].includes(request.range))return;
    const p=/^([A-Z]{2}[A-Z0-9]{9}\d)\.([A-Za-z0-9_-]+)$/.exec(request.id||'');
    const row=p&&algActive.byId.get(p[1]);if(!row||algExcluded(row))return;
    const entries=map||new Map();if(!map)algChartSockets.set(socket,entries);
    if(entries.size>=64)entries.delete(entries.keys().next().value);
    entries.set(Number(match[1]),{id:p[1],exchange:p[2],range:request.range,raw:null});
  }
  function algChartDelivery(socket,id,code,data) {
    const entries=algChartSockets.get(socket),sub=entries?.get(id);if(!sub)return;
    if(code==='C'||code==='E'){entries.delete(id);return;}
    try{
      sub.raw=pgDecodeTick(sub.raw,code,data);
      if(!algActive||document.hidden||sub.raw.length>2e6)return;
      const row=algActive.byId.get(sub.id);if(!row||algExcluded(row))return;
      const key=[sub.id,sub.exchange,sub.range].join('|');
      if(!algQueuedCharts.has(key)&&algQueuedCharts.size>=32){
        const visible=new Set(algActive.pageRows.map(r=>r.isin));
        const discard=[...algQueuedCharts].find(([,x])=>!visible.has(x.id));
        if(!discard)return;
        algQueuedCharts.delete(discard[0]);
      }
      algQueuedCharts.set(key,{...sub,row,at:Date.now()});
      if(!algChartTimer)algChartTimer=setTimeout(algDrainChart,0);
    }catch{entries.delete(id);}
  }
  async function algDrainChart() {
    try{
      if(!algActive||document.hidden){algQueuedCharts.clear();return;}
      const visible=new Set(algActive.pageRows.map(r=>r.isin));
      const key=[...algQueuedCharts].find(([,x])=>visible.has(x.id))?.[0]??algQueuedCharts.keys().next().value;
      const job=algQueuedCharts.get(key);if(!job)return;
      algQueuedCharts.delete(key);
      const response=JSON.parse(job.raw),cache=algChartHomes.get(job.id);
      let home=observedHome(job.id,job.exchange,job.at)||(cache&&cache.until>=job.at?cache.home:null);
      if(!home && response?.exchangeId===job.exchange && cryptoCurrencyEvidence([['chart',response]]).currency==='EUR')home={exchangeId:job.exchange};
      if(!home && visible.has(job.id) && !(cache&&cache.until>=job.at)){
        home=await q({type:'homeInstrumentExchange',id:job.id},4000);
        if(algChartHomes.size>=128)algChartHomes.delete(algChartHomes.keys().next().value);
        algChartHomes.set(job.id,{home,until:job.at+(home?21600000:30000)});
      }
      if(home && algActive?.byId.has(job.id) && !document.hidden)algNativeBarsFit(job.row,job.range,job.exchange,response,home,job.at);
    }catch{ /* Unmatched, malformed or unsupported series cannot change a fit. */ }
    finally{algChartTimer=algQueuedCharts.size?setTimeout(algDrainChart,100):null;}
  }
  async function algRefreshHistory(a,now) {
    if(algNativeBusy || document.hidden || !ws || ws.readyState!==1 || !a.pageRows.length || now<algNativeNext || typeof ALGSTO_ENGINE==='undefined') return;
    const candidates=[...a.pageRows,...(a.fitted||[]).slice(Math.floor(now/45000)%Math.max(1,a.fitted?.length||1),Math.floor(now/45000)%Math.max(1,a.fitted?.length||1)+1)];
    const row=candidates.find(r=>!algExcluded(r) && !(algFitsFor(r,a.h).fit?.historyAt>now-864e5)&&now-(algAttempts.get(r.isin)||0)>6*3600e3);
    if(!row)return;
    algNativeBusy=true;algNativeNext=now+45000;algAttempts.set(row.isin,now);
    try {
      const home=await q({type:'homeInstrumentExchange',id:row.isin},6500), exchange=home?.exchangeId;
      if(!exchange||algActive!==a) return;
      algChartHomes.set(row.isin,{home,until:now+21600000});
      for(const range of ['5y','1y']) {
        if(algActive!==a || document.hidden) break;
        let pending;
        algOwnHistoryRequest=true;
        try{pending=q({type:'aggregateHistoryLight',range,id:row.isin+'.'+exchange},8000);}
        finally{algOwnHistoryRequest=false;}
        const response=await pending;
        algNativeBarsFit(row,range,exchange,response,home,Date.now());
      }
    } catch { /* keep the last verified fit */ } finally { algNativeBusy=false; }
  }
  const ALG_LEGACY_BOARD_PATHS=new Set(['/boards/cdbb92c0-93ba-41cc-bb23-518c7a279cab','/boards/5d7ffb97-f5c7-410c-a4f3-849f5b789040']);
  const ALG_HASH = {'#azioni-algsto':'stock','#etfalgsto':'etf'};
  const algBoardPath = () => location.pathname.replace(/\/$/,'');
  const ALG_LOGIN_FIELDS='input[type=password],input[type=tel],input[autocomplete=one-time-code]';
  // Screener numeric filters can use type=tel. A telephone field only implies
  // an authentication wall when its own form or dialog identifies login.
  const algAuthTelephone = input => {
    if(input.type!=='tel')return true;
    const scope=input.closest?.('form,dialog,[role="dialog"]');
    const label=[location.pathname,input.getAttribute?.('name'),input.getAttribute?.('autocomplete'),
      input.getAttribute?.('placeholder'),scope?.getAttribute?.('aria-label'),scope?.className,
      scope?.textContent?.slice(0,200)].filter(Boolean).join(' ');
    return /\b(?:login|log.in|accesso|accedi|telefono|phone|otp|verification|verifica|codice|pin)\b/i.test(label);
  };
  const algLoginVisible = () => [...document.querySelectorAll(ALG_LOGIN_FIELDS)].some(input => {
    if(!input.isConnected || !algAuthTelephone(input))return false;
    const style=getComputedStyle(input);
    return style.display!=='none' && style.visibility==='visible' &&
      [...input.getClientRects()].some(rect=>rect.width>0 && rect.height>0);
  });
  const algBoardVisible = () => !algLoginVisible() &&
    (ALG_LEGACY_BOARD_PATHS.has(algBoardPath()) || !!document.querySelector('.widgetScreener'));
  let algLastBoardPath;
  let algSeenHash = null, algFallback = null;
  const algDialogHost='dialog[open],[aria-modal="true"],[role="dialog"],.gridDialog__widget,.gridDialog';
  function algFrontWidget(widgets,strips,preferred) {
    const modal=typeof CSS!=='undefined' && CSS.supports('selector(:modal)') ? [...document.querySelectorAll('dialog:modal')].at(-1) : null;
    const visible=[];
    for(let i=0;i<widgets.length;i++){
      if(modal&&!modal.contains(widgets[i]))continue;
      const rect=strips[i].getBoundingClientRect();
      if(rect.width>0 && rect.height>0 && rect.right>0 && rect.left<innerWidth && rect.bottom>0 && rect.top<innerHeight)visible.push(i);
    }
    const expanded=visible.filter(i=>widgets[i].closest(algDialogHost));
    const pool=expanded.length?expanded:visible;
    return pool.includes(preferred)?preferred:pool.at(-1)??-1;
  }
  function algPresent(a) {
    const panel=algPanel,scope=a.widget.closest('dialog[open]')||a.widget.closest('[aria-modal="true"],[role="dialog"]')||a.widget.closest('.gridDialog,.gridDialog__widget');
    const supportsPopover=typeof panel.showPopover==='function';
    const host=supportsPopover?a.widget:(scope || document.body);
    const scopeChanged=a.presentationScope!==undefined && a.presentationScope!==scope;
    if(supportsPopover && scopeChanged && panel.matches(':popover-open'))panel.hidePopover();
    if(panel.parentNode!==host)host.appendChild(panel);
    if(panel.hidden)panel.hidden=false;
    if(supportsPopover){
      if(panel.getAttribute('popover')!=='manual')panel.setAttribute('popover','manual');
      if(!panel.matches(':popover-open')){
        try { panel.showPopover(); }
        catch {panel.removeAttribute('popover');}
      }
    }
    a.presentationScope=scope;
  }
  function algLayout() {
    const a=algActive; if(!a||!algPanel)return;
    if(!a.widget.isConnected || !a.group.isConnected || !algBoardVisible()) {algClose(false);return;}
    // Moving a connected widget may dismiss its popover while preserving every DOM reference.
    algPresent(a);
    const widget=a.widget.getBoundingClientRect(), group=a.group.getBoundingClientRect();
    const sourceTabs=a.widget===algFallback ? null : a.widget.querySelector('[role=radiogroup],[role=tablist]:not(.trsortAlgstoTabs)');
    const tabsBottom=sourceTabs?.getBoundingClientRect().bottom || 0;
    const top=Math.max(0,group.bottom+3,tabsBottom+3), left=Math.max(0,widget.left), right=Math.min(innerWidth,widget.right), bottom=a.widget===algFallback ? innerHeight : Math.min(innerHeight,widget.bottom);
    const key=[top,left,right,bottom].join('|');if(a.layoutKey===key)return;a.layoutKey=key;
    Object.assign(algPanel.style,{top:top+'px',left:left+'px',width:Math.max(0,right-left)+'px',height:Math.max(0,bottom-top)+'px'});
  }
  function algClose(forget=true) {
    if(!algActive)return;
    clearTimeout(algActive.expiryTimer);
    if(!algActive.busy&&algActive.mode==='close'&&algActive.rankKey)algRecent.set(algActive.kind,algActive);
    algActive.seq++;algActive.widget.classList.remove('trsortAlgstoOpen');
    for(const b of algActive.group.querySelectorAll('[data-algsto-kind]')) b.setAttribute('aria-selected','false');
    if(forget){
      algRemember('open.'+algBoardPath(),'');
      if(ALG_HASH[location.hash]){
        history.replaceState(history.state,'',location.pathname+location.search);
        algSeenHash=location.hash;
      }
    }
    algActive=null;
    if(algPanel){
      if(typeof algPanel.hidePopover==='function' && algPanel.hasAttribute('popover') && algPanel.matches(':popover-open'))algPanel.hidePopover();
      algPanel.hidden=true;
    }
  }
  function algOpen(widget,group,kind,index,remember=true) {
    if(!ALG_TABS[kind])return;
    if(algActive?.widget===widget && algActive.group===group && algActive.kind===kind){algLayout();return;}
    algClose(false);if(typeof cryptoClose==='function')cryptoClose();algPreparePanel();
    const h=algRead('h.'+kind,'1y'), basis=algRead('basis.'+kind,'price'), mode=algRead('priceMode.'+kind,'live');
    const a=algActive={widget,group,kind,h:ALG_PERIODS.some(item=>item[0]===h)?h:'1y',basis:basis==='income'?'income':'price',mode:mode==='close'?'close':'live',onlyRanked:false,
      search:'',order:'desc',page:0,pageRows:[],ordered:[],rows:[],matches:[],ranks:new Map(),results:new Map(),byId:new Map(),cache:new Map(),catalogRevision:-1,displayRevision:0,seq:0};
    const previous=algRecent.get(kind);
    if(previous && a.mode==='close' && previous.rankKey===[algFeed.revision,a.h,a.mode,a.basis,PG_CAP,algWhen(Date.now())].join('|')) {
      for(const field of ['ordered','rows','ranks','results','byId','cache','fitted','catalogRevision','displayRevision','rankKey','fresh'])a[field]=previous[field];
    }
    if(remember){
      algRemember('open.'+algBoardPath(),JSON.stringify({kind,index}));
      if(ALG_HASH[location.hash] && ALG_HASH[location.hash]!==kind){
        const hash=Object.keys(ALG_HASH).find(value=>ALG_HASH[value]===kind);
        history.replaceState(history.state,'',location.pathname+location.search+hash);algSeenHash=hash;
      }
    }
    widget.classList.add('trsortAlgstoOpen');algPresent(a);
    for(const b of group.querySelectorAll('[data-algsto-kind]')) b.setAttribute('aria-selected',String(b.dataset.algstoKind===kind));
    const c=algControls; c.heading.textContent=ALG_TABS[kind]; c.h.value=a.h;c.mode.value=a.mode;c.basis.value=a.basis;c.cap.value=String(PG_CAP);c.search.value='';c.only.checked=false;
    algLayout();algRender(a); algReadNativeFits();algLoadCatalog(kind); algLoadAssets(); algRank(a,Date.now());
  }
  function algPreparePanel() {
    if(algPanel)return;
    const style=el('style',{textContent:`
      [data-algsto-kind]{font:inherit;background:transparent;color:inherit;border:0;border-bottom:2px solid transparent;padding:4px 8px;cursor:pointer;white-space:nowrap}
      [data-algsto-kind][aria-selected=true]{border-bottom-color:currentColor;font-weight:650}
      #trsort-algsto::backdrop{background:transparent;pointer-events:none}
      #trsort-algsto{position:fixed;inset:auto;margin:0;max-width:none;max-height:none;z-index:2147483646;background:Canvas;color:CanvasText;box-sizing:border-box;overflow:auto;overscroll-behavior:contain;border:1px solid #8886;padding:8px;font:13px system-ui,sans-serif}
      #trsort-algsto[hidden]{display:none} #trsort-algsto h2{margin:0 12px 0 0;font:650 16px system-ui} #trsort-algsto p{margin:6px 0;max-width:95ch}
      #trsort-algsto .alg-controls,#trsort-algsto .alg-pages{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap}
      #trsort-algsto label{display:inline-flex;align-items:center;gap:4px} #trsort-algsto button,#trsort-algsto select,#trsort-algsto input{font:inherit;max-width:100%;padding:4px} #trsort-algsto input[type=number]{width:75px}
      #trsort-algsto .alg-table{max-width:100%;overflow:auto;max-height:calc(100% - 112px);min-height:110px} #trsort-algsto table{border-collapse:separate;border-spacing:0;font:inherit;width:max-content;min-width:100%}
      #trsort-algsto th,#trsort-algsto td{white-space:nowrap;padding:6px 9px;border-bottom:1px solid #8884;text-align:right;font-variant-numeric:tabular-nums} #trsort-algsto th{position:sticky;top:0;background:Canvas;z-index:1} #trsort-algsto th:nth-child(2),#trsort-algsto td:nth-child(2){text-align:left}
      #trsort-algsto .alg-pages{padding:5px 0} @media(max-width:600px){#trsort-algsto{font-size:12px;padding:5px} #trsort-algsto .alg-table{max-height:65vh}}
    `}); document.head.appendChild(style);
    const panel=algPanel=el('section',{id:'trsort-algsto',hidden:true});panel.setAttribute('aria-label','Classifiche Algsto');
    const controls=el('div',{className:'alg-controls'}), heading=el('h2'); controls.appendChild(heading);
    const select=(label,items,field)=>{
      const input=el('select');input.setAttribute('aria-label',label);
      for(const [value,textContent] of items) input.appendChild(el('option',{value,textContent}));
      input.onchange=()=>{const a=algActive;if(!a)return; a[field]=input.value;a.order='desc';a.page=0;a.seq++;a.rankKey='';a.ranks=new Map();a.results=new Map();a.ordered=[];a.displayRevision++;algRemember((field==='mode'?'priceMode':field)+'.'+a.kind,input.value);algRender(a);algRank(a,Date.now());};
      controls.appendChild(el('label',{},[label,input]));return input;
    };
    const h=select('Orizzonte',ALG_PERIODS,'h'),mode=select('Prezzo di riferimento',[['live','Live (ask)'],['close','Ultima chiusura']],'mode');
    const basis=select('Calcolo netto',[['price','Solo prezzo'],['income','Con distribuzioni documentate']],'basis');
    const cap=el('input',{type:'number',min:'1',step:'1'});cap.setAttribute('aria-label','Capitale in euro');
    cap.onchange=()=>{if(!setPgCapital(Number(cap.value))) {cap.value=String(PG_CAP);return;} if(algActive){algActive.seq++;algActive.rankKey='';algRank(algActive,Date.now());}};controls.appendChild(el('label',{},['Capitale €',cap]));
    const search=el('input',{type:'search',placeholder:'Nome o ISIN'}); search.setAttribute('aria-label','Cerca nome o ISIN');search.oninput=()=>{if(algActive){algActive.search=search.value;algActive.page=0;algRender(algActive);}};controls.appendChild(search);
    const only=el('input',{type:'checkbox'});only.onchange=()=>{if(algActive){algActive.onlyRanked=only.checked;algActive.page=0;algRender(algActive);}};controls.appendChild(el('label',{},[only,'Solo classificati']));
    const close=el('button',{type:'button',textContent:'Torna allo screener'});close.onclick=()=>algClose();controls.appendChild(close);panel.appendChild(controls);
    const status=el('p'), basisNote=el('p');panel.appendChild(status);panel.appendChild(basisNote);
    const page=el('span'), prev=el('button',{type:'button',textContent:'Precedente'}), next=el('button',{type:'button',textContent:'Successiva'});
    prev.onclick=()=>{if(algActive&&algActive.page>0){algActive.page--;algRender(algActive);}};next.onclick=()=>{if(algActive){algActive.page++;algRender(algActive);}};
    panel.appendChild(el('div',{className:'alg-pages'},[prev,page,next]));
    const table=el('table'), head=el('thead'), hr=el('tr');let priceHeading,timeHeading;
    const sort=el('button',{type:'button',textContent:'Netto atteso € ↓'});sort.setAttribute('aria-label','Ordina per netto atteso in euro');sort.onclick=()=>{const a=algActive;if(a){a.order=a.order==='asc'?'desc':'asc';a.page=0;algRender(a);}};
    ['#','Strumento','ISIN','Prezzo di riferimento','Data e ora prezzo','Prezzo stimato','Rialzo prezzo atteso','Netto atteso € ↓','Netto atteso %','Prob. utile netto','P10 netto',...ALG_OBS_WINDOWS.map(([,label])=>'Rialzo osservato '+label),'Variazione giornaliera TR','Storico verificato','Copertura del modello','Verifica passata','Netto previsto allora','Netto osservato','Scarto'].forEach((label,i)=>{const th=el('th',{textContent:label});th.setAttribute('scope','col');if(i===3)priceHeading=th;if(i===4)timeHeading=th;if(i===7){th.replaceChildren(sort);}hr.appendChild(th);});
    head.appendChild(hr);const body=el('tbody');table.appendChild(head);table.appendChild(body);panel.appendChild(el('div',{className:'alg-table'},[table]));
    const empty=el('p');panel.appendChild(empty);
    algControls={heading,h,mode,basis,cap,search,only,status,basisNote,page,prev,next,body,empty,priceHeading,timeHeading,sort};
    for(const event of ['click','mousedown','wheel'])panel.addEventListener(event,e=>e.stopPropagation());
    panel.addEventListener('keydown',e=>{if(e.key!=='Escape')e.stopPropagation();});
  }
  function algNativeKind(node) {
    const text=String(node?.labels?.[0]?.textContent || node?.closest?.('label')?.textContent || node?.textContent || '').trim().toLowerCase();
    return Object.keys(ALG_TABS).find(k=>ALG_TABS[k]===text) || null;
  }
  function algMount(widget,index) {
    let state=algGroups.get(widget);
    if(!state) {
      const strip=el('div',{className:'trsortAlgstoTabs'});
      strip.setAttribute('role','tablist'); strip.setAttribute('aria-label','Classifiche Algsto');
      Object.assign(strip.style,{display:'flex',flex:'0 0 auto',flexWrap:'wrap',gap:'4px',padding:'3px 6px',boxSizing:'border-box',maxWidth:'100%',gridColumn:'1 / -1'});
      state={strip,native:null,index}; algGroups.set(widget,state);
      for(const [kind,name] of Object.entries(ALG_TABS)) {
        const button=el('button',{type:'button',textContent:name});
        button.dataset.algstoKind=kind; button.setAttribute('role','tab'); button.setAttribute('aria-controls','trsort-algsto');
        button.setAttribute('aria-selected','false');
        Object.assign(button.style,{font:'inherit',fontWeight:'600',color:'inherit',background:'transparent',border:'1px solid currentColor',borderRadius:'6px',padding:'4px 10px',cursor:'pointer',whiteSpace:'nowrap'});
        button.onclick=event=>{event.stopPropagation();algOpen(widget,strip,kind,state.index);};
        strip.appendChild(button);
      }
      widget.addEventListener('click',event=>{
        const target=event.target;
        if(!target.closest || target.closest('.trsortAlgstoTabs'))return;
        if(target.closest('[data-trsort-crypto-tab]')) {if(algActive?.widget===widget)algClose();return;}
        const radio=target.closest('label,[role=radio],input[type=radio],[role=tab]');
        if(!radio || !radio.closest('[role=radiogroup],[role=tablist]'))return;
        const kind=algNativeKind(radio);
        if(kind)algOpen(widget,strip,kind,state.index);
        else if(algActive?.widget===widget)algClose();
      });
    }
    const strip=state.strip; state.index=index;
    if(strip.parentElement!==widget){
      const header=widget.querySelector(':scope > .ptWidgetHeader');
      if(header)header.after(strip);else widget.prepend(strip);
    }
    const selected=widget.querySelector('[role=radiogroup] input[type=radio]:checked,[role=radiogroup] [aria-checked=true],[role=tablist]:not(.trsortAlgstoTabs) [aria-selected=true]');
    const nativeKind=algNativeKind(selected);
    if(nativeKind!==state.native){state.native=nativeKind;if(nativeKind)algOpen(widget,strip,nativeKind,index);}
    return strip;
  }
  function algUiTick() {
    const currentPath=algBoardPath();
    if(algLastBoardPath!==currentPath) {
      if(algActive)algClose(false);
      algLastBoardPath=currentPath;algSeenHash=null;
    }
    if(!algBoardVisible()){
      algClose(false);algSeenHash=null;
      for(const strip of document.querySelectorAll('.trsortAlgstoTabs'))strip.remove();
      algFallback=null;return;
    }
    if(document.hidden)return;
    const widgets=[...document.querySelectorAll('.widgetScreener')];
    if(!widgets.length){
      // Only the two original boards retain their main-panel fallback. Other routes need a real screener.
      const host=ALG_LEGACY_BOARD_PATHS.has(currentPath)?document.querySelector('main,[role=main]'):null;
      if(host){
        if(algFallback && algFallback!==host){if(algActive?.widget===algFallback)algClose(false);algGroups.get(algFallback)?.strip.remove();}
        algFallback=host;widgets.push(host);
      }else if(algFallback){
        if(algActive?.widget===algFallback)algClose();
        algGroups.get(algFallback)?.strip.remove();algFallback=null;
      }
    } else if(algFallback) {
      if(algActive?.widget===algFallback)algClose(false);
      algGroups.get(algFallback)?.strip.remove();algFallback=null;
    }
    const strips=widgets.map(algMount);
    if(algActive&&(!algActive.widget.isConnected||!algActive.group.isConnected))algClose(false);
    const current=algActive?widgets.indexOf(algActive.widget):-1;
    const front=algFrontWidget(widgets,strips,current);
    if(algActive && front!==current){
      if(front<0)algClose(false);
      else algOpen(widgets[front],strips[front],algActive.kind,front,false);
    }
    if(front>=0 && location.hash!==algSeenHash){
      algSeenHash=location.hash;
      const direct=ALG_HASH[algSeenHash];
      if(direct)algOpen(widgets[front],strips[front],direct,front);
    }
    if(!algActive && front>=0){
      let prev=null;try{prev=JSON.parse(algRead('open.'+algBoardPath(),'null'));}catch{}
      if(prev && ALG_TABS[prev.kind]){
        const index=algFrontWidget(widgets,strips,prev.index);
        if(index>=0)algOpen(widgets[index],strips[index],prev.kind,index,false);
      }
    }
    const a=algActive;if(!a)return;algLayout();if(algActive!==a)return;
    const now=Date.now();algLoadAssets();algLoadCatalog(a.kind);algRank(a,now);algRefreshHistory(a,now);
    a.pageRows.forEach((row,i)=>{const tr=algControls.body.children[i];if(tr?.dataset.algIsin===row.isin)algPaintObserved(tr,row,now);});
  }
  addEventListener('hashchange',algUiTick);
  let algUiLastError=null,algUiLastTick=null;
  setInterval(()=>{try{algUiTick();algUiLastError=null;}catch(error){algUiLastError=String(error?.message||error).slice(0,180);}finally{algUiLastTick=Date.now();}},1000);
  window.__trsortAlgstoMountStatus=()=>({version:'5.4.13',path:algBoardPath(),hidden:document.hidden,
    boardVisible:algBoardVisible(),loginVisible:algLoginVisible(),widgets:document.querySelectorAll('.widgetScreener').length,
    strips:document.querySelectorAll('.trsortAlgstoTabs').length,lastTick:algUiLastTick,lastError:algUiLastError});
  addEventListener('resize',()=>{if(algActive)algLayout();});
  document.addEventListener('scroll',e=>{if(algActive&&!algPanel.contains(e.target))algLayout();},{capture:true,passive:true});
  window.__trsortAlgsto=()=>({kind:algActive?.kind||null,horizon:algActive?.h||null,valuation:algActive?.mode||null,capitalEUR:PG_CAP,
    universe:algActive?.rows.length||0,ranked:algActive?.ranks.size||0,verifiedFits:algRecords.size,loadedShards:algFeed.loaded.size,complete:!!algFeed.complete,error:algFeed.error});

  const cryptoCacheReady = cryptoCacheLoad().catch(() => { cryptoLoaded = true; });
  setInterval(cryptoUiTick, 1500);
  window.__trsortCryptoScreener = () => ({ version: CRYPTO_UI_VERSION, catalog: cryptoCatalog, count: cryptoRows.size, active: !!cryptoActiveWidget, busy: cryptoBusy, error: cryptoError, taxRate: cryptoTax, horizonYears: CRYPTO_UI_H[cryptoHorizon][0], capital: PG_CAP });

  setInterval(tick, 700);
  setTimeout(recentFeedRefresh,0);
  setInterval(recentFeedRefresh,60000);
})();

