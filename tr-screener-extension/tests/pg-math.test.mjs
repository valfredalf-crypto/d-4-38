import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { pgNetDistribution, pgNormalCdf } from './helpers/pg-math.mjs';

const plain = { grossMedian: 1.05, taxBasis: 1, sigma: .2, capital: 5000, taxRate: .26, spread: .002 };
test('unknown or invalid forecast stays unavailable, never zero-filled', () => {
  for (const patch of [{ grossMedian: null }, { taxBasis: undefined }, { sigma: NaN }, { sigma: -1 }, { capital: 1 }, { spread: 1 }])
    assert.equal(pgNetDistribution({ ...plain, ...patch }), null);
});
test('no costs and no tax recover the exact lognormal expectation and probability', () => {
  const z = pgNetDistribution({ ...plain, buyFee: 0, sellFee: 0, spread: 0, taxRate: 0 });
  assert.ok(Math.abs(z.meanNet - (1.05 * Math.exp(.2 ** 2 / 2) - 1)) < 1e-14);
  assert.ok(Math.abs(z.probabilityProfit - pgNormalCdf(Math.log(1.05) / .2)) < 1e-14);
});
test('capital change recomputes fixed fees AND probability', () => {
  const small = pgNetDistribution({ ...plain, capital: 100 });
  const large = pgNetDistribution({ ...plain, capital: 5000 });
  assert.ok(large.meanNet > small.meanNet);
  assert.ok(large.probabilityProfit > small.probabilityProfit);
  assert.notEqual(small.meanNetEur * 50, large.meanNetEur);
});
test('zero volatility uses deterministic strict profit, including exact break-even', () => {
  const z = pgNetDistribution({ grossMedian: 1, taxBasis: 1, sigma: 0, buyFee: 0, sellFee: 0, spread: 0 });
  assert.equal(z.meanNet, 0); assert.equal(z.probabilityProfit, 0);
  assert.equal(pgNetDistribution({ ...plain, sigma: 0, grossMedian: 1.2 }).probabilityProfit, 1);
  assert.equal(pgNetDistribution({ ...plain, sigma: 0, grossMedian: .9 }).probabilityProfit, 0);
});
test('tax is averaged over outcomes, not charged on the mean gain', () => {
  const z = pgNetDistribution({ grossMedian: Math.exp(-(.4 ** 2) / 2), taxBasis: 1, sigma: .4, buyFee: 0, sellFee: 0, spread: 0 });
  assert.ok(Math.abs(z.meanFinal - 1) < 1e-14);
  assert.ok(z.expectedTax > 0); assert.ok(z.meanNet < 0);
});
test('centering on the fundamental mean gives no return bonus for volatility, including sigma=3', () => {
  for (const sigma of [0, .2, 1, 3]) {
    const grossMean = 1.08;
    const z = pgNetDistribution({ grossMedian: grossMean * Math.exp(-sigma * sigma / 2),
      taxBasis: 1, sigma, buyFee: 0, sellFee: 0, spread: 0, taxRate: 0 });
    assert.ok(Math.abs(z.meanFinal - grossMean) < 1e-12);
    assert.ok(Math.abs(z.meanNet - .08) < 1e-12);
  }
});
test('mean and probability use the SAME after-cost/tax payoff', () => {
  const z = pgNetDistribution(plain);
  const invested = 1 - 1 / 5000, m = 1.05 * invested * .998, B = invested;
  const payoff = x => x - 1 - 1 / 5000 - .26 * Math.max(x - B, 0);
  let expected = 0, positive = 0, mass = 0;
  // Independent midpoint quadrature of the original payoff against normal density.
  const N = 200000, dz = 16 / N;
  for (let i = 0; i < N; i++) {
    const normal = -8 + (i + .5) * dz;
    const w = Math.exp(-normal * normal / 2) / Math.sqrt(2 * Math.PI) * dz;
    const n = payoff(m * Math.exp(.2 * normal));
    expected += w * n; positive += w * Number(n > 0); mass += w;
  }
  assert.ok(Math.abs(mass - 1) < 1e-10);
  assert.ok(Math.abs(expected - z.meanNet) < 2e-7);
  assert.ok(Math.abs(positive - z.probabilityProfit) < 2e-5);
});
test('deductible stock fees lower expected tax compared with non-deductible ETF fees', () => {
  const etf = pgNetDistribution({ ...plain, buyFee: 10, sellFee: 10 });
  const stock = pgNetDistribution({ ...plain, buyFee: 10, sellFee: 10, deductibleFees: true });
  assert.ok(stock.expectedTax < etf.expectedTax);
  assert.ok(stock.meanNet > etf.meanNet);
});
test('expected-net ranking differs from double-weighting by profit probability', () => {
  const rows = [{ meanNet: .10, probabilityProfit: .55 }, { meanNet: .08, probabilityProfit: .99 }];
  assert.equal([...rows].sort((a, b) => b.meanNet - a.meanNet)[0], rows[0]);
  assert.equal([...rows].sort((a, b) => b.meanNet * b.probabilityProfit - a.meanNet * a.probabilityProfit)[0], rows[1]);
});
test('all requested horizons plus retained three-month column have consistent finite metrics', () => {
  for (const years of [1 / 52, 1 / 12, .25, 1, 3, 5]) {
    const z = pgNetDistribution({ ...plain, grossMedian: 1.05 ** years, sigma: .2 * Math.sqrt(years) });
    assert.ok(z && Number.isFinite(z.meanNet));
    assert.ok(z.p10Net <= z.medianNet && z.medianNet <= z.p90Net);
    assert.ok(z.probabilityProfit >= 0 && z.probabilityProfit <= 1);
  }
});

