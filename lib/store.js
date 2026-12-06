// Universo strumenti = lista iniziale verificata (data/instruments.json) + modifiche dell'utente.
import { isLeveraged } from './universe.js';
import fs from 'node:fs';
import path from 'node:path';

const SEED = path.resolve('data/instruments.json');

export function loadExtra() {
  const p = path.resolve(process.env.EXTRA_INSTRUMENTS || 'data/extra-instruments.json');
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return [];
  }
}

// Strumenti importati in blocco da file di ISIN (scripts/resolve-imports.js): sempre in lista.
// Azioni USA quotate aggiunte dall'export dello screener TradingView (simbolo Yahoo = ticker)
export function loadTradingView() {
  const p = path.resolve(process.env.TRADINGVIEW || 'data/tradingview-instruments.json');
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return [];
  }
}
export function loadImported() {
  const p = path.resolve(process.env.IMPORTED || 'data/imported-instruments.json');
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return [];
  }
}

// Strumenti dal dataset radar (data/radar-instruments.json: ISIN, nome, volatilità annua): compaiono nell'app anche senza
// quotazioni su Yahoo (simbolo = ISIN) con una stima provvisoria dalla volatilità del dataset. Gli ISIN già risolti
// con dati di mercato hanno la precedenza (vedi listInstruments).
export function loadRadar() {
  const p = path.resolve(process.env.RADAR_INSTRUMENTS || 'data/radar-instruments.json');
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')).map((i) => ({ symbol: i.isin, isin: i.isin, name: i.name, type: 'etf', radarVol: Number.isFinite(i.vol) ? i.vol : null, radarMom: Number.isFinite(i.w1) || Number.isFinite(i.w4) ? { w1: Number.isFinite(i.w1) ? i.w1 : null, w4: Number.isFinite(i.w4) ? i.w4 : null } : null }));
  } catch {
    return [];
  }
}

// ISIN esclusi a mano (es. non negoziabili su Trade Republic): fuori dall'app e dalla selezione automatica.
export function loadExcluded() {
  const p = path.resolve(process.env.EXCLUDED_ISINS || 'data/excluded-isins.json');
  try {
    return new Set(JSON.parse(fs.readFileSync(p, 'utf8')).map((x) => x.isin));
  } catch {
    return new Set();
  }
}

// Fonte di prezzi e storico: LS Exchange, la borsa su cui esegue Trade Republic (scripts/resolve-ls.js). ISIN → id dello strumento
// su LS; chi è in questa mappa prende quotazione e storico da LS (priceSymbol), il simbolo resta quello di sempre (stime e chiavi).
export function loadLsMap() {
  const p = path.resolve(process.env.LS_MAP || 'data/ls-map.json');
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return {};
  }
}

export function saveExtra(list) {
  const p = path.resolve(process.env.EXTRA_INSTRUMENTS || 'data/extra-instruments.json');
  fs.writeFileSync(p, JSON.stringify(list, null, 1) + '\n');
}

function loadUser() {
  const p = path.resolve(process.env.USER_INSTRUMENTS || 'data/user-instruments.json');
  try {
    const u = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { added: u.added || [], removed: u.removed || [] };
  } catch {
    return { added: [], removed: [] };
  }
}

function saveUser(u) {
  const p = path.resolve(process.env.USER_INSTRUMENTS || 'data/user-instruments.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(u, null, 1));
}

export function seed() {
  return JSON.parse(fs.readFileSync(SEED, 'utf8'));
}

export function universe() {
  const p = path.resolve(process.env.UNIVERSE || 'data/universe.json');
  if (process.env.UNIVERSE !== 'off' && fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  return seed();
}

export function listInstruments() {
  const { meta, instruments } = universe();
  const u = loadUser();
  const removed = new Set(u.removed);
  const bySymbol = new Map();
  for (const i of instruments) bySymbol.set(i.symbol, { ...i, source: 'seed', note: meta.notes?.[i.symbol] || null });
  const isins = new Set(instruments.map((i) => i.isin).filter(Boolean));
  for (const [list, source] of [[loadExtra(), 'extra'], [loadImported(), 'import'], [loadRadar(), 'radar']]) {
    for (const i of list) {
      if (bySymbol.has(i.symbol) || (i.isin && isins.has(i.isin))) continue;
      if (i.isin) isins.add(i.isin);
      const { via, ...rest } = i;
      bySymbol.set(i.symbol, { ...rest, source });
    }
  }
  for (const i of u.added) if (!bySymbol.has(i.symbol)) bySymbol.set(i.symbol, { ...i, source: 'user' });
  // Prodotti a leva, short e inverse: inclusi, ma marcati (`leveraged`) perché la previsione a 5 anni è poco
  // affidabile (decadimento da ribilanciamento giornaliero). L'app li mostra nella scheda «Leva/Short»; il
  // modello limita già il rendimento atteso (leverageOf) e per loro hanno senso gli orizzonti brevi.
  const excluded = loadExcluded();
  const ls = loadLsMap();
  const priced = (i) => (i.isin && i.type !== 'crypto' && i.source !== 'radar' && !/^LS:\d+$/.test(i.symbol) && Number.isInteger(ls[i.isin]) ? { ...i, priceSymbol: `LS:${ls[i.isin]}` } : i);
  return [...bySymbol.values()].filter((i) => !removed.has(i.symbol) && !excluded.has(i.isin)).map((i) => priced(isLeveraged(i.name) ? { ...i, leveraged: true } : i));
}

export function addInstruments(list) {
  const u = loadUser();
  const current = listInstruments();
  const existing = new Set(current.map((i) => i.symbol));
  const isins = new Set(current.map((i) => i.isin).filter(Boolean));
  let added = 0;
  for (const i of list) {
    if (!i.symbol || !['stock', 'etf', 'crypto'].includes(i.type)) continue;
    u.removed = u.removed.filter((s) => s !== i.symbol);
    if (existing.has(i.symbol) || (i.isin && isins.has(i.isin))) continue;
    if (i.isin) isins.add(i.isin);
    u.added.push({ symbol: i.symbol, isin: i.isin || null, name: i.name || i.symbol, type: i.type });
    existing.add(i.symbol);
    added++;
  }
  saveUser(u);
  return added;
}

export function removeInstrument(symbol) {
  const u = loadUser();
  u.added = u.added.filter((i) => i.symbol !== symbol);
  if (!u.removed.includes(symbol)) u.removed.push(symbol);
  saveUser(u);
}
