// Segnali di acquisto e di vendita dal trend live: mostrati dall'app in ogni sezione e spediti come notifiche al telefono
// (scripts/segnali.js). Funzioni pure.
// Regole chieste dall'utente il 4/12/2026:
//   comprare  = rialzo molto forte e stabile (la «crescita forte» del vademecum), rendimento atteso alto, probabilità di
//               guadagno sufficiente e prezzo ancora conveniente (non troppo sopra la sua media a 90 giorni); tra questi
//               contano quelli con il guadagno netto più probabile più alto;
//   vendere   = calo stabile e significativo di uno strumento già segnalato o tenuto sotto osservazione.
// «Stabile» vuol dire confermato su due aggiornamenti dei dati di fila: un solo giro non fa partire la notifica.
// Sono segnali del modello, non ordini né consigli personalizzati: nessuno compra o vende al posto dell'utente.
import { strongGrowth } from './vademecum.js';
import { trendScore } from './trend.js';

// Soglie per tipo: gli ETF si muovono meno delle azioni, quindi «rialzo forte» e «calo significativo» hanno misure diverse
export const SIG_TYPE = {
  stock: { w: 0.02, m: 0.1, m3: 0.25, expected: 0.07, sellM: -0.08 },
  etf: { w: 0.015, m: 0.08, m3: 0.15, expected: 0.05, sellM: -0.04 },
};
export const SIG = {
  persist: 0.25, // quota del movimento recente che ci si aspetta prosegua (effetto momentum, debole ma presente su 1-12 mesi)
  expected: 0.07, // rendimento atteso annuo minimo
  net: 0.1, // guadagno netto più probabile minimo sull'orizzonte della simulazione (5 anni)
  probLoss: 0.45, // probabilità di perdita massima sull'orizzonte della simulazione (guadagno almeno al 55%)
  stretch: 0.2, // prezzo conveniente: al massimo il 20% sopra la media degli ultimi 90 giorni
  minPrice: 0.5,
  volRatio: [0.6, 1.7], // volatilità del modello ÷ volatilità reale dell'ultimo anno: fuori da qui il dato non è affidabile
  confirm: 2, // aggiornamenti di fila con la stessa condizione
  top: 5, // si segnalano solo i primi per guadagno netto, per tipo (azioni, ETF)
  exitM: 0.05, // sotto +5% a 1 mese (o tendenza non più positiva) il segnale di acquisto decade e può ripartire
  sellW: 0, // in calo a 1 settimana e a 14 giorni
  sellM: -0.08, // almeno −8% a 1 mese
  sellFromSignal: -0.1, // oppure −10% dal prezzo del segnale di acquisto
  trackDays: 90,
};
const fin = (x) => typeof x === 'number' && Number.isFinite(x);

/** Valori di uno strumento dai dati pubblicati (strumento, quotazione con `perf`, risultato del modello). */
export function signalView(inst, q, r) {
  const p = q?.perf || {};
  const s = r && !r.error ? r.sim || {} : {};
  const f = r && !r.error ? r.forward || {} : {};
  const num = (x) => (fin(x) ? x : null);
  return {
    symbol: inst.symbol, isin: inst.isin || null, name: inst.name, type: inst.type, leveraged: !!inst.leveraged,
    price: num(q?.priceEur), day: num(q?.changePct), avg90: num(p.a90), hW: num(p.w), hW2: num(p.w2), hM: num(p.m), hM3: num(p.m3), hY: num(p.y), trend: trendScore(p),
    expected: num(f.expected), net: num(s.netMedian), balanced: num(s.balanced), probLoss: num(s.probLoss), vol: num(f.vol), vol1: num(s.vol1y),
  };
}

/** Storico spezzato: la stessa grande variazione a 1 settimana, 1 mese e 1 anno vuol dire un solo salto di prezzo (es. BB Biotech). */
export const brokenHistory = (v) => fin(v.hW) && Math.abs(v.hW) > 0.05 && v.hW === v.hM && v.hW === v.hY;

/** Dati utilizzabili: azione o ETF senza leva, prezzo almeno 0,50 €, volatilità del modello coerente con quella reale. */
export function reliable(v, t = SIG) {
  if (!v || (v.type !== 'stock' && v.type !== 'etf') || v.leveraged || !(v.price >= t.minPrice)) return false;
  if (!fin(v.vol) || !fin(v.vol1) || !(v.vol1 > 0)) return false;
  if (brokenHistory(v)) return false;
  const ratio = v.vol / v.vol1;
  return ratio >= t.volRatio[0] && ratio <= t.volRatio[1];
}

