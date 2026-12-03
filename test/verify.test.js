import test from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint, outputHash, resultInvalid, intervalCoverage, rotatingSample, summarize, stability, volCoherence, predictCheck, withCheck, STABILITY_TOL, VOL_RATIO } from '../lib/verify.js';

const good = { forward: { expected: 0.08, vol: 0.2 }, sim: { probLoss: 0.2, netGain: 0.3 }, mom: { w1: 0.01, w4: -0.02 } };
const base = { reproChecked: 60, reproMismatch: [], total: 1000, invalid: [], stale: 10, excluded: 3, priceMismatch: 0, lsCompared: 20, lsDeviating: [], coverage: { n: 900, share: 0.9 }, samples: [] };

test('impronte: stessi dati → stessa impronta, dati diversi → impronta diversa', () => {
  const h = { timestamps: [1, 2, 3], closesEur: [10, 11, 12] };
  assert.equal(fingerprint(h, 12), fingerprint({ timestamps: [1, 2, 3], closesEur: [10, 11, 12] }, 12));
  assert.notEqual(fingerprint(h, 12), fingerprint(h, 12.01));
  assert.notEqual(fingerprint(h, 12), fingerprint({ timestamps: [1, 2, 3], closesEur: [10, 11, 12.5] }, 12));
  assert.equal(outputHash(good), outputHash(JSON.parse(JSON.stringify(good))));
});

test('previsioni non valide riconosciute; errori e previsioni corrette no', () => {
  assert.equal(resultInvalid(good), false);
  assert.equal(resultInvalid({ error: 'x' }), false);
  assert.equal(resultInvalid({ ...good, forward: { expected: NaN, vol: 0.2 } }), true);
  assert.equal(resultInvalid({ ...good, forward: { expected: 0.1, vol: 0 } }), true);
  assert.equal(resultInvalid({ ...good, sim: { probLoss: 1.2 } }), true);
  assert.equal(resultInvalid({ ...good, mom: { w1: -1.5 } }), true);
});

test('copertura degli intervalli: serie regolare dentro, salto anomalo fuori', () => {
  const calm = { closesEur: Array.from({ length: 80 }, (_, k) => 100 * Math.exp(0.001 * k + 0.02 * Math.sin(k))) };
  const jump = { closesEur: calm.closesEur.map((x, k) => (k >= 78 ? x * 2 : x)) };
  const c = intervalCoverage([calm, jump], 4);
  assert.equal(c.n, 2);
  assert.equal(c.inside, 1);
  assert.equal(intervalCoverage([{ closesEur: [1, 2, 3] }], 4).n, 0); // storico troppo corto
});

test('campione che ruota: deterministico nella stessa ora, diverso nel tempo, mai più di k', () => {
  const list = Array.from({ length: 1000 }, (_, i) => i);
  const a = rotatingSample(list, 20, 3600e3 * 5);
  assert.deepEqual(a, rotatingSample(list, 20, 3600e3 * 5 + 1000));
  assert.notDeepEqual(a, rotatingSample(list, 20, 3600e3 * 6));
  assert.equal(a.length, 20);
  assert.deepEqual(rotatingSample([1, 2], 20), [1, 2]);
});

test('esito: tutto in ordine → ok', () => {
  const v = summarize(base);
  assert.equal(v.status, 'ok');
  assert.ok(v.checks.every((c) => c.level === 'ok'));
});

test('esito: risultato non riproducibile → fail (non si pubblica)', () => {
  const v = summarize({ ...base, reproMismatch: ['AAA'] });
  assert.equal(v.status, 'fail');
  assert.equal(v.checks.find((c) => c.id === 'repro').level, 'fail');
});

test('esito: pochi numeri non validi → avviso; molti → fail', () => {
  assert.equal(summarize({ ...base, invalid: ['A'] }).status, 'warn');
  assert.equal(summarize({ ...base, invalid: Array.from({ length: 10 }, (_, i) => 'S' + i) }).status, 'fail');
});

test('esito: prezzi lontani da LS Exchange o copertura anomala → avviso', () => {
  assert.equal(summarize({ ...base, lsDeviating: ['A', 'B', 'C', 'D', 'E', 'F'] }).status, 'warn');
  assert.equal(summarize({ ...base, coverage: { n: 900, share: 0.6 } }).status, 'warn');
  assert.equal(summarize({ ...base, stale: 200 }).status, 'warn');
});

test('riparazione automatica: pochi strumenti esclusi → si pubblica con avviso; troppi → non si pubblica', () => {
  const few = summarize({ ...base, quarantined: ['A', 'B'] });
  assert.equal(few.status, 'warn');
  assert.equal(few.checks.find((c) => c.id === 'repair').level, 'warn');
  const many = summarize({ ...base, quarantined: Array.from({ length: 30 }, (_, i) => 'S' + i) });
  assert.equal(many.status, 'fail');
  assert.equal(summarize({ ...base, quarantined: [] }).status, 'ok');
});

