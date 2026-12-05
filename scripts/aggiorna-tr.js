// Aggiornamento dal PC (attività pianificata di Windows, ogni 5 minuti dal 5/12/2026, prima ogni 15): raccoglie prezzi correnti e storici da LS Exchange, la
// borsa su cui esegue Trade Republic, e li pubblica sul ramo `ls-feed`; il calcolo delle previsioni sui server li legge a ogni
// giro (lib/ls-feed.js). Dal PC perché ai server di GitHub LS Exchange risponde spesso 403.
// Solo dati pubblici del sito ls-x.de: nessun accesso al conto Trade Republic.
// Ritmo volutamente lento (una richiesta ogni 1,5 s, tetto per giro): dopo qualche centinaio di richieste ravvicinate la
// protezione del sito blocca tutto l'indirizzo. Se arriva un 403 la raccolta si ferma e riprova dopo un'ora.
// Uso: node scripts/aggiorna-tr.js [--sempre]   (--sempre: anche a borsa chiusa fuori dal giro orario e durante la pausa)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
// Ritmo che si adatta: la soglia della protezione del sito non è nota. Dopo un 403 la pausa tra le richieste raddoppia (fino a
// 12 s); dopo un giro senza blocchi si accorcia del 10% (mai sotto 1,5 s). Il tetto di richieste tiene il giro entro 3 minuti e mezzo
// (un giro ogni 5 minuti: le richieste al sito in un quarto d'ora restano le stesse di prima, solo distribuite su tre giri).
const PACE = path.resolve('data/cache/ls-ritmo.json');
const MIN_PACE = 1500;
const MAX_PACE = 12000;
let pace = MIN_PACE;
try {
  pace = Math.min(MAX_PACE, Math.max(MIN_PACE, Number(JSON.parse(fs.readFileSync(PACE, 'utf8')).intervalMs) || MIN_PACE));
} catch {
  /* primo avvio */
}
const perRun = Math.floor((3.5 * 60e3) / pace);
const HOT_EVERY = 15 * 60e3; // gli strumenti con un segnale si rileggono quando la quotazione ha più di 15 minuti
const FAST_EVERY = 3.5 * 60e3; // quelli con un segnale di acquisto a ogni giro (5 minuti): la quotazione del giro prima ha più di 3 minuti e mezzo
// A borsa chiusa (fuori da lun–ven 06:00–22:00 UTC) i prezzi non cambiano: il giro serve soprattutto agli storici
const clock = new Date();
const clockMin = clock.getUTCHours() * 60 + clock.getUTCMinutes();
const marketOpen = clock.getUTCDay() >= 1 && clock.getUTCDay() <= 5 && clockMin >= 6 * 60 && clockMin < 22 * 60;
const SHARE = marketOpen ? { quote: 0.8, hist: 0.14, search: 0.06 } : { quote: 0.3, hist: 0.65, search: 0.05 };
// Vanno impostate prima di caricare lib/ls.js, che le legge all'avvio; quelle già presenti nell'ambiente hanno la precedenza
const DEFAULTS = { LS_CONCURRENCY: '1', LS_MIN_INTERVAL_MS: String(pace), LS_BUDGET_QUOTE: String(Math.round(perRun * SHARE.quote)), LS_BUDGET_HIST: String(Math.round(perRun * SHARE.hist)), LS_BUDGET_SEARCH: String(Math.round(perRun * SHARE.search)), LS_COLD_TTL_MIN: '55', LS_MAP: 'data/cache/ls-map.json' };
for (const [k, v] of Object.entries(DEFAULTS)) process.env[k] ??= v;
const FORCE = process.argv.includes('--sempre');
const DRY = process.env.DRY_RUN === '1'; // prepara i file senza pubblicarli
const BLOCK_MINUTES = 60;
const QUOTE_MAX_AGE = 3 * 3600e3; // quotazioni più vecchie non si passano al calcolo (a borsa chiusa: quelle dall'ultima ora della seduta)

