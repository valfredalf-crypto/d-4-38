import test from 'node:test';
import assert from 'node:assert/strict';
import { simulate, netReturn, historicalMaxDrawdown, mulberry32, DEFAULT_OPTIONS, score, credibleGain } from '../public/js/montecarlo.js';

function gbmSeries(n, muAnnual, volAnnual, seed = 1) {
  const r = mulberry32(seed);
  const out = [100];
  for (let i = 1; i < n; i++) {
    const z = Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());
    out.push(out[i - 1] * Math.exp(muAnnual / 52 + (volAnnual / Math.sqrt(52)) * z));
  }
  return out;
}

test('drawdown storico', () => {
  assert.equal(historicalMaxDrawdown([100, 120, 60, 90, 130]), 0.5);
  assert.equal(historicalMaxDrawdown([1, 2, 3]), 0);
});

test('costi e tasse', () => {
  const o = { ...DEFAULT_OPTIONS, amount: 1000, orderCost: 1, spreadPct: 0, taxRate: 26 };
  // +100% lordo: 999*2 - 1 = 1997 → profitto 997 → netto 997*0.74
  assert.ok(Math.abs(netReturn(1, o) - (997 * 0.74) / 1000) < 1e-12);
  // in perdita non si pagano tasse
  assert.ok(Math.abs(netReturn(-0.5, o) - (999 * 0.5 - 1 - 1000) / 1000) < 1e-12);
});

test('simulazione: storico insufficiente', () => {
  const r = simulate(gbmSeries(50, 0.05, 0.2), { sims: 100 });
  assert.equal(r.ok, false);
});

test('simulazione: statistiche coerenti e riproducibili', () => {
  const prices = gbmSeries(520, 0.07, 0.18);
  const a = simulate(prices, { sims: 1500 });
  const b = simulate(prices, { sims: 1500 });
  assert.equal(a.ok, true);
  assert.deepEqual(a.netMedian, b.netMedian);
  assert.ok(a.netP5 <= a.netMedian && a.netMedian <= a.netP95);
  assert.ok(a.mddMedian <= a.mddP95 && a.mddP95 < 1);
  assert.equal(a.fan.length, 21);
  assert.equal(a.histogram.counts.reduce((s, x) => s + x, 0), 1500);
});

test('parametri prospettici: deriva e volatilità imposte', () => {
  const prices = gbmSeries(520, 0.3, 0.2, 7);
  for (const method of ['bootstrap', 'gbm']) {
    const r = simulate(prices, { sims: 4000, method, targetDrift: 0.05, targetVol: 0.15 });
    assert.ok(Math.abs(r.annualDrift - 0.05) < 1e-9);
    assert.ok(Math.abs(r.annualVol - 0.15) < 1e-9);
    // mediana del rendimento lordo a 5 anni ≈ exp(5·0.05) − 1 ≈ 28%
    assert.ok(Math.abs(r.grossMedian - (Math.exp(0.25) - 1)) < 0.06, `${method}: ${r.grossMedian}`);
  }
});

test('volatilità più alta → perdita massima maggiore', () => {
  const prices = gbmSeries(520, 0.08, 0.2, 3);
  const lo = simulate(prices, { sims: 2000, targetDrift: 0.06, targetVol: 0.1 });
  const hi = simulate(prices, { sims: 2000, targetDrift: 0.06, targetVol: 0.4 });
  assert.ok(hi.mddP95 > lo.mddP95);
  assert.ok(hi.ratio > lo.ratio);
});

test('rapporto con guadagno negativo = Infinity', () => {
  const s = score({ mddP95: 0.3, mddMedian: 0.2, netP5: -0.2, netMedian: -0.01, netMean: 0.02 }, {});
  assert.equal(s.ratio, Infinity);
  assert.ok(Math.abs(score({ mddP95: 0.3, netMedian: 0.6 }, {}).ratio - 0.5) < 1e-12);
});

