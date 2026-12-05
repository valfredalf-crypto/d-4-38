// Regola «mai una richiesta in più a LS Exchange»: i moduli della regola LS e del controllo sono puri. Qui si legge il loro
// sorgente come testo: nessuna richiesta di rete, nessun file, nessun import dai moduli che interrogano le fonti dei prezzi.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// modulo → unici import ammessi
const PURE = {
  'public/js/lsfresh.js': [],
  'lib/lsfresh.js': ['../public/js/lsfresh.js'],
  'lib/controllo.js': ['./lsfresh.js'],
};
const FETCHERS = ['lib/ls.js', 'lib/market.js', 'lib/yahoo.js'];
const read = (f) => fs.readFileSync(f, 'utf8');
/** Tutti i moduli nominati in import/export statici, import() dinamici e require(). */
function importsOf(src) {
  const out = [];
  for (const re of [/\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*['"]([^'"]+)['"]/g, /\bimport\s*\(\s*['"`]([^'"`]+)['"`]/g, /\brequire\s*\(\s*['"`]([^'"`]+)['"`]/g]) {
    for (const m of src.matchAll(re)) out.push(m[1]);
  }
  return out;
}

test('moduli della regola LS: importano solo se stessi, mai lib/ls.js, lib/market.js, lib/yahoo.js', () => {
  for (const [file, allowed] of Object.entries(PURE)) {
    const found = importsOf(read(file));
    assert.deepEqual([...new Set(found)].sort(), [...allowed].sort(), `${file}: import non ammessi`);
    for (const spec of found) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      assert.ok(target in PURE, `${file} importa ${target}, che non è un modulo puro della regola`);
      assert.ok(!FETCHERS.includes(target), `${file} importa ${target}`);
    }
    assert.ok(!/\bimport\s*\(|\brequire\s*\(/.test(read(file)), `${file}: nessun import dinamico`);
  }
  // la funzione di controllo riconosce davvero gli import (prova su testo finto)
  assert.deepEqual(importsOf("import { a } from './ls.js';\nexport * from \"../lib/market.js\";\nimport './yahoo.js';\nconst x = await import('./ls.js'); const y = require('node:fs');"), ['./ls.js', '../lib/market.js', './yahoo.js', './ls.js', 'node:fs']);
});

test('moduli della regola LS: nessuna richiesta di rete e nessun accesso a file nel sorgente', () => {
  const banned = [
    [/\bfetch\b/, 'fetch'], [/XMLHttpRequest|WebSocket|sendBeacon|EventSource/, 'rete del browser'], [/https?:\/\//, 'indirizzo web'], [/ls-x\.de|ls-tc\.de|yahoo\.com|traderepublic/i, 'sito di una fonte dei prezzi'],
    [/\b(lsQuote|lsHist|lsSearch|lsHistoryEur|lsRecentEur|quotesMany|historyEur|getJson|seedFromFeed|checkLsListing)\b/, 'funzione che interroga una fonte'],
    [/node:|child_process|\bprocess\.|readFileSync|writeFileSync|localStorage/, 'file, processi o memoria del dispositivo'],
  ];
  for (const file of Object.keys(PURE)) {
    const src = read(file);
    for (const [re, what] of banned) assert.ok(!re.test(src), `${file}: contiene ${what} (${re})`);
  }
});

test('moduli della regola LS: usarli non fa partire richieste (fetch sostituito da una sentinella)', async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => {
    calls++;
    throw new Error('richiesta di rete non ammessa');
  };
  try {
    const F = await import('../lib/lsfresh.js');
    const C = await import('../lib/controllo.js');
    const now = Date.parse('2026-12-05T13:00:00Z');
    const quote = { at: 1796426504339, value: { price: 94.21, priceEur: 94.21, changePct: 0.03927192498621057, marketTime: 1796425200 } };
    const hist = { at: 1796426577716, value: { dTs: [1796256000, 1796421601], dCl: [160.4, 155.67] } };
    const S = F.lsSession(now);
    const r = F.lsReading(quote, now);
    assert.equal(r.state, 'close');
    assert.equal(F.closeFromDaily(hist, S).price, 155.67);
    assert.equal([F.readingLabel(r), F.waitReason(r), F.lastLabel(r), F.readingText(r)].length, 4);
    assert.equal(C.auditFeed({ 1: quote }, { 1: hist }, now).checked, 1);
    assert.equal(C.auditLive({ generatedAt: new Date(now).toISOString(), quotes: { 'LS:1': { priceEur: 94.21, changePct: 0.0393, src: 'ls', at: quote.at, mt: 1796425200, kind: 'intraday' } } }, { 1: quote }, now).same, 1);
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(calls, 0);
});

test('modulo condiviso con il browser: lib/lsfresh.js riesporta public/js/lsfresh.js', async () => {
  const pub = await import('../public/js/lsfresh.js');
  const lib = await import('../lib/lsfresh.js');
  for (const name of Object.keys(pub)) assert.equal(lib[name], pub[name], name);
  for (const name of ['FRESH', 'SESSION', 'DOUBT_DAYS', 'KINDS', 'berlinWall', 'wallToUtc', 'lsSession', 'sessionOfDay', 'prevSessionDay', 'kindOf', 'lsPoint', 'lsReading', 'noLsReading', 'readingValid', 'lsClock', 'lsDayLabel', 'sessionDayLabel', 'lsMoney', 'readingLabel', 'waitReason', 'lastLabel', 'readingText']) assert.ok(name in pub, name);
  for (const name of ['closeFromDaily', 'closeEntry', 'explainClose']) assert.equal(typeof lib[name], 'function', name);
  assert.ok(/^export \* from '\.\.\/public\/js\/lsfresh\.js';\r?$/m.test(read('lib/lsfresh.js'))); // \r?: con i fine riga di Windows
});
