// Prezzi e storici di LS Exchange (la borsa su cui esegue Trade Republic) raccolti dal PC e passati al calcolo sui server.
// Ai server di GitHub LS Exchange risponde spesso 403; dal PC, a ritmo lento, risponde. Lo script scripts/aggiorna-tr.js
// pubblica sul ramo `ls-feed`: quotes.json (quotazioni), hist/<id>.json (storici), map.json (ISIN → id su LS), status.json.
// Qui: la regola con cui uno strumento passa ai prezzi di LS e la lettura del ramo prima di ogni calcolo.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { putIfNewer } from './cache.js';
import { historyEur } from './market.js';
import { lsSearch, lsSymbol } from './ls.js';
import { hasImplausibleJumps, isLeveraged } from './universe.js';

export const FEED_BRANCH = process.env.LS_FEED_BRANCH || 'ls-feed';
const MIN_WEEKS = 8;
const FRESH_DAYS = 14;

/**
 * Lo strumento può prendere prezzi e storico da LS Exchange? { id } sì (id su LS); { drop: motivo } no, resta sulla fonte
 * attuale; { retry: true } nessuna decisione (LS non raggiungibile o tetto di richieste del giro raggiunto).
 */
export async function checkLsListing(it) {
  let ls;
  try {
    ls = await lsSearch(it.isin);
  } catch {
    return { retry: true };
  }
  if (!ls?.id) return { drop: 'absent' };
  let netErr = false;
  const lh = await historyEur(lsSymbol(ls.id)).catch((e) => {
    netErr = !/nessuno storico/.test(e.message);
    return null;
  });
  if (netErr) return { retry: true };
  if (!lh || lh.closesEur.length < MIN_WEEKS) return { drop: 'noHistory' };
  if ((Date.now() / 1000 - lh.timestamps.at(-1)) / 86400 > FRESH_DAYS) return { drop: 'stale' };
  if (hasImplausibleJumps(lh.closesEur.slice(-521), isLeveraged(it.name) ? Math.log(12) : undefined)) return { drop: 'jumps' };
  // Storico di LS molto più corto di quello già usato (meno di 5 anni contro uno più lungo): la previsione a 5 anni perderebbe
  // dati, quindi lo strumento resta sulla fonte attuale
  const yh = await historyEur(it.symbol).catch(() => null);
  if (yh && lh.closesEur.length < 260 && yh.closesEur.length > lh.closesEur.length * 1.25) return { drop: 'short', weeks: lh.closesEur.length, current: yh.closesEur.length };
  return { id: ls.id, ls: lh, current: yh };
}

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const seen = new Map(); // id → versione dello storico già letta in questo processo

/** Contenuto di più oggetti del repository con un solo processo (git cat-file --batch). Restituisce i testi, nello stesso ordine. */
export function readBlobs(shas) {
  if (!shas.length) return [];
  const buf = execFileSync('git', ['cat-file', '--batch'], { input: shas.join('\n') + '\n', maxBuffer: 2048 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'] });
  const out = [];
  let pos = 0;
  for (let k = 0; k < shas.length; k++) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const head = buf.toString('latin1', pos, nl).split(' ');
    if (head[1] !== 'blob') { out.push(''); pos = nl + 1; continue; } // «missing» o altro tipo
    const size = Number(head[2]);
    out.push(buf.toString('utf8', nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1; // dopo il contenuto c'è un a capo
  }
  while (out.length < shas.length) out.push('');
  return out;
}

/**
 * Legge il ramo con i dati raccolti dal PC e li mette nella cache: le quotazioni e gli storici di LS Exchange più recenti di
 * quelli già salvati, e l'elenco degli strumenti che prendono i prezzi da LS. Restituisce un riepilogo, o null se il ramo non
 * c'è o non si legge (il calcolo prosegue come sempre).
 */
export function seedFromFeed() {
  try {
    git(['fetch', '--quiet', '--depth=1', 'origin', FEED_BRANCH]);
    const ref = git(['rev-parse', 'FETCH_HEAD']).trim();
    const show = (p) => JSON.parse(git(['show', `${ref}:${p}`]));
    const status = show('status.json');
    const now = Date.now();
    const valid = (e) => Number.isFinite(e?.at) && e.at <= now + 5 * 60e3 && e.value && typeof e.value === 'object';
    const out = { ageMin: Math.round((now - Date.parse(status.generatedAt)) / 60e3), quotes: 0, hist: 0, mapped: 0 };
    const map = show('map.json');
    const ids = new Set(Object.values(map).filter(Number.isInteger));
    out.mapped = ids.size;
    if (ids.size) {
      const file = path.resolve(process.env.LS_MAP || 'data/ls-map.json');
      const text = JSON.stringify(map);
      if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
    }
    for (const [id, e] of Object.entries(show('quotes.json'))) {
      if (/^\d+$/.test(id) && valid(e) && e.value.priceEur > 0 && putIfNewer(`ls_quote_${id}`, e.at, e.value)) out.quotes++;
    }
    const todo = [];
    for (const line of git(['ls-tree', '-r', ref, 'hist/']).split('\n')) {
      const m = /^\d+ blob ([0-9a-f]+)\thist\/(\d+)\.json$/.exec(line);
      if (m && seen.get(m[2]) !== m[1]) todo.push([m[2], m[1]]);
    }
    // tutti i file nuovi in una sola chiamata (un processo per file, con migliaia di storici, costerebbe minuti)
    const blobs = readBlobs(todo.map((x) => x[1]));
    todo.forEach(([id, sha], k) => {
      let e = null;
      try { e = JSON.parse(blobs[k]); } catch { /* file non leggibile: si salta */ }
      if (valid(e) && Array.isArray(e.value.wCl) && e.value.wCl.length && putIfNewer(`ls_hist2_${id}`, e.at, e.value)) out.hist++;
      seen.set(id, sha);
    });
    return out;
  } catch {
    return null;
  }
}