test('probAtLeast: probabilità decrescenti con la soglia e coerenti con probLoss', () => {
  const prices = [];
  let p = 100;
  const rnd = mulberry32(7);
  for (let i = 0; i < 520; i++) prices.push((p *= Math.exp(0.002 + 0.03 * (rnd() - 0.5))));
  const s = simulate(prices, { sims: 500, seed: 1 });
  const v = s.probAtLeast;
  for (let i = 1; i < v.length; i++) assert.ok(v[i] <= v[i - 1]);
  assert.ok(Math.abs(s.probAtLeast[0] - (1 - s.probLoss)) < 1e-9);
});

test('ratioFinal: perdita finale nel 5% peggiore ÷ guadagno mediano', () => {
  const prices = [];
  let p = 100;
  const rnd = mulberry32(3);
  for (let i = 0; i < 520; i++) prices.push((p *= Math.exp(0.0015 + 0.06 * (rnd() - 0.5))));
  const s = simulate(prices, { sims: 800, seed: 2 });
  assert.ok(Math.abs(s.finalLoss - Math.max(0, -s.netP5)) < 1e-9);
  if (s.netMedian > 0) assert.ok(Math.abs(s.ratioFinal - s.finalLoss / s.netMedian) < 1e-9);
});

test('balanced: guadagni attesi − 2,25 × perdite attese, coerente con la media', () => {
  const prices = [];
  let p = 100;
  const rnd = mulberry32(5);
  for (let i = 0; i < 520; i++) prices.push((p *= Math.exp(0.002 + 0.08 * (rnd() - 0.5))));
  const s = simulate(prices, { sims: 600, seed: 3 });
  assert.ok(s.expGain - s.expLoss <= s.netMean + 1e-9, 'con il tetto ai guadagni non supera la media');
  assert.equal(credibleGain(0.3, 0.5), 0.3);
  assert.ok(Math.abs(credibleGain(50, 0.5) - (0.5 + Math.log1p(49.5))) < 1e-12);
  assert.ok(Math.abs(s.balanced - (s.expGain - 2.25 * s.expLoss)) < 1e-9);
});

test('equivalente certo: tra il minimo e la media, più basso con più volatilità', async () => {
  const { certaintyEquivalent } = await import('../public/js/montecarlo.js');
  const calm = [0.05, 0.06, 0.07, 0.08];
  const wild = [-0.5, 0.0, 0.3, 0.46]; // stessa media (6,5%), molto più dispersa
  const ceCalm = certaintyEquivalent(calm);
  const ceWild = certaintyEquivalent(wild);
  assert.ok(ceCalm > 0.05 && ceCalm < 0.065);
  assert.ok(ceWild < ceCalm, 'più rischio → equivalente certo più basso');
  assert.ok(ceWild > -0.5);
  assert.ok(Math.abs(certaintyEquivalent([0.1, 0.1, 0.1]) - 0.1) < 1e-12, 'risultato certo → equivalente certo uguale');
});

