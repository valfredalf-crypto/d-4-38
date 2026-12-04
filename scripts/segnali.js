// Segnali sul telefono (attività pianificata di Windows, ogni 15 minuti): legge i dati live pubblicati (prezzi di LS Exchange
// raccolti dal PC da scripts/aggiorna-tr.js, previsioni calcolate sui server), applica le regole di lib/signals.js e spedisce
// una notifica push all'app «TR Segnali» per ogni nuovo segnale di acquisto o di vendita.
// Non fa richieste a LS Exchange (nessun rischio di blocco) e non accede al conto Trade Republic: solo dati pubblici.
// Uso:
//   node scripts/segnali.js                  un giro: valuta e notifica
//   node scripts/segnali.js --chiavi         crea le chiavi delle notifiche (se mancano) e scrive la pubblica nell'app
//   node scripts/segnali.js --iscrivi <cod>  registra il telefono con il codice mostrato dall'app
//   node scripts/segnali.js --prova          spedisce una notifica di prova ai telefoni registrati
//   node scripts/segnali.js --adesso         spedisce subito la situazione attuale (compra, vendi, prezzo sconveniente)
//   node scripts/segnali.js --elenco         mostra i candidati di adesso senza spedire nulla
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { guard } from '../lib/guardiano.js';
import { generateVapidKeys, sendPush } from '../lib/webpush.js';
import { signalView, evaluateSignals, buyMessages, sellMessage, sellListMessages, liveBoard, SIG } from '../lib/signals.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const REPO = process.env.SITE_REPO || 'valfredalf-crypto/d-4-38';
const SITE = process.env.SITE_URL || `https://${REPO.split('/')[0]}.github.io/${REPO.split('/')[1]}`;
const LIVE = `https://raw.githubusercontent.com/${REPO}/${process.env.LIVE_BRANCH || 'live-data'}/live.json`;
const CACHE = path.resolve('data/cache');
const KEYS = path.join(CACHE, 'push-vapid.json');
const SUBS = path.join(CACHE, 'push-iscritti.json');
const STATE = path.join(CACHE, 'segnali-stato.json');
const WATCH = path.join(CACHE, 'segnali-osservati.json'); // ["ISIN o simbolo", …] scelti dall'utente
const INST = path.join(CACHE, 'segnali-strumenti.json');
const LOG = path.join(CACHE, 'segnali.log');
const GUARDSTATE = path.join(CACHE, 'guardiano-stato.json');
const LIVE_REF = process.env.SITE_BRANCH || 'claude/trade-republic-monte-carlo-app-ysf7po';
const PUBLIC_KEY =path.resolve('public/segnali/chiave.json');
const MAX_DATA_AGE = 3 * 3600e3; // con dati più vecchi non si segnala nulla

fs.mkdirSync(CACHE, { recursive: true });
if (fs.existsSync(LOG) && fs.statSync(LOG).size > 1e6) fs.renameSync(LOG, `${LOG}.1`);
const log = (m) => {
  const line = `${new Date().toISOString()} ${m}`;
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
};
const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return d;
  }
};
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v));
const getJson = async (url) => {
  const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
};

async function notifyAll(messages) {
  const keys = readJson(KEYS, null);
  let subs = readJson(SUBS, []);
  if (!keys || !subs.length) return { sent: 0, failed: 0, phones: subs.length, missing: !keys ? 'chiavi' : 'telefoni' };
  let sent = 0;
  let failed = 0;
  for (const m of messages) {
    for (const s of [...subs]) {
      try {
        const r = await sendPush(s, { ...m, at: Date.now(), url: `${SITE}/segnali/` }, keys, { subject: `${SITE}/` });
        if (r.ok) sent++;
        else {
          failed++;
          log(`notifica rifiutata (HTTP ${r.status}) da ${new URL(s.endpoint).host}`);
          if (r.gone) subs = subs.filter((x) => x.endpoint !== s.endpoint); // iscrizione scaduta: il telefono va registrato di nuovo
        }
      } catch (e) {
        failed++;
        log(`notifica non spedita: ${String(e.message).split('\n')[0]}`);
      }
    }
  }
  writeJson(SUBS, subs);
  return { sent, failed, phones: subs.length };
}

