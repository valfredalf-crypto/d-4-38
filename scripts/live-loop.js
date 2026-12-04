// Aggiornamenti "live" per la versione online: ricalcola quotazioni e previsioni di tutti gli strumenti
// e le pubblica come live.json sul ramo `live-data` (letto dall'app via raw.githubusercontent.com).
// In orario di borsa ripete ogni INTERVAL minuti fino a LIVE_MINUTES; fuori orario fa un solo giro.
// Uso: node scripts/live-loop.js   (eseguito da .github/workflows/live.yml)
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { computeSnapshot } from '../lib/snapshot.js';
import { lsRequests } from '../lib/ls.js';
import { seedFromFeed } from '../lib/ls-feed.js';

const INTERVAL = Number(process.env.INTERVAL_MINUTES || 5) * 60e3;
const DEADLINE = Date.now() + Number(process.env.LIVE_MINUTES || 330) * 60e3;
const BRANCH = process.env.LIVE_BRANCH || 'live-data';
const DRY = process.env.DRY_RUN === '1'; // scrive solo il file locale, senza push
// Protezioni: un giro non può durare più di MAX_CYCLE (richiesta bloccata) e il processo non può superare MAX_RSS di memoria;
// in entrambi i casi il job si chiude e riparte pulito, così i dati non restano fermi.
const MAX_CYCLE = Number(process.env.MAX_CYCLE_MINUTES || 25) * 60e3;
// Il primo giro di un job parte da dati salvati che possono essere vecchi e ha molto da recuperare: gli si dà più tempo,
// altrimenti verrebbe interrotto ogni volta prima di pubblicare e i dati resterebbero fermi (successo il 4/12/2026).
const FIRST_CYCLE = Math.max(MAX_CYCLE, Number(process.env.FIRST_CYCLE_MINUTES || 90) * 60e3);
const MAX_RSS = Number(process.env.MAX_RSS_MB || 5000) * 1024 * 1024;

// Lun–ven, 06:00–22:00 UTC: copre Xetra/LS Exchange (8–23 ora italiana) e Wall Street.
export function isMarketHours(d = new Date()) {
  const day = d.getUTCDay();
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  return day >= 1 && day <= 5 && minutes >= 6 * 60 && minutes < 22 * 60;
}

const git = (args, input) => execFileSync('git', args, { input, encoding: 'utf8' }).trim();

// Un solo commit (senza storia) sul ramo dati: il repository non cresce a ogni aggiornamento.
function publish(json) {
  const blob = git(['hash-object', '-w', '--stdin'], json);
  const tree = git(['mktree'], `100644 blob ${blob}\tlive.json\n`);
  const commit = git(['commit-tree', tree, '-m', 'Dati live'], '');
  git(['push', '--force', '--quiet', 'origin', `${commit}:refs/heads/${BRANCH}`]);
}

// Liste strumenti aggiornate (import, ISIN aggiunti, selezione settimanale) senza riavviare il job.
function refreshLists() {
  const ref = process.env.GITHUB_REF_NAME;
  if (DRY || !ref) return;
  try {
    git(['fetch', '--quiet', '--depth=1', 'origin', ref]);
    git(['checkout', 'FETCH_HEAD', '--', 'data/universe.json', 'data/extra-instruments.json', 'data/imported-instruments.json']);
  } catch (e) {
    console.error(`Liste non aggiornate: ${e.message.split('\n')[0]}`);
  }
}

async function once() {
  const t0 = Date.now();
  refreshLists();
  // prezzi e storici di LS Exchange raccolti dal PC (scripts/aggiorna-tr.js): da qui LS risponde spesso 403
  const feed = seedFromFeed();
  if (feed) console.log(`Dati di LS Exchange raccolti dal PC (${feed.ageMin} minuti fa): ${feed.quotes} quotazioni e ${feed.hist} storici nuovi, ${feed.mapped} strumenti con prezzi da LS`);
  const snap = await computeSnapshot();
  if (snap.verify?.status === 'fail') {
    console.error(`${snap.generatedAt}: VERIFICA NON SUPERATA, aggiornamento non pubblicato (restano i dati precedenti)`);
    return;
  }
  const json = JSON.stringify({ generatedAt: snap.generatedAt, key: snap.key, market: snap.market, verify: snap.verify, quotes: snap.quotes, results: snap.results });
  fs.writeFileSync(process.env.LIVE_FILE || 'live.json', json);
  if (!DRY) publish(json);
  console.log(`${snap.generatedAt}: verifica ${snap.verify?.status}, ${snap.ok}/${snap.instruments.length} previsioni, ${Object.keys(snap.quotes).length} quotazioni, ${Math.round(json.length / 1024)} KB, ${((Date.now() - t0) / 1000).toFixed(0)} s, memoria ${Math.round(process.memoryUsage().rss / 1048576)} MB, richieste a LS Exchange: ${lsRequests.quote} quotazioni, ${lsRequests.hist} storici`);
}

// (confronto tramite pathToFileURL: vale anche su Windows, dove il percorso non comincia con «/»)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.env.GIT_AUTHOR_NAME ||= 'github-actions[bot]';
  process.env.GIT_AUTHOR_EMAIL ||= '41898282+github-actions[bot]@users.noreply.github.com';
  process.env.GIT_COMMITTER_NAME ||= process.env.GIT_AUTHOR_NAME;
  process.env.GIT_COMMITTER_EMAIL ||= process.env.GIT_AUTHOR_EMAIL;
  let restart = false;
  const finish = () => {
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `restart=${restart}\n`);
  };
  for (let cycle = 0; ; cycle++) {
    const start = Date.now();
    const limit = cycle === 0 ? FIRST_CYCLE : MAX_CYCLE;
    let timer;
    const stuck = new Promise((r) => {
      timer = setTimeout(() => r('stuck'), limit);
    });
    const outcome = await Promise.race([once().catch((e) => console.error(`Aggiornamento fallito: ${e.message}`)), stuck]);
    clearTimeout(timer);
    const rss = process.memoryUsage().rss;
    if (outcome === 'stuck' || rss > MAX_RSS) {
      console.error(outcome === 'stuck' ? `Giro bloccato da oltre ${limit / 60e3} minuti: il job riparte` : `Memoria a ${Math.round(rss / 1048576)} MB: il job riparte`);
      restart = true;
      finish();
      process.exit(0);
    }
    if (!isMarketHours()) break; // fuori orario basta un giro (i prezzi non cambiano)
    if (Date.now() + INTERVAL > DEADLINE) {
      restart = true; // tempo massimo del job quasi esaurito: il workflow si rilancia
      break;
    }
    await new Promise((r) => setTimeout(r, Math.max(0, INTERVAL - (Date.now() - start))));
  }
  finish();
}
