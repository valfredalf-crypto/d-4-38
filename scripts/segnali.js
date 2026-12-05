// Segnali sul telefono (attività pianificata di Windows, ogni 15 minuti): legge i dati live pubblicati (prezzi di LS Exchange
// raccolti dal PC da scripts/aggiorna-tr.js, previsioni calcolate sui server), applica le regole di lib/signals.js e spedisce
// una notifica push all'app «TR Segnali» per ogni nuovo segnale di acquisto o di vendita.
// Non fa richieste a LS Exchange (nessun rischio di blocco) e non accede al conto Trade Republic: solo dati pubblici.
// Uso:
//   node scripts/segnali.js                  un giro: valuta e notifica
//   node scripts/segnali.js --sempre         sentinella: resta attivo, controlla ogni 30 secondi e notifica subito
//   node scripts/segnali.js --chiavi         crea le chiavi delle notifiche (se mancano) e scrive la pubblica nell'app
//   node scripts/segnali.js --iscrivi <cod>  registra il telefono con il codice mostrato dall'app
//   node scripts/segnali.js --prova          spedisce una notifica di prova ai telefoni registrati
//   node scripts/segnali.js --adesso         spedisce subito la situazione attuale (compra, vendi, prezzo sconveniente)
//   node scripts/segnali.js --elenco         mostra i candidati di adesso senza spedire nulla
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { guard } from '../lib/guardiano.js';
import { lsIdOf, freshQuotes, overlay, fastList } from '../lib/sentinella.js';
import { generateVapidKeys, sendPush } from '../lib/webpush.js';
import { signalView, evaluateLive, liveMessages, liveBoard, ranked, GROUPS, SECTIONS, DATA_LABELS, RULES_TEXT, nextSession, sessionStart, noteNotified, notifiedBoard, LIVE as RULES } from '../lib/signals.js';
import { evaluatePortfolio } from '../lib/portfolio-signals.js';
import { parseShotText, shotIndex, matchShotName, sureMatch } from '../public/js/portfolio-shot.js';
import { isMarketHours } from './live-loop.js';
import { trustedClose } from '../lib/ls.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const REPO = process.env.SITE_REPO || 'valfredalf-crypto/d-4-38';
const SITE = process.env.SITE_URL || `https://${REPO.split('/')[0]}.github.io/${REPO.split('/')[1]}`;
const LIVE_BRANCH = process.env.LIVE_BRANCH || 'live-data';
const LIVE = `https://raw.githubusercontent.com/${REPO}/${LIVE_BRANCH}/live.json`;
const CACHE = path.resolve('data/cache');
const KEYS = path.join(CACHE, 'push-vapid.json');
const SUBS = path.join(CACHE, 'push-iscritti.json');
const STATE = path.join(CACHE, 'segnali-stato.json');
const WATCH = path.join(CACHE, 'segnali-osservati.json'); // ["ISIN o simbolo", …] scelti dall'utente
const INST = path.join(CACHE, 'segnali-strumenti.json');
const NOTIFIED = path.join(CACHE, 'segnali-notificati.json'); // strumenti interessati dalle notifiche degli ultimi giorni
const PF_FILE = path.join(CACHE, 'portafoglio.json'); // portafoglio dell'utente (scritto dall'app)
const PF_STATE = path.join(CACHE, 'segnali-portafoglio-stato.json'); // stato notifiche portfolio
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
        // La notifica resta in consegna fino all'inizio della prossima seduta di borsa; una più recente sullo stesso strumento
        // (stesso argomento) prende il posto di quella non ancora consegnata.
        const ttl = Math.max(3600, Math.round((nextSession() - Date.now()) / 1000));
        // argomento sempre di 24 caratteri base64url: Apple rifiuta (HTTP 400) quelli che non sono base64 valido
        const topic = createHash('sha256').update(m.symbol ? `s-${m.symbol}` : String(m.tag || m.title)).digest('base64url').slice(0, 24);
        const r = await sendPush(s, { ...m, at: Date.now(), url: `${SITE}/segnali/` }, keys, { subject: `${SITE}/`, ttl, topic });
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
  if (cached && cached.v === 2 && Date.now() - cached.at < 12 * 3600e3) return cached.list;
  try {
    const raw = await getJson(`${SITE}/data/instruments.json`);
    const list = (Array.isArray(raw) ? raw : raw.instruments || []).map((i) => ({ symbol: i.symbol, isin: i.isin, name: i.name, type: i.type, leveraged: !!i.leveraged, priceSymbol: i.priceSymbol }));
    writeJson(INST, { v: 2, at: Date.now(), list });
    return list;
  } catch (e) {
    if (cached) return cached.list; // l'elenco di prima va ancora bene
    throw e;
  }
}

