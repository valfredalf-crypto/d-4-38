(function () {
  'use strict';
  if (window.__trSortV3) return;
  window.__trSortV3 = true;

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
  const SORT_AS = { sparkline: 'change' };

  const state = new Map();
  const live = new Map();
  const liveIds = new Set();
  const loads = new WeakMap();
  const lastTry = new WeakMap();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let panel = null, btn = null, target = null, lastScan = 0, astCache = [];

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
      #trsort-panel { position: fixed; top: 70px; right: 16px; width: 390px; max-height: calc(100vh - 110px); overflow: auto;
        background: #1e1e20; color: #eee; border: 1px solid #3a3a3c; border-radius: 8px; z-index: 99999;
        font: 12px sans-serif; padding: 0 12px 12px; box-shadow: 0 8px 30px rgba(0,0,0,.5); display: none; }
      #trsort-panel .trf-head { position: sticky; top: 0; background: #1e1e20; padding: 10px 0 8px; border-bottom: 1px solid #333;
        display: flex; flex-wrap: wrap; gap: 6px; align-items: center; z-index: 1; }
      #trsort-panel .trf-title { font-weight: 700; font-size: 13px; flex: 1 1 100%; }
      #trsort-panel .trf-count { flex: 1 1 auto; color: #9ad; }
      #trsort-panel button { background: #333; color: #eee; border: 1px solid #555; border-radius: 4px; padding: 3px 9px; cursor: pointer; font: 12px sans-serif; }
      #trsort-panel select, #trsort-panel input[type="text"] { background: #111; color: #eee; border: 1px solid #444; border-radius: 4px; padding: 4px 6px; font: 12px sans-serif; }
      #trsort-panel select { flex: 1 1 100%; }
      #trsort-panel .trf-note { color: #c9a227; margin: 8px 0 0; }
      #trsort-panel .trf-row { margin: 10px 0 0; }
      #trsort-panel .trf-label { font-weight: 600; margin-bottom: 4px; }
      #trsort-panel .trf-label small { font-weight: 400; color: #999; }
      #trsort-panel .trf-pair { display: flex; gap: 6px; }
      #trsort-panel .trf-pair input { flex: 1 1 0; min-width: 0; }
      #trsort-panel .trf-wide { width: 100%; box-sizing: border-box; }
      #trsort-panel .trf-enum { max-height: 120px; overflow: auto; border: 1px solid #333; border-radius: 4px; padding: 4px 6px; }
      #trsort-panel .trf-enum label { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
      #trsort-panel .trf-on .trf-label { color: #2196F3; }
    `;
    (document.head || document.documentElement).appendChild(s);
  }

  function badge(text) {
    let b = document.getElementById('trsort-badge');
    if (!b) { b = document.createElement('div'); b.id = 'trsort-badge'; document.body.appendChild(b); }
    b.textContent = text;
    b.style.display = text ? 'block' : 'none';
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
    let v = row[key];
    if (v === undefined) { const o = live.get(String(row.id)); v = o ? o[colId] : undefined; }
    if (v === undefined || v === null || v === '') return null;
    if (colId === 'inceptionDate' && typeof v === 'string') {
      const m = v.toLowerCase().match(/([a-z]{3})[a-z]*\.?\s+(\d{4})/);
      if (m && m[1] in MONTHS) return Number(m[2]) * 12 + MONTHS[m[1]];
    }
    return v;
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
      const v = val(row, colId, accessor(ast, colId));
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
        const x = colId === 'inceptionDate' ? Math.floor(v / 12) : v * (f.scale || 1);
        if (mn !== null && x < mn) return false;
        if (mx !== null && x > mx) return false;
      }
    }
    return true;
  }

  function applyView(ast, force) {
    const st = state.get(ast);
    if (!st) return;
    const cur = ast.props.rows;
    if (!force && cur === st.view) return;
    const base = st.view && cur === st.view ? st.orig : cur;
    st.orig = base;
    const fl = activeFilters(st);
    let arr = fl.length ? base.filter((r) => passes(ast, r, fl)) : base;
    if (st.key) {
      const vc = SORT_AS[st.key] || st.key;
      const key = accessor(ast, vc);
      const dec = arr.map((r, i) => [val(r, vc, key), i, r]);
      dec.sort((x, y) => cmp(x[0], y[0], st.dir) || x[1] - y[1]);
      arr = dec.map((d) => d[2]);
    }
    st.view = arr;
    if (cur !== arr) ast.props.rows = arr;
  }

  function sid(ast) {
    const s = ast.props.screener;
    return s && s.id ? String(s.id) : null;
  }

  function save(ast, st) {
    const id = sid(ast);
    if (!id) return;
    try { localStorage.setItem('trsort.' + id, JSON.stringify({ key: st.key, dir: st.dir, filters: st.filters })); } catch (e) { /* spazio pieno */ }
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
      if (c.id !== 'sparkline' && !rows.some((r) => r[k] !== undefined)) liveIds.add(c.id);
    }
  }

  function getState(ast) {
    let st = state.get(ast);
    if (st) return st;
    const saved = restore(ast) || {};
    st = { key: saved.key || null, dir: saved.dir || -1, filters: saved.filters || {}, orig: null, view: null, box: null, liveDone: false };
    state.set(ast, st);
    registerLive(ast, st);
    if (st.key || activeFilters(st).length) applyView(ast, true);
    return st;
  }

  const inUse = (st) => !!(st.key || activeFilters(st).length);

  function loadAll(ast) {
    if (loads.has(ast)) return loads.get(ast);
    lastTry.set(ast, Date.now());
    const p = (async () => {
      let guard = 0, stall = 0;
      try {
        while (!ast.isUnmounted && baseRows(ast).length < total(ast) && guard++ < 100) {
          const before = baseRows(ast).length;
          badge('Trade Republic: caricamento ' + before + '/' + total(ast) + '…');
          ast.props.handleScrollEnd();
          const t0 = Date.now();
          while (!ast.isUnmounted && baseRows(ast).length === before && Date.now() - t0 < 6000) await sleep(150);
          if (baseRows(ast).length === before) { if (++stall >= 2) break; } else stall = 0;
          applyView(ast);
          refreshCount();
        }
      } catch (e) { /* tiene le righe gia caricate */ }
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
    const key = accessor(ast, colId);
    const isLive = liveIds.has(colId);
    let kind = 'num', scale = 1, unit = '', options = null;
    if (colId === 'inceptionDate') kind = 'year';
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
    let label = LABELS[colId] || headerText(colId) || colId;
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
      refreshCount();
      updateButton();
      if (baseRows(ast).length < total(ast)) loadAll(ast);
    }, 250);
  }

  function refreshCount() {
    if (!panel || panel.style.display === 'none' || !target) return;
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
    reset.addEventListener('click', () => { st.filters = {}; save(ast, st); applyView(ast, true); updateButton(); buildPanel(); });
    const close = el('button', { type: 'button', textContent: 'Chiudi' });
    close.addEventListener('click', () => { panel.style.display = 'none'; });
    head.appendChild(reset);
    head.appendChild(close);
    panel.appendChild(head);

    if (baseRows(ast).length < total(ast)) {
      panel.appendChild(el('div', { className: 'trf-note', textContent: 'Caricamento di tutti gli strumenti in corso: le liste si completano da sole a caricamento finito.' }));
      loadAll(ast);
    }

    for (const col of ast.props.columns) {
      if (col.id === 'sparkline') continue;
      const m = colMeta(ast, col.id);
      const f = st.filters[col.id] || {};
      const row = el('div', { className: 'trf-row' + (isActive(f) ? ' trf-on' : '') });
      const lab = el('div', { className: 'trf-label' }, [m.label]);
      if (m.isLive) lab.appendChild(el('small', { textContent: ' · solo valori gia comparsi a schermo' }));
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
          box.appendChild(el('label', null, [cb, ' ' + v + ' (' + n + ')']));
        }
        row.appendChild(box);
      }
      panel.appendChild(row);
    }
    refreshCount();
  }

  function updateButton() {
    if (!document.body) return;
    if (!btn || !btn.isConnected) {
      btn = el('button', { id: 'trsort-btn', type: 'button' });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (panel && panel.style.display !== 'none') panel.style.display = 'none';
        else buildPanel();
      });
      document.body.appendChild(btn);
    }
    let n = 0;
    for (const a of astCache) { const st = state.get(a); if (st) n += activeFilters(st).length; }
    btn.style.display = astCache.length ? 'block' : 'none';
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

  setInterval(() => {
    addStyle();
    collectLive();
    if (Date.now() - lastScan > 2000) {
      lastScan = Date.now();
      astCache = findASTs();
      astCache.forEach(getState);
      updateButton();
    }
    for (const [ast, st] of state) {
      if (ast.isUnmounted) { state.delete(ast); continue; }
      registerLive(ast, st);
      if (!inUse(st)) continue;
      if (ast.props.rows !== st.view) applyView(ast);
      if (!loads.has(ast) && baseRows(ast).length < total(ast) && Date.now() - (lastTry.get(ast) || 0) > 20000) loadAll(ast);
      mark(ast, st);
    }
    refreshCount();
  }, 700);
})();
