/**
 * publish-live.mjs
 * Pipeline locale per aggiornare live.json su GitHub Pages:
 * 1. Scarica prezzi TR via WebSocket (aggiorna-tr-live.js)
 * 2. Pusha quotes.json+status.json al ramo ls-feed (letto da live-loop.js)
 * 3. Esegue live-loop.js una volta (calcola snapshot + pusha live-data)
 *
 * Uso: node scripts/publish-live.mjs
 * Task Scheduler: ogni ~5 ore in orario di mercato
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_INDEX = path.join(ROOT, '.git', 'tmp-feed-index');

function git(args, input, extraEnv = {}) {
  return execFileSync('git', args, {
    input,
    encoding: 'utf8',
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
  }).trim();
}

function run(script, extraEnv = {}) {
  const r = spawnSync('node', [script], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  if (r.status !== 0 && r.status !== null) throw new Error(`${script} uscito con status ${r.status}`);
}

// ── Step 1: scarica prezzi TR via WebSocket ────────────────────────────────
console.log('\n[1/3] Scarico prezzi da Trade Republic WebSocket...');
run('scripts/aggiorna-tr-live.js');

// ── Converti quotes.json da ISIN-keyed a LS-ID-keyed (formato seedFromFeed) ─
const quotesPath = path.join(ROOT, 'data', 'cache', 'ls-feed', 'quotes.json');
const statusPath = path.join(ROOT, 'data', 'cache', 'ls-feed', 'status.json');

if (!fs.existsSync(quotesPath)) throw new Error('quotes.json non trovato — aggiorna-tr-live.js fallito?');

{
  const lsMapPath = path.join(ROOT, 'data', 'ls-map.json');
  const lsMap = JSON.parse(fs.readFileSync(lsMapPath, 'utf8'));
  const rawQuotes = JSON.parse(fs.readFileSync(quotesPath, 'utf8'));
  const now = Date.now();
  const converted = {};
  for (const [isin, q] of Object.entries(rawQuotes)) {
    const lsId = lsMap[isin];
    if (!lsId) continue;
    const at = q.timestamp ? Date.parse(q.timestamp) : now;
    converted[String(lsId)] = {
      at: Number.isFinite(at) ? at : now,
      value: {
        priceEur: q.price,
        changePct: typeof q.change_pct === 'number' ? q.change_pct / 100 : 0,
        currency: 'EUR',
        source: 'tr-websocket-live',
      },
    };
  }
  fs.writeFileSync(quotesPath, JSON.stringify(converted));
  const generatedAt = new Date().toISOString();
  fs.writeFileSync(statusPath, JSON.stringify({ generatedAt, quotes: Object.keys(converted).length }));
  console.log(`Convertiti ${Object.keys(converted).length} prezzi in formato LS-ID`);
}

// ── Step 2: aggiorna ramo ls-feed su GitHub ────────────────────────────────
console.log('\n[2/3] Aggiorno ramo ls-feed su GitHub...');
const FEED = 'ls-feed';

// Fetch ramo attuale per usarlo come base
git(['fetch', '--quiet', '--depth=1', 'origin', FEED]);
const baseRef = git(['rev-parse', 'FETCH_HEAD']);

// Hash i file aggiornati
const quotesBlob = git(['hash-object', '-w', quotesPath]);
const statusBlob = git(['hash-object', '-w', statusPath]);

// Usa un index temporaneo per non toccare lo stato del branch corrente
const feedEnv = { GIT_INDEX_FILE: TMP_INDEX };
try {
  git(['read-tree', baseRef], undefined, feedEnv);
  git(['update-index', '--cacheinfo', `100644,${quotesBlob},quotes.json`], undefined, feedEnv);
  git(['update-index', '--cacheinfo', `100644,${statusBlob},status.json`], undefined, feedEnv);
  const newTree = git(['write-tree'], undefined, feedEnv);
  const newCommit = git(
    ['commit-tree', newTree, '-p', baseRef, '-m', `Prezzi TR ${new Date().toISOString().slice(0, 16)}`],
    '',
    {
      ...feedEnv,
      GIT_AUTHOR_NAME: 'github-actions[bot]',
      GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
      GIT_COMMITTER_NAME: 'github-actions[bot]',
      GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
    }
  );
  git(['push', '--quiet', 'origin', `${newCommit}:refs/heads/${FEED}`]);
  console.log(`ls-feed aggiornato: ${newCommit.slice(0, 8)}`);
} finally {
  try { fs.unlinkSync(TMP_INDEX); } catch { /* ok */ }
}

// ── Step 3: live-loop.js — calcola snapshot e pusha live-data ─────────────
console.log('\n[3/3] Calcolo snapshot e pubblica live.json...');
const loopEnv = {
  DRY_RUN: '0',
  LIVE_MINUTES: '110',
  INTERVAL_MINUTES: '999',
  FIRST_CYCLE_MINUTES: '90',
  MAX_CYCLE_MINUTES: '30',
  GIT_AUTHOR_NAME: 'github-actions[bot]',
  GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'github-actions[bot]',
  GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
};
run('scripts/live-loop.js', loopEnv);
console.log('\nPublish completato.');
