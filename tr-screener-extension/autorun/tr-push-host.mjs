// Host locale (native messaging di Chrome) dell'estensione TR Screener.
// Chrome lo avvia a ogni messaggio:
//  - {title, body, tag}: avviso portafoglio -> push con tr-push.mjs (app TR Segnali), riga in portafoglio.log;
//  - {test}: esito della verifica automatica dell'app (ogni 30 min) -> verifiche\AAAA-MM-GG.log, ultima-verifica.json,
//    copia su Drive (TR Screener App\verifiche) e, se ci sono errori, notifica al telefono (al massimo ogni 3 ore,
//    subito se gli errori cambiano).
// Registrato in HKCU e HKLM\Software\Google\Chrome\NativeMessagingHosts\it.trsort.push.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const DRIVE = 'G:\\Il mio Drive\\TR Screener App';
const log = (t) => { try { fs.appendFileSync(path.join(dir, 'portafoglio.log'), new Date().toISOString() + ' ' + t + '\n'); } catch (e) { /* disco */ } };
const reply = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length, 0); process.stdout.write(Buffer.concat([h, b]), () => process.exit(0)); };
const push = (title, body, tag) => {
  const r = spawnSync(process.execPath, [path.join(dir, 'tr-push.mjs'), title.slice(0, 120), body.slice(0, 2300), tag, '72000'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  const out = [(r.stdout || '').trim().split('\n').pop(), (r.stderr || '').trim().replace(/\s+/g, ' ')].filter(Boolean).join(' / ') || String(r.error || '');
  log(`[${tag}] ${title} -> ${out}` + (body ? "\n    " + body.split("\n").join("\n    ") : ""));
  return { ok: r.status === 0, out };
};

// Registro prezzi Trade Republic (utente 9/12/2026: «registra variazioni giornaliere e salvale in memoria»): solo su questo PC.
//  prezzi\AAAA-MM-GG.csv   ora;ISIN.BORSA;prezzo (ogni prezzo TR che l'app riceve; si tengono 120 giorni)
//  variazioni\AAAA-MM-GG.json  per strumento: prezzo, chiusura di ieri, variazione del giorno %, ora, borsa (ultimo valore del giorno)
//  rialzi-recenti.json     classifiche ETF e azioni per rialzo negli ultimi 15 min ... 18 h (le ultime calcolate)
const giornoLoc = (t) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
function onPrezzi(p) {
  const P = path.join(dir, 'prezzi'), V = path.join(dir, 'variazioni');
  fs.mkdirSync(P, { recursive: true }); fs.mkdirSync(V, { recursive: true });
  const perG = new Map();
  let n = 0;
  for (const z of Array.isArray(p.c) ? p.c.slice(0, 40000) : []) {
    if (!Array.isArray(z) || !/^[A-Z]{2}[A-Z0-9]{9}[0-9]\.[A-Z0-9]{1,8}$/.test(String(z[0])) || !(Number(z[1]) > 1e12) || !(Number(z[2]) > 0)) continue;
    const g = giornoLoc(Number(z[1]));
    if (!perG.has(g)) perG.set(g, []);
    perG.get(g).push(new Date(Number(z[1])).toISOString() + ';' + z[0] + ';' + Number(z[2]));
    n++;
  }
  for (const [g, righe] of perG) fs.appendFileSync(path.join(P, g + '.csv'), righe.join('\n') + '\n');
  // variazioni giornaliere: nel file del giorno di borsa del prezzo (mai sabato, domenica o festivi: l'app manda solo prezzi di sessione)
  const perV = new Map();
  let nv = 0;
  for (const [i, a] of Object.entries(p.vg && typeof p.vg === 'object' ? p.vg : {})) {
    if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(i) || !Array.isArray(a) || !(Number(a[0]) > 0) || !(Number(a[1]) > 0) || !(Number(a[2]) > 1e12)) continue;
    const g = giornoLoc(Number(a[2]));
    if (!perV.has(g)) { let vg = {}; try { vg = JSON.parse(fs.readFileSync(path.join(V, g + '.json'), 'utf8')) || {}; } catch (e) { vg = {}; } perV.set(g, { vg, n: 0 }); }
    const o = perV.get(g), old = o.vg[i];
    if (old && (old.t > Number(a[2]) || (old.t === Number(a[2]) && old.px === Number(a[0]) && old.pre === Number(a[1])))) continue;
    o.vg[i] = { px: Number(a[0]), pre: Number(a[1]), d: Math.round((Number(a[0]) / Number(a[1]) - 1) * 10000) / 100, t: Number(a[2]), ex: String(a[3] || '').slice(0, 8) };
    o.n++; nv++;
  }
  for (const [g, o] of perV) if (o.n) fs.writeFileSync(path.join(V, g + '.json'), JSON.stringify(o.vg));
  if (p.classifiche && typeof p.classifiche === 'object' && Object.keys(p.classifiche).length) fs.writeFileSync(path.join(dir, 'rialzi-recenti.json'), JSON.stringify({ t: Number(p.t) || Date.now(), aperto: !!p.aperto, classifiche: p.classifiche }));
  // prezzi grezzi oltre 120 giorni: via (le variazioni giornaliere restano)
  try { const lim = giornoLoc(Date.now() - 120 * 86400e3); for (const f of fs.readdirSync(P)) if (/^\d{4}-\d\d-\d\d\.csv$/.test(f) && f.slice(0, 10) < lim) fs.unlinkSync(path.join(P, f)); } catch (e) { /* al prossimo giro */ }
  return { ok: true, prezzi: n, variazioni: nv };
}

function onTest(t) {
  const checks = Array.isArray(t.checks) ? t.checks.slice(0, 60).map((c) => [String(c[0]).slice(0, 80), ['ok', 'warn', 'err'].includes(c[1]) ? c[1] : 'err', String(c[2] || '').slice(0, 300)]) : [];
  const rep = { t: Number(t.t) || Date.now(), ricevuta: Date.now(), ok: !checks.some((c) => c[1] === 'err'), err: checks.filter((c) => c[1] === 'err').length,
    warn: checks.filter((c) => c[1] === 'warn').length, righe: Number(t.righe) || 0, conv: Number(t.conv) || 0, orizzonte: t.orizzonte, checks,
    classifica: Array.isArray(t.classifica) ? t.classifica.slice(0, 8) : [] };
  const d = new Date(rep.t), day = d.toISOString().slice(0, 10);
  const line = d.toLocaleString('it-IT') + '  ' + (rep.ok ? 'OK' : 'ERRORI ' + rep.err) + (rep.warn ? ', avvisi ' + rep.warn : '') + '\n' +
    checks.map((c) => '   [' + c[1].toUpperCase() + '] ' + c[0] + ': ' + c[2]).join('\n') + '\n';
  const json = JSON.stringify(rep, null, 1);
  const jsonDrive = JSON.stringify({ ...rep, classifica: rep.classifica.filter((c) => c && !['Preferiti', 'Portafoglio'].includes(c.scheda)) }, null, 1);
  for (const base of [dir, DRIVE]) {
    try {
      if (base === DRIVE && !fs.existsSync(DRIVE)) continue;
      const vd = path.join(base, 'verifiche');
      fs.mkdirSync(vd, { recursive: true });
      fs.appendFileSync(path.join(vd, day + '.log'), 'APP  ' + line);
      fs.writeFileSync(path.join(base === dir ? dir : vd, base === dir ? 'ultima-verifica.json' : 'ultima-verifica-app.json'), base === dir ? json : jsonDrive);
    } catch (e) { log('verifica: scrittura ' + base + ' fallita: ' + e.message); }
  }
  // notifica solo se ci sono errori: al massimo ogni 3 ore, subito se l'elenco degli errori cambia
  if (!rep.ok) {
    const sf = path.join(dir, 'verifica-notifica.json');
    let st = {}; try { st = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch (e) { st = {}; }
    const key = checks.filter((c) => c[1] === 'err').map((c) => c[0]).join('|');
    if (key !== st.key || Date.now() - (st.t || 0) > 3 * 3600e3) {
      const body = checks.filter((c) => c[1] === 'err').map((c) => c[0] + ': ' + c[2]).join('\n');
      push('TR Screener: verifica con ' + rep.err + (rep.err === 1 ? ' errore' : ' errori'), body, 'tr-verifica');
      try { fs.writeFileSync(sf, JSON.stringify({ t: Date.now(), key })); } catch (e) { /* disco */ }
    }
  }
  return { ok: true, esito: rep.ok ? 'ok' : 'errori', err: rep.err, warn: rep.warn };
}

// DATI ESTERNI (utente 8/12/2026 sera): l'estensione manda l'elenco delle azioni (chiedi) e legge i dati gia scaricati
// (leggi). Se i dati sono vecchi o mancano, parte tr-esterni.mjs staccato (un solo giro alla volta, con il suo lock).
const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
function onEsterni(q) {
  const rf = path.join(dir, 'esterni-richieste.json'), df = path.join(dir, 'esterni.json'), lk = path.join(dir, 'esterni.lock');
  let ric = { isin: {} }; try { ric = JSON.parse(fs.readFileSync(rf, 'utf8')); } catch (e) { ric = { isin: {} }; }
  const ora = Date.now();
  if (Array.isArray(q.chiedi) && q.chiedi.length) {
    for (const z of q.chiedi.slice(0, 5000)) {
      if (!Array.isArray(z) || !ISIN_RE.test(String(z[0]))) continue;
      const o = ric.isin[z[0]] || {};
      ric.isin[z[0]] = { nome: String(z[1] || o.nome || '').slice(0, 60), pr: Math.max(Number(z[2]) || 0, o.pr && ora - (o.t || 0) < 86400e3 ? o.pr : 0), t: ora, tipo: z[3] === 'E' ? 'E' : '' };
    }
    for (const [k, o] of Object.entries(ric.isin)) if (ora - (o.t || 0) > 7 * 86400e3) delete ric.isin[k];
    ric.t = ora;
    const tmp = rf + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(ric)); fs.renameSync(tmp, rf);
  }
  let db = { t: 0, dati: {} }; try { db = JSON.parse(fs.readFileSync(df, 'utf8')); } catch (e) { db = { t: 0, dati: {} }; }
  let inCorso = false; try { inCorso = ora - fs.statSync(lk).mtimeMs < 3 * 3600e3; } catch (e) { inCorso = false; }
  const mancano = Object.entries(ric.isin).filter(([i, z]) => { const o = db.dati[i]; if (o && o.err && /non trovato|HTTP 404/.test(o.err) && ora - (o.te || o.t || o.td || 0) < 7 * 86400e3) return false; if (z.tipo === 'E') return !o || !o.etf || !o.td || ora - o.td > 20 * 3600e3; return !o || !o.td || o.fd === undefined || ora - o.td > 20 * 3600e3 || !o.tn || ora - o.tn > 3 * 3600e3; }).length;
  if (!inCorso && mancano) {
    try { spawn(process.execPath, [path.join(dir, 'tr-esterni.mjs')], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true }).unref(); inCorso = true; } catch (e) { log('esterni: avvio fallito ' + e.message); }
  }
  const dati = {};
  let size = 0;
  for (const i of Array.isArray(q.leggi) ? q.leggi.slice(0, 600) : []) {
    const o = db.dati[i]; if (!o || !ISIN_RE.test(i)) continue;
    // risposta compatta (Chrome accetta al massimo 1 MB dall'host): senza indirizzi, 6 notizie, 10 giudizi
    const c = o.etf ? { etf: 1, s: o.s, nome: o.nome, cur: o.cur, px: o.px, pe: o.pe, pb: o.pb, dy: o.dy, ter: o.ter, hold: o.hold, azioni: o.azioni, td: o.td, fonti: o.fonti, err: o.err } : { s: o.s, nome: o.nome, fd: o.fd, cur: o.cur, px: o.px, tg: o.tg, rec: o.rec, eps: o.eps, ern: o.ern, td: o.td, tn: o.tn, fonti: o.fonti, err: o.err,
      gr: (o.gr || []).slice(0, 10), fatti: (o.fatti || []).slice(0, 6).map((f) => ({ tipo: f.tipo, cat: f.cat, fonti: f.fonti, n: f.n, t: f.t, titoli: (f.titoli || []).slice(0, 2) })),
      news: (o.news || []).slice(0, 6).map((n) => [n[0], n[1], n[2], n[3]]) };
    const sz = JSON.stringify(c).length;
    if (size + sz > 900000) break;
    size += sz; dati[i] = c;
  }
  return { ok: true, dati, stato: { t: db.t, n: Object.keys(db.dati).length, richiesti: Object.keys(ric.isin).length, mancano, inCorso } };
}

