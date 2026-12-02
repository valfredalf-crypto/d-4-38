import test from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32 } from '../public/js/montecarlo.js';
import { analyze, realizedVol, tableResult, DEFAULT_SETTINGS } from '../public/js/analyze.js';
import { probNetAtLeast } from '../public/js/riskgain.js';

test('volatilità realizzata: deviazione standard dei rendimenti settimanali annualizzata, sull’ultimo periodo', () => {
  // rendimenti settimanali alternati +2% / −2% (logaritmici): deviazione ≈ 2% → ≈ 14,4% l'anno
  const p = [100];
  for (let i = 1; i <= 200; i++) p.push(p[i - 1] * Math.exp(i % 2 ? 0.02 : -0.02));
  const v1 = realizedVol(p, 52);
  assert.ok(Math.abs(v1 - 0.02 * Math.sqrt(52)) < 0.003, String(v1));
  // conta solo l'ultimo periodo: ultimo anno calmo dopo anni agitati
  const q = [100];
  for (let i = 1; i <= 156; i++) q.push(q[i - 1] * Math.exp((i % 2 ? 1 : -1) * (i > 104 ? 0.005 : 0.04)));
  assert.ok(realizedVol(q, 52) < 0.05 && realizedVol(q, 156) > 0.2);
  // storico troppo corto per il periodo: nessun valore (serve almeno l'80%)
  assert.equal(realizedVol(p.slice(0, 40), 52), null);
  assert.equal(realizedVol(p.slice(0, 100), 156), null);
  assert.ok(realizedVol(p.slice(0, 130), 156) > 0);
  assert.equal(realizedVol(null, 52), null);
  assert.equal(realizedVol(Array(60).fill(10), 52), null); // prezzo fermo: volatilità nulla, nessun rapporto
});

test('previsione: porta la volatilità a 1 e 3 anni, pubblicata con i numeri della tabella', () => {
  const r = mulberry32(5);
  const closesEur = [40];
  const timestamps = [1_500_000_000];
  for (let i = 1; i < 521; i++) {
    closesEur.push(closesEur[i - 1] * Math.exp(0.0015 + (r() - 0.5) * 0.06));
    timestamps.push(1_500_000_000 + i * 7 * 86400);
  }
  const a = analyze({ instrument: { symbol: 'PRV.DE', isin: 'DE000PROVA01', type: 'stock', name: 'Prova' }, history: { timestamps, closesEur }, benchmark: null }, DEFAULT_SETTINGS);
  assert.ok(a.sim.ok && a.sim.vol1y > 0.05 && a.sim.vol1y < 0.3 && a.sim.vol3y > 0.05 && a.sim.vol3y < 0.3);
  const t = tableResult(a);
  assert.ok(Math.abs(t.sim.vol1y - a.sim.vol1y) < 1e-4 && Math.abs(t.sim.vol3y - a.sim.vol3y) < 1e-4);
  // storico di 2 anni: volatilità a 1 anno sì, a 3 anni no (e il campo non viene pubblicato)
  const b = analyze({ instrument: { symbol: 'NEW.DE', isin: 'DE000NUOVA02', type: 'stock', name: 'Nuova' }, history: { timestamps: timestamps.slice(-105), closesEur: closesEur.slice(-105) }, benchmark: null }, DEFAULT_SETTINGS);
  if (b.sim.ok) {
    assert.ok(b.sim.vol1y > 0);
    assert.equal(b.sim.vol3y, null);
    assert.equal('vol3y' in tableResult(b).sim, false);
  }
});

test('indicatore: probabilità di un netto alto ÷ volatilità, più alto con più probabilità o meno volatilità', () => {
  const dist = { lnMean: 0.12, sigma: 0.25, tax: 0.26, costs: 0.002 };
  const p25 = probNetAtLeast(dist, 0.25);
  const p50 = probNetAtLeast(dist, 0.5);
  assert.ok(p25 > p50 && p25 > 0 && p25 < 1);
  assert.ok(p25 / 0.2 > p25 / 0.3); // stessa probabilità, meno volatilità: rapporto più alto
  assert.ok(p25 / 0.25 > p50 / 0.25);
});
