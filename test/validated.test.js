import test from 'node:test';
import assert from 'node:assert/strict';
import { VALID, validChecks, validated } from '../public/js/validated.js';

// Microsoft, dai dati pubblicati il 3/12/2026 dopo la correzione
const GOOD = { years: 5, trend: 0.065, vol: 0.274, vol1: 0.347, vol3: 0.27, mdd: 0.31, b1: -0.025, b3: 0.111, b5: 0.27, leveraged: false, penny: false };

test('verificati: entra solo chi supera tutti i controlli sui dati', () => {
  const x = validated(GOOD);
  assert.equal(x.pass, true);
  assert.ok(Math.abs(x.score - 0.356) < 1e-12);
  assert.deepEqual(validChecks(GOOD).map((c) => c.key), ['sim', 'years', 'trend', 'volRatio', 'volSpan', 'mddVol']);
  const fail = (o, key) => {
    const y = validated({ ...GOOD, ...o });
    assert.equal(y.pass, false, key);
    assert.deepEqual(y.failed.map((c) => c.key), [key]);
  };
  fail({ years: 4 }, 'years'); // storico corto: previsioni meno verificate
  fail({ years: null }, 'years');
  fail({ trend: 0.029 }, 'trend');
  fail({ trend: -0.05 }, 'trend');
  // l'errore del 2/12/2026: volatilità del modello al 70% di quella realizzata
  fail({ vol: 0.27 * 0.7 }, 'volRatio');
  fail({ vol: 0.27 * 1.6, mdd: 0.31 }, 'volRatio');
  // storico con un salto anomalo: volatilità a 3 anni più del doppio di quella a 1 anno (frazionamento non corretto)
  fail({ vol1: 0.14, vol3: 0.27 }, 'volSpan');
  // caduta storica non credibile per quella volatilità (Greencoat Renewables: 79% con volatilità 19%)
  fail({ mdd: 0.99 }, 'mddVol');
  assert.equal(validated({ ...GOOD, vol: 0.19, vol1: 0.2, vol3: 0.19, mdd: 0.79 }).pass, false);
  // esattamente alle soglie: passa
  assert.equal(validated({ ...GOOD, trend: VALID.trend, years: VALID.years }).pass, true);
  assert.equal(validated(null), null);
});

test('verificati: un dato mancante non supera il controllo; leva e titoli a centesimi mai', () => {
  for (const k of ['trend', 'vol', 'mdd', 'b1', 'b3', 'b5']) assert.equal(validated({ ...GOOD, [k]: null }).pass, false, k);
  assert.equal(validated({ ...GOOD, vol1: null, vol3: null }).pass, false);
  assert.equal(validated({ ...GOOD, vol3: undefined }).pass, false); // senza i 3 anni non si può giudicare lo storico
  assert.equal(validated({ ...GOOD, b3: NaN }).score, null);
  assert.equal(validated({ ...GOOD, leveraged: true }).pass, false);
  assert.equal(validated({ ...GOOD, penny: true }).pass, false);
  assert.equal(validated({ ...GOOD, penny: true }).excluded, true);
});

test('verificati: ordine per somma del guadagno bilanciato a 1, 3 e 5 anni', () => {
  const etf = validated({ ...GOOD, b1: 0.023, b3: 0.179, b5: 0.36, vol: 0.158, vol1: 0.15, vol3: 0.15, mdd: 0.33, trend: 0.051 });
  const stock = validated(GOOD);
  assert.ok(etf.pass && etf.score > stock.score);
  // i motivi di esclusione sono scritti, con il valore misurato
  const bad = validated({ ...GOOD, years: 3, trend: 0.01 });
  assert.deepEqual(bad.failed.map((c) => c.tag), ['storico corto', 'tendenza']);
  assert.equal(bad.failed[1].val, '+1,0%');
});
