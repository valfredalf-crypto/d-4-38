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
  // scenario centrale meno perdite attese (nomi brevi nei dati pubblicati, estesi nei calcoli fatti nel browser)
  const real = (x) => (x && fin(x.netMedian ?? x.m) && fin(x.expLoss ?? x.e) ? (x.netMedian ?? x.m) - (x.expLoss ?? x.e) : null);
  return {
    symbol: inst.symbol, isin: inst.isin || null, name: inst.name, type: inst.type, leveraged: !!inst.leveraged,
    price: num(q?.priceEur), day: num(q?.changePct), mcap: num(f.mcap), tgtUp: f.tgtN >= 3 ? num(f.tgtUp) : null, avg90: num(p.a90), hW: num(p.w), hW2: num(p.w2), hM: num(p.m), hM3: num(p.m3), hY: num(p.y), trend: trendScore(p),
    expected: num(f.expected), net: num(s.netMedian), expLoss: num(s.expLoss), real1: real(s.mid?.[1]), real3: real(s.mid?.[3]), real5: real({ m: s.netMedian, e: s.expLoss }), balanced: num(s.balanced), b1: num(s.mid?.[1]?.balanced ?? null), b3: num(s.mid?.[3]?.balanced ?? null), probLoss: num(s.probLoss), vol: num(f.vol), vol1: num(s.vol1y),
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
  amount: 10000, // capitale di riferimento per gli importi in euro
  single: 12, // strumenti per gruppo e tipo che ricevono ciascuno la propria notifica con la scheda completa
  named: { etf: 10, stock: 8 }, // strumenti per notifica; un gruppo lungo è spedito in più notifiche
  parts: { etf: 4, buy: 2, sell: 1 }, // notifiche al massimo per gruppo: ETF, azioni da comprare, azioni da vendere
  board: 80, // per gruppo e tipo nel quadro «Suggerimenti live» (gli ETF ci stanno tutti)
  boardSell: 30, // azioni da vendere o a prezzo sconveniente mostrate nel quadro
  confirm: 2, // controlli di fila con la stessa condizione
  cooldown: 5 * 60e3, // tra due notifiche dello stesso gruppo e tipo
  trackDays: 90,
  verifyMin: 30, // il prezzo deve essere stato letto su LS Exchange (la borsa di Trade Republic) negli ultimi 30 minuti
  sectionDay: 0.01, // sezioni «in crescita live» dell'app: rialzo minimo di oggi su LS Exchange (+1%, scelto dall'utente il 5/12/2026)
};
/**
 * Azione o ETF senza leva con dati utilizzabili. Con `c.since` (impostato dal PC che spedisce i segnali) serve anche un prezzo
 * di LS Exchange letto dopo quel momento su uno scambio di oggi (`v.checked`): senza, nessun segnale.
 */
export function tradable(v, c = LIVE) {
  if (!v || !c[v.type] || v.leveraged || !(v.price >= c.minPrice) || brokenHistory(v)) return false;
  if (c.since && !(v.checked >= c.since)) return false;
  return v.type !== 'stock' || v.mcap >= c.minCap;
}
/**
 * Prezzo conveniente, cioè che lascia margine di guadagno comprando adesso (regola dell'utente: obbligatoria per ogni acquisto):
 * non oltre il 20% sopra la media a 90 giorni, guadagno netto reale a 5 anni positivo a questo prezzo, cioè scenario centrale meno
 * perdite attese (dal 5/12/2026: con il solo scenario centrale un acquisto poteva risultare in perdita nella sezione dell'app), e prezzo non sopra
 * l'obiettivo degli analisti quando almeno 3 lo seguono. È il primo controllo di ogni acquisto: senza, il rialzo non basta.
 */
export const goodPrice = (v, t = SIG) => fairPrice(v, t) && v.real5 > 0 && !(v.tgtUp < 0);
/**
 * Guadagno netto reale a 1, 3 o 5 anni: scenario centrale meno perdite attese, più la correzione del trend live. È lo stesso
 * calcolo della colonna «Guadagno netto reale» dell'app: notifiche, suggerimenti e sezioni mostrano lo stesso numero.
 */
export function realGain(v, years = 5) {
  const base = v?.[`real${years}`];
  return fin(base) ? base + (liveTrend(v)?.adj ?? 0) : null;
}


