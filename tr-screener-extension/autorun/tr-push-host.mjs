// Host locale (native messaging di Chrome) per gli avvisi portafoglio dell'estensione TR Screener.
// Chrome lo avvia a ogni avviso: riceve {title, body, tag}, spedisce la push con tr-push.mjs (app TR Segnali),
// scrive una riga in portafoglio.log e risponde {ok, out}. Registrato in HKCU\Software\Google\Chrome\NativeMessagingHosts\it.trsort.push.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const log = (t) => { try { fs.appendFileSync(path.join(dir, 'portafoglio.log'), new Date().toISOString() + ' ' + t + '\n'); } catch (e) { /* disco */ } };
const reply = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length, 0); process.stdout.write(Buffer.concat([h, b]), () => process.exit(0)); };

let buf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  if (buf.length < 4) return;
  const n = buf.readUInt32LE(0);
  if (n > 65536) { log('messaggio troppo grande'); return reply({ ok: false, err: 'troppo grande' }); }
  if (buf.length < 4 + n) return;
  process.stdin.pause();
  let m = null;
  try { m = JSON.parse(buf.subarray(4, 4 + n).toString('utf8')); } catch (e) { m = null; }
  if (!m || typeof m.title !== 'string' || typeof m.body !== 'string') { log('messaggio non valido'); return reply({ ok: false, err: 'non valido' }); }
  const tag = String(m.tag || 'tr-portafoglio').replace(/[^\w-]/g, '').slice(0, 60);
  const r = spawnSync(process.execPath, [path.join(dir, 'tr-push.mjs'), m.title.slice(0, 120), m.body.slice(0, 1800), tag, '72000'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  const out = [(r.stdout || '').trim().split('\n').pop(), (r.stderr || '').trim().replace(/\s+/g, ' ')].filter(Boolean).join(' / ') || String(r.error || '');
  log(`[${tag}] ${m.title} -> ${out}`);
  reply({ ok: r.status === 0, out });
});
process.stdin.on('end', () => { if (buf.length < 4) process.exit(0); });
