// Sezioni «in crescita live»: regole che valgono per le righe «comprando adesso» (ordine, prezzi, testi).
// Le funzioni pure stanno in public/js/buynet.js; app.js non si può eseguire in node, quindi dove serve si controlla
// sul testo del sorgente che la tabella usi davvero quelle funzioni.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buyNet, shownCompare, shownRanks, buyPrices, priceNote } from '../public/js/buynet.js';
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

// ---- D2: i prezzi della riga sono riferiti al prezzo di acquisto ----

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
/** Numero scritto in una frase («−1,5%», «+2,4%», «102,42 €») riportato a numero. */
const num = (s) => Number(String(s).replace(/[.]/g, '').replace(',', '.').replace('−', '-').replace(/[^0-9.+-]/g, ''));
/** Moltiplicatori del periodo come in app.js: lordo (dividendi compresi) e solo prezzo (tolti i dividendi distribuiti). */
const factors = (net, vol, days, dy = 0) => {
  const d = forecast(net, vol, days);
  const grossF = Math.exp(d.lnMean);
  return { d, grossF, pxF: grossF * (1 - dy) ** (days / 365) };
};

test('sezioni live: prezzo di adesso, prezzo più probabile e differenza partono dal prezzo di acquisto, non dal prezzo della previsione', () => {
  const { d, grossF, pxF } = factors(0.4, 0.3, 30);
  const x = buyPrices(100, 104, pxF, grossF);
  assert.equal(x.now, 104, 'il prezzo di adesso è il prezzo di acquisto');
  near(x.target, 100 * pxF);
  assert.ok(pxF - 1 > 0.02 && x.diff < 0, 'sul prezzo della previsione sarebbe +2,4%: dal prezzo di acquisto è negativa');
  near(x.diff, x.target / 104 - 1);
  near(x.diff, buyNet(d, 100, 104).gross); // senza dividendi: lo stesso rialzo della cella «Più probabile»
  near(x.divs, 0);
  near(buyPrices(100, 100, pxF, grossF).diff, pxF - 1);
  assert.equal(buyPrices(100, 160, pxF, grossF), null, 'prezzi non confrontabili: nessun numero');
  assert.equal(buyPrices(100, 104, null, grossF), null);
  assert.equal(buyPrices(null, 104, pxF, grossF), null);
});

test('sezioni live: con un prezzo di acquisto più basso la differenza non supera mai quella della previsione (da 1 giorno a 5 anni)', () => {
  for (const days of [1, 7, 14, 30, 60, 90, 365, 1095, 1825]) {
    const { d, grossF, pxF } = factors(0.12, 0.3, days);
    const same = buyPrices(100, 100, pxF, grossF);
    for (const ratio of [0.72, 0.9, 0.9931, 0.999]) {
      const x = buyPrices(100, 100 * ratio, pxF, grossF);
      near(x.target, 100 * ratio * pxF); // stesso rialzo dal prezzo di acquisto: il prezzo più probabile scende con lui
      assert.ok(x.diff <= same.diff + 1e-12, `${days} gg, rapporto ${ratio}: ${x.diff} > ${same.diff}`);
      near(x.gross, buyNet(d, 100, 100 * ratio).gross);
    }
    for (const ratio of [1.001, 1.03, 1.2]) {
      const x = buyPrices(100, 100 * ratio, pxF, grossF);
      near(x.target, same.target); // prezzo di acquisto più alto: stesso prezzo finale in euro
      assert.ok(x.diff < same.diff);
      near(x.gross, buyNet(d, 100, 100 * ratio).gross);
    }
  }
});

test('sezioni live: con i dividendi distribuiti la variazione del prezzo e la parte dei dividendi sono due numeri distinti, e tornano', () => {
  const { d, grossF, pxF } = factors(0.08, 0.25, 1095, 0.05);
  const x = buyPrices(50, 50, pxF, grossF);
  assert.ok(x.target < 50 && x.diff < 0, 'tolti i dividendi il prezzo più probabile sta sotto il prezzo di acquisto');
  assert.ok(x.gross > 0.14 && x.divs > 0.15);
  near(x.diff + x.divs, x.gross);
  near(x.gross, buyNet(d, 50, 50).gross);
  const text = priceNote(x);
  // la percentuale scritta accanto al prezzo più probabile è quella del solo prezzo
  const m = text.match(/prezzo più probabile ([0-9.,]+) €: ([+−-]?[0-9.,]+)% dal prezzo di acquisto/);
  assert.ok(m, text);
  near(num(m[1]) / 50 - 1, num(m[2]) / 100, 0.0011);
  assert.ok(num(m[2]) < 0);
  assert.match(text, /senza i dividendi distribuiti nel periodo/);
  assert.match(text, /con i dividendi \+14,[0-9]%/);
  // senza dividendi una sola percentuale, quella del prezzo
  const n = factors(0.08, 0.25, 1095);
  const t0 = priceNote(buyPrices(50, 50, n.pxF, n.grossF));
  assert.doesNotMatch(t0, /dividendi/);
  const m0 = t0.match(/prezzo più probabile ([0-9.,]+) €: ([+−-]?[0-9.,]+)% dal prezzo di acquisto/);
  near(num(m0[1]) / 50 - 1, num(m0[2]) / 100, 0.0011);
});

test('app.js: nelle sezioni live prezzo attuale, prezzo più probabile e differenze usano il prezzo di acquisto', () => {
  const calc = fnBody('rowValuesCalc');
  assert.match(calc, /price: lvRow \? \(lvRow\.price > 0 \? lvRow\.price : null\) : q\?\.priceEur \?\? null/);
  for (const k of ['pxDiff', 'pxMed', 'pm6', 'pm6Now', 'pm6L52']) {
    const line = calc.split(/\r?\n/).find((s) => s.includes(`defineProperty(v, '${k}',`));
    assert.ok(line && /get: \(\) => \{ if \(lvRow\) (return|\{ const t =) lvPx\(/.test(line), `${k}: nelle sezioni live dal prezzo di acquisto`);
  }
  assert.match(fnBody('npBuy'), /buyPrices\(base, v\.price, /);
  assert.match(fnBody('npCell'), /priceNote\(b\)/);
});
