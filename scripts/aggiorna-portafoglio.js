/**
 * aggiorna-portafoglio.js
 * Legge automaticamente la composizione del portafoglio TR via CDP dalla tab Chrome autenticata.
 * Nessun accesso al conto, solo lettura della pagina già aperta.
 * Richiede Chrome avviato con --remote-debugging-port=9222 (start-chrome-debug.ps1)
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PF_FILE = path.join(ROOT, 'data', 'cache', 'portafoglio.json');
const CDP_PORT = 9222;
const TIMEOUT = 30_000;

function cdpGet(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${CDP_PORT}${urlPath}`, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { reject(new Error('JSON invalido')); } });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => { req.destroy(); reject(new Error('timeout CDP HTTP')); });
  });
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const WS = globalThis.WebSocket;
      this.ws = new WS(this.wsUrl);
      this.ws.onopen = () => resolve(this);
      this.ws.onerror = (e) => reject(new Error('CDP WS error'));
      this.ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve, reject } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
          }
          if (msg.method) {
            const cb = this.listeners.get(msg.method);
            if (cb) cb(msg.params);
          }
        } catch {}
      };
    });
  }

  send(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r); },
        reject:  (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(event, cb) { this.listeners.set(event, cb); }
  close() { this.ws?.close(); }
}

// Estrai portafoglio dal DOM di TR portfolio page
const EXTRACT_JS = `
(function() {
  // Prova selettori comuni della pagina TR portfolio
  const rows = [];

  // Formato 1: lista posizioni con data-testid
  document.querySelectorAll('[data-testid="portfolio-instrument-row"], .portfolioInstrumentRow, .instrument-row').forEach(el => {
    const name = el.querySelector('[class*="name"], [class*="title"], h3, h4')?.textContent?.trim();
    const isin = el.querySelector('[class*="isin"], [data-isin]')?.textContent?.trim() || el.getAttribute('data-isin');
    const val = el.querySelector('[class*="value"], [class*="amount"], [class*="total"]')?.textContent?.trim();
    if (name && val) rows.push({ name, isin, rawVal: val });
  });

  // Formato 2: tabella generica
  if (!rows.length) {
    document.querySelectorAll('tr, [role="row"]').forEach(el => {
      const cells = [...el.querySelectorAll('td, [role="cell"]')];
      if (cells.length >= 2) {
        const name = cells[0]?.textContent?.trim();
        const val = cells[cells.length-1]?.textContent?.trim();
        if (name && val && val.includes('€')) rows.push({ name, rawVal: val });
      }
    });
  }

  // Formato 3: cerca pattern testo con importi EUR
  if (!rows.length) {
    const allText = document.body.innerText;
    return { raw: allText.slice(0, 3000), rows: [], url: location.href };
  }

  // Converti importi
  const parseEur = (s) => {
    const m = s.replace(/[^0-9,.]/g, '').replace(',', '.');
    const n = parseFloat(m);
    return isNaN(n) ? null : n;
  };

  const holdings = rows
    .map(r => ({ name: r.name, isin: r.isin || null, amount: parseEur(r.rawVal) }))
    .filter(h => h.name && h.amount > 0);

  return { rows: holdings, url: location.href, title: document.title };
})()
`;

async function run() {
  // 1. Cerca tab TR portfolio via CDP
  let tabs;
  try {
    tabs = await cdpGet('/json');
  } catch (e) {
    throw new Error(`Chrome non raggiungibile su porta ${CDP_PORT}. Avvia start-chrome-debug.ps1 prima.`);
  }

  // Trova tab TR (portfolio o app generica)
  let tab = tabs.find((t) => t.url?.includes('traderepublic.com/portfolio'));
  if (!tab) tab = tabs.find((t) => t.url?.includes('traderepublic.com'));
  if (!tab) throw new Error('Nessuna tab Trade Republic aperta. Aprila prima.');

  const cdp = new CDP(tab.webSocketDebuggerUrl);
  await cdp.connect();

  try {
    // 2. Naviga a /portfolio se necessario
    if (!tab.url?.includes('/portfolio')) {
      await cdp.send('Page.navigate', { url: 'https://app.traderepublic.com/portfolio' });
      // Attendi caricamento
      await new Promise((res) => {
        cdp.on('Page.loadEventFired', res);
        setTimeout(res, 10000);
      });
      await new Promise((res) => setTimeout(res, 3000)); // attendi hydration
    }

    // 3. Estrai dati portafoglio
    const result = await cdp.send('Runtime.evaluate', {
      expression: EXTRACT_JS,
      returnByValue: true,
      awaitPromise: false,
    }, TIMEOUT);

    const data = result?.result?.value;
    if (!data) throw new Error('Nessun dato estratto dalla pagina');

    // Se la pagina non aveva il DOM atteso, riprova con il testo grezzo
    if (data.raw) {
      console.log('[PF] Pagina non standard, testo:', data.raw.slice(0, 200));
      console.log('[PF] URL:', data.url);
      cdp.close();
      return;
    }

    const { rows: holdings, url } = data;
    if (!holdings?.length) {
      console.log('[PF] Nessuna posizione trovata. URL:', url);
      cdp.close();
      return;
    }

    // 4. Salva portafoglio.json
    const capital = holdings.reduce((a, h) => a + h.amount, 0);
    const portfolio = { holdings, capital, at: new Date().toISOString(), source: 'tr-cdp-auto' };
    fs.mkdirSync(path.dirname(PF_FILE), { recursive: true });
    fs.writeFileSync(PF_FILE, JSON.stringify(portfolio, null, 2));
    console.log(`[PF] Portafoglio aggiornato: ${holdings.length} posizioni, ${capital.toLocaleString('it-IT')} €`);
    for (const h of holdings) console.log(`  ${h.name} (${h.isin || '?'}) ${h.amount.toLocaleString('it-IT')} €`);

  } finally {
    cdp.close();
  }
}

run().catch((e) => { console.error('[PF] ERRORE:', e.message); process.exit(1); });