async function instruments() {
  const cached = readJson(INST, null);
  if (cached && Date.now() - cached.at < 12 * 3600e3) return cached.list;
  try {
    const raw = await getJson(`${SITE}/data/instruments.json`);
    const list = (Array.isArray(raw) ? raw : raw.instruments || []).map((i) => ({ symbol: i.symbol, isin: i.isin, name: i.name, type: i.type, leveraged: !!i.leveraged }));
    writeJson(INST, { at: Date.now(), list });
    return list;
  } catch (e) {
    if (cached) return cached.list; // l'elenco di prima va ancora bene
    throw e;
  }
}

async function views() {
  const [live, list] = await Promise.all([getJson(LIVE), instruments()]);
  const out = [];
  for (const i of list) {
    const q = live.quotes?.[i.symbol];
    const r = live.results?.[i.symbol];
    if (q && r && !r.error) out.push(signalView(i, q, r));
  }
  return { live, views: out };
}

const gh = (...args) => execFileSync('gh', [...args, '-R', REPO], { encoding: 'utf8', timeout: 60e3 });

async function watchLive(generatedAt) {
  let runs = null;
  try {
    runs = JSON.parse(gh('run', 'list', '--workflow', 'live.yml', '--limit', '15', '--json', 'databaseId,status,startedAt')).map((r) => ({ ...r, id: r.databaseId }));
  } catch (e) {
    log(`flussi di GitHub non leggibili: ${String(e.message).split('\n')[0]}`);
  }
  const g = guard(generatedAt, runs, readJson(GUARDSTATE, {}));
  try {
    for (const id of g.cancel) gh('run', 'cancel', String(id));
    if (g.dispatch) gh('workflow', 'run', 'live.yml', '--ref', LIVE_REF);
    if (g.cancel.length || g.dispatch) log(`guardiano: annullati ${g.cancel.length} flussi bloccati${g.dispatch ? ', avviato un nuovo flusso «Dati live»' : ''}`);
  } catch (e) {
    log(`guardiano: riavvio non riuscito: ${String(e.message).split('\n')[0]}`);
  }
  if (g.message && !(await notifyAll([g.message])).sent) return; // avviso non arrivato: si riprova al prossimo giro
  writeJson(GUARDSTATE, g.state);
}

// «Suggerimenti live» dell'app: un file piccolo su un ramo a sé (un solo commit, senza storia), rifatto a ogni nuovo dato
function publishBoard(live, vs) {
  const done = path.join(CACHE, 'segnali-quadro.json');
  if (readJson(done, {}).data === live.generatedAt) return;
  const env = { ...process.env, GIT_AUTHOR_NAME: 'TR Segnali', GIT_AUTHOR_EMAIL: 'segnali@users.noreply.github.com', GIT_COMMITTER_NAME: 'TR Segnali', GIT_COMMITTER_EMAIL: 'segnali@users.noreply.github.com', GIT_TERMINAL_PROMPT: '0' };
  const git = (args, input) => execFileSync('git', args, { input, encoding: 'utf8', env, timeout: 90e3 }).trim();
  try {
    const blob = git(['hash-object', '-w', '--stdin'], JSON.stringify({ generatedAt: live.generatedAt, ...liveBoard(vs) }));
    const tree = git(['mktree'], `100644 blob ${blob}\tsegnali.json\n`);
    git(['push', '--force', '--quiet', 'origin', `${git(['commit-tree', tree, '-m', 'Suggerimenti live'], '')}:refs/heads/segnali-data`]);
    writeJson(done, { data: live.generatedAt });
  } catch (e) {
    log(`suggerimenti live non pubblicati: ${String(e.message).split('\n')[0]}`);
  }
}

