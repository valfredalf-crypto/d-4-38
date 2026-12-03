import test from 'node:test';
import assert from 'node:assert/strict';
import { findJumps, crossCheck, repairHistory, splitLike, suspicious, sameSecurity, robustSigma } from '../lib/repair.js';
import { summarize } from '../lib/verify.js';

const WEEK = 604800;
const T0 = 1.6e9;
// serie settimanale deterministica: oscillazioni del 2% circa attorno a una crescita lenta
function series(n, seed = 1) {
  let a = seed * 2654435761;
  const rnd = () => { a = (a ^ (a << 13)) >>> 0; a = (a ^ (a >>> 17)) >>> 0; a = (a ^ (a << 5)) >>> 0; return a / 4294967296 - 0.5; };
  const ts = [];
  const c = [100];
  for (let i = 0; i < n; i++) {
    ts.push(T0 + i * WEEK);
    if (i) c.push(c[i - 1] * Math.exp(0.001 + 0.04 * rnd()));
  }
  return { ts, c };
}
// seconda fonte: lo stesso titolo in un'altra valuta (cambio che si muove poco) e con un piccolo rumore
const other = (c, k = 1.1) => c.map((x, i) => x * k * (1 + 0.004 * Math.sin(i * 0.9)));
const vol = (c) => { const lr = []; for (let i = 1; i < c.length; i++) lr.push(Math.log(c[i] / c[i - 1])); const m = lr.reduce((s, v) => s + v, 0) / lr.length; return Math.sqrt(lr.reduce((s, v) => s + (v - m) ** 2, 0) / (lr.length - 1)); };

test('salti: si riconoscono il punto che rientra e lo scalino; i movimenti normali no', () => {
  const { ts, c } = series(200);
  assert.deepEqual(findJumps(ts, c), []);
  const dip = c.slice(); dip[120] = c[120] / 2; // prezzo dimezzato per una settimana
  assert.deepEqual(findJumps(ts, dip).map((j) => [j.i, j.kind]), [[120, 'revert']]);
  const split = c.map((x, i) => (i >= 90 ? x / 3 : x)); // frazionamento 3:1 non corretto
  const j = findJumps(ts, split);
  assert.deepEqual(j.map((x) => [x.i, x.kind]), [[90, 'step']]);
  assert.ok(Math.abs(Math.exp(j[0].log) - 1 / 3) < 0.02);
  assert.ok(robustSigma(dip) < 0.04); // la deviazione robusta non risente del salto
  assert.deepEqual(findJumps(ts.slice(0, 10), c.slice(0, 10)), []); // storico troppo corto
});

test('rapporti da frazionamento e salti sospetti', () => {
  for (const r of [0.5, 1 / 3, 0.25, 0.1, 2, 3, 10, 0.503, 1.96]) assert.equal(splitLike(r), true, String(r));
  for (const r of [0.6, 0.67, 1.5, 0.75, 1.4, 0.42, 2.4]) assert.equal(splitLike(r), false, String(r));
  assert.equal(suspicious({ kind: 'revert', log: Math.log(0.7) }), true);
  assert.equal(suspicious({ kind: 'step', log: Math.log(0.5) }), true);
  assert.equal(suspicious({ kind: 'step', log: Math.log(0.62) }), false); // crollo del 38%: movimento normale, non si tocca
});

test('riparazione: prezzo sbagliato per una settimana, smentito dalla seconda fonte', () => {
  const { ts, c } = series(260);
  const bad = c.slice(); bad[200] = c[200] * 0.5;
  const out = repairHistory({ timestamps: ts, closesEur: bad }, { timestamps: ts, closes: other(c) });
  assert.deepEqual(out.fixed.map((f) => [f.kind, f.date]), [['revert', new Date(ts[200] * 1000).toISOString().slice(0, 10)]]);
  assert.ok(Math.abs(out.history.closesEur[200] / c[200] - 1) < 0.05); // torna vicino al valore vero
  assert.ok(vol(out.history.closesEur) < vol(bad) / 2);
  assert.equal(bad[200], c[200] * 0.5); // l'originale non viene modificato
});

