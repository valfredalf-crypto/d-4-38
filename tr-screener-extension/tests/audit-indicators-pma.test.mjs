import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Read-only audit: execute selected original functions; never execute the browser app.
// Failing tests document defects in the frozen 5.3.1 candidate.
const filename = process.env.TR_INDICATORS_SOURCE || new URL('../content.js', import.meta.url);
const source = fs.readFileSync(filename, 'utf8');
const between = (start, end) => {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `Source anchors missing: ${start}`);
  return source.slice(a, b);
};
const declaration = (name) => {
  const line = source.split('\n').find((l) => l.startsWith(`  const ${name} =`));
  assert.ok(line, `Declaration missing: ${name}`);
  return line;
};
const now = Date.parse('2026-12-09T14:00:00Z');
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
function harness(extra = {}) {
  const clock = { now };
  const context = vm.createContext({ pgQuoteOverride:new WeakMap(),
    Date: class extends Date { static now() { return clock.now; } }, clock,
    LIVE_T0: now - 3 * 86400000, perf: {}, liveTk: new Map(),
    SN0: (r, k) => Number.isFinite(r[k]) ? r[k] : null,
    SN: (r, k) => Number.isFinite(r[k]) ? r[k] : null,
    PX: (r) => r.price,
    r2: (v) => Math.round(v * 100) / 100, virg: String,
    medi: (a) => { a = [...a].sort((a, b) => a - b); return a.length % 2 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; },
    etfC: { rows: [] }, VALX: { ver: 0 }, peFix: () => undefined,
    idxNorm: (r) => r.underlyingIndex,
    pmaEtfOk: () => '', pmaPeBase: (r) => r.peRatio,
    PMA_KEYS: { index: 'family' }, PMA_FAM: { family: { s: 16, a: 20 } }, PMA_CAL: { index: [20, 1] },
    oraTxt: (t) => new Date(t).toISOString(),
    isEtfRow: (r) => !!r.etfType, secPE: { sector: 20 }, SECK: 'sector', peMedS: 20,
    estSeg: () => ({ e: null, unaTantum: false }),
    isLev: () => false, isBondEtf: () => false,
    ...extra,
  });
  vm.runInContext([
    between('  function modelLiveQuote(', '\n  const SN ='),
    between('  let pmaMedC =', '\n  // formula dell\'utente: PMA'),
    declaration('pmaCalc'),
    between('  function pmaPx(', '\n  // calcolo diretto:'),
    between('  function pmaEtfDir(', '\n  // STIMA (utente'),
    between('  function pmaDati(', '\n  const pmaVal'),
    declaration('ETF_FASCE'), declaration('etfPct'), declaration('terz'), declaration('terPts'),
    between('  let terPeer =', '\n  function terAvgPeers('),
  ].join('\n'), context, { filename: String(filename) });
  return context;
}
const etf = () => ({ isin: 'AUDIT-ETF', name: 'Synthetic fixture', etfType: 'Equity', underlyingIndex: 'index', peRatio: 20, price: 100 });

test('PMA formula signs and units: fair 80 at price 100 means +25%, not a +25% upside', () => {
  const h = harness();
  const expensive = vm.runInContext('pmaCalc(100, 20, 25)', h);
  near(expensive.pma, 80); near(expensive.diff, 25);
  const cheap = vm.runInContext('pmaCalc(80, 20, 16)', h);
  near(cheap.pma, 100); near(cheap.diff, -20);
  near(vm.runInContext('pmaCalc(100, 20, 20).diff', h), 0);
});

test('ETF current price and current P/E scale together, leaving theoretical reference price invariant', () => {
  const row = etf(), h = harness({ row, etfC: { rows: [row] } });
  h.liveTk.set(row.isin, { px: 100, t: now - 1000, tt: now - 1000 });
  const first = vm.runInContext('pmaEtfDir(row)', h);
  h.liveTk.set(row.isin, { px: 110, t: now, tt: now });
  const second = vm.runInContext('pmaEtfDir(row)', h);
  near(first.pma, 80); near(second.pma, 80);
  near(first.v, 25); near(second.v, 37.5);
});

test('stock PMA is a theoretical earnings-multiple valuation, independent of actual acquisition basis', () => {
  const row = { isin: 'AUDIT-STOCK', price: 100, 'fundamental.peRatio': 25, sector: 'sector', unitCostBasisEUR: 10 };
  const h = harness({ row });
  near(vm.runInContext('pmaDati(row).pma', h), 80);
  row.unitCostBasisEUR = 200;
  near(vm.runInContext('pmaDati(row).pma', h), 80);
});

test('ETF convenience percentage stays in its declared band and is monotonic', () => {
  const h = harness();
  for (const margin of [0, .5, 1]) {
    let previous = -Infinity;
    for (let n = 0; n <= 60; n++) {
      h.score = n / 10; h.margin = margin;
      const actual = vm.runInContext('etfPct(score, margin)', h);
      const [low, high] = h.score >= 5 ? [75, 100] : h.score >= 3 ? [40, 75] : [0, 40];
      assert.ok(actual >= low && actual <= high);
      assert.ok(actual >= previous); previous = actual;
    }
  }
  near(vm.runInContext('etfPct(6,1)', h), 100);
});

test('PMA must reject the same expired quote rejected by the common live-price selector', () => {
  const row = etf(), h = harness({ row, etfC: { rows: [row] } });
  h.liveTk.set(row.isin, { px: 110, t: now - 2 * 86400000, tt: now - 2 * 86400000 });
  assert.equal(vm.runInContext('modelLiveQuote(row)', h), null);
  assert.equal(vm.runInContext('pmaEtfDir(row).live', h), false);
});

test('PMA must use the newest market timestamp, not merely the newest response receipt', () => {
  const row = etf(), h = harness({ row, etfC: { rows: [row] } });
  h.perf[row.isin] = { px: 100, t: now - 1000, tt: now - 1000 };
  h.liveTk.set(row.isin, { px: 110, t: now, tt: now - 3600000 });
  near(vm.runInContext('modelLiveQuote(row).px', h), 100);
  near(vm.runInContext('pmaEtfDir(row).P', h), 100);
});

test('live P/E tercile score stays unchanged after the bounded 3-second cache refresh when all peers scale uniformly', () => {
  const rows = [5, 6, 7.5, 8, 9, 10, 11, 12, 13].map((peRatio, i) => ({ isin: `P${i}`, peRatio }));
  let scale = 1;
  const h = harness({ etfC: { rows }, SN: (r, key) => key === 'peRatio' ? r.peRatio * scale : null });
  near(vm.runInContext('terPts(7.5, terPeers().pe)', h), 2);
  scale = 1.1;
  h.clock.now += 3001;
  // Expected fresh first tercile: 8 * 1.1 = 8.8; 7.5 * 1.1 remains in the first tercile.
  near(vm.runInContext('terPts(8.25, terPeers().pe)', h), 2);
});
