// Registra il telefono per l'app «TR Portafoglio». Uso: node registra-portafoglio.mjs <codice copiato dall'app>
import fs from 'node:fs';
import path from 'node:path';
const LIVE = process.env.TR_LIVE || 'C:/Users/utente/Documents/TR-Screener-Autorun/push';
const F = path.join(LIVE, 'data', 'cache', 'push-portafoglio.json');
const code = String(process.argv[2] || '').trim();
if (!code) { console.error('codice mancante'); process.exit(2); }
const sub = JSON.parse(Buffer.from(code.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
if (!/^https:\/\//.test(sub.endpoint || '') || !sub.keys?.p256dh || !sub.keys?.auth) { console.error('codice non valido'); process.exit(2); }
let list = [];
try { list = JSON.parse(fs.readFileSync(F, 'utf8')); } catch { list = []; }
list = [...list.filter((s) => s.endpoint !== sub.endpoint), { endpoint: sub.endpoint, keys: sub.keys }];
fs.writeFileSync(F, JSON.stringify(list, null, 2));
console.log('telefoni registrati per TR Portafoglio:', list.length, '-', new URL(sub.endpoint).host);
