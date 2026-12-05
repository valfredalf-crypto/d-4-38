// Prezzi live da Trade Republic WebSocket (tramite tr-live-daemon.mjs).
// Legge tr-board-live.json scritto dal daemon ogni 30s — zero chiamate a LS Exchange.
import fs from 'node:fs';
import path from 'node:path';
import { loadLsMap } from './store.js';

const TR_LIVE = path.resolve('data/tr-board-live.json');
const CACHE_TTL = 60_000; // rilegge il file al massimo ogni 60s

let _cache = null;
let _cacheAt = 0;
let _lsToIsin = null; // ls_id (number) → isin (string)

function lsToIsinMap() {
  if (_lsToIsin) return _lsToIsin;
  try {
    const ls = loadLsMap(); // { isin: ls_id }
    _lsToIsin = new Map();
    for (const [isin, id] of Object.entries(ls)) _lsToIsin.set(Number(id), isin);
  } catch {
    _lsToIsin = new Map();
  }
  return _lsToIsin;
}

function loadLive() {
  const now = Date.now();
  if (_cache && now - _cacheAt < CACHE_TTL) return _cache;
  try {
    const raw = JSON.parse(fs.readFileSync(TR_LIVE, 'utf8'));
    const byIsin = new Map();
    for (const item of [...(raw.portfolio || []), ...(raw.watchlist || [])]) {
      if (item.isin && item.price > 0) byIsin.set(item.isin, item);
    }
    _cache = byIsin;
    _cacheAt = now;
  } catch {
    _cache = _cache ?? new Map();
  }
  return _cache;
}

/** Ritorna un oggetto compatibile con lsQuote() oppure null se il prezzo non è disponibile. */
export function trLiveQuote(lsSymbol) {
  const id = Number(String(lsSymbol || '').slice(3)); // "LS:12345" → 12345
  if (!Number.isFinite(id)) return null;
  const isin = lsToIsinMap().get(id);
  if (!isin) return null;
  const item = loadLive().get(isin);
  if (!item || !(item.price > 0)) return null;
  const price = item.price;
  const changePct = typeof item.change_pct === 'number' ? item.change_pct / 100 : null;
  return {
    symbol: lsSymbol,
    currency: 'EUR',
    price,
    priceEur: price,
    changePct,
    marketTime: item.at ? Math.floor(new Date(item.at).getTime() / 1000) : null,
    source: 'tr-websocket-live',
  };
}

/** Ritorna il prezzo direttamente per ISIN (usato da altri moduli). */
export function trPriceByIsin(isin) {
  if (!isin) return null;
  const item = loadLive().get(isin);
  return item?.price > 0 ? item.price : null;
}