// Versione del codice: entra nell'impronta del quadro, così dopo un aggiornamento delle regole il quadro viene sempre ripubblicato
let CODE = '';
try {
  CODE = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();
} catch {
  /* senza git: impronta senza versione */
}

// Valori di tutti gli strumenti: dati pubblicati, corretti con le quotazioni di LS Exchange raccolte sul PC dopo la pubblicazione
async function buildViews(live) {
  const list = await instruments();
  const map = { ...readJson('data/ls-map.json', {}), ...readJson(path.join(CACHE, 'ls-map.json'), {}) };
  // A borsa chiusa vale la fotografia della chiusura dell'ultima seduta (22:00 UTC): prezzi letti nell'ultima mezz'ora o dopo,
  // su scambi di quel giorno. Così elenchi e sezioni restano pieni fino alla seduta successiva invece di svuotarsi (5/12/2026).
  const open = isMarketHours();
  const session = sessionStart();
  const closedAt = open ? null : session + 16 * 3600e3;
  const since = (closedAt ?? Date.now()) - RULES.verifyMin * 60e3;
  const today = new Date(session).toISOString().slice(0, 10);
  const fresh = freshQuotes(CACHE, Math.min(since, session)); // a borsa chiusa anche le chiusure ricostruite più tardi
  let checked = 0;
  const out = [];
  const ids = new Map();
  let updated = 0;
  let newest = 0;
  for (const i of list) {
    const q = live.quotes?.[i.symbol];
    const r = live.results?.[i.symbol];
    if (!q || !r || r.error) continue;
    const id = lsIdOf(i, map);
    let v = signalView(i, q, r);
    if (id) {
      ids.set(i.symbol, id);
      const e = fresh.get(id);
      // Prezzo letto su LS Exchange negli ultimi minuti (a borsa chiusa: alla chiusura), su uno scambio della seduta: lo
      // strumento può dare segnali, e prezzo e variazione mostrati sono SEMPRE quelli di LS, mai quelli pubblicati da altre fonti
      const sure = open ? e?.at >= since : trustedClose(e);
      const u = overlay(v, e, { liveAt: Date.parse(live.generatedAt), day: today, force: sure });
      if (u !== v) {
        v = u;
        updated++;
        newest = Math.max(newest, e.at);
        if (sure) {
          v = { ...v, checked: e.at };
          checked++;
        }
      }
    }
    out.push(v);
  }
  return { views: out, ids, updated, checked, open, c: { ...RULES, since, closedAt }, stamp: `${CODE}|${live.generatedAt}|${updated}|${newest}|${checked}` };
}