/** Prezzo rispetto alla media degli ultimi 90 giorni (0,10 = 10% sopra); null se manca la media. */
export const stretch = (v) => (v && v.price > 0 && v.avg90 > 0 ? v.price / v.avg90 - 1 : null);

/** Rialzo forte adesso e stabile: non in calo oggi, su a 14 giorni e 1 anno, tendenza a 30 giorni positiva, almeno le soglie del tipo a 1 settimana, 1 e 3 mesi. */
export function rising(v) {
  const k = SIG_TYPE[v?.type];
  return !!k && !(v.day < 0) && v.hW >= k.w && v.hW2 > 0 && v.hY > 0 && v.trend > 0 && v.hM >= k.m && v.hM3 >= k.m3;
}
/** Rialzo molto forte: la «crescita forte» del vademecum (almeno +10% a 1 mese e +25% a 3 mesi). */
export const veryStrong = (v) => strongGrowth(v);
/** Prezzo conveniente: non oltre il 20% sopra la media a 90 giorni. */
export function fairPrice(v, t = SIG) {
  const st = stretch(v);
  return st != null && st <= t.stretch;
}

/**
 * Da comprare: rialzo forte e stabile, atteso anche dal modello (rendimento atteso alto, guadagno netto più probabile e
 * prudente positivi, probabilità di perdita contenuta) e prezzo ancora conveniente. `strong` segna la crescita molto forte.
 */
export function buyCandidate(v, t = SIG) {
  if (!reliable(v, t) || !rising(v)) return false;
  if (!(v.expected >= SIG_TYPE[v.type].expected && v.net >= t.net && v.balanced > 0 && v.probLoss <= t.probLoss)) return false;
  return fairPrice(v, t);
}

/** Il segnale di acquisto decade: rialzo a 1 mese sotto la soglia di uscita o tendenza a 30 giorni non più positiva. */
export function buyExpired(v, t = SIG) {
  return !v || !(v.hM >= t.exitM) || !(v.trend > 0);
}

/** Calo stabile e significativo: giù a 1 settimana e a 14 giorni con tendenza negativa, e −8% a 1 mese o −10% dal prezzo del segnale. */
export function falling(v, fromPrice = null, t = SIG) {
  if (!v || !fin(v.hW) || !fin(v.hW2) || !fin(v.trend)) return false;
  if (!(v.hW < t.sellW && v.hW2 < t.sellW && v.trend < 0)) return false;
  const sinceSignal = fromPrice > 0 && v.price > 0 ? v.price / fromPrice - 1 : null;
  const sellM = SIG_TYPE[v.type]?.sellM ?? t.sellM;
  return (fin(v.hM) && v.hM <= sellM) || (fin(sinceSignal) && sinceSignal <= t.sellFromSignal);
}

/** Calo atteso anche dal modello: rendimento atteso sotto il minimo del tipo o nessun guadagno netto più probabile. */
export const fallExpected = (v) => !!SIG_TYPE[v?.type] && fin(v.expected) && fin(v.net) && (v.expected < SIG_TYPE[v.type].expected || v.net <= 0);
/** Da vendere su tutto l'elenco: calo stabile e significativo, atteso dal modello. */
export const sellCandidate = (v, t = SIG) => reliable(v, t) && falling(v, null, t) && fallExpected(v);
/** Prezzo sconveniente: oltre il 20% sopra la media a 90 giorni, senza un segnale di acquisto o di calo. */
export const priceyCandidate = (v, t = SIG) => reliable(v, t) && stretch(v) > t.stretch && !buyCandidate(v, t) && !falling(v, null, t);

/**
 * Segnale del trend live di uno strumento e correzione del guadagno netto che ne deriva (frazione del capitale):
 *   'buy'     rialzo forte, stabile, atteso dal modello, prezzo conveniente → + persist × rialzo degli ultimi 3 mesi
 *   'sell'    calo stabile e significativo                                   → + persist × calo (il peggiore tra 1 e 3 mesi)
 *   'pricey'  prezzo sconveniente (oltre il 20% sopra la media a 90 giorni)  → − persist × la parte oltre il 20%
 * La correzione non supera mai mezza volatilità annua: uno strappo non produce stime irreali. null = nessun segnale.
 */
