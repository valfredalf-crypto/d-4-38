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

// Estrai portafoglio dal DOM TR usando il testo strutturato della tabella
// Strategia: i nomi degli strumenti precedono i valori numerici nella struttura DOM
const EXTRACT_JS = `
(function() {
  const parseEur = (s) => {
    if (!s) return null;
    const m = s.replace(/\\./g,'').replace(',','.').replace(/[^0-9\\-]/g,'');
    const n = parseFloat(m);
    return isNaN(n) ? null : n;
  };

  // Nomi strumenti: classe instrumentSelector__instrumentName (unica per TR)
  const nameEls = [...document.querySelectorAll('.instrumentSelector__instrumentName')];
  // Deduplicazione: ogni nome compare 2 volte (widget + tabella), prendi solo valori univoci in ordine
  const seenNames = new Set();
  const uniqueNames = [];
  for (const el of nameEls) {
    const n = el.innerText.trim();
    if (n && !seenNames.has(n)) { seenNames.add(n); uniqueNames.push(n); }
  }

  // Righe tabella: [role="row"] con celle, filtra solo quelle con valori EUR > 100 (valore di mercato)
  const tableRows = [...document.querySelectorAll('[role="row"], tr')].filter(r => {
    const t = r.innerText;
    return t && t.match(/\\d{3,}[,.]\\d{2}\\s*€/);
  });

  // Per ogni riga, estrai il valore di mercato (il più grande valore EUR nella riga ETF)
  const rowValues = tableRows.map(r => {
    const cells = [...r.querySelectorAll('[role="cell"], td')];
    const vals = cells.map(c => {
      const t = c.innerText.trim();
      if (!t.includes('€')) return null;
      return parseEur(t);
    }).filter(v => v !== null && v > 100);
    // Valore di mercato: il più alto (non il prezzo unitario)
    return vals.length ? Math.max(...vals) : null;
  }).filter(v => v !== null);

  // Associa nome → valore nella stessa sequenza (uno ad uno)
  const holdings = uniqueNames.slice(0, rowValues.length).map((name, i) => ({
    name,
    isin: null,
    amount: rowValues[i],
  })).filter(h => h.amount > 50);

  if (holdings.length) {
    return { rows: holdings, url: location.href };
  }

  // Fallback: ritorna testo grezzo per diagnostica
  return { raw: document.body.innerText.slice(0, 4000), rows: [], url: location.href };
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
      console.log('[PF] Nessuna posizione trovata (pagina vuota o sessione non attiva). URL:', url);
      console.log('[PF] Usando portafoglio esistente in', PF_FILE);
      cdp.close();
      process.exit(0); // non fallire: usa portafoglio.json salvato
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

run().catch((e) => {
  console.log('[PF] Chrome non disponibile:', e.message);
  console.log('[PF] Usando portafoglio esistente (se presente).');
  process.exit(0); // exit 0 = task scheduler non segnala errore
});
