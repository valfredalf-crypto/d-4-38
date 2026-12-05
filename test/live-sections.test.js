// Sezioni «in crescita live»: regole che valgono per le righe «comprando adesso» (ordine, prezzi, testi).
// Le funzioni pure stanno in public/js/buynet.js; app.js non si può eseguire in node, quindi dove serve si controlla
// sul testo del sorgente che la tabella usi davvero quelle funzioni.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buyNet, shownCompare, shownRanks } from '../public/js/buynet.js';
import { projectShort } from '../public/js/projection.js';

const APP = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
/** Corpo di una funzione di app.js (dalla riga `function nome(` alla prossima riga che comincia con `function ` o `const `). */
const fnBody = (name) => {
  const start = APP.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `funzione ${name} non trovata in app.js`);
  const rest = APP.slice(start + 1);
  const end = rest.search(/\r?\n(?:function |const |let |\/\/ )/);
  return end > 0 ? rest.slice(0, end) : rest;
};
const CAP = 10000;
const forecast = (net = 0.12, vol = 0.3, days = 30) => {
  const h = projectShort({ cagr: net, ter: 0, tax: 0.26, net }, CAP, days / 365, { vol, orderCost: 1, positions: 1 });
  return { lnMean: h.lnMean, sigma: h.sigma, tax: 0.26, costs: h.costs / CAP, vol };
};

// ---- D4: ordine e posizione per il valore mostrato ----

test('sezioni live: l’ordine per «Più probabile» segue il valore mostrato (dal prezzo di acquisto), non la previsione al suo prezzo', () => {
  // A ha la previsione più alta, ma il suo prezzo di acquisto è già salito del 4%: comprando adesso rende meno di B
  const dA = forecast(0.6, 0.3, 30);
  const dB = forecast(0.3, 0.3, 30);
  const rows = [
    { name: 'a', id: 'A', atBase: buyNet(dA, 100, 100).real, shown: buyNet(dA, 100, 104).real },
    { name: 'b', id: 'B', atBase: buyNet(dB, 100, 100).real, shown: buyNet(dB, 100, 100).real },
    { name: 'c', id: 'C', atBase: 0.5, shown: null }, // non calcolabile comprando adesso: in fondo, senza posizione
    { name: 'd', id: 'D', atBase: 0.4, shown: NaN },
  ];
  assert.ok(rows[0].atBase > rows[1].atBase, 'al prezzo della previsione A sta davanti a B');
  assert.ok(rows[0].shown < rows[1].shown, 'comprando adesso B sta davanti ad A');
  const desc = [...rows].sort(shownCompare((r) => r.shown, -1)).map((r) => r.id);
  assert.deepEqual(desc, ['B', 'A', 'C', 'D']);
  const asc = [...rows].sort(shownCompare((r) => r.shown, 1)).map((r) => r.id);
  assert.deepEqual(asc, ['A', 'B', 'C', 'D'], 'i valori mancanti restano in fondo anche in ordine crescente');
  const ranks = shownRanks(rows, (r) => r.shown, (r) => r.id);
  assert.equal(ranks.get('B'), 1);
  assert.equal(ranks.get('A'), 2);
  assert.equal(ranks.has('C'), false);
  assert.equal(ranks.has('D'), false);
});

test('sezioni live: a parità di valore mostrato l’ordine è per nome (stabile tra un ridisegno e l’altro)', () => {
  const rows = [{ name: 'zeta', id: 'Z', shown: 0.01 }, { name: 'alfa', id: 'A', shown: 0.01 }];
  assert.deepEqual([...rows].sort(shownCompare((r) => r.shown, -1)).map((r) => r.id), ['A', 'Z']);
  assert.deepEqual([...shownRanks(rows, (r) => r.shown, (r) => r.id)], [['A', 1], ['Z', 2]]);
});

test('app.js: nelle sezioni live ordinamento e posizione delle colonne «Più probabile» usano il valore mostrato, non la classifica generale', () => {
  const sort = fnBody('sortRowsBase');
  const live = sort.indexOf('if (liveMode()) return rows.sort(shownCompare(');
  const stable = sort.indexOf('stablePositions(');
  assert.ok(live >= 0, 'sortRowsBase: ramo delle sezioni live con shownCompare');
  assert.ok(stable > live, 'sortRowsBase: la classifica generale viene dopo il ramo delle sezioni live');
  const rank = fnBody('rankMap');
  const liveR = rank.indexOf('if (liveMode())');
  assert.ok(liveR >= 0 && rank.indexOf('shownRanks(') > liveR, 'rankMap: ramo delle sezioni live con shownRanks');
  assert.ok(rank.indexOf('stablePositions(') > liveR, 'rankMap: la classifica generale viene dopo il ramo delle sezioni live');
});
