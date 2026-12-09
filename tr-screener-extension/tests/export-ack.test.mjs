import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const content = readFileSync(new URL('content.js', root), 'utf8');
const bridge = readFileSync(new URL('bridge.js', root), 'utf8');
function page() {
  const start = content.indexOf('      response = await new Promise((resolve, reject) => {');
  const end = content.indexOf('\n      if (!response || !response.ok)', start);
  const timers = new Map(), listeners = new Set(), labels = []; let time = 0, seq = 0;
  const ctx = { id: 'exp-test', righe: Array(13977), metadata: {}, location: { origin: 'https://app.traderepublic.com' },
    setTimeout: (fn, delay) => { const id = ++seq; timers.set(id, { fn, at: time + delay }); return id; }, clearTimeout: id => timers.delete(id),
    addEventListener: (type, fn) => listeners.add(fn), removeEventListener: (type, fn) => listeners.delete(fn), text: s => labels.push(s),
    postMessage: () => {}, __listeners: listeners };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext('async function awaitExport(){let response;\n' + content.slice(start, end) + '\nreturn response;}', ctx);
  const send = data => { ctx.__message = data; vm.runInContext('for(const fn of __listeners) fn({source:window,origin:location.origin,data:{__trsortDatiR:{id, ...__message}}})', ctx); };
  const advance = ms => { time += ms; for (const [id, t] of [...timers]) if (t.at <= time) { timers.delete(id); t.fn(); } };
  return { ctx, timers, labels, listeners, send, advance };
}
test('CSV completion after old three-minute deadline remains successful', async () => {
  const p = page(), promise = p.ctx.awaitExport();
  p.advance(240000); assert.equal(p.listeners.size, 1);
  p.send({ r: { ok: true, righe: 13977 } });
  assert.equal((await promise).ok, true); assert.equal(p.listeners.size, 0); assert.equal(p.timers.size, 0);
});
test('chunk/finalization progress extends inactivity deadline and cannot impersonate completion', async () => {
  const p = page(), promise = p.ctx.awaitExport();
  p.advance(540000); p.send({ progress: { phase: 'chunk', rows: 13000 } });
  assert.match(p.labels.at(-1), /13000\/13977/);
  p.advance(540000); assert.equal(p.listeners.size, 1);
  p.send({ progress: { phase: 'finish', rows: 13977 } });
  assert.equal(p.labels.at(-1), 'Creazione CSV/JSON…');
  p.advance(240000); p.send({ r: { ok: true, righe: 13977 } });
  assert.equal((await promise).ok, true);
});
test('actual ten-minute inactivity fails clearly and removes the listener', async () => {
  const p = page(), promise = p.ctx.awaitExport();
  p.advance(600000); await assert.rejects(promise, /10 minuti/);
  assert.equal(p.listeners.size, 0);
});
test('bridge reports acknowledged rows and finalization while waiting for the real native receipt', async () => {
  const start = bridge.indexOf('  async function completeScreenerExportBridge('), end = bridge.indexOf('\n  // Dati ETF', start);
  const progress = [], calls = [];
  const ctx = { TextEncoder, location: { origin: 'https://app.traderepublic.com' },
    window: { postMessage: m => progress.push(m.__trsortDatiR.progress) },
    chrome: { runtime: { lastError: null, sendMessage: (msg, reply) => { calls.push(msg.dati); reply({ ok: true, righe: 30, phase: msg.dati.phase }); } } } };
  vm.createContext(ctx); vm.runInContext(bridge.slice(start, end), ctx);
  const rows = Array.from({ length: 30 }, (_, i) => ({ isin: 'ISIN' + i, value: '😀'.repeat(10000) }));
  const ack = await ctx.completeScreenerExportBridge({ id: 'exp-test', metadata: {}, righe: rows });
  assert.equal(ack.phase, 'finish'); assert.equal(progress[0].rows, 0);
  assert.equal(progress.at(-1).phase, 'finish'); assert.equal(progress.at(-1).rows, 30);
  assert.ok(calls.filter(c => c.phase === 'chunk').length > 1);
  assert.ok(progress.every((p, i) => !i || p.rows >= progress[i - 1].rows));
});