test('scenari letti a 1, 2 e 3 anni: stessi scenari, risultati a 5 anni invariati, perdite attese e probabilità coerenti', async () => {
  const { MID_YEARS } = await import('../public/js/montecarlo.js');
  const { tableResult } = await import('../public/js/analyze.js');
  assert.deepEqual(MID_YEARS, [1, 2, 3]);
  const prices = gbmSeries(400, 0.07, 0.2);
  const a = simulate(prices, { sims: 2000, targetDrift: 0.07, targetVol: 0.2 });
  const b = simulate(prices, { sims: 2000, targetDrift: 0.07, targetVol: 0.2, midYears: [] });
  // nessuna estrazione casuale in più: i risultati a 5 anni sono identici con o senza orizzonti intermedi
  for (const k of ['netMedian', 'netP25', 'netP10', 'probLoss', 'expLoss', 'balanced', 'mddMedian']) assert.equal(a[k], b[k], k);
  assert.deepEqual(Object.keys(a.mid), ['1', '2', '3']);
  assert.deepEqual(Object.keys(b.mid), []);
  for (const y of [1, 2, 3]) {
    const x = a.mid[y];
    assert.ok(Number.isFinite(x.netMedian) && x.netP25 <= x.netMedian);
    assert.ok(x.probLoss >= 0 && x.probLoss <= 1 && x.expLoss >= 0 && x.expLoss <= 1);
    // guadagno bilanciato e perdita massima all'orizzonte, come a fine periodo
    assert.ok(Number.isFinite(x.balanced) && x.maxLoss > 0 && x.maxLoss < 1);
  }
  // con rendimento atteso positivo il mediano cresce con l'orizzonte e le perdite attese restano sotto il capitale
  assert.ok(a.mid[1].netMedian < a.mid[3].netMedian && a.mid[3].netMedian < a.netMedian);
  assert.ok(a.mid[1].probLoss > a.probLoss);
  // la perdita massima (drawdown nello scenario sfavorevole) può solo crescere allungando l'orizzonte
  assert.ok(a.mid[1].maxLoss <= a.mid[2].maxLoss && a.mid[2].maxLoss <= a.mid[3].maxLoss && a.mid[3].maxLoss <= a.maxLoss);
  assert.ok(a.mid[1].netMedian < a.mid[2].netMedian && a.mid[2].netMedian < a.mid[3].netMedian);
  // altre metriche di perdita: drawdown mediano e perdita finale nel 5% peggiore
  const med = simulate(prices, { sims: 2000, targetDrift: 0.07, targetVol: 0.2, lossMetric: 'mdd_median' });
  assert.ok(med.mid[3].maxLoss < a.mid[3].maxLoss);
  // pubblicati in forma compatta con i numeri della tabella
  const pub = tableResult({ sim: a, forward: {} }).sim.mid;
  assert.ok(Math.abs(pub[2].b - a.mid[2].balanced) < 1e-4 && Math.abs(pub[2].d - a.mid[2].maxLoss) < 1e-4);
  // riproducibile
  assert.deepEqual(simulate(prices, { sims: 2000, targetDrift: 0.07, targetVol: 0.2 }).mid, a.mid);
  // orizzonti oltre la fine della simulazione: ignorati
  assert.deepEqual(Object.keys(simulate(prices, { sims: 200, years: 2 }).mid), ['1']);
  // pubblicazione compatta
  const tr = tableResult({ forward: {}, sim: { netMedian: 0.3, mid: a.mid } });
  assert.deepEqual(Object.keys(tr.sim.mid['1']), ['m', 'q', 'l', 'e', 's5', 'b', 'd', 'dm']); // b: guadagno bilanciato, d: perdita massima, dm: drawdown mediano
  // il drawdown mediano sta sotto la perdita massima (scenario sfavorevole) e cresce con l'orizzonte
  assert.ok(a.mid[1].mddMedian < a.mid[1].maxLoss && a.mid[1].mddMedian <= a.mid[3].mddMedian && a.mid[3].mddMedian <= a.mddMedian);
  assert.ok(Math.abs(tr.sim.mid['3'].dm - a.mid[3].mddMedian) < 1e-4);
  assert.ok(Math.abs(tr.sim.mid['3'].m - a.mid[3].netMedian) < 1e-4);
  assert.equal('mid' in tableResult({ forward: {}, sim: { netMedian: 0.3 } }).sim, false);
});

test('scenari a 1 e 3 anni: perdita media nel 5% peggiore (es5) per il Netto Reale per periodo', () => {
  const prices = gbmSeries(400, 0.08, 0.3);
  const a = simulate(prices, { sims: 2000, targetDrift: 0.08, targetVol: 0.3 });
  for (const y of [1, 3]) {
    const x = a.mid[y];
    assert.ok(x.es5 >= 0 && x.es5 <= 1);
    // la perdita media nel 5% peggiore è peggiore della perdita media su tutti gli scenari
    assert.ok(x.es5 >= x.expLoss - 1e-9);
  }
  // cresce con l'orizzonte e resta sotto quella a 5 anni
  assert.ok(a.mid[1].es5 <= a.es5 + 1e-9 && a.mid[3].es5 <= a.es5 + 1e-9);
});