/** Punteggio validato: b1+b3+balanced per le azioni (bilanciato, pesa il rischio), real1+real3+real5 per gli ETF (mediana misura meglio). Null se incompleto. */
export const validScore = (v) => {
  if (!v) return null;
  if (v.type === 'stock') return (fin(v.b1) && fin(v.b3) && fin(v.balanced)) ? v.b1 + v.b3 + v.balanced : null;
  return (fin(v.real1) && fin(v.real3) && fin(v.real5)) ? v.real1 + v.real3 + v.real5 : null;
};
/** Inizio della seduta di borsa in corso o, a borsa chiusa, dell'ultima: lunedì–venerdì alle 06:00 UTC (come i dati live). */
export function sessionStart(now = Date.now()) {
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 6);
  if (t > now) t -= 86400e3;
  while ([0, 6].includes(new Date(t).getUTCDay())) t -= 86400e3;
  return t;
}
/** Inizio della prossima seduta di borsa. */
export function nextSession(now = Date.now()) {
  let t = sessionStart(now) + 86400e3;
  while ([0, 6].includes(new Date(t).getUTCDay())) t += 86400e3;
  return t;
}
/** Forte rialzo di oggi, in una settimana già positiva e non dentro un calo: mese non negativo e tendenza a 30 giorni positiva (solo il movimento). */
const surgeMove = (v, c) => tradable(v, c) && v.day >= c[v.type].day && v.hW > 0 && v.hM >= 0 && v.trend > 0;
/** Rialzo stabile e continuo (solo il movimento): non in calo oggi, su a 1 settimana, 14 giorni, 1 e 3 mesi (con guadagni anche prima dell'ultimo mese), tendenza positiva, oscillazione contenuta. */
function steadyMove(v, c) {
  if (!tradable(v, c)) return false;
  const k = c[v.type];
  return v.day >= 0 && v.hW >= k.w && v.hW2 > 0 && v.hM >= k.m && v.hM3 >= k.m3 && v.hM3 > v.hM && v.trend > 0 && !(v.vol1 > k.vol);
}
const risingNow = (v, c) => surgeMove(v, c) || steadyMove(v, c);
/** Da comprare: forte rialzo di oggi a un prezzo conveniente. */
export const surging = (v, c = LIVE) => surgeMove(v, c) && goodPrice(v);
/** Da comprare: rialzo stabile e continuo a un prezzo conveniente. */
export const steady = (v, c = LIVE) => steadyMove(v, c) && goodPrice(v);
/** Calo significativo: crollo di oggi in una settimana negativa, oppure calo stabile (1 settimana, 14 giorni, 1 mese). */
export const dropping = (v, c = LIVE) => tradable(v, c) && ((v.day <= c[v.type].fallDay && v.hW < 0) || falling(v));
/** Calo atteso: sta girando al ribasso (oggi, 1 settimana, 14 giorni, tendenza) e il modello non prevede guadagno. */
export const declining = (v, c = LIVE) => tradable(v, c) && !dropping(v, c) && v.day < 0 && v.hW <= c[v.type].expW && v.hW2 < 0 && v.trend < 0 && fin(v.net) && v.net <= 0;

/** Prezzo sconveniente, da non comprare ora: oltre il 20% sopra la media a 90 giorni, oppure in rialzo ma senza margine di guadagno a questo prezzo. */
export const overpriced = (v, c = LIVE) => tradable(v, c) && !dropping(v, c) && !declining(v, c) && (stretch(v) > SIG.stretch || (risingNow(v, c) && !goodPrice(v)));

