// Segnali di acquisto e di vendita dal trend live: mostrati dall'app e spediti come notifiche al telefono (scripts/segnali.js).
// Funzioni pure. Le notifiche seguono le regole LIVE più sotto; buyCandidate e liveTrend servono al «Guadagno netto reale».
// «Stabile» nelle notifiche vuol dire anche confermato su due aggiornamenti dei dati di fila.
// Sono segnali, non ordini né consigli personalizzati: nessuno compra o vende al posto dell'utente.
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
  sellW: 0, // in calo a 1 settimana e a 14 giorni
  sellM: -0.08, // almeno −8% a 1 mese
  sellFromSignal: -0.1, // oppure −10% dal prezzo del segnale di acquisto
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
    price: num(q?.priceEur), day: num(q?.changePct), mcap: num(f.mcap), tgtUp: f.tgtN >= 3 ? num(f.tgtUp) : null, tgtUp: f.tgtN >= 3 ? num(f.tgtUp) : null, avg90: num(p.a90), hW: num(p.w), hW2: num(p.w2), hM: num(p.m), hM3: num(p.m3), hY: num(p.y), trend: trendScore(p),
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

/** Calo stabile e significativo: giù a 1 settimana e a 14 giorni con tendenza negativa, e −8% a 1 mese o −10% dal prezzo del segnale. */
export function falling(v, fromPrice = null, t = SIG) {
  if (!v || !fin(v.hW) || !fin(v.hW2) || !fin(v.trend)) return false;
  if (!(v.hW < t.sellW && v.hW2 < t.sellW && v.trend < 0)) return false;
  const sinceSignal = fromPrice > 0 && v.price > 0 ? v.price / fromPrice - 1 : null;
  const sellM = SIG_TYPE[v.type]?.sellM ?? t.sellM;
  return (fin(v.hM) && v.hM <= sellM) || (fin(sinceSignal) && sinceSignal <= t.sellFromSignal);
}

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

// --- Segnalazioni live (regole chieste dall'utente il 4/12/2026): contano i movimenti di adesso, non le stime a 5 anni.
// Soglie per tipo; `vol` = oscillazione annua massima per chiamare «stabile» un rialzo.
export const LIVE = {
  stock: { day: 0.03, w: 0.02, m: 0.1, m3: 0.2, vol: 0.6, fallDay: -0.05, expW: -0.02 },
  etf: { day: 0.015, w: 0.01, m: 0.05, m3: 0.1, vol: 0.45, fallDay: -0.025, expW: -0.01 },
  minPrice: 1, // sotto 1 € i movimenti percentuali non dicono nulla
  minCap: 5e8, // azioni: capitalizzazione di almeno 500 milioni, per non segnalare titoli minuscoli e poco scambiati
  named: 8, // strumenti scritti per nome in una notifica; gli altri sono contati e stanno tutti nel quadro
  board: 60, // per gruppo e tipo nel quadro «Suggerimenti live»
  confirm: 2, // controlli di fila con la stessa condizione
  cooldown: 5 * 60e3, // tra due notifiche dello stesso gruppo e tipo
  trackDays: 90,
};
/** Azione o ETF senza leva con dati utilizzabili. */
export function tradable(v, c = LIVE) {
  if (!v || !c[v.type] || v.leveraged || !(v.price >= c.minPrice) || brokenHistory(v)) return false;
  return v.type !== 'stock' || v.mcap >= c.minCap;
}
/** Forte rialzo di oggi, in una settimana già positiva, a un prezzo ancora conveniente. */
export const surging = (v, c = LIVE) => tradable(v, c) && v.day >= c[v.type].day && v.hW > 0 && fairPrice(v);
/** Rialzo forte, stabile e continuo: non in calo oggi, su a 1 settimana, 14 giorni, 1 e 3 mesi (con guadagni anche prima dell'ultimo mese), tendenza positiva, oscillazione contenuta, prezzo ancora conveniente. */
export function steady(v, c = LIVE) {
  if (!tradable(v, c) || !fairPrice(v)) return false;
  const k = c[v.type];
  return v.day >= 0 && v.hW >= k.w && v.hW2 > 0 && v.hM >= k.m && v.hM3 >= k.m3 && v.hM3 > v.hM && v.trend > 0 && !(v.vol1 > k.vol);
}
/** Calo significativo: crollo di oggi in una settimana negativa, oppure calo stabile (1 settimana, 14 giorni, 1 mese). */
export const dropping = (v, c = LIVE) => tradable(v, c) && ((v.day <= c[v.type].fallDay && v.hW < 0) || falling(v));
/** Calo atteso: sta girando al ribasso (oggi, 1 settimana, 14 giorni, tendenza) e il modello non prevede guadagno. */
export const declining = (v, c = LIVE) => tradable(v, c) && !dropping(v, c) && v.day < 0 && v.hW <= c[v.type].expW && v.hW2 < 0 && v.trend < 0 && fin(v.net) && v.net <= 0;

