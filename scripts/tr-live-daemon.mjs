/**
 * tr-live-daemon.mjs
 * Daemon persistente — connessione continua a wss://api.traderepublic.com
 * Aggiorna tr-board-live.json e portafoglio.json in real-time
 * Auto-riconnessione, zero dipendenze, Node.js v22+
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT      = path.resolve(__dirname, '..');
const BOARD_FILE = path.join(ROOT, 'data', 'tr-board-live.json');
const PF_FILE    = path.join(ROOT, 'data', 'cache', 'portafoglio.json');
const TR_WS      = 'wss://api.traderepublic.com';
const SAVE_INTERVAL_MS = 30_000; // salva ogni 30 secondi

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
  'IE00BG0J4841': 'Digital Security USD (Dist)',
  'IE00BDZVHG35': 'NASDAQ US Biotechnology USD (Dist)',
};

const EXCHANGE = (isin) => isin.startsWith('XF000') ? 'TRX' : 'LSX';

// Stato live dei prezzi (in memoria)
const livePrice = {}; // isin -> { price, pre, bid, ask, ts }
let reconnectDelay = 2000;
let ws = null;
let saveTimer = null;
let running = true;

function log(msg) {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  console.log(`[${ts}] ${msg}`);
}

function saveFiles() {
  try {
    // Leggi board attuale
    let board = {};
    try { board = JSON.parse(fs.readFileSync(BOARD_FILE, 'utf8')); } catch {}

    // Aggiorna portfolio
    if (board.portfolio) {
      for (const h of board.portfolio) {
        const isin = Object.entries(ISIN_MAP).find(([,n]) => n === h.name)?.[0];
        if (isin && livePrice[isin]?.price) {
          const p = livePrice[isin];
          h.price      = p.price;
          h.change_pct = p.pre ? parseFloat(((p.price - p.pre) / p.pre * 100).toFixed(4)) : (h.change_pct ?? 0);
          h.change_abs = p.pre ? parseFloat((p.price - p.pre).toFixed(4)) : (h.change_abs ?? 0);
          if (h.qty) h.market_value = parseFloat((h.qty * p.price).toFixed(2));
        }
      }
      board.portfolio_capital = parseFloat(
        board.portfolio.reduce((s, h) => s + (h.market_value || 0), 0).toFixed(2)
      );
    }

    // Aggiorna watchlist
    if (board.watchlist) {
      for (const w of board.watchlist) {
        const isin = Object.entries(ISIN_MAP).find(([,n]) => n === w.name)?.[0];
        if (isin && livePrice[isin]?.price) {
          const p = livePrice[isin];
          w.price      = p.price;
          w.change_pct = p.pre ? parseFloat(((p.price - p.pre) / p.pre * 100).toFixed(4)) : (w.change_pct ?? 0);
          w.change_abs = p.pre ? parseFloat((p.price - p.pre).toFixed(4)) : (w.change_abs ?? 0);
        }
      }
    }

    board.at     = new Date().toISOString();
    board.source = 'tr-websocket-live';
    fs.writeFileSync(BOARD_FILE, JSON.stringify(board, null, 2));

    // Aggiorna portafoglio.json
    let pf = {};
    try { pf = JSON.parse(fs.readFileSync(PF_FILE, 'utf8')); } catch {}
    if (pf.holdings) {
      for (const h of pf.holdings) {
        const isin = Object.entries(ISIN_MAP).find(([,n]) => n === h.name)?.[0];
        if (isin && livePrice[isin]?.price) {
          const p = livePrice[isin];
          h.price      = p.price;
          h.change_pct = p.pre ? parseFloat(((p.price - p.pre) / p.pre * 100).toFixed(4)) : (h.change_pct ?? 0);
          if (h.qty) h.amount = parseFloat((h.qty * p.price).toFixed(2));
          h.isin       = isin;
        }
      }
      pf.capital = parseFloat(pf.holdings.reduce((s, h) => s + (h.amount || 0), 0).toFixed(2));
    }
    pf.at     = new Date().toISOString();
    pf.source = 'tr-websocket-live';
    fs.writeFileSync(PF_FILE, JSON.stringify(pf, null, 2));

    const received = Object.keys(livePrice).length;
    log(`Salvato: ${received}/${Object.keys(ISIN_MAP).length} prezzi | Capitale: ${board.portfolio_capital?.toLocaleString('it-IT')} €`);
  } catch (e) {
    log(`Errore salvataggio: ${e.message}`);
  }
}

function connect() {
  if (!running) return;
  log(`Connessione a ${TR_WS}...`);
  
  ws = new globalThis.WebSocket(TR_WS);
  let subId = 1;
  const idToIsin = {};

  ws.onopen = () => {
    log('Connesso a TR WebSocket');
    reconnectDelay = 2000; // reset delay
    ws.send('connect 31 {"locale":"de"}');
  };

  ws.onmessage = (e) => {
    const msg = e.data;

    if (msg === 'connected') {
      log(`Sottoscrizione ${Object.keys(ISIN_MAP).length} strumenti...`);
      for (const isin of Object.keys(ISIN_MAP)) {
        const id = subId++;
        idToIsin[id] = isin;
        ws.send(`sub ${id} {"type":"ticker","id":"${isin}.${EXCHANGE(isin)}"}`);
      }
      // Avvia salvataggio periodico
      if (saveTimer) clearInterval(saveTimer);
      saveTimer = setInterval(saveFiles, SAVE_INTERVAL_MS);
      return;
    }

    // Parsing: "1 A {...}" (snapshot) o "1 D {...}" (delta)
    const m = msg.match(/^(\d+)\s+([AD])\s+(\{.+\})$/s);
    if (!m) return;

    const id   = parseInt(m[1]);
    const type = m[2];
    const isin = idToIsin[id];
    if (!isin) return;

    try {
      const data = JSON.parse(m[3]);
      const price = data?.last?.price ?? data?.bid?.price;
      if (price !== undefined && price !== null) {
        const prev = livePrice[isin] || {};
        livePrice[isin] = {
          price: parseFloat(price),
          pre:   data?.pre?.price ? parseFloat(data.pre.price) : (prev.pre ?? null),
          bid:   data?.bid?.price ? parseFloat(data.bid.price) : (prev.bid ?? null),
          ask:   data?.ask?.price ? parseFloat(data.ask.price) : (prev.ask ?? null),
          ts:    new Date().toISOString(),
        };
      }
    } catch {}
  };

  ws.onerror = (e) => {
    log(`Errore WS: ${e.message || 'unknown'}`);
  };

  ws.onclose = () => {
    if (saveTimer) { clearInterval(saveTimer); saveTimer = null; }
    if (!running) return;
    log(`Connessione chiusa. Riconnessione tra ${reconnectDelay / 1000}s...`);
    setTimeout(() => {
      reconnectDelay = Math.min(reconnectDelay * 2, 60_000);
      connect();
    }, reconnectDelay);
  };
}

// Gestione segnali di uscita
process.on('SIGINT',  () => { running = false; ws?.close(); saveFiles(); process.exit(0); });
process.on('SIGTERM', () => { running = false; ws?.close(); saveFiles(); process.exit(0); });

log('TR Live Daemon avviato');
connect();
