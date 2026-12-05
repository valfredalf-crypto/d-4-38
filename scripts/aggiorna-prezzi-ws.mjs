/**
 * aggiorna-prezzi-ws.mjs
 * Aggiorna prezzi live da Trade Republic WebSocket (nessuna dipendenza, Node.js v22+)
 * Legge ISINs dal board live, scrive prezzi in tr-board-live.json e portafoglio.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BOARD_FILE = path.join(ROOT, 'data', 'tr-board-live.json');
const PF_FILE    = path.join(ROOT, 'data', 'cache', 'portafoglio.json');
const TR_WS      = 'wss://api.traderepublic.com';

// ISIN → nome (estratto dalla board 2026-12-05)
const ISIN_MAP = {
  'IE00072RHT03': 'Cybersecurity USD (Acc)',
  'IE00BF16M727': 'Nasdaq Cybersecurity Class A USD (Acc)',
  'CA0467894006': 'ATCO',
  'IE00B3WMTH43': 'Health Care S&P US Select Sector USD (Acc)',
  'US8923313071': 'Toyota Motor (ADR)',
  'XF000ETC0014': 'Ethereum Classic',
  'XF000ETH0019': 'Ethereum',
  'IE0000VITHT2': 'dic 2028 · 4,88%',
  'US5324571083': 'Eli Lilly & Co',
  'IE00BMW42181': 'MSCI Europe Health Care EUR (Acc)',
  'LU0950669845': 'MSCI EMU Value EUR (Acc)',
  'IE00B43HR379': 'S&P 500 Health Care USD (Acc)',
  'IE00BCHWNW54': 'MSCI USA Health Care USD (Dist)',
  'IE00BMCZLJ20': 'Edge MSCI World Min Volatility USD (Dist)',
  'IE00B4L5Y983': 'Core MSCI World USD (Acc)',
  'IE00BWBXM617': 'S&P U.S. Health Care Select Sector USD (Acc)',
  'LU1598690169': 'MSCI EMU Value EUR (Dist)',
  'IE00BKWQ0Q14': 'MSCI Europe EUR',
  'IE00BM67HK77': 'MSCI World Health Care USD (Acc)',
  'NL0011683594': 'Developed Markets Dividend Leaders EUR (Dist)',
  'LU0486851024': 'MSCI Europe Value EUR (Acc)',
  'IE00BFMNPS42': 'MSCI USA ESG USD (Acc)',
  'IE00BSPLC306': 'MSCI Europe Value EUR',
  'FR0010361683': 'MSCI India Swap EUR (Acc)',
  'XS3306517924': 'WisdomTree Silver 3x Daily Short USD (Acc)',
};

// ISIN → exchange suffix (LSX default, crypto = TRX)
const EXCHANGE = (isin) => isin.startsWith('XF000') ? 'TRX' : 'LSX';

async function fetchPrices(isins) {
  return new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(TR_WS);
    const prices = {};
    const pending = new Set(isins);
    let subId = 1;
    const idToIsin = {};

    const timer = setTimeout(() => {
      ws.close();
      resolve(prices); // risolvi con quelli che abbiamo
    }, 25_000);

    ws.onopen = () => {
      ws.send('connect 31 {"locale":"de"}');
    };

    ws.onmessage = (e) => {
      const msg = e.data;

      if (msg === 'connected') {
        // Sottoscrivi tutti gli strumenti
        for (const isin of isins) {
          const id = subId++;
          idToIsin[id] = isin;
          ws.send(`sub ${id} {"type":"ticker","id":"${isin}.${EXCHANGE(isin)}"}`);
        }
        return;
      }

      // Parsing risposta: "1 A {json}" o "1 D {json}"
      const m = msg.match(/^(\d+)\s+[AD]\s+(\{.+\})$/s);
      if (!m) return;

      const id = parseInt(m[1]);
      const isin = idToIsin[id];
      if (!isin) return;

      try {
        const data = JSON.parse(m[2]);
        const price = data?.last?.price ?? data?.bid?.price ?? null;
        if (price !== null && price !== undefined) {
          prices[isin] = {
            price: parseFloat(price),
            change_pct: data?.pre?.price ? ((price - data.pre.price) / data.pre.price * 100) : null,
            bid: data?.bid?.price ?? null,
            ask: data?.ask?.price ?? null,
            ts: new Date().toISOString(),
          };
          pending.delete(isin);
          // Unsubscribe
          ws.send(`unsub ${id}`);
        }
      } catch {}

      if (pending.size === 0) {
        clearTimeout(timer);
        ws.close();
        resolve(prices);
      }
    };

    ws.onerror = (e) => {
      clearTimeout(timer);
      reject(new Error('WS error: ' + e.message));
    };
    ws.onclose = () => {
      clearTimeout(timer);
      resolve(prices);
    };
  });
}

async function run() {
  const isins = Object.keys(ISIN_MAP);
  console.log(`[WS] Connessione a ${TR_WS} per ${isins.length} strumenti...`);

  let prices;
  try {
    prices = await fetchPrices(isins);
  } catch (e) {
    console.log('[WS] Errore WebSocket:', e.message);
    process.exit(0);
  }

  const got = Object.keys(prices).length;
  console.log(`[WS] Prezzi ricevuti: ${got}/${isins.length}`);
  if (got === 0) {
    console.log('[WS] Nessun prezzo. Mercato chiuso o connessione fallita.');
    process.exit(0);
  }

  // Aggiorna tr-board-live.json
  let board = {};
  try { board = JSON.parse(fs.readFileSync(BOARD_FILE, 'utf8')); } catch {}

  // Aggiorna portfolio con nuovi prezzi
  if (board.portfolio) {
    for (const h of board.portfolio) {
      const isin = Object.entries(ISIN_MAP).find(([,n]) => n === h.name)?.[0];
      if (isin && prices[isin]) {
        h.price      = prices[isin].price;
        h.change_pct = prices[isin].change_pct !== null ? parseFloat(prices[isin].change_pct.toFixed(4)) : h.change_pct;
        h.market_value = parseFloat((h.qty * prices[isin].price).toFixed(2));
      }
    }
    board.portfolio_capital = parseFloat(board.portfolio.reduce((s, h) => s + (h.market_value || 0), 0).toFixed(2));
  }

  // Aggiorna watchlist con nuovi prezzi
  if (board.watchlist) {
    for (const w of board.watchlist) {
      const isin = Object.entries(ISIN_MAP).find(([,n]) => n === w.name)?.[0];
      if (isin && prices[isin]) {
        w.price      = prices[isin].price;
        w.change_pct = prices[isin].change_pct !== null ? parseFloat(prices[isin].change_pct.toFixed(4)) : w.change_pct;
      }
    }
  }

  board.at     = new Date().toISOString();
  board.source = 'tr-websocket-live';
  fs.writeFileSync(BOARD_FILE, JSON.stringify(board, null, 2));
  console.log(`[WS] tr-board-live.json aggiornato. Capitale: ${board.portfolio_capital?.toLocaleString('it-IT')} €`);

  // Aggiorna portafoglio.json
  let pf = {};
  try { pf = JSON.parse(fs.readFileSync(PF_FILE, 'utf8')); } catch {}
  if (pf.holdings) {
    for (const h of pf.holdings) {
      const isin = Object.entries(ISIN_MAP).find(([,n]) => n === h.name)?.[0];
      if (isin && prices[isin]) {
        h.price      = prices[isin].price;
        h.change_pct = prices[isin].change_pct !== null ? parseFloat(prices[isin].change_pct.toFixed(4)) : h.change_pct;
        if (h.qty) h.amount = parseFloat((h.qty * prices[isin].price).toFixed(2));
      }
    }
    pf.capital = parseFloat(pf.holdings.reduce((s, h) => s + (h.amount || 0), 0).toFixed(2));
  }
  pf.at     = new Date().toISOString();
  pf.source = 'tr-websocket-live';
  fs.writeFileSync(PF_FILE, JSON.stringify(pf, null, 2));
  console.log(`[WS] portafoglio.json aggiornato. Capitale: ${pf.capital?.toLocaleString('it-IT')} €`);

  for (const [isin, p] of Object.entries(prices)) {
    const name = ISIN_MAP[isin] || isin;
    console.log(`  ${name}: ${p.price} € (${p.change_pct !== null ? (p.change_pct > 0 ? '+' : '') + p.change_pct?.toFixed(2) + '%' : '?'})`);
  }
}

run().catch(e => {
  console.log('[WS] Errore:', e.message);
  process.exit(0);
});