export function liveTrend(v, t = SIG) {
  if (!reliable(v, t)) return null;
  const cap = (x) => Math.max(-0.5 * v.vol, Math.min(0.5 * v.vol, x));
  if (buyCandidate(v, t)) return { signal: 'buy', adj: cap(t.persist * v.hM3) };
  if (falling(v, null, t)) return { signal: 'sell', adj: cap(t.persist * Math.min(v.hM, fin(v.hM3) ? v.hM3 : v.hM)) };
  const st = stretch(v);
  if (st != null && st > t.stretch) return { signal: 'pricey', adj: cap(-t.persist * (st - t.stretch)) };
  return null;
}

const company = (v) => v.name.replace(/\s*\((CDR|ADR|GDR)\)\s*$/i, '').trim().toLowerCase();
/**
 * Suggerimenti di adesso su tutto l'elenco: { buy: { stock, etf }, sell: { stock, etf } }, ognuno con i primi `n`.
 * Comprare: i candidati con il guadagno netto più probabile più alto. Vendere: calo stabile e significativo con il guadagno
 * netto più probabile più basso (il calo è atteso anche dal modello).
 */
export function liveSignals(views, n = SIG.top, t = SIG) {
  const out = { buy: { stock: [], etf: [] }, sell: { stock: [], etf: [] } };
  const pick = (list, key) => {
    const seen = new Set();
    for (const v of list) {
      if (out[key][v.type].length >= n || seen.has(company(v))) continue;
      seen.add(company(v));
      out[key][v.type].push(v);
    }
  };
  pick(views.filter((v) => buyCandidate(v, t)).sort((a, b) => b.net - a.net || (a.symbol < b.symbol ? -1 : 1)), 'buy');
  pick(views.filter((v) => sellCandidate(v, t)).sort((a, b) => a.net - b.net || (a.symbol < b.symbol ? -1 : 1)), 'sell');
  return out;
}

/**
 * Un giro di valutazione. `views` = valori di tutti gli strumenti; `state` = memoria del giro precedente:
 *   { buy: { simbolo: { n, sent } }, track: { simbolo: { at, price, name, isin, n } }, watch: { simbolo: { n, sent } } }
 * `watchlist` = simboli o ISIN tenuti sotto osservazione dall'utente (per i soli segnali di vendita).
 * Restituisce { state, buys, sells, candidates }: `buys` e `sells` sono le notifiche nuove di questo giro.
 */