const pc = (x, d = 1) => (fin(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d).replace('.', ',')}%` : 'n.d.');
const euro = (x, c = LIVE) => `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * c.amount).toLocaleString('it-IT', { useGrouping: 'always' })} €`;
const money = (x) => `${x.toLocaleString('it-IT', { useGrouping: 'always', minimumFractionDigits: 2, maximumFractionDigits: x < 10 ? 3 : 2 })} €`;

// `impact` = importanza economica del segnale, come frazione del capitale (in euro su 10.000 €): per gli acquisti il guadagno
// netto atteso (si propone prima ciò che può rendere di più), per le vendite il calo in corso.
// Elenchi e notifiche sono in ordine decrescente di questo importo.
export const GROUPS = {
  surge: { side: 'buy', cls: 'buy', match: surging, impact: (v) => realGain(v), icon: '🚀', title: 'Forte rialzo LIVE', label: 'in forte rialzo LIVE: da comprare' },
  steady: { side: 'buy', cls: 'buy', match: steady, impact: (v) => realGain(v), icon: '📈', title: 'Rialzo stabile e continuo', label: 'in rialzo stabile e continuo: da comprare' },
  fall: { side: 'sell', cls: 'sell', match: dropping, impact: (v) => Math.min(v.day ?? 0, v.hW ?? 0), icon: '🔴', title: 'Da vendere, calo significativo', label: 'da vendere: calo significativo' },
  expected: { side: 'sell', cls: 'sell', match: declining, impact: (v) => v.hW, icon: '🔻', title: 'Da vendere, calo atteso', label: 'da vendere: calo atteso' },
  pricey: { side: 'sell', cls: 'pricey', match: overpriced, impact: (v, c) => (risingNow(v, c) ? 10 : 0) + Math.max(0, stretch(v) ?? 0), icon: '🟠', title: 'Prezzo sconveniente, non comprare', label: 'a prezzo sconveniente: non comprare' },
};
export const SECTIONS = Object.entries(GROUPS).map(([key, g]) => ({ key, cls: g.cls, icon: g.icon, label: g.label }));

/** Strumenti di un gruppo, per tipo, dal più importante (euro su 10.000 €), senza doppie quotazioni della stessa società. */
export function ranked(views, key, c = LIVE) {
  const g = GROUPS[key];
  const out = { stock: [], etf: [] };
  const seen = new Set();
  const size = (v) => Math.abs(g.impact(v, c) ?? 0);
  const buySort = (a, b) => {
    const sa = stretch(a) ?? 999; const sb = stretch(b) ?? 999;
    if (Math.abs(sa - sb) > 1e-4) return sa - sb;
    const va = validScore(a) ?? (realGain(a) ?? -99) * 3;
    const vb = validScore(b) ?? (realGain(b) ?? -99) * 3;
    return vb - va;
  };
  const sortFn = g.side === 'buy' ? buySort : (a, b) => size(b) - size(a) || (a.symbol < b.symbol ? -1 : 1);
  for (const v of views.filter((x) => g.match(x, c)).sort(sortFn)) {
    if (seen.has(company(v))) continue;
    seen.add(company(v));
    out[v.type].push(v);
  }
  return out;
}

const clock = (ms) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });
/** Data e ora di una verifica, ora italiana: «il 04/12 alle 23:10». */
export const stampOf = (ms) => `il ${new Date(ms).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Rome' })} alle ${clock(ms)}`;
const verified = (v) => (v.checked ? [`✔ Prezzo di LS Exchange verificato ${stampOf(v.checked)}`] : []);
const target = (v) => (fin(v.tgtUp) ? [`${v.tgtUp >= 0 ? '🎯' : '⚠'} Obiettivo degli analisti ${pc(v.tgtUp, 0)} rispetto al prezzo attuale`] : []);
/** Perché lo strumento è nel gruppo: frasi complete, con i numeri e le soglie. */
export function whyOf(v, key, c = LIVE) {
  const k = c[v.type];
  const st = pc(stretch(v), 0);
  const amount = `su ${c.amount.toLocaleString('it-IT', { useGrouping: 'always' })} €`;
  if (GROUPS[key].side === 'buy') {
    const out = [];
    if (surging(v, c)) out.push(`🚀 Forte rialzo oggi: ${pc(v.day)} (${euro(v.day, c)} ${amount}; soglia ${pc(k.day)}), in una settimana a ${pc(v.hW)}`);
    if (steady(v, c)) out.push(`📈 Rialzo stabile e continuo: ${pc(v.hW)} a 1 settimana, ${pc(v.hM)} a 1 mese (${euro(v.hM, c)} ${amount}), ${pc(v.hM3)} a 3 mesi, tendenza a 30 giorni positiva`);
    const stVal = stretch(v) ?? 0;
    const priceLbl = stVal <= -0.01 ? `✔ Prezzo scontato: ${st} sotto la media a 90 giorni — il piu conveniente`
      : stVal <= 0.05 ? `✔ Prezzo nella media: ${st} rispetto alla media a 90 giorni` : `✔ Prezzo accettabile: ${st} sopra la media a 90 giorni (limite +20%)`;
    out.push(`${priceLbl}; guadagno netto reale: 1 anno ${pc(realGain(v, 1))}, 3 anni ${pc(realGain(v, 3))}, 5 anni ${pc(realGain(v))} (${euro(realGain(v), c)} ${amount})`);
    return [...out, ...target(v), ...verified(v)];
  }
  if (key !== 'pricey') return [...sellWhy(v, key, c), ...verified(v)];
  const out = risingNow(v, c) ? [`In rialzo (oggi ${pc(v.day)}, ${pc(v.hW)} a 1 settimana, ${pc(v.hM)} a 1 mese), ma a questo prezzo non conviene comprare`] : [];
  if (stretch(v) > SIG.stretch) out.push(`🟠 Prezzo ${st} rispetto alla media a 90 giorni (limite +20%)`);
  if (v.tgtUp < 0) out.push(`⚠ Prezzo sopra l'obiettivo degli analisti (${pc(v.tgtUp, 0)})`);
  else out.push(...target(v));
  if (!(v.real5 > 0)) out.push(`🟠 A questo prezzo il guadagno netto reale a 5 anni non è positivo: ${pc(realGain(v))} (scenario centrale ${pc(v.net)}, perdite attese ${fin(v.expLoss) ? pc(-v.expLoss) : 'n.d.'})`);
  return [...out, ...verified(v)];
}
function sellWhy(v, key, c) {
  const k = c[v.type];
  const amount = `su ${c.amount.toLocaleString('it-IT', { useGrouping: 'always' })} €`;
  if (key === 'fall') {
    const out = [];
    if (v.day <= k.fallDay && v.hW < 0) out.push(`🔴 Forte calo oggi: ${pc(v.day)} (${euro(v.day, c)} ${amount}; soglia ${pc(k.fallDay)}), in una settimana a ${pc(v.hW)}`);
    if (falling(v)) out.push(`🔴 Calo stabile: ${pc(v.hW)} a 1 settimana (${euro(v.hW, c)} ${amount}), ${pc(v.hW2)} a 14 giorni, ${pc(v.hM)} a 1 mese, tendenza a 30 giorni negativa`);
    return out;
  }
  if (key === 'expected') return [`🔻 Sta girando al ribasso: oggi ${pc(v.day)}, ${pc(v.hW)} a 1 settimana (${euro(v.hW, c)} ${amount}), ${pc(v.hW2)} a 14 giorni, tendenza a 30 giorni negativa`, `Il modello non prevede guadagno: netto più probabile a 5 anni ${pc(v.net)}`];
  return [];
}

export const DATA_LABELS = ['Prezzo attuale', 'Oggi', '1 settimana', '14 giorni', '1 mese', '3 mesi', '1 anno', 'Tendenza a 30 giorni', 'Media a 90 giorni', 'Oscillazione in 1 anno', 'Obiettivo degli analisti', 'Rendimento atteso (modello)', 'Scenario centrale a 5 anni (modello)', 'Perdite attese a 5 anni (modello)', 'Guadagno netto reale a 1 anno', 'Guadagno netto reale a 3 anni', 'Guadagno netto reale a 5 anni', 'Probabilità di guadagno a 5 anni (modello)', 'Prezzo verificato su LS Exchange'];
/** Tutti i dati di uno strumento, già scritti, nell'ordine di DATA_LABELS. */
export function dataOf(v) {
  return [
    v.price > 0 ? money(v.price) : 'n.d.', pc(v.day), pc(v.hW), pc(v.hW2), pc(v.hM), pc(v.hM3), pc(v.hY),
    fin(v.trend) ? `${pc(v.trend, 2)} a seduta` : 'n.d.',
    v.avg90 > 0 ? `${money(v.avg90)} (prezzo ${pc(stretch(v), 0)})` : 'n.d.',
    fin(v.vol1) ? `${Math.round(v.vol1 * 100)}%` : 'n.d.',
    pc(v.tgtUp, 0),
    fin(v.expected) ? `${pc(v.expected)} l'anno` : 'n.d.',
    pc(v.net), fin(v.expLoss) ? pc(-v.expLoss) : 'n.d.', pc(realGain(v, 1)), pc(realGain(v, 3)), pc(realGain(v, 5)),
    fin(v.probLoss) ? `${Math.round((1 - v.probLoss) * 100)}%` : 'n.d.',
    v.checked ? stampOf(v.checked) : 'n.d.',
  ];
}

export const RULES_TEXT = [
  `🚀 Forte rialzo LIVE: oggi almeno ${pc(LIVE.stock.day, 0)} le azioni e ${pc(LIVE.etf.day)} gli ETF, in una settimana positiva, con il mese non in calo e la tendenza a 30 giorni positiva (non un rimbalzo dentro una discesa).`,
  `📈 Rialzo stabile e continuo: non in calo oggi, almeno ${pc(LIVE.stock.w, 0)} a 1 settimana, ${pc(LIVE.stock.m, 0)} a 1 mese e ${pc(LIVE.stock.m3, 0)} a 3 mesi (ETF ${pc(LIVE.etf.w, 0)}, ${pc(LIVE.etf.m, 0)} e ${pc(LIVE.etf.m3, 0)}), tendenza a 30 giorni positiva, oscillazioni contenute.`,
  `✔ Prezzo conveniente, obbligatorio per comprare: non oltre il ${Math.round(SIG.stretch * 100)}% sopra la media a 90 giorni, guadagno netto reale a 5 anni positivo comprando ora (scenario centrale meno perdite attese: lo stesso «Guadagno netto reale» dell’app), prezzo non sopra l'obiettivo degli analisti (quando almeno 3 lo seguono). Chi sale ma non lo rispetta sta in «prezzo sconveniente».`,
  `🔴 Calo significativo: oggi almeno ${pc(LIVE.stock.fallDay, 0)} (ETF ${pc(LIVE.etf.fallDay)}) in una settimana negativa, oppure calo stabile da 1 settimana a 1 mese.`,
  '🔻 Calo atteso: in discesa oggi, a 1 settimana e a 14 giorni, e il modello non prevede guadagno.',
  'Ordine: da comprare, dal prezzo piu conveniente (stretch piu basso, idealmente sotto la media a 90 giorni), poi dal punteggio validato piu alto (guadagno bilanciato o reale a 1+3+5 anni); da vendere, dal calo in corso piu grande (in euro su 10.000 euro).',
  `Vale solo il prezzo di LS Exchange, la borsa di Trade Republic: ogni segnale richiede un prezzo letto dal PC negli ultimi ${LIVE.verifyMin} minuti su uno scambio di oggi. Gli strumenti senza quotazione su LS Exchange non sono segnalati.`,
  'Azioni con almeno 500 milioni di capitalizzazione, prezzo di almeno 1 €, senza leva. Il PC controlla in continuo; ogni nuovo segnale è notificato una volta al giorno.',
];

/** Quadro «Suggerimenti live»: per ogni gruppo e tipo gli strumenti in ordine di importanza, con il perché e tutti i dati, e il totale (`count`). */
export function liveBoard(views, n = LIVE.board, c = LIVE) {
  const out = {};
  for (const [key, g] of Object.entries(GROUPS)) {
    const r = ranked(views, key, c);
    const slim = (v) => ({ symbol: v.symbol, isin: v.isin, name: v.name, checked: v.checked ?? null, price: v.price, day: v.day, hW: v.hW, hW2: v.hW2, hM: v.hM, hM3: v.hM3, net: v.net, expected: v.expected, stretch: stretch(v), tgtUp: v.tgtUp, why: whyOf(v, key, c), data: dataOf(v) });
    out[key] = { stock: r.stock.slice(0, g.side === 'buy' ? n : Math.min(n, c.boardSell)).map(slim), etf: r.etf.slice(0, n).map(slim), count: { stock: r.stock.length, etf: r.etf.length } };
  }
  return out;
}

/** Strumenti notificati che restano nel registro: 3 giorni (un fine settimana intero), al massimo 150 per tipo nel quadro. */
export const NOTIFIED = { days: 3, board: 150 };
/**
 * Registro degli strumenti interessati dalle notifiche live: { simbolo: { at, last, groups: [gruppi], checked, type } }.
 * Aggiunge quelli appena notificati (`news` per gruppo, `sells` = vendite di strumenti segnalati), aggiorna l'ultima verifica
 * del prezzo su LS Exchange con quella dei valori attuali e toglie quelli notificati più di NOTIFIED.days giorni fa.
 */
export function noteNotified(log = {}, views = [], news = {}, sells = [], now = Date.now()) {
  const out = {};
  for (const [sym, e] of Object.entries(log)) if (now - e.last < NOTIFIED.days * 86400e3) out[sym] = { ...e };
  const add = (v, key) => {
    const e = (out[v.symbol] ||= { at: now, last: now, groups: [], type: v.type, checked: null });
    e.last = now;
    if (!e.groups.includes(key)) e.groups.push(key);
  };
  for (const [key, list] of Object.entries(news)) for (const v of list) add(v, key);
  for (const v of sells) add(v, 'fall');
  for (const v of views) if (out[v.symbol] && v.checked > (out[v.symbol].checked || 0)) out[v.symbol].checked = v.checked;
  return out;
}
/**
 * Quadro degli strumenti notificati, con i valori di adesso: per tipo, dal più recente. Ogni voce ha i dati del quadro
 * «Suggerimenti live» e in più: `now` = gruppo in cui si trova adesso (null se nessuno), `status` = stato di adesso già scritto,
 * `notifiedAt`, `notified` = per che cosa è stato notificato, `checked` = ultima verifica del prezzo su LS Exchange (anche se
 * più vecchia del limite: in quel caso lo stato dice che la verifica è in attesa e lo strumento non ha un segnale).
 */
export function notifiedBoard(views, log = {}, c = LIVE, n = NOTIFIED.board) {
  const out = { stock: [], etf: [], count: { stock: 0, etf: 0 } };
  const by = new Map(views.map((v) => [v.symbol, v]));
  for (const [sym, e] of Object.entries(log).sort((a, b) => b[1].last - a[1].last || (a[0] < b[0] ? -1 : 1))) {
    const v = by.get(sym);
    if (!v || !out[v.type]) continue;
    out.count[v.type]++;
    if (out[v.type].length >= n) continue;
    const key = Object.keys(GROUPS).find((k) => GROUPS[k].match(v, c)) || null;
    const checked = v.checked ?? e.checked ?? null;
    const fresh = !c.since || v.checked >= c.since;
    const status = key ? `${GROUPS[key].icon} ${GROUPS[key].label}` : fresh ? '⚪ nessun segnale ora' : '⏳ in attesa di una nuova verifica del prezzo';
    const why = key ? whyOf(v, key, c) : [fresh ? `⚪ Nessun segnale ora: oggi ${pc(v.day)}, ${pc(v.hW)} a 1 settimana, ${pc(v.hM)} a 1 mese` : `⏳ Prezzo di LS Exchange non letto negli ultimi ${c.verifyMin} minuti: nessun segnale finché non è verificato di nuovo${checked ? ` (ultima verifica ${stampOf(checked)})` : ''}`];
    out[v.type].push({
      symbol: v.symbol, isin: v.isin, name: v.name, checked, price: v.price, day: fresh ? v.day : null, hW: v.hW, hW2: v.hW2, hM: v.hM, hM3: v.hM3, net: v.net, expected: v.expected, stretch: stretch(v), tgtUp: v.tgtUp,
      now: key, side: key ? GROUPS[key].cls : null, status, notifiedAt: e.last, notified: e.groups.map((k) => `${GROUPS[k]?.icon || ''} ${GROUPS[k]?.title || k}`.trim()),
      why: [...why, `🔔 Notificato ${stampOf(e.last)}`], data: dataOf(fresh ? { ...v, checked } : { ...v, checked, day: null }),
    });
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

const fair = (v) => `prezzo conveniente (${pc(stretch(v), 0)} sulla media a 90 gg), guadagno netto reale a 5 anni ${pc(realGain(v), 0)}`;
const dear = (v) => (stretch(v) > SIG.stretch ? `prezzo ${pc(stretch(v), 0)} sulla media a 90 gg` : v.tgtUp < 0 ? `prezzo sopra l'obiettivo degli analisti (${pc(v.tgtUp, 0)})` : `guadagno netto reale a 5 anni ${pc(realGain(v), 0)}`);
const BRIEF = {
  surge: (v, c) => `oggi ${pc(v.day)} (${euro(v.day, c)}), 1 sett. ${pc(v.hW)}, 1 mese ${pc(v.hM)}, ${fair(v)}`,
  steady: (v, c) => `1 mese ${pc(v.hM)} (${euro(v.hM, c)}), oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}, 3 mesi ${pc(v.hM3)}, ${fair(v)}`,
  fall: (v, c) => `oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)} (${euro(GROUPS.fall.impact(v), c)}), 1 mese ${pc(v.hM)}`,
  expected: (v, c) => `1 sett. ${pc(v.hW)} (${euro(v.hW, c)}), oggi ${pc(v.day)}, netto atteso a 5 anni ${pc(v.net, 0)}`,
  pricey: (v) => `${dear(v)}, oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}`,
};

const END = 'Segnale dai prezzi live, non una garanzia.';
const rows = (v) => {
  const d = dataOf(v);
  return DATA_LABELS.map((l, k) => `${l}: ${d[k]}`).join('\n');
};
/** Scheda completa di uno strumento (lo schema chiesto dall'utente per ogni suggerimento): ISIN, perché, tutti i dati. */
export const card = (v, key, c = LIVE) => [v.isin || v.symbol, ...whyOf(v, key, c), rows(v), END].join('\n');

/**
 * Notifiche di un giro, dalla più importante: strumenti segnalati in acquisto che ora calano, poi ogni gruppo con gli ETF prima
 * delle azioni. Ogni strumento da comprare o da vendere ha la sua notifica con la scheda completa (i primi `c.single` per
 * gruppo e tipo, in ordine di importanza economica); gli altri, e i prezzi sconvenienti, vanno in un riepilogo.
 */
export function liveMessages(news, sells = [], now = Date.now(), c = LIVE) {
  const out = [];
  for (const v of sells) {
    out.push({ kind: 'sell', cat: 'fall', symbol: v.symbol, isin: v.isin, tag: `strumento-${v.symbol}`, title: `🔴 Da vendere: ${v.name}`, body: `${v.isin || v.symbol}\n🔴 In calo: oggi ${pc(v.day)}, ${pc(v.hW)} a 1 settimana, ${pc(v.hM)} a 1 mese; ${pc(v.change)} dal segnale di acquisto\n${rows(v)}\n${END}` });
  }
  for (const [key, g] of Object.entries(GROUPS)) {
    for (const [type, label] of [['etf', 'ETF'], ['stock', 'azioni']]) {
      const found = (news[key] || []).filter((v) => v.type === type);
      const solo = key === 'pricey' ? [] : found.slice(0, c.single);
      for (const v of solo) out.push({ kind: g.side, cat: key, symbol: v.symbol, isin: v.isin, tag: `strumento-${v.symbol}`, title: `${g.icon} ${g.side === 'buy' ? 'Da comprare' : 'Da vendere'} (${type === 'etf' ? 'ETF' : 'azione'}): ${v.name}`, body: card(v, key, c) });
      const all = found.slice(solo.length);
      if (!all.length) continue;
      const per = c.named[type];
      const parts = Math.min(Math.ceil(all.length / per), type === 'etf' ? c.parts.etf : c.parts[g.side]);
      for (let p = 0; p < parts; p++) {
        const list = all.slice(p * per, (p + 1) * per);
        const more = p === parts - 1 ? all.length - parts * per : 0;
        out.push({
          kind: g.side, cat: key, symbol: null, isin: null, tag: `${key}-${type}-${now}-${p}`,
          title: `${g.icon} ${g.title}: ${solo.length ? 'altri ' : ''}${all.length} ${label}${parts > 1 ? ` (${p + 1}/${parts})` : ''}`,
          body: `${list.map((v, i) => `${solo.length + p * per + i + 1}. ${v.name} (${v.isin || v.symbol}): ${BRIEF[key](v, c)}`).join(' · ')}${more > 0 ? ` · e altri ${more} in «Suggerimenti live»` : ''}. In ordine di importo su ${c.amount.toLocaleString('it-IT', { useGrouping: 'always' })} €. Segnali dai prezzi live, non una garanzia.`,
        });
      }
    }
  }
  return out;
}