fs.mkdirSync('data/cache', { recursive: true });
const LOG = path.resolve('data/cache/aggiorna-tr.log');
const LOCK = path.resolve('data/cache/aggiorna-tr.lock');
const BLOCK = path.resolve('data/cache/ls-pausa-fino-a.txt');
const FEED = path.resolve('data/cache/ls-feed');
if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, `${LOG}.1`);
const log = (m) => {
  const line = `${new Date().toISOString()} ${m}`;
  fs.appendFileSync(LOG, `${line}\n`);
  if (process.stdout.isTTY || FORCE) console.log(line);
};
const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return d;
  }
};

// A borsa chiusa (fuori da lun–ven 06:00–22:00 UTC) i prezzi non cambiano: basta un giro all'ora
const now = new Date();
const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
const open = now.getUTCDay() >= 1 && now.getUTCDay() <= 5 && minutes >= 6 * 60 && minutes < 22 * 60;
if (!open && now.getUTCMinutes() >= 5 && !FORCE) process.exit(0);
// LS Exchange ha risposto 403 da poco: non si insiste
const pauseUntil = Number(readJson(BLOCK, 0)) || 0;
if (Date.now() < pauseUntil && !FORCE) process.exit(0);
// Un giro alla volta
try {
  if (Date.now() - fs.statSync(LOCK).mtimeMs < 30 * 60e3) {
    log('giro precedente ancora in corso: salto');
    process.exit(0);
  }
} catch {
  /* nessun giro in corso */
}
fs.writeFileSync(LOCK, String(process.pid));

