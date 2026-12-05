import test from 'node:test';
import assert from 'node:assert/strict';
import { eur0, eurSigned, signClass, pct, pctSigned, netLines } from '../public/js/format.js';
import { buyNet } from '../public/js/buynet.js';
import { projectShort } from '../public/js/projection.js';

test('importi e percentuali che arrotondati valgono zero: né segno né colore', () => {
  for (const z of [-0.0823, 0.2003, 0.49, -0.49, 0, -0]) {
    assert.equal(eurSigned(z), '0 €');
    assert.equal(signClass(z), '');
  }
  assert.equal(pct(-0.0000082, true, 1), '0,0%');
  assert.equal(pct(0.00002, true, 1), '0,0%');
  assert.equal(pct(-0.0004, false, 1), '0,0%');
  assert.equal(pct(-0.004, true, 0), '0%');
  assert.equal(pctSigned(-0.0000082), '0,0%');
  assert.equal(pctSigned(0), '0,0%');
  assert.equal(eur0(-0.3), '0 €');
});

test('segno meno tipografico e punto delle migliaia anche a 4 cifre', () => {
  assert.equal(eurSigned(-0.6146), '−1 €');
  assert.equal(signClass(-0.6146), 'neg');
  assert.equal(eurSigned(0.5), '+1 €');
  assert.equal(signClass(0.5), 'pos');
  assert.equal(eurSigned(-0.5), '−1 €');
  assert.equal(eurSigned(1960.2), '+1.960 €');
  assert.equal(eurSigned(-2895.3), '−2.895 €');
  assert.equal(eurSigned(12345.6), '+12.346 €');
  assert.equal(eurSigned(NaN), '–');
  assert.equal(eurSigned(null), '–');
  assert.equal(signClass(NaN), '');
  // percentuali: quelle dell'app restano scritte come prima, tranne lo zero
  assert.equal(pct(0.215, true, 1), '+21,5%');
  assert.equal(pct(-0.196, true, 1), '-19,6%');
  assert.equal(pct(0.5, false, 0), '50%');
  assert.equal(pct(null), '–');
  // nelle celle con gli importi in euro il meno della percentuale è lo stesso degli importi
  assert.equal(pctSigned(-0.196), '−19,6%');
  assert.equal(pctSigned(0.215), '+21,5%');
  assert.equal(pctSigned(NaN), '–');
});

test('celle «Più probabile» a 1 giorno: mai «-0 €», «+0 €», «−0 €» o «-0,0%»', () => {
  const CAP = 10000;
  // i casi del controllo: previsione 14%/anno con volatilità 27%, 15% con 25%, 12% con 30%, a 1 giorno
  for (const [net, vol] of [[0.14, 0.27], [0.15, 0.25], [0.12, 0.3]]) {
    const h = projectShort({ cagr: net, ter: 0, tax: 0.26, net }, CAP, 1 / 365, { vol, orderCost: 1, positions: 1 });
    const b = buyNet({ lnMean: h.lnMean, sigma: h.sigma, tax: 0.26, costs: h.costs / CAP }, 100, 100);
    const texts = [eurSigned(b.median * CAP), eurSigned(b.real * CAP), pctSigned(b.median), ...netLines({ real: b.real, p: b.p, medianEur: b.median * CAP, lossEur: b.expLoss * CAP })];
    for (const t of texts) assert.ok(!/[-−+]0 €|[-−+]0,0%|-/.test(t), `«${t}»`);
    if (Math.abs(b.median * CAP) < 0.5) assert.equal(signClass(b.median * CAP), '', 'un importo che arrotondato vale 0 € non ha colore');
  }
});

test('righe sotto il valore grande: una sotto l’altra e corte, perché sul telefono le celle non vanno a capo', () => {
  const full = netLines({ real: -0.0153, p: 0.56, medianEur: 95.2, lossEur: 248.4 });
  assert.deepEqual(full, ['−1,5% · P 56%', 'più prob. +95 €', '− perdite 248 €']); // le stesse informazioni di prima, impilate
  // senza volatilità mancano le perdite attese e la probabilità: resta solo la percentuale
  assert.deepEqual(netLines({ real: 0.012, p: null, medianEur: 120, lossEur: null }), ['+1,2%']);
  assert.deepEqual(netLines({ real: -0.00001, p: 0.5, medianEur: -0.2, lossEur: 0.2 }), ['0,0% · P 50%', 'più prob. 0 €', '− perdite 0 €']);
  // importi da 1 € a 99.999 €, guadagni e perdite: nessuna riga oltre 20 caratteri (prima una sola riga di oltre 40)
  for (const m of [1, 95, 862, 1960, 12345, 99999])
    for (const s of [1, -1])
      for (const p of [0.04, 0.5, 0.56, 1]) {
        const lines = netLines({ real: (s * m) / 10000, p, medianEur: s * m, lossEur: m });
        assert.equal(lines.length, 3);
        for (const l of lines) assert.ok(l.length <= 20, `riga troppo lunga per il telefono (${l.length} caratteri): «${l}»`);
      }
});