let buf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  if (buf.length < 4) return;
  const n = buf.readUInt32LE(0);
  if (n > 32e6) { log('messaggio troppo grande'); return reply({ ok: false, err: 'troppo grande' }); }
  if (buf.length < 4 + n) return;
  process.stdin.pause();
  let m = null;
  try { m = JSON.parse(buf.subarray(4, 4 + n).toString('utf8')); } catch (e) { m = null; }
  if (m && typeof m.stato === 'string') { // stato della finestra TR per il watchdog (accesso richiesto, dati aggiornati)
    try { fs.writeFileSync(path.join(dir, 'app-stato.json'), JSON.stringify({ t: Date.now(), titolo: m.stato.slice(0, 200) })); } catch (e) { /* disco */ }
    return reply({ ok: true });
  }
  if (m && m.dati && Array.isArray(m.dati.righe)) { // dati ETF per la verifica a parte: solo su questo PC
    try { fs.writeFileSync(path.join(dir, 'dati-etf.json'), JSON.stringify(m.dati)); return reply({ ok: true, righe: m.dati.righe.length }); }
    catch (e) { log('dati ETF: ' + e.message); return reply({ ok: false, err: e.message }); }
  }
  if (m && m.prezzi && typeof m.prezzi === 'object') { // registro prezzi TR e classifiche «Rialzi recenti»: solo su questo PC
    let r; try { r = onPrezzi(m.prezzi); } catch (e) { log('prezzi: ' + e.message); r = { ok: false, err: e.message }; }
    return reply(r);
  }
  if (m && m.esterni && typeof m.esterni === 'object') { // dati esterni validati (tr-esterni.mjs): richieste e lettura
    let r; try { r = onEsterni(m.esterni); } catch (e) { log('esterni: ' + e.message); r = { ok: false, err: e.message }; }
    return reply(r);
  }
  if (m && m.test && typeof m.test === 'object') {
    let r; try { r = onTest(m.test); } catch (e) { log('verifica: ' + e.message); r = { ok: false, err: e.message }; }
    return reply(r);
  }
  if (!m || typeof m.title !== 'string' || typeof m.body !== 'string') { log('messaggio non valido'); return reply({ ok: false, err: 'non valido' }); }
  const tag = String(m.tag || 'tr-portafoglio').replace(/[^\w-]/g, '').slice(0, 60);
  // utente 8/12/2026 sera: gli avvisi d'acquisto «Sotto il PMA» hanno portato ad acquisti subito in perdita: sospesi
  // finche l'algoritmo non e rivisto (restano nel log, non arrivano al telefono)
  if (tag.startsWith('tr-best')) { log('[' + tag + '] SOSPESO (non inviato): ' + m.title + (m.body ? '\n    ' + m.body.split('\n').join('\n    ') : '')); return reply({ ok: true, out: 'sospeso' }); }
  reply(push(m.title, m.body, tag));
});
process.stdin.on('end', () => { if (buf.length < 4) process.exit(0); });
