// Host locale (native messaging di Chrome) dell'estensione TR Screener.
// Chrome lo avvia a ogni messaggio:
//  - {title, body, tag}: avviso portafoglio -> push con tr-push.mjs (app TR Segnali), riga in portafoglio.log;
//  - {test}: esito della verifica automatica dell'app (ogni 30 min) -> verifiche\AAAA-MM-GG.log, ultima-verifica.json,
//    copia su Drive (TR Screener App\verifiche) e, se ci sono errori, notifica al telefono (al massimo ogni 3 ore,
//    subito se gli errori cambiano).
// Registrato in HKCU e HKLM\Software\Google\Chrome\NativeMessagingHosts\it.trsort.push.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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

function onTest(t) {
  const checks = Array.isArray(t.checks) ? t.checks.slice(0, 40).map((c) => [String(c[0]).slice(0, 80), ['ok', 'warn', 'err'].includes(c[1]) ? c[1] : 'err', String(c[2] || '').slice(0, 300)]) : [];
  const rep = { t: Number(t.t) || Date.now(), ricevuta: Date.now(), ok: !checks.some((c) => c[1] === 'err'), err: checks.filter((c) => c[1] === 'err').length,
    warn: checks.filter((c) => c[1] === 'warn').length, righe: Number(t.righe) || 0, conv: Number(t.conv) || 0, orizzonte: t.orizzonte, checks,
    classifica: Array.isArray(t.classifica) ? t.classifica.slice(0, 6) : [] };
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
  if (m && m.test && typeof m.test === 'object') {
    let r; try { r = onTest(m.test); } catch (e) { log('verifica: ' + e.message); r = { ok: false, err: e.message }; }
    return reply(r);
  }
  if (!m || typeof m.title !== 'string' || typeof m.body !== 'string') { log('messaggio non valido'); return reply({ ok: false, err: 'non valido' }); }
  const tag = String(m.tag || 'tr-portafoglio').replace(/[^\w-]/g, '').slice(0, 60);
  reply(push(m.title, m.body, tag));
});
process.stdin.on('end', () => { if (buf.length < 4) process.exit(0); });
