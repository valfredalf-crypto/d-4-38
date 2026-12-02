import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmedGrowth } from '../public/js/trend.js';

const near = (a, b) => Math.abs(a - b) < 1e-9;

test('crescita confermata: alta solo se il titolo è salito e ci si aspetta che salga ancora', () => {
  // salito (+8%) e atteso in salita (+5%): media geometrica
  assert.ok(near(confirmedGrowth(0.08, 0.05), Math.sqrt(0.08 * 0.05)));
  assert.ok(Math.abs(confirmedGrowth(0.08, 0.05) - 0.0632) < 1e-4);
  // conta l'accordo: +20% passato con solo +1% atteso vale meno di +8% con +5%
  assert.ok(confirmedGrowth(0.2, 0.01) < confirmedGrowth(0.08, 0.05));
  // una delle due negativa: la crescita non è confermata, vale quella negativa
  assert.equal(confirmedGrowth(0.2, -0.03), -0.03); // salito, ma il modello prevede un calo
  assert.equal(confirmedGrowth(-0.06, 0.1), -0.06); // prospettive buone, ma il prezzo sta scendendo
  assert.equal(confirmedGrowth(-0.06, -0.02), -0.06);
  assert.equal(confirmedGrowth(0.1, 0), 0);
});

test('crescita confermata: nessun salto quando una delle due passa per lo zero', () => {
  // previsione appena sopra e appena sotto lo zero: valori vicini (previsioni stabili)
  const up = confirmedGrowth(0.1, 1e-6);
  const down = confirmedGrowth(0.1, -1e-6);
  assert.ok(up > 0 && down < 0 && up - down < 0.001);
  // cresce con ciascuna delle due
  assert.ok(confirmedGrowth(0.1, 0.06) > confirmedGrowth(0.1, 0.05));
  assert.ok(confirmedGrowth(0.11, 0.05) > confirmedGrowth(0.1, 0.05));
});

test('crescita confermata: senza uno dei due dati non c’è valore', () => {
  assert.equal(confirmedGrowth(null, 0.05), null);
  assert.equal(confirmedGrowth(0.05, undefined), null);
  assert.equal(confirmedGrowth(NaN, 0.05), null);
  assert.equal(confirmedGrowth(0.05, Infinity), null);
});

test('momentum: limitato a ±100% quando il prezzo attuale è crollato quasi a zero', async () => {
  const { meanReversionIndicator, MOMENTUM_CAP } = await import('../public/js/analyze.js');
  assert.equal(MOMENTUM_CAP, 1);
  // titolo sceso da 10 € a 0,01 €: senza limite il rapporto sarebbe di decine di migliaia per cento
  const crash = [...Array(40).fill(10), ...Array(11).fill(2), 0.01];
  assert.equal(meanReversionIndicator(crash), -1);
  // andamento normale: valore invariato
  const up = Array.from({ length: 60 }, (_, k) => 100 + k);
  const v = meanReversionIndicator(up);
  assert.ok(v > 0 && v < 0.2);
  assert.equal(meanReversionIndicator(up.slice(0, 30)), null); // meno di un anno di storico
});