export function evaluateSignals(views, state = {}, { now = Date.now(), watchlist = [], t = SIG } = {}) {
  const prev = { buy: state.buy || {}, track: state.track || {}, watch: state.watch || {} };
  const next = { buy: {}, track: {}, watch: {} };
  const bySymbol = new Map(views.map((v) => [v.symbol, v]));
  const buys = [];
  const sells = [];

  // --- acquisti: candidati ordinati per guadagno netto più probabile, dal più alto
  // la stessa società quotata due volte (titolo e certificato CDR/ADR/GDR) conta una volta sola: resta quella con il netto più alto
  const seen = new Set();
  const candidates = views
    .filter((v) => buyCandidate(v, t))
    .sort((a, b) => b.net - a.net || (a.symbol < b.symbol ? -1 : 1))
    .filter((v) => !seen.has(company(v)) && seen.add(company(v)));
  // la posizione vale dentro il tipo: i primi tra le azioni e i primi tra gli ETF
  const count = {};
  const rank = new Map(candidates.map((v) => [v.symbol, (count[v.type] = (count[v.type] || 0) + 1)]));
  for (const v of candidates) {
    const p = prev.buy[v.symbol] || { n: 0, sent: false };
    const e = { n: p.n + 1, sent: p.sent };
    if (!e.sent && e.n >= t.confirm && rank.get(v.symbol) <= t.top) {
      e.sent = true;
      buys.push({ ...v, rank: rank.get(v.symbol) });
      next.track[v.symbol] = { at: now, price: v.price, name: v.name, isin: v.isin, n: 0 };
    }
    next.buy[v.symbol] = e;
  }
  // chi non è più candidato resta «già segnalato» finché il rialzo non decade davvero: niente notifiche a ripetizione
  for (const [sym, p] of Object.entries(prev.buy)) {
    if (next.buy[sym] || !p.sent) continue;
    if (!buyExpired(bySymbol.get(sym), t)) next.buy[sym] = { n: 0, sent: true };
  }

  // --- vendite: strumenti segnalati negli ultimi 90 giorni
  for (const [sym, tr] of Object.entries({ ...prev.track, ...next.track })) {
    if (now - tr.at > t.trackDays * 86400e3) continue;
    const v = bySymbol.get(sym);
    const n = falling(v, tr.price, t) ? (tr.n || 0) + 1 : 0;
    if (n >= t.confirm) {
      sells.push({ ...v, since: tr.at, fromPrice: tr.price, change: v.price > 0 && tr.price > 0 ? v.price / tr.price - 1 : null, source: 'segnalato' });
      delete next.buy[sym]; // dopo la vendita un nuovo rialzo forte può essere segnalato di nuovo
      continue;
    }
    next.track[sym] = { ...tr, n };
  }
  // --- vendite: strumenti sotto osservazione (una notifica per ogni calo; si riarma quando il calo finisce)
  const watched = new Set(watchlist);
  for (const v of views) {
    if (!watched.has(v.symbol) && !(v.isin && watched.has(v.isin))) continue;
    if (next.track[v.symbol] || sells.some((s) => s.symbol === v.symbol)) continue;
    const p = prev.watch[v.symbol] || { n: 0, sent: false };
    if (!falling(v, null, t)) continue; // calo finito: memoria azzerata
    const e = { n: p.n + 1, sent: p.sent };
    if (!e.sent && e.n >= t.confirm) {
      e.sent = true;
      sells.push({ ...v, since: null, fromPrice: null, change: null, source: 'osservato' });
    }
    next.watch[v.symbol] = e;
  }
  // --- vendite su tutto l'elenco: calo atteso (netto più basso per primo) e prezzo sconveniente (il più caro per primo)
  const own = new Set([...Object.keys(prev.track), ...Object.keys(next.track), ...sells.map((v) => v.symbol)]);
  const market = (key, match, holds, order) => {
    const was = state[key] || {};
    const out = [];
    const used = new Set();
    const seenType = {};
    next[key] = {};
    const list = views.filter((v) => match(v)).sort((a, b) => order(a, b) || (a.symbol < b.symbol ? -1 : 1));
    for (const v of list) {
      if (used.has(company(v))) continue;
      used.add(company(v));
      const mine = watched.has(v.symbol) || (v.isin && watched.has(v.isin));
      if (own.has(v.symbol) || (key === 'fall' && mine)) continue;
      const pos = (seenType[v.type] = (seenType[v.type] || 0) + 1);
      const p = was[v.symbol] || { n: 0, sent: false };
      const e = { n: p.n + 1, sent: p.sent };
      if (!e.sent && e.n >= t.confirm && (pos <= t.top || mine)) {
        e.sent = true;
        out.push({ ...v, rank: pos });
      }
      next[key][v.symbol] = e;
    }
    for (const [sym, p] of Object.entries(was)) if (p.sent && !next[key][sym] && holds(bySymbol.get(sym))) next[key][sym] = { n: 0, sent: true };
    for (const v of sells) if (key === 'fall') next[key][v.symbol] = { n: 0, sent: true };
    return out;
  };
  const falls = market('fall', (v) => sellCandidate(v, t), (v) => !!v && v.trend < 0, (a, b) => a.net - b.net);
  const pricey = market('rich', (v) => priceyCandidate(v, t), (v) => !!v && stretch(v) > t.stretch - 0.05, (a, b) => stretch(b) - stretch(a));
  return { state: next, buys, sells, falls, pricey, candidates };
}