/** Prezzo sconveniente: oltre il 20% sopra la media a 90 giorni, senza un calo in corso: da non comprare ora. */
export const overpriced = (v, c = LIVE) => tradable(v, c) && stretch(v) > SIG.stretch && !dropping(v, c) && !declining(v, c);

// Temi degli ETF: tra fondi simili si propone solo quello che oggi sale di più
const THEMES = [
  ['salute', /health|h\.? care|pharma|biotech/i], ['sicurezza informatica', /cyber|digital security/i], ['semiconduttori', /semiconductor/i],
  ['tecnologia', /information tech|\btech(nology)?\b/i], ['energia', /\benergy\b/i], ['banche e finanza', /bank|financial/i], ['servizi di pubblica utilità', /utilit/i],
  ['beni di prima necessità', /consumer staples/i], ['beni voluttuari', /consumer discretionary/i], ['industria', /industrials/i], ['infrastrutture', /infrastr/i],
  ['immobiliare', /real estate|property|reit/i], ['comunicazioni', /communication/i], ['India', /india|nifty/i], ['Cina', /china|chinext/i], ['Indonesia', /indonesia/i],
];
export const themeOf = (v) => (v?.type === 'etf' ? THEMES.find(([, re]) => re.test(v.name))?.[0] || null : null);
/** Può rappresentare il suo tema: non in calo oggi, su a 1 settimana, 1 e 3 mesi, tendenza positiva, prezzo conveniente. */
const peer = (v, c) => tradable(v, c) && v.day >= 0 && v.hW > 0 && v.hM > 0 && v.hM3 >= c.etf.m3 && v.trend > 0 && fairPrice(v);
const strongest = (a, b) => b.day - a.day || b.hW - a.hW;
export const GROUPS = {
  surge: { side: 'buy', match: surging, order: strongest, icon: '🚀 Forte rialzo LIVE' },
  steady: { side: 'buy', match: steady, order: strongest, icon: '📈 Rialzo stabile e continuo' },
  fall: { side: 'sell', match: dropping, order: (a, b) => (a.day ?? 0) - (b.day ?? 0), icon: '🔴 Da vendere, calo significativo' },
  expected: { side: 'sell', match: declining, order: (a, b) => a.hW - b.hW, icon: '🔻 Da vendere, calo atteso' },
  pricey: { side: 'sell', match: overpriced, order: (a, b) => stretch(b) - stretch(a), icon: '🟠 Prezzo sconveniente, non comprare' },
};
/** Sostituisce gli ETF di uno stesso tema con il solo che oggi sale di più tra tutti quelli del tema in rialzo; `peers` = quanti sono. */
function bestOfTheme(found, views, c) {
  const themes = new Set(found.map(themeOf).filter(Boolean));
  const best = [...themes].map((t) => {
    const all = [...new Set([...found, ...views.filter((v) => peer(v, c))])].filter((v) => themeOf(v) === t).sort(strongest);
    return { ...all[0], theme: t, peers: all.length };
  });
  return [...found.filter((v) => !themeOf(v)), ...best];
}
/** Strumenti di un gruppo, per tipo, già in ordine e senza doppie quotazioni della stessa società. */
export function ranked(views, key, c = LIVE) {
  const g = GROUPS[key];
  const out = { stock: [], etf: [] };
  const seen = new Set();
  let found = views.filter((x) => g.match(x, c));
  if (g.side === 'buy') found = bestOfTheme(found, views, c);
  if (key === 'steady') found = found.filter((v) => !(v.theme && surging(v, c))); // già proposto tra i forti rialzi di oggi
  for (const v of found.sort((a, b) => g.order(a, b) || (a.symbol < b.symbol ? -1 : 1))) {
    if (seen.has(company(v))) continue;
    seen.add(company(v));
    out[v.type].push(v);
  }
  return out;
}
/** Quadro «Suggerimenti live»: per ogni gruppo e tipo i primi `n` e il numero totale (`count`), con i soli valori mostrati. */
export function liveBoard(views, n = LIVE.board, c = LIVE) {
  const slim = (v) => ({ symbol: v.symbol, isin: v.isin, name: v.name, price: v.price, day: v.day, hW: v.hW, hW2: v.hW2, hM: v.hM, hM3: v.hM3, net: v.net, stretch: stretch(v), tgtUp: v.tgtUp, theme: v.theme, peers: v.peers });
  const out = {};
  for (const key of Object.keys(GROUPS)) {
    const r = ranked(views, key, c);
    out[key] = { stock: r.stock.slice(0, n).map(slim), etf: r.etf.slice(0, n).map(slim), count: { stock: r.stock.length, etf: r.etf.length } };
  }
  return out;
}