// Gli strumenti con un segnale passano in testa alla raccolta dei prezzi sul PC (stesso numero di richieste, ordine diverso)
function writeHot(vs, ids, state, watchlist, notified = {}, open = true) {
  const watched = new Set(watchlist);
  // Candidati dai dati pubblicati (senza la verifica), in ordine di precedenza: ETF da comprare, azioni da comprare, strumenti
  // sotto osservazione, i primi 15 di ogni gruppo di vendita, poi gli strumenti notificati negli ultimi giorni (restano nelle sezioni live con la data della verifica) e gli ultimi 30 già segnalati.
  // Il 4/12/2026 gli strumenti già segnalati stavano in testa e riempivano l'elenco: gli ETF non venivano mai verificati.
  const buys = { etf: [], stock: [] };
  const sells = [];
  for (const [key, g] of Object.entries(GROUPS)) {
    const r = ranked(vs, key);
    if (g.side === 'buy') for (const type of ['etf', 'stock']) buys[type].push(...r[type]);
    else sells.push(...r.etf.slice(0, 15), ...r.stock.slice(0, 15));
  }
  const tracked = Object.entries(state.track || {}).sort((a, b) => b[1].at - a[1].at).slice(0, 30).map(([sym]) => sym);
  const syms = [...[...buys.etf, ...buys.stock].map((v) => v.symbol), ...vs.filter((v) => watched.has(v.symbol) || watched.has(v.isin)).map((v) => v.symbol), ...sells.map((v) => v.symbol), ...Object.entries(notified).sort((a, b) => b[1].last - a[1].last).map(([sym]) => sym), ...tracked];
  // Strumenti con un segnale di acquisto: a borsa aperta il raccoglitore li rilegge a ogni giro (5 minuti), prima quelli che
  // entrano nelle sezioni «in crescita live» dell'app (rialzo di oggi almeno RULES.sectionDay). Ognuno costa tre letture ogni
  // 15 minuti invece di una: l'elenco si accorcia di due posti per ciascuno, così le richieste a LS Exchange restano le stesse.
  const inSection = (v) => v.day >= RULES.sectionDay;
  const first = (list) => [...list.filter(inSection), ...list.filter((v) => !inSection(v))].map((v) => ids.get(v.symbol)).filter(Boolean);
  const fast = open ? fastList(first(buys.etf), first(buys.stock)) : [];
  const hot = [...new Set([...fast, ...syms.map((s) => ids.get(s)).filter(Boolean)])].slice(0, 200 - 2 * fast.length);
  writeJson(path.join(CACHE, 'segnali-caldi.json'), hot.map((id) => `LS:${id}`));
  writeJson(path.join(CACHE, 'segnali-rapidi.json'), fast.map((id) => `LS:${id}`));
  return Math.max(0, hot.length - vs.filter((v) => v.checked && hot.includes(ids.get(v.symbol))).length);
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

// La pagina nuova legge `sections`, `labels`, `rules` e `lists`. Transizione: finché sul sito c'è la pagina di prima (la
// pubblicazione richiede più di mezz'ora) restano anche i nomi che leggeva, con il perché scritto accanto all'ISIN.
async function oldPageOnline() {
  const f = path.join(CACHE, 'segnali-pagina.json');
  let at = readJson(f, {}).at;
  if (!at) {
    const html = await fetch(`${SITE}/segnali/?t=${Date.now()}`, { signal: AbortSignal.timeout(20e3) }).then((r) => r.text()).catch(() => '');
    if (!html.includes('b.lists')) return true;
    writeJson(f, { at: (at = Date.now()) });
  }
  return Date.now() - at < 30 * 60e3; // i telefoni con la pagina di prima ancora aperta
}
async function boardFile(live, vs, c, waiting, notified = {}) {
  const lists = { ...liveBoard(vs, undefined, c), notified: notifiedBoard(vs, notified, c) };
  const sections = [...SECTIONS, { key: 'notified', cls: '', icon: '🔔', label: 'interessati dalle notifiche live degli ultimi 3 giorni, con lo stato di adesso' }];
  const closed = c.closedAt ? new Date(c.closedAt).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Rome' }) : null;
  const rules = [...RULES_TEXT, closed ? `Borsa chiusa: questi sono gli elenchi alla chiusura della seduta di ${closed}, con i prezzi di LS Exchange letti alla chiusura. Restano fino all'apertura della prossima seduta, poi tornano ad aggiornarsi.` : `In attesa della verifica del prezzo su LS Exchange: ${waiting} strumenti (di norma entro 15 minuti).`];
  const file = { generatedAt: live.generatedAt, checkedAt: new Date().toISOString(), sections, labels: DATA_LABELS, rules, lists };
  if (!(await oldPageOnline())) return file;
  const old = (v) => ({ ...v, why: undefined, data: undefined, isin: `${v.isin || v.symbol} · ${v.why.join(' · ')}` });
  const legacy = Object.fromEntries(Object.entries(lists).map(([k, g]) => [k, { stock: g.stock.map(old), etf: g.etf.map(old), count: g.count }]));
  const both = (a, b, type) => [...a[type], ...b[type].filter((v) => !a[type].some((x) => x.symbol === v.symbol))];
  const join = (a, b) => ({ stock: both(a, b, 'stock'), etf: both(a, b, 'etf') });
  return { ...file, ...legacy, buy: join(legacy.surge, legacy.steady), sell: join(legacy.fall, legacy.expected) };
}

// «Suggerimenti live» dell'app: un file piccolo su un ramo a sé (un solo commit, senza storia), rifatto a ogni nuovo dato
async function publishBoard(live, vs, stamp, c, waiting, notified) {
  if (!readJson(SUBS, []).length) return; // pubblica solo il PC con i telefoni registrati, non le copie di prova
  const done = path.join(CACHE, 'segnali-quadro.json');
  if (readJson(done, {}).data === stamp) return;
  const env = { ...process.env, GIT_AUTHOR_NAME: 'TR Segnali', GIT_AUTHOR_EMAIL: 'segnali@users.noreply.github.com', GIT_COMMITTER_NAME: 'TR Segnali', GIT_COMMITTER_EMAIL: 'segnali@users.noreply.github.com', GIT_TERMINAL_PROMPT: '0' };
  const git = (args, input) => execFileSync('git', args, { input, encoding: 'utf8', env, timeout: 90e3 }).trim();
  try {
    const blob = git(['hash-object', '-w', '--stdin'], JSON.stringify(await boardFile(live, vs, c, waiting, notified)));
    const tree = git(['mktree'], `100644 blob ${blob}\tsegnali.json\n`);
    git(['push', '--force', '--quiet', 'origin', `${git(['commit-tree', tree, '-m', 'Suggerimenti live'], '')}:refs/heads/segnali-data`]);
    writeJson(done, { data: stamp });
  } catch (e) {
    log(`suggerimenti live non pubblicati: ${String(e.message).split('\n')[0]}`);
  }
}

const arg = (name) => process.argv.includes(name);
const KNOWN = ['--sempre', '--chiavi', '--iscrivi', '--prova', '--elenco', '--adesso', '--portafoglio'];
const unknown = process.argv.slice(2).filter((a) => a.startsWith('--') && !KNOWN.includes(a));
if (unknown.length) {
  console.error(`opzione sconosciuta: ${unknown.join(' ')}`);
  process.exit(2);
}
const count = (res) => Object.entries(res.news).map(([k, l]) => `${k} ${l.length}`).join(', ');

function list(live, vs, c) {
  console.log(`dati del ${live.generatedAt}; ${vs.length} strumenti, ${vs.filter((v) => v.checked).length} con prezzo di LS verificato`);
  for (const [key, g] of Object.entries(GROUPS)) {
    for (const [type, l] of Object.entries(ranked(vs, key, c))) {
      console.log(`\n${g.icon} ${g.title}, ${type}: ${l.length}`);
      for (const v of l.slice(0, 5)) console.log(`  ${v.name} (${v.isin || v.symbol}) oggi ${(v.day * 100).toFixed(1)}% · 1 sett. ${(v.hW * 100).toFixed(1)}% · 1 mese ${(v.hM * 100).toFixed(1)}% · 3 mesi ${(v.hM3 * 100).toFixed(1)}%`);
    }
  }
}

// Un controllo: quadro dei suggerimenti, valutazione dei segnali e notifiche
async function round(live, { views: vs, ids, updated, checked, open, c, stamp }) {
  const state = readJson(STATE, {});
  const watchlist = readJson(WATCH, []);
  // Registro degli strumenti interessati dalle notifiche: restano 3 giorni nelle sezioni live con lo stato di adesso e la
  // data dell'ultima verifica. La prima volta si ricostruisce dalle notifiche già spedite.
  let notified = readJson(NOTIFIED, null);
  if (notified) notified = noteNotified(notified, vs);
  else {
    const by = new Map(vs.map((v) => [v.symbol, v]));
    notified = {};
    // l'orario esatto di ogni notifica passata non è stato conservato: vale quello dell'ultimo invio del suo gruppo e tipo
    for (const [key, g] of Object.entries(state.groups || {})) {
      for (const type of ['stock', 'etf']) {
        const list = Object.entries(g).filter(([, e]) => e.sent).map(([sym]) => by.get(sym)).filter((v) => v?.type === type);
        if (list.length) notified = noteNotified(notified, vs, { [key]: list }, [], state.last?.[`${key}-${type}`] || state.at || Date.now());
      }
    }
  }
  writeJson(NOTIFIED, notified);
  const waiting = writeHot(vs, ids, state, watchlist, notified, open);
  const last = Math.max(0, ...Object.values(notified).map((e) => e.last));
  await publishBoard(live, vs, `${stamp}|${Object.keys(notified).length}|${last}`, c, waiting, notified);
  if (!open && !arg('--adesso')) return null; // a borsa chiusa niente nuove notifiche: i prezzi sono fermi
  if (arg('--adesso')) {
    // situazione di adesso, subito, senza attendere conferme né intervalli; memorizzata per non ripeterla
    const res = evaluateLive(vs, { track: state.track }, { watchlist, c: { ...c, confirm: 1 } });
    const sent = await notifyAll(liveMessages(res.news, res.sells).reverse());
    if (sent.sent > 0) {
      writeJson(STATE, { ...res.state, at: Date.now() });
      writeJson(NOTIFIED, noteNotified(notified, vs, res.news, res.sells));
    }
    // Notifiche portfolio con --adesso
    const portfolio = readJson(PF_FILE, null);
    if (portfolio?.holdings?.length) {
      const pfState = readJson(PF_STATE, {});
      const pfRes = evaluatePortfolio(portfolio, vs, { ...pfState, notified: {} }, { c: { ...c, confirm: 1 }, now: Date.now() });
      if (pfRes.messages.length) {
        const pfSent = await notifyAll(pfRes.messages.reverse());
        if (pfSent.sent > 0) writeJson(PF_STATE, pfRes.state);
        log(`portafoglio adesso: ${pfRes.messages.length} segnali; ${pfSent.sent} spedite`);
      }
    }
    return log(`situazione di adesso: ${count(res)}; notifiche ${sent.sent} spedite, ${sent.failed} non riuscite`);
  }
  if (!readJson(SUBS, []).length) return log('nessun telefono registrato: nessuna valutazione');
  if (!(Date.now() - Date.parse(live.generatedAt) < MAX_DATA_AGE)) return null; // dati fermi: avvisa il guardiano
  const res = evaluateLive(vs, state, { watchlist, c });
  // spedite dalla meno alla più importante: sul telefono l'ultima arrivata sta in cima
  const messages = liveMessages(res.news, res.sells).reverse();
  const sent = messages.length ? await notifyAll(messages) : { sent: 0, failed: 0 };
  // se nessuna notifica è arrivata a destinazione il controllo non conta: al prossimo si riprova con gli stessi segnali
  if (!messages.length || sent.sent > 0) writeJson(STATE, { ...res.state, at: Date.now() });
  if (sent.sent > 0) writeJson(NOTIFIED, noteNotified(notified, vs, res.news, res.sells));
  if (messages.length) log(`dati ${live.generatedAt} (${checked} prezzi di LS verificati, ${waiting} in attesa): nuovi ${count(res)}; vendite di segnalati ${res.sells.length}; notifiche ${sent.sent} spedite, ${sent.failed} non riuscite`);
  // Notifiche specifiche per il portafoglio dell'utente
  const portfolio = readJson(PF_FILE, null);
  if (portfolio?.holdings?.length) {
    const pfState = readJson(PF_STATE, {});
    const pfRes = evaluatePortfolio(portfolio, vs, pfState, { c, now: Date.now() });
    if (pfRes.messages.length) {
      const pfSent = await notifyAll(pfRes.messages.reverse());
      if (pfSent.sent > 0) writeJson(PF_STATE, pfRes.state);
      log(`portafoglio (${portfolio.holdings.length} posizioni): ${pfRes.messages.length} segnali; notifiche ${pfSent.sent} spedite, ${pfSent.failed} non riuscite`);
    }
  }
  return null;
}

// Sentinella: sempre collegata. Ogni 30 secondi chiede a GitHub se ci sono dati nuovi (scarica solo se cambiati), legge i
// prezzi appena raccolti sul PC e, quando qualcosa è cambiato, controlla i segnali (al massimo una volta al minuto).
const POLL = 30e3;
const EVERY = 60e3;
async function forever() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', timeout: 45e3, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
  const code = git('rev-parse', 'HEAD');
  let sha = null;
  let live = null;
  let stamp = null;
  let checked = 0;
  let watched = 0;
  let problem = null;
  log('sentinella avviata: controllo continuo ogni 30 secondi');
  for (;;) {
    const start = Date.now();
    try {
      const head = git('ls-remote', 'origin', `refs/heads/${LIVE_BRANCH}`).split(/\s/)[0];
      if (head && head !== sha) {
        const res = await fetch(`https://raw.githubusercontent.com/${REPO}/${head}/live.json`, { signal: AbortSignal.timeout(120e3) });
        if (!res.ok) throw new Error(`dati live: HTTP ${res.status}`);
        live = await res.json();
        sha = head;
      }
      if (live && Date.now() - checked >= EVERY) {
        const built = await buildViews(live);
        if (built.stamp !== stamp) {
          await round(live, built);
          stamp = built.stamp;
          checked = Date.now();
        } else if (Date.now() - checked >= 2 * EVERY) {
          await round(live, built); // anche senza dati nuovi: conferme in attesa e intervalli scaduti
          checked = Date.now();
        }
      }
      if (live && Date.now() - watched >= 5 * 60e3) {
        watched = Date.now();
        await watchLive(live.generatedAt);
      }
      if (problem) log('sentinella di nuovo collegata');
      problem = null;
    } catch (e) {
      const m = String(e.message).split('\n')[0];
      if (m !== problem) log(`sentinella: ${m} (si riprova)`);
      problem = m;
    }
    // codice aggiornato (git pull della raccolta): si esce e l'attività pianificata riavvia la versione nuova entro un minuto
    try {
      if (git('rev-parse', 'HEAD') !== code) return log('codice aggiornato: la sentinella si riavvia');
    } catch {
      /* controllo rimandato */
    }
    await new Promise((ok) => setTimeout(ok, Math.max(1000, POLL - (Date.now() - start))));
  }
}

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
  } else if (arg('--portafoglio')) {
    // Importa il portafoglio da testo incollato (stdin) o da un file
    const next = process.argv[process.argv.indexOf('--portafoglio') + 1] || '';
    let text;
    if (next && !next.startsWith('--') && fs.existsSync(next)) {
      text = fs.readFileSync(next, 'utf8');
    } else {
      const chunks = [];
      process.stdin.setEncoding('utf8');
      console.log('Incolla il testo del portafoglio (dal browser TR o dallo screenshot) e premi Ctrl+Z poi Invio:');
      for await (const chunk of process.stdin) chunks.push(chunk);
      text = chunks.join('');
    }
    const rows = parseShotText(text);
    if (!rows.length) { console.error('Nessuna posizione trovata nel testo.'); process.exit(1); }
    const list = await instruments();
    const idx = shotIndex(list);
    const holdings = [];
    for (const r of rows) {
      const cands = matchShotName(r.name, idx);
      if (!cands.length) { console.log(`  ✗ ${r.name} (${r.amount} €): non trovato`); continue; }
      const sure = sureMatch(cands);
      const best = cands[0];
      const mark = sure ? '✔' : '?';
      console.log(`  ${mark} ${r.name} → ${best.inst.name} (${best.inst.isin || best.inst.symbol}) ${r.amount} € [score ${best.score}]`);
      if (sure) holdings.push({ isin: best.inst.isin || best.inst.symbol, name: best.inst.name, amount: r.amount });
    }
    if (!holdings.length) { console.error('Nessun abbinamento sicuro.'); process.exit(1); }
    const portfolio = { holdings, capital: holdings.reduce((a, h) => a + h.amount, 0), at: new Date().toISOString() };
    writeJson(PF_FILE, portfolio);
    console.log(`\nPortafoglio salvato: ${holdings.length} posizioni, ${portfolio.capital.toLocaleString('it-IT')} € totali.`);
    console.log(`File: ${PF_FILE}`);
  } else if (arg('--prova')) {
    const r = await notifyAll([{ kind: 'test', tag: 'prova', title: '✅ TR Segnali attivo', body: 'Le notifiche funzionano: riceverai qui i segnali di acquisto e di vendita.' }]);
    log(`prova: ${r.sent} spedite, ${r.failed} non riuscite, telefoni ${r.phones}${r.missing ? ` (mancano: ${r.missing})` : ''}`);
  } else if (arg('--sempre')) {
    await forever();
  } else {
    const live = await getJson(LIVE);
    const built = await buildViews(live);
    if (arg('--elenco')) list(live, built.views, built.c);
    else await round(live, built);
  }
} catch (e) {
  log(`errore: ${String(e.message).split('\n')[0]}`);
  process.exitCode = 1;
}