test('riparazione: frazionamento non corretto → i prezzi precedenti si riportano al livello nuovo', () => {
  const { ts, c } = series(260);
  const raw = c.map((x, i) => (i < 150 ? x * 3 : x)); // prima del frazionamento 3:1 il prezzo era il triplo
  const out = repairHistory({ timestamps: ts, closesEur: raw }, { timestamps: ts, closes: other(c) });
  assert.equal(out.fixed.length, 1);
  assert.equal(out.fixed[0].kind, 'step');
  for (const i of [0, 80, 149, 150, 259]) assert.ok(Math.abs(out.history.closesEur[i] / c[i] - 1) < 0.01, String(i));
  // raggruppamento 1:10 (il prezzo si moltiplica per dieci)
  const rev = c.map((x, i) => (i < 100 ? x / 10 : x));
  const out2 = repairHistory({ timestamps: ts, closesEur: rev }, { timestamps: ts, closes: other(c) });
  assert.equal(out2.fixed.length, 1);
  assert.ok(Math.abs(out2.history.closesEur[50] / c[50] - 1) < 0.01);
});

test('riparazione: un crollo vero, confermato dalla seconda fonte, non si tocca', () => {
  const { ts, c } = series(260);
  const crash = c.map((x, i) => (i >= 180 ? x * 0.5 : x)); // −50% reale in una settimana (stesso rapporto di un frazionamento 2:1)
  const h = { timestamps: ts, closesEur: crash };
  const out = repairHistory(h, { timestamps: ts, closes: other(crash) });
  assert.deepEqual([out.fixed.length, out.confirmed, out.unknown], [0, 1, 0]);
  assert.equal(out.history, h);
  // un movimento forte ma non «sospetto» (−38%) non viene nemmeno confrontato
  const drop = c.map((x, i) => (i >= 180 ? x * 0.62 : x));
  const out2 = repairHistory({ timestamps: ts, closesEur: drop }, { timestamps: ts, closes: other(c) });
  assert.deepEqual([out2.fixed.length, out2.confirmed, out2.unknown], [0, 0, 0]);
});

test('riparazione: senza seconda fonte, o con una che non è lo stesso titolo, lo storico resta com’è', () => {
  const { ts, c } = series(260);
  const bad = c.slice(); bad[200] = c[200] * 0.5;
  const h = { timestamps: ts, closesEur: bad };
  for (const ref of [null, { timestamps: [], closes: [] }]) {
    const out = repairHistory(h, ref);
    assert.deepEqual([out.fixed.length, out.unknown], [0, 1]);
    assert.equal(out.history, h);
  }
  // un altro titolo (rendimenti indipendenti): non può «smentire» nulla
  const alien = series(260, 7).c;
  assert.equal(sameSecurity(ts, bad, { timestamps: ts, closes: alien }, new Set([200])), false);
  assert.equal(repairHistory(h, { timestamps: ts, closes: alien }).fixed.length, 0);
  assert.equal(sameSecurity(ts, bad, { timestamps: ts, closes: other(c) }, new Set([200])), true);
  // seconda fonte troppo corta (meno di 52 settimane in comune)
  assert.equal(repairHistory(h, { timestamps: ts.slice(-40), closes: other(c).slice(-40) }).fixed.length, 0);
  // seconda fonte senza la settimana del salto
  const gap = { timestamps: ts.filter((_, i) => i !== 199 && i !== 200), closes: other(c).filter((_, i) => i !== 199 && i !== 200) };
  assert.equal(crossCheck({ i: 200, log: Math.log(0.5) }, ts, gap), 'unknown');
});

test('verifica: l’esito della riparazione compare tra i controlli', () => {
  const base = { reproChecked: 60, reproMismatch: [], total: 1000, invalid: [], stale: 10, excluded: 3, priceMismatch: 0, lsCompared: 20, lsDeviating: [], coverage: { n: 900, share: 0.9 }, samples: [] };
  const v = summarize({ ...base, repair: { checked: 500, instruments: 120, fixed: 180, unknown: 60 } });
  const c = v.checks.find((x) => x.id === 'hist');
  assert.equal(c.level, 'ok');
  assert.match(c.text, /500 storici/);
  assert.match(c.text, /corretti 180 salti in 120 strumenti/);
  assert.match(c.text, /60 strumenti hanno salti non verificabili/);
  assert.equal(summarize(base).checks.some((x) => x.id === 'hist'), false);
});
