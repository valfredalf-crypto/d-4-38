// Notifica push al telefono tramite l'app «TR Segnali» (chiavi e iscrizioni del clone tr-montecarlo-live).
// Uso: node tr-push.mjs "<titolo>" "<testo>" [etichetta] [ttl secondi]
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const LIVE = process.env.TR_LIVE || 'C:/Users/utente/Documents/TR-Screener-Autorun/push';
const SITE = 'https://valfredalf-crypto.github.io/d-4-38';
const { sendPush } = await import(pathToFileURL(path.join(LIVE, 'lib', 'webpush.js')).href);
const read = (f) => JSON.parse(fs.readFileSync(path.join(LIVE, 'data', 'cache', f), 'utf8'));
const [title, body, tag = 'tr-screener', ttlArg] = process.argv.slice(2);
if (!title) { console.error('titolo mancante'); process.exit(2); }
const keys = read('push-vapid.json');
// TUTTI gli avvisi (portafoglio, accesso, verifiche) solo all'app «TR Portafoglio» (push-portafoglio.json); TR Segnali solo se lì non c'è nessun telefono
const pf = true;
let pfSubs = [];
try { pfSubs = pf ? read('push-portafoglio.json') : []; } catch { pfSubs = []; }
// PROVVISORIO (7/12/2026): anche a TR Segnali finché l'utente non conferma che TR Portafoglio mostra le notifiche
const subs = [...pfSubs, ...read('push-iscritti.json')];
const appUrl = pf && pfSubs.length ? `${SITE}/portafoglio/` : `${SITE}/segnali/`;
const ttl = Number(ttlArg) || 4 * 3600;
const topic = createHash('sha256').update(tag).digest('base64url').slice(0, 24);
let sent = 0, failed = 0;
// la push regge al massimo 3000 byte: se serve si accorcia il testo (righe intere dal fondo)
let text = String(body || '');
while (Buffer.byteLength(JSON.stringify({ title, body: text, tag, url: appUrl })) > 2750 && text.includes('\n')) text = text.slice(0, text.lastIndexOf('\n'));
for (const s of subs) {
  try {
    const r = await sendPush(s, { kind: 'test', src: 'tr', tag, title, body: text, at: Date.now(), url: appUrl }, keys, { subject: `${SITE}/`, ttl, topic });
    if (r.ok) sent++; else { failed++; console.error(`rifiutata HTTP ${r.status}`); }
  } catch (e) { failed++; console.error(String(e.message).split('\n')[0]); }
}
console.log(`spedite ${sent}, non riuscite ${failed}, telefoni ${subs.length}`);
process.exitCode = sent ? 0 : 1;
