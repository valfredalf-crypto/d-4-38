// Prezzi freschi per la sentinella dei segnali: le quotazioni di LS Exchange appena raccolte sul PC (scripts/aggiorna-tr.js)
// valgono subito, senza aspettare il giro sui server. Nessuna richiesta in più a LS Exchange: si legge solo la memoria locale.
import fs from 'node:fs';
import path from 'node:path';

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const idOfSymbol = (s) => /^LS:(\d+)$/.exec(s || '')?.[1] || null;

/** Identificativo LS di uno strumento: dal simbolo, dal simbolo del prezzo o dall'ISIN; null se non quotato su LS. */
export const lsIdOf = (inst, map = {}) => idOfSymbol(inst.priceSymbol) || idOfSymbol(inst.symbol) || (inst.isin && map[inst.isin] ? String(map[inst.isin]) : null);

/** Strumenti con un segnale di acquisto riletti a ogni giro del raccoglitore: ETF e azioni alternati, senza doppioni, al massimo `max`. */
export const FAST_MAX = 30;
export function fastList(etf, stock, max = FAST_MAX) {
  const out = new Set();
  for (let k = 0; k < Math.max(etf.length, stock.length) && out.size < max; k++) {
    if (k < etf.length) out.add(etf[k]);
    if (k < stock.length && out.size < max) out.add(stock[k]);
  }
  return [...out];
}

/**
 * Ordine di rilettura delle quotazioni degli strumenti con un segnale: prima i «rapidi» (segnale di acquisto) con la quotazione
 * più vecchia di `fastEvery`, poi gli altri se è più vecchia di `hotEvery`; in ogni gruppo prima i letti da più tempo.
 * `ageOf(simbolo)` = millisecondi dall'ultima lettura. Non aggiunge richieste a LS Exchange: decide solo chi viene prima.
 */
export function hotQueue(fast, hot, ageOf, { fastEvery, hotEvery }) {
  const quick = [...new Set(fast)];
  const rest = [...new Set(hot)].filter((s) => !quick.includes(s));
  const age = new Map([...quick, ...rest].map((s) => [s, ageOf(s)]));
  const due = (list, every) => list.filter((s) => age.get(s) > every).sort((a, b) => age.get(b) - age.get(a));
  return [...due(quick, fastEvery), ...due(rest, hotEvery)];
}

/** Quotazioni locali salvate dopo `since`: Map id → { at, value }. */
export function freshQuotes(dir, since) {
  const out = new Map();
  for (const name of fs.readdirSync(dir)) {
    const m = /^ls_quote_(\d+)\.json$/.exec(name);
    if (!m) continue;
    try {
      const f = path.join(dir, name);
      if (fs.statSync(f).mtimeMs > since) out.set(m[1], JSON.parse(fs.readFileSync(f, 'utf8')));
    } catch {
      /* file in scrittura: al prossimo giro */
    }
  }
  return out;
}

/**
 * Valori di uno strumento aggiornati con la quotazione locale: prezzo e variazione di oggi nuovi, variazioni a 1 settimana,
 * 14 giorni, 1 e 3 mesi e 1 anno riportate al nuovo prezzo. Restano quelli pubblicati se la quotazione è più vecchia dei
 * dati pubblicati (salvo `force`), non è di uno scambio della seduta (`day`, AAAA-MM-GG), o è troppo lontana dal prezzo noto.
 * `force`: la quotazione di LS Exchange vale comunque. Serve a borsa chiusa, quando i dati pubblicati sono rifatti ogni ora con
 * prezzi di altre fonti: il 5/12/2026 mostravano rialzi diversi da quelli di LS (es. +1,88% contro +1,18%).
 */
export function overlay(v, q, { liveAt = 0, day: session = day(Date.now()), force = false } = {}) {
  const x = q?.value;
  if (!x || !(force || q.at > liveAt) || !(x.price > 0) || !fin(x.changePct) || !(v.price > 0) || day((x.marketTime || 0) * 1000) !== session) return v;
  const ratio = x.price / v.price;
  if (!(ratio > 0.7 && ratio < 1.5)) return v;
  const move = (p) => (fin(p) ? (1 + p) * ratio - 1 : p);
  return { ...v, price: x.price, day: x.changePct, hW: move(v.hW), hW2: move(v.hW2), hM: move(v.hM), hM3: move(v.hM3), hY: move(v.hY) };
}
