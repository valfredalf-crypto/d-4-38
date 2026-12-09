import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { pgNetDistribution } from './helpers/pg-math.mjs';

const before = readFileSync(new URL('./fixtures/m2-v5.2.1.js', import.meta.url), 'utf8');
const after = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const extractM2 = text => text.slice(text.indexOf('  function m2NetRaw('), text.indexOf('  function m2Up(', text.indexOf('  function m2NetRaw(')));
function m2(source, { etf = true, horizon = 1, spread = .002, dividend = 0, returnPct = 12 } = {}) {
  const ctx = { Math, Number, r: { isin: 'ITTEST' }, h: horizon,
    raStima: () => ({ P: returnPct, T: () => returnPct, A: 0, G1: 0, G2: 0, dpaid: dividend, govt: false, voci: [['Base', returnPct]] }),
    m2In: () => ({ etf, sig: .2, bond: false }), mddOf: () => ({ v: 20 }), raPen: () => 0,
    convPrezzo: () => null, perf: { ITTEST: { m: 1, m3: 2 } }, raCrescita: () => ({}),
    modelLiveQuote: () => spread === undefined ? null : ({ sp: spread }),
    clamp: (x, a, b) => Math.max(a, Math.min(b, x)), sigAnno: () => .18,
    RA: { sm: .15, phi: [1, .4, .15, 0, 0], pen: { e: { cap: 1 }, s: { cap: 2.5 } } },
    azLim: x => x, r2: x => Math.round(x * 100) / 100, virg: String, sigScen: (r, s) => s };
  return JSON.parse(JSON.stringify(vm.runInNewContext(extractM2(source) + '\nm2NetRaw(r,h)', ctx)));
}
test('PG-only cost patch preserves all legacy M2 values and existing numerical components', () => {
  for (const etf of [false, true]) for (const horizon of [1 / 52, 1 / 12, .25, 1, 3, 5]) for (const spread of [0, .003, .2, null]) for (const dividend of [0, 3]) {
    const a = m2(before, { etf, horizon, spread, dividend }), b = m2(after, { etf, horizon, spread, dividend });
    for (const key of Object.keys(a)) if (key.startsWith('pg')) delete a[key];
    for (const key of Object.keys(b)) if (key.startsWith('pg')) delete b[key];
    if (!etf) { for (const k of Object.keys(a)) if (['tDiv','net','V','B','gross','div','gain','tax','taxDiv','netGain'].includes(k)) { delete a[k]; delete b[k]; } if (dividend) continue; }
    assert.deepEqual(b, a);
  }
});
test('PG accumulates stamp on expected year-end values independently from taxable growth', () => {
  for (const horizon of [.25, .5, 1, 2, 5]) {
    const z = m2(after, { horizon, returnPct: 12 });
    assert.ok(Math.abs(z.pgGrossMean - 1.12 ** horizon) < 1e-14);
    assert.equal(z.pgMeanTaxBasis, 1);
    let expectedStamp = 0;
    for (let k = 1; k <= Math.floor(horizon); k++) expectedStamp += .002 * 1.12 ** k;
    const part = horizon % 1;
    if (part) expectedStamp += .002 * part * 1.12 ** horizon;
    assert.ok(Math.abs(z.pgStampCost - expectedStamp) < 1e-14);
  }
});
test('observed midpoint spread converts to bid/ask roundtrip and zero stays zero', () => {
  for (const [bid, ask] of [[100, 100], [99, 101], [90, 110], [1, 99]]) {
    const spread = (ask - bid) / ((ask + bid) / 2);
    const z = m2(after, { spread });
    assert.equal(z.pgQuotedSpread, spread); assert.equal(z.pgSpreadObserved, true);
    assert.ok(Math.abs((1 - z.pgSpread) - bid / ask) < 1e-14);
  }
  const bad = m2(after, { spread: -1 }); assert.equal(bad.pgSpread, null); assert.equal(bad.pgSpreadObserved, false);
  const absent = m2(after, { spread: null }); assert.equal(absent.pgSpread, .002); assert.equal(absent.pgSpreadObserved, false);
});
function pg(overrides = {}) {
  const start = after.indexOf('  function probGuad('), end = after.indexOf('  // euro su 5.000 investiti', start);
  const n = { net: 5, sig: .2, tGain: .26, pgGrossMean: 1.1, pgMeanTaxBasis: 1,
    pgSpread: 1 - 99 / 101, pgQuotedSpread: .02, pgSpreadObserved: true, pgStampCost: .0022, ...overrides.n };
  const ctx = { pgForecastReason:()=>'', fieldQuarantine: () => false, qualityFlags: () => [], qualityText: () => '', Math, Number, isEtfR:()=>false, PG_CAP: overrides.capital || 1000, pgNetDistribution,
    m2Cached: (r, k, f) => f(), m2Net: () => n, m2In: () => ({ etf: false, sigSrc: 'observed' }),
    sigScen: () => overrides.sigma ?? .2, pgErr: () => 0 };
  vm.createContext(ctx); vm.runInContext(after.slice(start, end), ctx);
  return ctx.probGuad({}, 1);
}
test('PG applies stamp after tax with identical shift of all payoff statistics and correct probability', () => {
  const a = pg({ n: { pgStampCost: 0 } }), b = pg();
  const costPct = .0022 * (1 - 1 / 1000) * 100;
  assert.equal(a.expectedTax, b.expectedTax);
  for (const key of ['g', 'median', 'p10', 'p90']) assert.ok(Math.abs(a[key] - b[key] - costPct) < 1e-12, key);
  assert.ok(b.v < a.v);
});
test('deterministic PG matches independent after-cost/tax/holding-cost accounting', () => {
  const z = pg({ sigma: 0 }), capital = 1000, invested = (capital - 1) / capital;
  const proceeds = 1.1 * invested * 99 / 101;
  const taxableBasis = invested + 2 / capital;
  const stamp = .0022 * invested;
  const expected = (proceeds - 1 - 1 / capital - .26 * Math.max(0, proceeds - taxableBasis) - stamp) * 100;
  assert.ok(Math.abs(z.g - expected) < 1e-12);
  assert.equal(z.v, expected > 0 ? 100 : 0);
  assert.equal(z.quotedSpread, .02);
});
test('CSV PG reproduction inputs include the exact post-tax cost and both spread definitions', () => {
  assert.match(after, /postTaxCost: z\.postTaxCost/);
  assert.match(after, /quotedSpread: n\.pgQuotedSpread, spreadObserved: n\.pgSpreadObserved/);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.ok(after.includes(`netmean-live-quality-${manifest.version}`));
});