const arg = (name) => process.argv.includes(name);
try {
  if (arg('--chiavi')) {
    let keys = readJson(KEYS, null);
    if (!keys) {
      keys = generateVapidKeys();
      writeJson(KEYS, keys);
    }
    fs.mkdirSync(path.dirname(PUBLIC_KEY), { recursive: true });
    fs.writeFileSync(PUBLIC_KEY, `${JSON.stringify({ publicKey: keys.publicKey })}\n`);
    console.log(`chiave pubblica scritta in ${path.relative(ROOT, PUBLIC_KEY)}`);
  } else if (arg('--iscrivi')) {
    const code = process.argv[process.argv.indexOf('--iscrivi') + 1] || '';
    const sub = JSON.parse(Buffer.from(code.trim(), 'base64url').toString('utf8'));
    if (!/^https:\/\//.test(sub.endpoint || '') || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('codice non valido');
    const subs = readJson(SUBS, []).filter((x) => x.endpoint !== sub.endpoint);
    subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
    writeJson(SUBS, subs);
    log(`telefono registrato (${new URL(sub.endpoint).host}); telefoni registrati: ${subs.length}`);
  } else if (arg('--prova')) {
    const r = await notifyAll([{ kind: 'test', tag: 'prova', title: '✅ TR Segnali attivo', body: 'Le notifiche funzionano: riceverai qui i segnali di acquisto e di vendita.' }]);
    log(`prova: ${r.sent} spedite, ${r.failed} non riuscite, telefoni ${r.phones}${r.missing ? ` (mancano: ${r.missing})` : ''}`);
  } else {
    const { live, views: vs } = await views();
    if (!arg('--elenco')) {
      publishBoard(live, vs);
      await watchLive(live.generatedAt);
    }
    const age = Date.now() - Date.parse(live.generatedAt);
    const state = readJson(STATE, {});
    if (arg('--elenco')) {
      const { candidates } = evaluateSignals(vs, {}, { watchlist: readJson(WATCH, []) });
      console.log(`dati del ${live.generatedAt}; ${vs.length} strumenti; candidati all'acquisto: ${candidates.length}`);
      for (const [k, v] of candidates.slice(0, 15).entries()) console.log(`${k + 1}. ${v.name} (${v.isin || v.symbol}) netto 5 anni ${(v.net * 100).toFixed(1)}% · 1 mese ${(v.hM * 100).toFixed(1)}% · 3 mesi ${(v.hM3 * 100).toFixed(1)}% · atteso ${(v.expected * 100).toFixed(1)}%/anno`);
    } else if (arg('--adesso')) {
      // situazione di adesso, subito: stessi criteri senza attendere la conferma, e memorizzata per non ripeterla
      const r = evaluateSignals(vs, {}, { watchlist: readJson(WATCH, []), t: { ...SIG, confirm: 1 } });
      const sent = await notifyAll([...buyMessages(r.buys), ...r.sells.map((v) => sellMessage(v)), ...sellListMessages(r.falls, 'fall'), ...sellListMessages(r.pricey, 'pricey')]);
      if (sent.sent > 0) {
        const merged = { ...state, track: { ...r.state.track, ...state.track } };
        for (const k of ['buy', 'watch', 'fall', 'rich']) merged[k] = { ...state[k], ...r.state[k] };
        writeJson(STATE, merged);
      }
      log(`situazione di adesso: ${r.buys.length} compra, ${r.falls.length + r.sells.length} vendi, ${r.pricey.length} a prezzo sconveniente; notifiche ${sent.sent} spedite, ${sent.failed} non riuscite`);
    } else if (!readJson(SUBS, []).length) log('nessun telefono registrato: nessuna valutazione (i segnali partono dalla registrazione in poi)');
    else if (!(age < MAX_DATA_AGE)) log(`dati live fermi al ${live.generatedAt}: nessuna valutazione`);
    else if (state.data === live.generatedAt) log('dati live invariati dal giro precedente: nessuna valutazione');
    else {
      const r = evaluateSignals(vs, state, { watchlist: readJson(WATCH, []) });
      const messages = [...buyMessages(r.buys), ...r.sells.map((v) => sellMessage(v)), ...sellListMessages(r.falls, 'fall'), ...sellListMessages(r.pricey, 'pricey')];
      const sent = messages.length ? await notifyAll(messages) : { sent: 0, failed: 0, phones: readJson(SUBS, []).length };
      // se nessuna notifica è arrivata a destinazione il giro non conta: al prossimo si riprova con gli stessi segnali
      if (!messages.length || sent.sent > 0) writeJson(STATE, { ...r.state, data: live.generatedAt, at: Date.now() });
      log(`dati ${live.generatedAt}: ${vs.length} strumenti, ${r.candidates.length} candidati all'acquisto, nuovi segnali ${r.buys.length} compra${r.buys.length ? ` (${r.buys.map((v) => v.name).join(', ')})` : ''} e ${r.sells.length + r.falls.length} vendi${r.sells.length + r.falls.length ? ` (${[...r.sells, ...r.falls].map((v) => v.name).join(', ')})` : ''}, ${r.pricey.length} a prezzo sconveniente; notifiche ${sent.sent} spedite, ${sent.failed} non riuscite, telefoni ${sent.phones}`);
    }
  }
} catch (e) {
  log(`errore: ${String(e.message).split('\n')[0]}`);
  process.exitCode = 1;
}