try {
  // codice ed elenchi degli strumenti aggiornati (la cartella dell'attività è una copia dedicata, senza modifiche locali)
  if (process.env.SKIP_PULL !== '1') {
    try {
      execFileSync('git', ['pull', '--ff-only', '--quiet'], { stdio: 'ignore', windowsHide: true });
    } catch (e) {
      log(`git pull non riuscito (${String(e.message).split('\n')[0]}): si usa il codice già presente`);
    }
  }
  // Elenco degli strumenti con prezzi da LS: quello del repository più quelli trovati qui nei giri precedenti
  const mapFile = path.resolve(process.env.LS_MAP);
  const map = { ...readJson('data/ls-map.json', {}), ...readJson(mapFile, {}) };
  fs.writeFileSync(mapFile, JSON.stringify(map));

  const { listInstruments } = await import('../lib/store.js');
  const ls = await import('../lib/ls.js');
  const { peek } = await import('../lib/cache.js');
  const { checkLsListing } = await import('../lib/ls-feed.js');
  const idOf = (sym) => sym.slice(3);
  const all = listInstruments().filter((i) => i.type !== 'crypto' && i.source !== 'radar');
  const main = all.filter((i) => i.priceSymbol).map((i) => i.priceSymbol); // lista principale: classifiche e vademecum
  const tail = all.filter((i) => ls.isLsSymbol(i.symbol)).map((i) => i.symbol); // strumenti importati
  // prima quelli aggiornati da più tempo (o mai)
  const oldestFirst = (list, key) => {
    const at = new Map(list.map((s) => [s, peek(`${key}_${idOf(s)}`)?.at || 0]));
    return [...list].sort((a, b) => at.get(a) - at.get(b));
  };
  // gli strumenti con un segnale in corso (scritti dalla sentinella, scripts/segnali.js) si raccolgono per primi
  const hot = [].concat(readJson('data/cache/segnali-caldi.json', [])).filter((s) => ls.isLsSymbol(s)).slice(0, 200);
  // quelli con un segnale di acquisto (sezioni «in crescita live» dell'app): a borsa aperta si rileggono a ogni giro; dopo la
  // chiusura no, i prezzi sono fermi e le richieste servono a raccogliere le chiusure di tutti gli altri
  const { hotQueue, FAST_MAX } = await import('../lib/sentinella.js');
  const fast = marketOpen ? [].concat(readJson('data/cache/segnali-rapidi.json', [])).filter((s) => ls.isLsSymbol(s)).slice(0, FAST_MAX) : [];
  ls.setHotQuotes(new Set([...main, ...hot, ...fast]));

  // 1) quotazioni: prima la lista principale, poi gli importati
  // con un segnale: prima quelli mai letti o letti da più tempo, e solo se la quotazione è più vecchia di HOT_EVERY, così
  // restano verificati (limite 30 minuti) senza togliere tutte le richieste al resto dell'elenco
  const age = (sym) => Date.now() - (peek(`ls_quote_${idOf(sym)}`)?.at || 0);
  const hotDue = hotQueue(fast, hot, age, { fastEvery: FAST_EVERY, hotEvery: HOT_EVERY });
  // A borsa chiusa le quotazioni si leggono solo nelle due ore dopo la chiusura (22:00 UTC): più tardi, e nel fine settimana,
  // LS Exchange pubblica punti indicativi fermi sul prezzo di chiusura con variazione zero, che prenderebbero il posto della
  // chiusura dell'ultima seduta (successo sabato 5/12/2026: 66 quotazioni di venerdì sostituite).
  const { sessionStart } = await import('../lib/signals.js');
  const quotesNow = marketOpen || Date.now() - (sessionStart() + 16 * 3600e3) < 2 * 3600e3;
  for (const sym of quotesNow ? new Set([...hotDue, ...oldestFirst(main, 'ls_quote'), ...oldestFirst(tail, 'ls_quote')]) : []) {
    if (ls.lsDown() || ls.lsBudgetLeft('quote') <= 0) break;
    await ls.lsQuote(sym).catch(() => null);
  }
  // 2) storici della lista principale (cambiano una volta al giorno)
  for (const sym of oldestFirst(main, 'ls_hist2')) {
    if (ls.lsDown() || ls.lsBudgetLeft('hist') <= 0) break;
    await ls.lsHist(sym).catch(() => null);
  }
  // 2b) storici dei titoli importati (simbolo LS), a rotazione: ai server LS Exchange non li fornisce più, e senza storico lo
  // strumento resta senza previsione. Prima quelli mai raccolti o raccolti da più tempo; uno storico settimanale resta valido
  // per giorni, quindi quelli raccolti negli ultimi 3 giorni non si richiedono di nuovo (metà del tetto resta al punto 3).
  const TAIL_HIST_DAYS = 3;
  let tailHist = 0;
  const histFloor = Math.floor(ls.lsBudgetLeft('hist') / 2);
  for (const sym of oldestFirst(tail, 'ls_hist2')) {
    if (ls.lsDown() || ls.lsBudgetLeft('hist') <= histFloor) break;
    const at = peek(`ls_hist2_${idOf(sym)}`)?.at || 0;
    if (Date.now() - at < TAIL_HIST_DAYS * 86400e3) break; // l'elenco è ordinato: da qui in poi sono tutti recenti
    if (await ls.lsHist(sym).catch(() => null)) tailHist++;
  }
  // 3) altri strumenti della lista che possono passare ai prezzi di LS (pochi per giro)
  let added = 0;
  for (const it of all.filter((i) => i.isin && !i.priceSymbol && !ls.isLsSymbol(i.symbol))) {
    if (ls.lsDown() || ls.lsBudgetLeft('hist') <= 0 || ls.lsBudgetLeft('search') <= 0) break;
    const r = await checkLsListing(it);
    if (r.id) {
      map[it.isin] = r.id;
      main.push(ls.lsSymbol(r.id));
      added++;
    }
  }
  fs.writeFileSync(mapFile, JSON.stringify(map));

  // 4) file per il calcolo: quotazioni recenti, storici della lista principale, elenco, stato
  fs.mkdirSync(path.join(FEED, 'hist'), { recursive: true });
  const quotes = {};
  for (const sym of [...main, ...tail]) {
    const e = peek(`ls_quote_${idOf(sym)}`);
    if (e && (marketOpen ? Date.now() - e.at < QUOTE_MAX_AGE : ls.trustedClose(e))) quotes[idOf(sym)] = e;
  }
  const mainIds = new Set(main.map(idOf));
  const feedIds = new Set([...mainIds, ...tail.map(idOf)]); // storici pubblicati: lista principale e titoli importati
  let hist = 0;
  for (const id of feedIds) {
    const e = peek(`ls_hist2_${id}`);
    if (!e) continue;
    hist++;
    const f = path.join(FEED, 'hist', `${id}.json`);
    if (!fs.existsSync(f) || fs.statSync(f).mtimeMs < e.at) fs.writeFileSync(f, JSON.stringify(e));
  }
  for (const f of fs.readdirSync(path.join(FEED, 'hist'))) if (!feedIds.has(f.replace(/\.json$/, ''))) fs.rmSync(path.join(FEED, 'hist', f));
  const blocked = ls.lsDown();
  const freshQuotes = Object.values(quotes).filter((e) => Date.now() - e.at < 20 * 60e3).length;
  fs.writeFileSync(path.join(FEED, 'quotes.json'), JSON.stringify(quotes));
  fs.writeFileSync(path.join(FEED, 'map.json'), JSON.stringify(map));
  fs.writeFileSync(path.join(FEED, 'status.json'), JSON.stringify({ generatedAt: new Date().toISOString(), blocked, mapped: mainIds.size, quotes: Object.keys(quotes).length, freshQuotes, hist, requests: ls.lsRequests }));

  // 5) pubblicazione: un solo commit senza storia sul ramo dei dati di LS (il repository non cresce)
  if (!DRY) {
    const env = { ...process.env, GIT_DIR: path.join(ROOT, '.git'), GIT_WORK_TREE: FEED, GIT_INDEX_FILE: path.resolve('data/cache/ls-feed.index') };
    const git = (args, e = process.env) => execFileSync('git', args, { cwd: e === env ? FEED : ROOT, env: e, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    git(['-c', 'core.autocrlf=false', 'add', '-A'], env);
    const commit = git(['commit-tree', git(['write-tree'], env), '-m', 'Dati di LS Exchange raccolti dal PC']);
    git(['push', '--force', '--quiet', 'origin', `${commit}:refs/heads/${process.env.LS_FEED_BRANCH || 'ls-feed'}`]);
    git(['update-ref', 'refs/ls-feed/last', commit]);
    try {
      git(['prune', '--expire=now']); // le versioni precedenti dei dati non restano nella copia locale
    } catch {
      /* pulizia rimandata */
    }
  }
  const r = ls.lsRequests;
  log(`${DRY ? 'prova, niente pubblicato' : 'pubblicato'}: ${freshQuotes} quotazioni di LS Exchange degli ultimi 20 minuti (${Object.keys(quotes).length} entro 3 ore), ${hist} storici${tailHist ? ` (${tailHist} nuovi dei titoli importati)` : ''}, ${mainIds.size} strumenti della lista principale con prezzi da LS${added ? ` (+${added})` : ''}; richieste: ${r.quote} quotazioni, ${r.hist} storici, ${r.search} ricerche`);
  const next = blocked ? Math.min(MAX_PACE, pace * 2) : r.quote + r.hist + r.search >= 50 ? Math.max(MIN_PACE, Math.round(pace * 0.9)) : pace;
  fs.writeFileSync(PACE, JSON.stringify({ intervalMs: next, at: new Date().toISOString() }));
  if (blocked) {
    fs.writeFileSync(BLOCK, String(Date.now() + BLOCK_MINUTES * 60e3));
    log(`LS Exchange ha risposto 403 (protezione del sito): raccolta sospesa per ${BLOCK_MINUTES} minuti, poi una richiesta ogni ${(next / 1000).toFixed(1)} s`);
  }
} catch (e) {
  log(`errore: ${e.stack || e.message}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(LOCK, { force: true });
}
