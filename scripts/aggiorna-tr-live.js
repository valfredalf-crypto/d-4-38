/**
 * aggiorna-tr-live.js
 * Scarica prezzi live da Trade Republic via WebSocket nativo (Node v22+).
 * Zero dipendenze npm. Zero Chrome. Zero LS Exchange.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'data', 'cache', 'ls-feed');
const OUT_FILE = path.join(OUT_DIR, 'quotes.json');
const STATUS_FILE = path.join(OUT_DIR, 'status.json');

const TR_WS = 'wss://api.traderepublic.com';
const EXCHANGES = ['LSX', 'XETR'];
const BATCH_SIZE = 150;
const COLLECT_MS = 45_000;   // la maggior parte dei prezzi arriva entro 30s
const RETRY_MS  = 20_000;
const MIN_COVERAGE = 0.85;

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

function loadIsins() {
  const files = [
    path.join(ROOT, 'data', 'instruments.json'),
    path.join(ROOT, 'data', 'universe.json'),
    path.join(ROOT, 'data', 'extra-instruments.json'),
    path.join(ROOT, 'data', 'imported-instruments.json'),
    path.join(ROOT, 'data', 'tradingview-instruments.json'),
  ];
  const set = new Set();
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      const arr = Array.isArray(raw) ? raw : (raw.instruments ?? raw.data ?? []);
      for (const item of arr) {
        if (item?.isin && ISIN_RE.test(item.isin)) set.add(item.isin);
      }
    } catch { /* skip */ }
  }
  return [...set];
}

function wsRound(isins, exchange, timeoutMs) {
  return new Promise((resolve) => {
    const collected = {};
    const idToIsin = {};
    let timer;

    const ws = new globalThis.WebSocket(TR_WS);

    ws.onopen = () => {
      ws.send('connect 31 {"locale":"de"}');
    };

    ws.onmessage = (e) => {
      const data = e.data;

      if (data === 'connected') {
        let id = 1;
        for (const isin of isins) {
          idToIsin[id] = isin;
          ws.send(`sub ${id} {"type":"ticker","id":"${isin}.${exchange}"}`);
          id++;
        }
        return;
      }

      const sp = data.indexOf(' ');
      if (sp < 0) return;
      const rawId = parseInt(data.slice(0, sp));
      if (!rawId) return;
      const rest = data.slice(sp + 1);
      if (!rest.startsWith('A ')) return;
      try {
        const payload = JSON.parse(rest.slice(2));
        const price = payload?.last?.price;
        if (price !== undefined) {
          const isin = idToIsin[rawId];
          if (isin) collected[isin] = parseFloat(price);
        }
      } catch { /* skip */ }

      if (Object.keys(collected).length >= isins.length * MIN_COVERAGE) {
        clearTimeout(timer);
        ws.close();
        resolve(collected);
      }
    };

    ws.onerror = () => { clearTimeout(timer); resolve(collected); };
    ws.onclose = () => { clearTimeout(timer); resolve(collected); };

    timer = setTimeout(() => { ws.close(); resolve(collected); }, timeoutMs);
  });
}

async function main() {
  const t0 = Date.now();
  console.log('[TR] Carico ISINs...');
  const allIsins = loadIsins();
  console.log(`[TR] Strumenti totali: ${allIsins.length}`);

  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log('[TR] Round 1 — LSX...');
  const prices = await wsRound(allIsins, 'LSX', COLLECT_MS);
  console.log(`[TR] Round 1: ${Object.keys(prices).length}/${allIsins.length}`);

  for (const exch of EXCHANGES.slice(1)) {
    const missing = allIsins.filter(isin => prices[isin] === undefined);
    if (missing.length === 0) break;
    console.log(`[TR] Retry ${exch}: ${missing.length} ISINs...`);
    const r = await wsRound(missing, exch, RETRY_MS);
    let added = 0;
    for (const [isin, price] of Object.entries(r)) {
      if (prices[isin] === undefined) { prices[isin] = price; added++; }
    }
    console.log(`[TR] ${exch}: +${added}`);
  }

  const total = Object.keys(prices).length;
  const pct = (total / allIsins.length * 100).toFixed(1);
  console.log(`[TR] Totale: ${total}/${allIsins.length} (${pct}%)`);

  const now = new Date().toISOString();
  const quotes = {};
  for (const [isin, price] of Object.entries(prices)) {
    quotes[isin] = { price, timestamp: now, exchange: 'TR' };
  }

  fs.writeFileSync(OUT_FILE, JSON.stringify(quotes, null, 2));
  fs.writeFileSync(STATUS_FILE, JSON.stringify({
    updatedAt: now,
    total,
    coverage: parseFloat(pct),
    durationMs: Date.now() - t0,
    source: 'trade-republic-websocket',
  }, null, 2));

  console.log(`[TR] Salvato in ${Date.now() - t0}ms`);
}

main().catch(err => { console.error('[TR] ERRORE:', err); process.exit(1); });
