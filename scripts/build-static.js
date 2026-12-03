// Genera la versione statica per GitHub Pages in _site/:
// interfaccia + dati JSON (strumenti, quotazioni, storici, evidenze) + classifica precalcolata.
// Uso: node scripts/build-static.js   (eseguito da .github/workflows/pages.yml)
import fs from 'node:fs';
import path from 'node:path';
import { universe } from '../lib/store.js';
import { computeSnapshot } from '../lib/snapshot.js';
import { seedFromFeed } from '../lib/ls-feed.js';
import { fileKey, DEFAULT_SETTINGS, BENCHMARK_SYMBOL, CRYPTO_BENCHMARK_SYMBOL } from '../public/js/analyze.js';
import { runBacktest, backtestPayload } from '../public/js/backtest.js';
import { predictCheck, horizonCheck, withCheck } from '../lib/verify.js';
import { horizonsBacktest } from '../lib/horizons-backtest.js';
import { CALIBRATION } from '../public/js/calibration.js';

const OUT = path.resolve(process.env.OUT_DIR || '_site');
const MIN_SUCCESS = 0.5; // sotto questa quota di storici scaricati non si pubblica (meglio i dati vecchi)

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync('public', OUT, { recursive: true });
// Codex Studio: pubblica l'app (modalità browser) nella sottocartella /codex del sito.
try {
  fs.cpSync('codex-studio/public', path.join(OUT, 'codex'), { recursive: true });
  console.log('Codex Studio copiato in _site/codex/');
} catch (e) {
  console.warn('Codex Studio non copiato:', e.message);
}
fs.mkdirSync(path.join(OUT, 'data/history'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'data/outlook'), { recursive: true });
const write = (rel, obj) => fs.writeFileSync(path.join(OUT, rel), JSON.stringify(obj));

// Versione nei nomi dei file: il browser (anche l'app sulla schermata Home) scarica sempre il codice nuovo.
const BUILD = (process.env.GITHUB_SHA || Date.now().toString(36)).slice(0, 10);
const indexFile = path.join(OUT, 'index.html');
fs.writeFileSync(
  indexFile,
  fs
    .readFileSync(indexFile, 'utf8')
    .replace('<html lang="it">', '<html lang="it" data-static>')
    .replace('href="styles.css"', `href="styles.css?v=${BUILD}"`)
    .replace('src="js/app.js"', `src="js/app.js?v=${BUILD}"`),
);
for (const f of fs.readdirSync(path.join(OUT, 'js'))) {
  const file = path.join(OUT, 'js', f);
  const code = fs
    .readFileSync(file, 'utf8')
    .replace(/(from\s+'\.\/[\w-]+\.js)'/g, `$1?v=${BUILD}'`)
    .replace(/new URL\('\.\/worker\.js'/g, `new URL('./worker.js?v=${BUILD}'`);
  fs.writeFileSync(file, code);
}

// prezzi e storici di LS Exchange raccolti dal PC (scripts/aggiorna-tr.js): da qui LS risponde spesso 403
const feed = process.env.MOCK === '1' ? null : seedFromFeed();
if (feed) console.log(`Dati di LS Exchange raccolti dal PC (${feed.ageMin} minuti fa): ${feed.quotes} quotazioni e ${feed.hist} storici nuovi, ${feed.mapped} strumenti con prezzi da LS`);
const histories = [];
const { instruments, quotes, results, ok, key, generatedAt, market, verify } = await computeSnapshot({
  onData(inst, history, fundamentals) {
    histories.push({ instrument: inst, history });
    write(`data/history/${fileKey(inst.symbol)}.json`, history);
    if (fundamentals) write(`data/outlook/${fileKey(inst.symbol)}.json`, fundamentals);
  },
});

write('data/meta.json', { ...universe().meta, repo: process.env.GITHUB_REPOSITORY || process.env.SITE_REPO || null, liveBranch: process.env.LIVE_BRANCH || 'live-data', market, static: true, build: BUILD, mock: process.env.MOCK === '1', generatedAt, verify });
write('data/instruments.json', instruments);
write('data/quotes.json', quotes);
write('data/results.json', { key, results });
write('data/verify.json', verify);
if (verify.status === 'fail' && process.env.ALLOW_VERIFY_FAIL !== '1') {
  console.error('VERIFICA NON SUPERATA: il sito non viene pubblicato (restano i dati precedenti).');
  for (const c of verify.checks) if (c.level === 'fail') console.error(`  ${c.label}: ${c.text}`);
  process.exit(1);
}
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');

// Notizie recenti per le azioni (solo informative, mostrate nelle notifiche del portafoglio)
{
  const { newsFor } = await import('../lib/market.js');
  const stocks = instruments.filter((i) => i.type === 'stock' && results[i.symbol] && !results[i.symbol].error);
  const out = {};
  let k = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (k < stocks.length) {
        const s = stocks[k++];
        const n = await newsFor(s.symbol).catch(() => null);
        if (Array.isArray(n) && n.length) out[s.symbol] = n;
      }
    }),
  );
  write('data/news.json', { generatedAt, news: out });
  console.log(`Notizie: ${Object.keys(out).length} azioni.`);
}