test('stabilità: a parità di storico una volatilità che salta è un errore, non una previsione', () => {
  const prev = { A: [0.25, 520], B: [0.2, 520], C: [0.3, 520], D: [0.4, 300], E: [0.22, 520] };
  const cur = {
    A: [0.251, 520], // invariata
    B: [0.14, 520], // −30% con lo stesso storico: il caso della volatilità implicita fasulla
    C: [0.33, 521], // +10% con una settimana in più: normale
    D: [0.2, 420], // storico diverso (altra fonte, molti dati in più): non si confronta
    E: [0.26, 521], // +18%: oltre la tolleranza
    N: [0.5, 100], // nuovo strumento: nessun confronto
  };
  const s = stability(prev, cur);
  assert.deepEqual([s.n, s.changed], [4, ['B', 'E']]);
  assert.equal(STABILITY_TOL, 0.15);
  // storico più corto di prima, valori mancanti o non validi: mai confrontati
  assert.equal(stability({ A: [0.2, 520] }, { A: [0.4, 519] }).n, 0);
  assert.equal(stability({ A: [0, 520], B: [0.2, null] }, { A: [0.4, 520], B: [0.4, 520] }).n, 0);
  assert.deepEqual(stability(null, cur), { n: 0, changed: [] });
  assert.deepEqual(stability(prev, null), { n: 0, changed: [] });
});

test('coerenza: la volatilità del modello resta vicina a quella realizzata', () => {
  const items = [
    { symbol: 'OK', vol: 0.26, real: 0.25 },
    { symbol: 'BASSA', vol: 0.1, real: 0.25 }, // 40% della realizzata
    { symbol: 'ALTA', vol: 0.8, real: 0.2 }, // 4 volte
    { symbol: 'LIMITE', vol: 0.15, real: 0.25 }, // esattamente al limite inferiore: accettata
    { symbol: 'MONETARIO', vol: 0.02, real: 0.002 }, // quasi senza oscillazioni: non si giudica dal rapporto
    { symbol: 'SENZA', vol: 0.2, real: null },
  ];
  const c = volCoherence(items);
  assert.deepEqual([c.n, c.low, c.high], [4, ['BASSA'], ['ALTA']]);
  assert.deepEqual(VOL_RATIO, [0.6, 3]);
  assert.deepEqual(volCoherence(null), { n: 0, low: [], high: [] });
});

test('riassunto: stabilità oltre il 3% blocca la pubblicazione, sotto avvisa; la coerenza avvisa soltanto', () => {
  const syms = (n) => Array.from({ length: n }, (_, i) => 'S' + i);
  const ok = summarize({ ...base, stability: { n: 1000, changed: [] }, volCoherence: { n: 1000, low: [], high: [] } });
  assert.equal(ok.status, 'ok');
  assert.deepEqual(ok.checks.filter((c) => c.id === 'stable' || c.id === 'vol').map((c) => c.level), ['ok', 'ok']);
  const few = summarize({ ...base, stability: { n: 1000, changed: syms(4) } }); // 0,4%: si pubblica senza avviso
  assert.equal(few.checks.find((c) => c.id === 'stable').level, 'ok');
  const some = summarize({ ...base, stability: { n: 1000, changed: syms(10) } }); // 1%: avviso
  assert.equal(some.checks.find((c) => c.id === 'stable').level, 'warn');
  assert.match(some.checks.find((c) => c.id === 'stable').text, /10 strumenti su 1000/);
  const many = summarize({ ...base, stability: { n: 1000, changed: syms(34) } }); // 3,4%: come nell'errore del 2/12/2026
  assert.equal(many.status, 'fail');
  const vol = summarize({ ...base, volCoherence: { n: 1000, low: syms(12), high: syms(3) } });
  assert.equal(vol.checks.find((c) => c.id === 'vol').level, 'warn');
  assert.equal(vol.status, 'warn');
  // primo aggiornamento (nessun precedente) o campione troppo piccolo: nessun giudizio
  assert.equal(summarize({ ...base, stability: null, volCoherence: { n: 50, low: syms(40), high: [] } }).checks.some((c) => c.id === 'stable' || c.id === 'vol'), false);
});

test('predittività sul passato: i numeri del backtest così come sono, avviso se le previsioni non reggono', () => {
  const s = { n: 6678, risk: { volRankCorr: 0.86, mddRankCorr: 0.749 }, returns: { inside90: 0.867, medianRankCorr: 0.268 }, byMedian: [{ realNetMedian: 0.27 }, { realNetMedian: 0.19 }, { realNetMedian: -0.479 }] };
  const c = predictCheck(s);
  assert.deepEqual([c.id, c.level], ['predict', 'ok']);
  assert.match(c.text, /86,7%/);
  assert.match(c.text, /correlazione 0,27/);
  assert.match(c.text, /moderata/);
  assert.match(c.text, /\+27,0%.*−47,9%/);
  assert.match(c.text, /non valori certi/);
  assert.equal(predictCheck({ ...s, returns: { inside90: 0.7, medianRankCorr: 0.3 } }).level, 'warn'); // intervalli troppo stretti
  assert.equal(predictCheck({ ...s, returns: { inside90: 0.9, medianRankCorr: 0.05 } }).level, 'warn'); // classifica senza legame col reale
  assert.match(predictCheck({ ...s, returns: { inside90: 0.9, medianRankCorr: 0.2 } }).text, /debole/);
  assert.equal(predictCheck(null), null);
  assert.equal(predictCheck({ n: 50, returns: { inside90: 0.9, medianRankCorr: 0.3 } }), null); // campione troppo piccolo
  // aggiunta a una verifica già riassunta: un avviso cambia l’esito, non si duplica
  const v = summarize(base);
  const w = withCheck(v, { id: 'predict', label: 'x', level: 'warn', text: 'y' });
  assert.deepEqual([v.status, w.status, w.checks.length], ['ok', 'warn', v.checks.length + 1]);
  assert.equal(withCheck(w, { id: 'predict', label: 'x', level: 'ok', text: 'z' }).checks.length, w.checks.length);
  assert.equal(withCheck(v, null), v);
});