/**
 * Un giro di valutazione. `state` = memoria del giro precedente:
 *   { groups: { gruppo: { simbolo: { n, sent: giorno } } }, last: { "gruppo-tipo": ora }, track: { simbolo: { at, price, name, isin, n } } }
 * Tutti gli strumenti che entrano in un gruppo sono notificati, una volta al giorno per gruppo, dopo la conferma; quelli sotto
 * osservazione (`watchlist`, simboli o ISIN) sono messi per primi nelle vendite.
 * Restituisce { state, news: { gruppo: [strumenti] }, sells } con `sells` = vendite di strumenti segnalati in acquisto.
 */
export function evaluateLive(views, state = {}, { now = Date.now(), watchlist = [], c = LIVE } = {}) {
  const today = new Date(now).toISOString().slice(0, 10);
  const watched = new Set(watchlist);
  const bySymbol = new Map(views.map((v) => [v.symbol, v]));
  const next = { groups: {}, last: { ...state.last }, track: {} };
  const news = {};
  const sells = [];
  const track = { ...state.track };
  for (const [key, g] of Object.entries(GROUPS)) {
    const was = state.groups?.[key] || {};
    const mem = (next.groups[key] = {});
    news[key] = [];
    const r = ranked(views, key, c);
    for (const type of ['stock', 'etf']) {
      const due = [];
      r[type].forEach((v, k) => {
        const p = was[v.symbol] || { n: 0 };
        const e = (mem[v.symbol] = { n: p.n + 1, sent: p.sent });
        const mine = g.side === 'sell' && (watched.has(v.symbol) || watched.has(v.isin));
        if (e.n >= c.confirm && e.sent !== today) due.push({ ...v, rank: mine ? 0 : k + 1 });
      });
      const slot = `${key}-${type}`;
      if (!due.length || now - (next.last[slot] || 0) < c.cooldown) continue;
      next.last[slot] = now;
      for (const v of due.sort((a, b) => a.rank - b.rank)) {
        mem[v.symbol].sent = today;
        news[key].push(v);
        if (g.side === 'buy') track[v.symbol] ||= { at: now, price: v.price, name: v.name, isin: v.isin, n: 0 };
      }
    }
    for (const [sym, p] of Object.entries(was)) if (!mem[sym] && p.sent === today) mem[sym] = { n: 0, sent: today };
  }
  // strumenti segnalati in acquisto negli ultimi 90 giorni: avviso di vendita se il calo è confermato
  const sold = new Set([...news.fall, ...news.expected].map((v) => v.symbol));
  for (const [sym, tr] of Object.entries(track)) {
    if (now - tr.at > c.trackDays * 86400e3 || sold.has(sym)) continue;
    const v = bySymbol.get(sym);
    const n = falling(v, tr.price) ? (tr.n || 0) + 1 : 0;
    if (n >= c.confirm) sells.push({ ...v, change: v.price > 0 && tr.price > 0 ? v.price / tr.price - 1 : null });
    else next.track[sym] = { ...tr, n };
  }
  return { state: next, news, sells };
}

const pc = (x, d = 1) => (fin(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d).replace('.', ',')}%` : 'n.d.');
const price = (v) => `, ✔ prezzo conveniente (${pc(stretch(v), 0)} sulla media a 90 gg${fin(v.tgtUp) ? `, ${v.tgtUp >= 0 ? '' : '⚠ '}obiettivo analisti ${pc(v.tgtUp, 0)}` : ''})`;
const line = (v) => `${v.name} (${v.isin || v.symbol})${v.peers > 1 ? ` [il più forte oggi di ${v.peers} ETF ${v.theme}]` : ''}: oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}, 1 mese ${pc(v.hM)}`;

/** Notifiche di un giro: una per gruppo e tipo, più una per ogni strumento segnalato in acquisto che ora è in calo. */
export function liveMessages(news, sells = [], now = Date.now()) {
  const out = [];
  for (const [key, g] of Object.entries(GROUPS)) {
    for (const [type, label] of [['stock', 'azioni'], ['etf', 'ETF']]) {
      const all = (news[key] || []).filter((v) => v.type === type);
      if (!all.length) continue;
      const list = all.slice(0, g.side === 'buy' ? 6 : LIVE.named);
      const more = all.length - list.length;
      out.push({ kind: g.side, symbol: null, isin: null, tag: `${key}-${type}-${now}`, title: `${g.icon}: ${all.length} ${label}`, body: `${list.map((v, i) => `${i + 1}. ${line(v)}${g.side === 'buy' ? price(v) : key === 'pricey' ? `, ${pc(stretch(v), 0)} sulla media a 90 gg` : ''}`).join(' · ')}${more ? ` · e altri ${more} in «Suggerimenti live»` : ''}. Segnali dai prezzi live, non una garanzia.` });
    }
  }
  for (const v of sells) {
    out.push({ kind: 'sell', symbol: v.symbol, isin: v.isin, tag: `sell-${v.symbol}`, title: `🔴 Da vendere: ${v.name}`, body: `${line(v)}. ${pc(v.change)} dal segnale di acquisto. Segnale dai prezzi live, non una garanzia.` });
  }
  return out;
}
