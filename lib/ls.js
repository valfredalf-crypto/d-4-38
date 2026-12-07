// LS Exchange (Lang & Schwarz): la borsa su cui esegue Trade Republic. Prezzi e storici pubblici del sito
// ls-x.de, usati come fonte per gli strumenti che Yahoo non quota o quota su borse secondarie poco liquide
// (prezzi diversi da quelli di Trade Republic). Simbolo interno: "LS:<instrumentId>", sempre in EUR.
import { cached, peek } from './cache.js';
import { sessionStart } from '../public/js/signals.js';

const HOUR = 3600e3;
const BASE = 'https://www.ls-x.de/_rpc/json';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (tr-montecarlo)', Accept: 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const isLsSymbol = (s) => /^LS:\d+$/.test(String(s || ''));
export const lsSymbol = (id) => `LS:${id}`;
const idOf = (s) => Number(String(s).slice(3));

// Poche richieste alla volta verso ls-x.de (rispetto del sito); LS_CONCURRENCY le riduce ancora (aggiornamento dal PC di casa)
const MAX_ACTIVE = Math.max(1, Number(process.env.LS_CONCURRENCY) || 6);
let active = 0;
const queue = [];
async function slot(fn) {
  if (active >= MAX_ACTIVE) await new Promise((r) => queue.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

// Interruttore: se LS Exchange non risponde (guasto, oppure la protezione del sito respinge le richieste automatiche) dopo 5
// errori di fila le richieste si sospendono per 10 minuti e poi si riprova con poche richieste. Nel frattempo valgono gli storici
// salvati e le quotazioni della fonte di riserva: l'aggiornamento resta rapido e non si insiste su un sito che sta dicendo di no.
const LS_COOLDOWN = 10 * 60e3;
let fails = 0;
// LS_OFF=1 (server di GitHub): ls-x.de non viene mai interrogato. Regola fissa dal 7/12/2026: niente LS Exchange.
let downUntil = process.env.LS_OFF === '1' ? Infinity : 0;
export const lsDown = () => Date.now() < downUntil;
function noteFail(reason) {
  if (++fails >= 5 && !lsDown()) {
    downUntil = Date.now() + LS_COOLDOWN;
    console.warn(`LS Exchange non risponde (${reason}): richieste sospese per 10 minuti, prezzi dalla fonte di riserva`);
  }
}
const DOWN = 'LS Exchange non disponibile';

// Aggiornamento dal PC di casa: la protezione del sito risponde 403 a tutto l'indirizzo dopo qualche centinaio di richieste
// ravvicinate. Per restarne sotto: una pausa minima tra una richiesta e l'altra (LS_MIN_INTERVAL_MS) e un tetto di richieste per
// processo, distinto per tipo (LS_BUDGET_QUOTE, LS_BUDGET_HIST, LS_BUDGET_SEARCH). Senza queste variabili nulla cambia.
const MIN_INTERVAL = Number(process.env.LS_MIN_INTERVAL_MS) || 0;
const limitOf = (v) => (Number(v) > 0 ? Number(v) : Infinity);
const budget = { quote: limitOf(process.env.LS_BUDGET_QUOTE), hist: limitOf(process.env.LS_BUDGET_HIST), search: limitOf(process.env.LS_BUDGET_SEARCH) };
const LIMIT = 'LS Exchange: tetto di richieste del giro raggiunto';
export const lsRequests = { quote: 0, hist: 0, search: 0, skipped: 0 };
export const lsBudgetLeft = (kind) => budget[kind];
let nextAt = 0;
async function pace() {
  if (!MIN_INTERVAL) return;
  const now = Date.now();
  const at = Math.max(now, nextAt);
  nextAt = at + MIN_INTERVAL;
  if (at > now) await sleep(at - now);
}

async function getJson(url, kind) {
  if (lsDown()) throw new Error(DOWN);
  if (!(budget[kind] > 0)) {
    lsRequests.skipped++;
    throw new Error(LIMIT);
  }
  budget[kind]--;
  lsRequests[kind]++;
  return slot(async () => {
    for (let a = 0; ; a++) {
      if (lsDown()) throw new Error(DOWN);
      await pace();
      let r;
      try {
        r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
      } catch (e) {
        noteFail(e.name || 'rete');
        if (a >= 1) throw e;
        await sleep(800);
        continue;
      }
      if (r.status === 429 || r.status >= 500) {
        noteFail(`HTTP ${r.status}`);
        if (a >= 1) throw new Error(`LS HTTP ${r.status}`);
        await sleep(1500);
        continue;
      }
      // 401/403: il sito rifiuta le richieste automatiche. Non si riprova, e conta per l'interruttore.
      if (r.status === 401 || r.status === 403) noteFail(`HTTP ${r.status}`);
      if (!r.ok) throw new Error(`LS HTTP ${r.status}`);
      let j;
      try {
        j = await r.json();
      } catch {
        noteFail('risposta non valida');
        throw new Error('LS: risposta non valida');
      }
      fails = 0;
      return j;
    }
  });
}

/** Strumento LS per ISIN: { id, name, category } oppure { none: true } (cache 30 giorni). */
export async function lsSearch(isin) {
  return cached(`ls_search_${isin}`, 30 * 24 * HOUR, async () => {
    const j = await getJson(`${BASE}/.lstc/instrument/search/main?q=${encodeURIComponent(isin)}&localeId=2`, 'search');
    const hit = (Array.isArray(j) ? j : []).find((x) => x.isin === isin && Number.isFinite(Number(x.instrumentId)));
    return hit ? { id: Number(hit.instrumentId), name: hit.displayname || null, category: hit.categorySymbol || null } : { none: true };
  }, () => true, 180 * 24 * HOUR);
}

const chartUrl = (id, series, container) =>
  `${BASE}/instrument/chart/dataForInstrument?container=${container}&instrumentId=${id}&marketId=1&quotetype=mid&series=${series}&type=mini&localeId=2`;

// Lunedì 00:00 UTC della settimana (stesso raggruppamento delle serie settimanali di Yahoo)
const weekStart = (sec) => {
  const d = Math.floor(sec / 86400);
  return (d - ((d + 3) % 7)) * 86400; // 1970-01-01 era giovedì
};

/**
 * Storico compatto di LS Exchange (cache 6 ore): ultima chiusura di ogni settimana negli ultimi 10 anni e di ogni giorno negli
 * ultimi 2 anni. { isin, wTs[s], wCl[], dTs[s], dCl[] }
 */
export async function lsHist(symbol) {
  const id = idOf(symbol);
  // 24 ore (con scadenze sfalsate): le chiusure cambiano una volta al giorno e il prezzo attuale arriva dalla quotazione. Con 6 ore
  // ogni nuovo job dei dati live riscaricava tutti gli storici prima di pubblicare (oltre un'ora di dati fermi).
  return cached(`ls_hist2_${id}`, 24 * HOUR, async () => {
    const j = await getJson(chartUrl(id, 'history', 'chart1'), 'hist');
    const data = j?.series?.history?.data || [];
    const byDay = new Map();
    for (const [ms, p] of data) if (Number.isFinite(ms) && p > 0) byDay.set(Math.floor(ms / 864e5), [ms, p]);
    const days = [...byDay.values()].sort((a, b) => a[0] - b[0]);
    if (!days.length) throw new Error(`LS ${id}: nessuno storico`);
    const now = Date.now() / 1000;
    const weeks = new Map();
    const dTs = [];
    const dCl = [];
    for (const [ms, p] of days) {
      const t = Math.floor(ms / 1000);
      if (t >= now - 10 * 365.25 * 86400) weeks.set(weekStart(t), [t, p]);
      if (t >= now - 2 * 365.25 * 86400) {
        dTs.push(t);
        dCl.push(p);
      }
    }
    const wk = [...weeks.entries()].sort((a, b) => a[0] - b[0]);
    return { isin: j?.info?.isin || null, wTs: wk.map(([w]) => w), wLast: wk.at(-1)?.[1][0] ?? null, wCl: wk.map(([, [, p]]) => p), dTs, dCl };
  }, () => true, 10 * 24 * HOUR); // LS non raggiungibile: vale lo storico salvato (fino a 10 giorni), il prezzo attuale arriva dalla quotazione
}

/** Serie settimanale in EUR (ultima chiusura di ogni settimana, ultimi 10 anni), stesso formato di historyEur. */
export async function lsHistoryEur(symbol) {
  const d = await lsHist(symbol);
  // ultima settimana: data reale dell'ultimo prezzo (come Yahoo), per il controllo dei dati fermi
  const timestamps = d.wTs.map((t, k) => (k === d.wTs.length - 1 && d.wLast ? d.wLast : t));
  return { symbol, currency: 'EUR', exchange: 'LSX', name: null, timestamps, closesEur: d.wCl.map((x) => +x.toPrecision(8)) };
}

/** Chiusure giornaliere degli ultimi 2 anni in EUR (per i rendimenti recenti). */
export async function lsRecentEur(symbol) {
  const d = await lsHist(symbol);
  return { timestamps: d.dTs, closesEur: d.dCl.map((x) => +x.toPrecision(8)) };
}

// Quotazioni a due velocità: gli strumenti «caldi» (grandi, a leva, in forte movimento) si aggiornano a ogni giro (4 minuti), gli
// altri a rotazione entro ~25 minuti. Così un giro completo dei dati live dura pochi minuti anche con oltre 12.000 strumenti.
let hotQuotes = null;
export function setHotQuotes(set) {
  hotQuotes = set instanceof Set && set.size ? set : null;
}
// LS_COLD_TTL_MIN: ogni quanti minuti si aggiornano gli strumenti non «caldi» (meno richieste al sito)
const COLD_TTL_MIN = Number(process.env.LS_COLD_TTL_MIN) || 25;
export const quoteTtl = (symbol) => (!hotQuotes || hotQuotes.has(symbol) ? 4 : COLD_TTL_MIN) * 60e3;
// Se la quotazione non si può aggiornare (sito che non risponde, tetto del giro raggiunto) vale l'ultima di LS Exchange non più
// vecchia di 40 minuti (LS_STALE_QUOTE_MIN), ad esempio quella raccolta dal PC (lib/ls-feed.js), invece della fonte di riserva
const STALE_QUOTE_MS = (process.env.LS_STALE_QUOTE_MIN !== undefined ? Number(process.env.LS_STALE_QUOTE_MIN) || 0 : 40) * 60e3;

// --- Borsa chiusa (5/12/2026). Nel fine settimana LS Exchange pubblica punti indicativi fermi sul prezzo di chiusura, con
// variazione zero, e ai server spesso non risponde: il calcolo ripiegava su un'altra fonte, con rialzi diversi da quelli di
// Trade Republic. A borsa chiusa vale quindi la chiusura di LS dell'ultima seduta: la quotazione raccolta nell'ultima ora della
// seduta o dopo, oppure quella ricostruita dalla chiusura precedente indicata da LS e dallo storico giornaliero.
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const SESSION_HOURS = 16; // 06:00–22:00 UTC
export const lsMarketOpen = (now = Date.now()) => now - sessionStart(now) < SESSION_HOURS * HOUR;
/** Punti della seduta in corso o, a borsa chiusa, dell'ultima (gli orari di LS sono ora locale scritta come UTC: conta il giorno). */
export const sessionPoints = (pts, now = Date.now()) => {
  const d = dayOf(sessionStart(now));
  return pts.filter(([ms]) => dayOf(ms) === d);
};
/** Per quanto vale una quotazione già raccolta quando non si può aggiornare: 40 minuti a borsa aperta; a borsa chiusa quelle raccolte dall'ultima ora della seduta in poi. */
export function staleQuoteMs(now = Date.now()) {
  if (lsMarketOpen(now)) return STALE_QUOTE_MS;
  return Math.max(STALE_QUOTE_MS, now - (sessionStart(now) + (SESSION_HOURS - 1) * HOUR));
}
/**
 * Chiusura dell'ultima seduta quando LS mostra solo punti successivi (fine settimana): prezzo = chiusura precedente indicata da
 * LS (quella della seduta), variazione rispetto all'ultima chiusura giornaliera di un giorno feriale prima della seduta.
 */
export function closeFromHistory(prevClose, dTs, dCl, now = Date.now()) {
  const start = sessionStart(now);
  const d = dayOf(start);
  let before = null;
  for (let k = dTs.length - 1; k >= 0 && before == null; k--) {
    const wd = new Date(dTs[k] * 1000).getUTCDay();
    if (dayOf(dTs[k] * 1000) < d && wd !== 0 && wd !== 6 && dCl[k] > 0) before = dCl[k];
  }
  if (!(prevClose > 0) || !(before > 0)) return null;
  return { price: prevClose, previousClose: before, marketTime: Math.floor((start + SESSION_HOURS * HOUR) / 1000) };
}

const LATE = 2 * HOUR; // dopo la chiusura LS sposta il riferimento del giorno: da qui in poi la variazione letta non vale più
/** A borsa chiusa da più di due ore: le letture dirette non danno più la variazione della seduta. */
export const lsLate = (now = Date.now()) => !lsMarketOpen(now) && now - (sessionStart(now) + SESSION_HOURS * HOUR) > LATE;
/**
 * La quotazione salvata è la chiusura dell'ultima seduta? Sì se è stata letta dall'ultima ora della seduta fino a due ore dopo la
 * chiusura, su uno scambio della seduta, oppure se è stata ricostruita dallo storico (orario = chiusura). Le letture più tarde
 * non valgono: il 5/12/2026 VeriSign risultava a 0,00% invece di +3,23%, perché LS aveva già azzerato il riferimento del giorno.
 */
export function trustedClose(entry, now = Date.now()) {
  const start = sessionStart(now);
  const close = start + SESSION_HOURS * HOUR;
  const mt = (entry?.value?.marketTime || 0) * 1000;
  if (!entry || !(entry.value?.price > 0) || dayOf(mt) !== dayOf(start)) return false;
  return entry.at <= close + LATE ? entry.at >= close - HOUR : mt === close;
}

/** Quotazione attuale su LS Exchange (cache 20 minuti): stesso formato di quote(). */
export async function lsQuote(symbol) {
  const id = idOf(symbol);
  const key = `ls_quote_${id}`;
  const q = await cached(key, quoteTtl(symbol), async () => {
    const j = await getJson(chartUrl(id, 'intraday', 'chart2'), 'quote');
    const all = (j?.series?.intraday?.data || []).filter(([ms, p]) => Number.isFinite(ms) && p > 0);
    const pts = sessionPoints(all);
    const prev = (j?.info?.plotlines || []).find((p) => p.id === 'previousDay')?.value;
    let price = pts.at(-1)?.[1];
    let marketTime = pts.length ? Math.floor(pts.at(-1)[0] / 1000) : null;
    let previousClose = prev > 0 ? prev : null;
    if (lsLate() && all.length) {
      // vale la chiusura della seduta già raccolta, se c'è; altrimenti si ricostruisce dallo storico giornaliero
      const now = Date.now();
      if (trustedClose(peek(key), now)) throw new Error(`LS ${id}: vale la quotazione della seduta`);
      const d = await lsHist(symbol);
      const c = closeFromHistory(price > 0 ? price : prev, d.dTs, d.dCl, now);
      if (!c) throw new Error(`LS ${id}: chiusura della seduta non ricostruibile`);
      ({ price, previousClose, marketTime } = c);
    } else if (!(price > 0)) {
      const d = await lsHist(symbol); // nessuno scambio oggi: ultima chiusura
      price = d.dCl.at(-1);
      previousClose = d.dCl.at(-2) ?? null;
      marketTime = d.dTs.at(-1);
    }
    return {
      symbol,
      currency: 'EUR',
      price,
      priceEur: price,
      changePct: price > 0 && previousClose > 0 ? price / previousClose - 1 : null,
      marketTime,
    };
  }, () => true, staleQuoteMs());
  // a borsa chiusa vale solo la chiusura della seduta: una lettura più tarda (variazione azzerata) non si usa
  if (lsLate() && !trustedClose(peek(key))) throw new Error(`LS ${id}: nessuna chiusura affidabile dell'ultima seduta`);
  return q;
}

/**
 * Confronto tra una serie settimanale (es. Yahoo) e quella di LS Exchange: correlazione dei rendimenti
 * settimanali e rapporto mediano dei prezzi nelle ultime 8 settimane. ok=false se la quotazione non
 * rispecchia il prezzo di Trade Republic (livello diverso >5% o andamento poco correlato).
 */
export function compareSeries(a, ls, { weeks = 104 } = {}) {
  const pairs = [];
  let p = 0;
  for (let k = 0; k < a.timestamps.length; k++) {
    const t = weekStart(a.timestamps[k] + 2 * 86400); // timestamp Yahoo di borse europee: domenica sera UTC
    while (p < ls.timestamps.length && weekStart(ls.timestamps[p]) < t) p++;
    if (p < ls.timestamps.length && weekStart(ls.timestamps[p]) === t) pairs.push([a.closesEur[k], ls.closesEur[p]]);
  }
  const last = pairs.slice(-weeks).filter(([x, y]) => x > 0 && y > 0);
  if (last.length < 8) return { ok: null, n: last.length };
  const r8 = last.slice(-8).map(([x, y]) => y / x).sort((x, y) => x - y);
  const level = r8[4];
  const ra = [];
  const rl = [];
  for (let k = 1; k < last.length; k++) {
    ra.push(Math.log(last[k][0] / last[k - 1][0]));
    rl.push(Math.log(last[k][1] / last[k - 1][1]));
  }
  const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
  const ma = mean(ra);
  const ml = mean(rl);
  const sa = Math.sqrt(mean(ra.map((x) => (x - ma) ** 2)));
  const sl = Math.sqrt(mean(rl.map((x) => (x - ml) ** 2)));
  const corr = sa > 0 && sl > 0 ? mean(ra.map((x, k) => (x - ma) * (rl[k] - ml))) / (sa * sl) : null;
  const volLs = sl * Math.sqrt(52);
  // con volatilità molto bassa (monetari, obbligazionari brevi) la correlazione è solo rumore: conta il livello
  const badCorr = last.length >= 26 && volLs >= 0.08 && corr != null && corr < 0.8;
  const badLevel = Math.abs(level - 1) > 0.05;
  return { ok: !(badCorr || badLevel), n: last.length, corr: corr == null ? null : +corr.toFixed(3), level: +level.toFixed(4), volLs: +volLs.toFixed(3) };
}