const pc = (x, d = 1) => (fin(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d).replace('.', ',')}%` : 'n.d.');
const eur = (x) => `${Math.round(x).toLocaleString('it-IT', { useGrouping: 'always' })} €`;

const BUY_RULES = '✔ forte rialzo ✔ stabile ✔ atteso ✔ prezzo conveniente';

/** Testo della notifica di acquisto. */
export function buyMessage(v, amount = 10000) {
  return {
    kind: 'buy', symbol: v.symbol, isin: v.isin, tag: `buy-${v.symbol}`,
    title: `🟢 Da comprare (${v.type === 'etf' ? 'ETF' : 'azione'}): ${v.name}`,
    body: `${v.isin || v.symbol} · ${BUY_RULES}: oggi ${pc(v.day)}, ${pc(v.hW)} a 1 settimana, ${pc(v.hM)} a 1 mese, ${pc(v.hM3)} a 3 mesi. Netto più probabile a 5 anni ${pc(v.net)} (${v.net >= 0 ? '+' : '−'}${eur(Math.abs(v.net) * amount)} su ${eur(amount)}), atteso ${pc(v.expected)}/anno. Probabilità di guadagno ${fin(v.probLoss) ? Math.round((1 - v.probLoss) * 100) : '–'}%, prezzo ${pc(stretch(v), 0)} sulla media a 90 giorni. Posizione ${v.rank} tra ${v.type === 'etf' ? 'gli ETF' : 'le azioni'} per guadagno netto. Stima del modello, non una garanzia.`,
  };
}

/** Testo della notifica di vendita. */
export function sellMessage(v) {
  const since = fin(v.change) ? ` ${pc(v.change)} dal segnale di acquisto.` : '';
  return {
    kind: 'sell', symbol: v.symbol, isin: v.isin, tag: `sell-${v.symbol}`,
    title: `🔴 Da vendere: ${v.name}`,
    body: `${v.isin || v.symbol} · ✔ calo significativo e stabile${fallExpected(v) ? ' ✔ calo atteso' : ''}: ${pc(v.hW)} a 1 settimana, ${pc(v.hW2)} a 14 giorni, ${pc(v.hM)} a 1 mese.${since} Segnale del modello, non una garanzia.`,
  };
}

/**
 * Notifiche di un giro: una per segnale quando sono poche; da quattro in su, un riepilogo per tipo (azioni, ETF), così sul
 * telefono non arrivano dieci notifiche insieme. I dettagli di ogni strumento restano nel riquadro «Segnali live» dell'app.
 */
export function buyMessages(buys, amount = 10000, single = 3) {
  if (buys.length <= single) return buys.map((v) => buyMessage(v, amount));
  const out = [];
  for (const [type, label] of [['stock', 'azioni'], ['etf', 'ETF']]) {
    const list = buys.filter((v) => v.type === type);
    if (!list.length) continue;
    if (list.length === 1) {
      out.push(buyMessage(list[0], amount));
      continue;
    }
    out.push({
      kind: 'buy', symbol: null, isin: null, tag: `buy-${type}`,
      title: `🟢 Da comprare: ${list.length} ${label}`,
      body: `${BUY_RULES}. ${list.map((v) => `${v.rank}. ${v.name} (${v.isin || v.symbol}): oggi ${pc(v.day)}, ${pc(v.hM, 0)} a 1 mese, ${pc(v.hM3, 0)} a 3 mesi, netto 5 anni ${pc(v.net, 0)}`).join(' · ')}. In ordine di guadagno netto. Stime del modello, non una garanzia.`,
    });
  }
  return out;
}

const SELL_LISTS = {
  fall: { icon: '🔴 Da vendere', rules: '✔ calo significativo e stabile ✔ calo atteso', line: (v) => `${pc(v.hM, 0)} a 1 mese, netto 5 anni ${pc(v.net, 0)}` },
  pricey: { icon: '🟠 Prezzo sconveniente', rules: 'Non comprare ora; se lo hai, valuta di vendere', line: (v) => `${pc(stretch(v), 0)} sulla media a 90 giorni, ${pc(v.hW, 0)} a 1 settimana` },
};
/** Riepiloghi di vendita per tipo: `kind` = 'fall' (calo) o 'pricey' (prezzo sconveniente). */
export function sellListMessages(list, kind) {
  const k = SELL_LISTS[kind];
  const out = [];
  for (const [type, label] of [['stock', 'azioni'], ['etf', 'ETF']]) {
    const own = list.filter((v) => v.type === type).slice(0, SIG.top);
    if (!own.length) continue;
    out.push({ kind: 'sell', symbol: null, isin: null, tag: `${kind}-${type}`, title: `${k.icon}: ${own.length} ${label}`, body: `${k.rules}. ${own.map((v, i) => `${i + 1}. ${v.name} (${v.isin || v.symbol}): ${k.line(v)}`).join(' · ')}. Stime del modello, non una garanzia.` });
  }
  return out;
}

/** Quadro «Suggerimenti live» pubblicato per il telefono: compra, vendi e prezzo sconveniente, per tipo, con i soli valori mostrati. */
export function liveBoard(views, n = SIG.top, t = SIG) {
  const s = liveSignals(views, n, t);
  const dear = views.filter((v) => priceyCandidate(v, t)).sort((a, b) => stretch(b) - stretch(a) || (a.symbol < b.symbol ? -1 : 1));
  const pricey = {};
  for (const type of ['stock', 'etf']) {
    const seen = new Set();
    pricey[type] = dear.filter((v) => v.type === type && !seen.has(company(v)) && seen.add(company(v))).slice(0, n);
  }
  const slim = (v) => ({ symbol: v.symbol, isin: v.isin, name: v.name, price: v.price, day: v.day, hW: v.hW, hW2: v.hW2, hM: v.hM, hM3: v.hM3, net: v.net, expected: v.expected, probLoss: v.probLoss, stretch: stretch(v) });
  const map = (g) => ({ stock: g.stock.map(slim), etf: g.etf.map(slim) });
  return { buy: map(s.buy), sell: map(s.sell), pricey: map(pricey) };
}