// Backtest: previsioni fatte con i dati di 5 anni fa confrontate con l'esito reale.
const benchmark = histories.find((h) => h.instrument.symbol === BENCHMARK_SYMBOL)?.history;
const cryptoBenchmark = histories.find((h) => h.instrument.symbol === CRYPTO_BENCHMARK_SYMBOL)?.history;
const bt = runBacktest(histories.map((h) => ({ ...h, benchmark, cryptoBenchmark })), DEFAULT_SETTINGS);
let calibration = null;
try {
  calibration = JSON.parse(fs.readFileSync('data/calibration-report.json', 'utf8'));
} catch {
  /* taratura non ancora eseguita */
}
write('data/backtest.json', backtestPayload(bt, { generatedAt, calibration, calibrationInUse: CALIBRATION }));
console.log(`Backtest: ${bt.modes.forward.summary?.n ?? 0} strumenti con almeno 7 anni di storico.`);
// Predittività sul passato tra i controlli pubblicati (un avviso non blocca la pubblicazione)
// Previsioni a 1 e 3 anni: uno strumento ogni quattro, a ogni pubblicazione (lib/horizons-backtest.js)
let horizons = null;
try {
  if (benchmark) horizons = horizonsBacktest(histories, benchmark, { sims: 200, step: 4 });
} catch (e) {
  console.error(`Confronto a 1 e 3 anni non riuscito: ${e.message}`);
}
if (horizons) {
  write('data/backtest-horizons.json', horizons);
  console.log(`Confronto a 1 e 3 anni: ${horizons.forecasts} previsioni su ${horizons.sampled} strumenti.`);
}
const verifyFull = withCheck(withCheck(verify, predictCheck(bt.modes.forward.summary)), horizonCheck(horizons?.report));
if (verifyFull !== verify) {
  write('data/verify.json', verifyFull);
  write('data/meta.json', { ...universe().meta, repo: process.env.GITHUB_REPOSITORY || process.env.SITE_REPO || null, liveBranch: process.env.LIVE_BRANCH || 'live-data', market, static: true, build: BUILD, mock: process.env.MOCK === '1', generatedAt, verify: verifyFull });
  for (const pcheck of verifyFull.checks.filter((c) => c.id.startsWith('predict'))) console.log(`${pcheck.label}: [${pcheck.level}] ${pcheck.text}`);
}

console.log(`Sito generato in ${OUT}: ${ok}/${instruments.length} strumenti con dati, ${Object.keys(quotes).length} quotazioni.`);
if (ok < instruments.filter((i) => i.source !== 'radar').length * MIN_SUCCESS) {
  if (process.env.ALLOW_PARTIAL === '1') {
    // Pubblicazione guidata da Codex Studio: non deve dipendere dai dati di mercato.
    console.warn('Dati di mercato scarsi, ma ALLOW_PARTIAL=1: pubblico comunque (richiesto da Codex Studio).');
  } else {
    console.error('Troppi strumenti senza dati: pubblicazione annullata.');
    process.exit(1);
  }
}
