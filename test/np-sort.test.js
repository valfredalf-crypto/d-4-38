import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectShort } from '../public/js/projection.js';
import { expectedLoss } from '../public/js/buynet.js';
import { stabilizeRanks } from '../public/js/stable.js';

// app.js usa il DOM e non è importabile in node: i primi due test leggono il testo delle funzioni che decidono l'ordine.
const src = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const body = (name) => {
  const a = src.indexOf(`\nfunction ${name}(`);
  assert.ok(a >= 0, name);
  return src.slice(a, src.indexOf('\n}\n', a));
};

test('«Più probabile»: le posizioni stabili (ordinamento e colonna #) usano il valore mostrato in cella, non il mediano', () => {
  const b = body('stablePositions');
  assert.match(b, /npCached\(i, days\)\?\.real\b/);
  assert.doesNotMatch(b, /\?\.median\b/);
});

test('sezioni live: ordinamento e posizione sul valore della riga (comprando adesso), non sulla previsione pubblicata', () => {
  const sb = body('sortRowsBase');
  assert.match(sb, /shortMode\(\) && \/\^np/);
  assert.match(sb, /if \(liveMode\(\)\) return rows\.sort\(shownCompare/);
  assert.match(body('rankMap'), /if \(liveMode\(\)\) \{\s*(\/\/[^\n]*\n\s*)?const k = npSortKey\(\);/);
});

test('con cinque strumenti l’ordine per valore mostrato è diverso da quello per mediano', () => {
  const cap = 10000, tax = 0.26;
  const row = ([s, net, vol]) => {
    const h = projectShort({ cagr: net, ter: 0, tax, net, volDrag: 1 }, cap, 90 / 365, { vol, orderCost: 1, positions: 1 });
    const median = Math.max(-cap, h.medianNet) / cap;
    return { s, median, real: Math.max(-1, median - expectedLoss(h.lnMean, h.sigma, tax, h.costs / cap)) };
  };
  const rows = [['A', 0.25, 0.55], ['B', 0.15, 0.35], ['C', 0.08, 0.16], ['D', 0.03, 0.05], ['E', 0.02, 0.005]].map(row);
  const order = (f) => {
    const pos = stabilizeRanks(rows.slice().sort((a, b) => b[f] - a[f]).map((r) => r.s), null);
    return rows.slice().sort((a, b) => pos.get(a.s) - pos.get(b.s));
  };
  const desc = (list) => list.every((r, k) => k === 0 || list[k - 1].real >= r.real);
  assert.deepEqual(order('real').map((r) => r.s), ['E', 'D', 'C', 'B', 'A']);
  assert.ok(desc(order('real')));
  assert.deepEqual(order('median').map((r) => r.s), ['B', 'A', 'C', 'D', 'E']);
  assert.ok(!desc(order('median')));
});
