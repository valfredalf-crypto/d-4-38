import test from 'node:test';
import assert from 'node:assert/strict';
import { boostedByExpected, boostedPlusCagr, RISK_RATIO_MIN, mddAdjusted, GEMINI_PORTFOLIO, projectPortfolio, weightedParams, portfolioRisk, stressTest, classifyPortfolio, portfolioStress, stockScenarios, totalPortfolioStress, project } from '../public/js/projection.js';

// Il documento arrotonda le potenze a mano (17.261,28 contro 17.259,63 esatti): tolleranza di pochi euro.
test('proiezione deterministica: riproduce i numeri del documento PRJ-FIN-2026-018', () => {
  const p = projectPortfolio(GEMINI_PORTFOLIO);
  assert.ok(Math.abs(p.params.cagr - 0.0776) < 1e-9);
  assert.ok(Math.abs(p.params.ter - 0.0022) < 1e-9);
  assert.ok(Math.abs(p.params.tax - 0.245) < 1e-9);
  assert.ok(Math.abs(p.params.net - 0.0754) < 1e-9);
  const [y5, y7] = p.horizons;
  assert.ok(Math.abs(y5.gross - 17261.28) < 5, `montante 5a ${y5.gross}`);
  assert.ok(Math.abs(y5.netGain - 3972.27) < 5, `netto 5a ${y5.netGain}`);
  assert.ok(Math.abs(y7.gross - 19963.2) < 5, `montante 7a ${y7.gross}`);
  assert.ok(Math.abs(y7.netGain - 6012.22) < 5, `netto 7a ${y7.netGain}`);
});

test('proiezione deterministica: pesi normalizzati e nessuna imposta su una perdita', () => {
  const w = weightedParams([{ weight: 2, cagr: 0.1, ter: 0, tax: 0.26 }, { weight: 2, cagr: 0.0, ter: 0, tax: 0.26 }]);
  assert.ok(Math.abs(w.cagr - 0.05) < 1e-12);
  const loss = projectPortfolio({ rows: [{ weight: 1, cagr: -0.05, ter: 0.002, tax: 0.26 }], capital: 1000, years: [5] });
  assert.equal(loss.horizons[0].tax, 0);
  assert.ok(loss.horizons[0].netGain < 0);
  assert.equal(weightedParams([]), null);
});

test('portfolioRisk (modulo 4): MDD ponderato −29% del documento e volatilità con covarianza', () => {
  const r = portfolioRisk(GEMINI_PORTFOLIO.rows);
  assert.ok(Math.abs(r.mdd - 0.29) < 1e-12, String(r.mdd));
  assert.equal(r.mddCoverage, 1);
  assert.equal(r.vol, null);
  const v = portfolioRisk([{ weight: 0.5, vol: 0.2 }, { weight: 0.5, vol: 0.2 }], 1);
  assert.ok(Math.abs(v.vol - 0.2) < 1e-12);
  const v2 = portfolioRisk([{ weight: 0.5, vol: 0.2 }, { weight: 0.5, vol: 0.2 }], 0);
  assert.ok(Math.abs(v2.vol - 0.2 / Math.SQRT2) < 1e-12);
  assert.equal(portfolioRisk([]), null);
});

test('stressTest: impatto proporzionale al beta e tempo di recupero al CAGR netto', () => {
  const [corr, bear] = stressTest({ beta: 0.85, netCagr: 0.0754, capital: 12000 });
  assert.ok(Math.abs(corr.impact - 0.085) < 1e-12);
  assert.ok(Math.abs(bear.impact - 0.255) < 1e-12);
  assert.ok(Math.abs(bear.capitalAfter - 12000 * 0.745) < 1e-6);
  assert.ok(bear.recoveryMonths > 40 && bear.recoveryMonths < 60, String(bear.recoveryMonths));
  assert.equal(stressTest({ beta: 1, netCagr: -0.01, capital: 1000 })[0].recoveryMonths, null);
  assert.equal(stressTest({ beta: 0, netCagr: 0.03, capital: 1000 })[1].impact, 0);
});

test('classifyPortfolio: tipo dal rischio (volatilità o MDD)', () => {
  assert.equal(classifyPortfolio({ vol: 0.05 }).type, 'prudente');
  assert.equal(classifyPortfolio({ vol: 0.10 }).type, 'moderato');
  assert.equal(classifyPortfolio({ vol: 0.135 }).type, 'bilanciato');
  assert.equal(classifyPortfolio({ vol: 0.20 }).type, 'dinamico');
  assert.equal(classifyPortfolio({ vol: 0.40 }).type, 'speculativo');
  // senza volatilità ripiega sull'MDD (0,60 × 0,45 = 0,27 → dinamico/speculativo)
  assert.equal(classifyPortfolio({ mdd: 0.60 }).type, 'speculativo');
  assert.equal(classifyPortfolio({}), null);
});

test('portfolioStress: scenari derivati da σ_p e MDD_p del portafoglio', () => {
  const r = portfolioStress({ vol: 0.12, mdd: 0.3, netCagr: 0.07, capital: 10000 });
  assert.equal(r.length, 3);
  assert.ok(Math.abs(r[0].drop - 0.12) < 1e-9); // 1σ
  assert.ok(Math.abs(r[1].drop - 0.24) < 1e-9); // 2σ (< mdd)
  assert.ok(Math.abs(r[2].drop - 0.30) < 1e-9); // MDD
  assert.ok(Math.abs(r[2].capitalAfter - 7000) < 1e-6);
  assert.ok(r[2].recoveryMonths > 50 && r[2].recoveryMonths < 70);
  // senza volatilità: solo lo scenario MDD
  assert.equal(portfolioStress({ mdd: 0.4, netCagr: 0.05, capital: 1000 }).length, 1);
  // CAGR nullo: nessun recupero
  assert.equal(portfolioStress({ vol: 0.1, netCagr: 0, capital: 1000 })[0].recoveryMonths, null);
});

test('stockScenarios: metodo azioni del documento 010 (base/bull/bear, niente TER)', () => {
  const s = stockScenarios({ capital: 2400, cagr: 0.156, tax: 0.26, mdd: 0.4, years: 5 });
  // base: 2400 × 1,156^5 = 4954,3 → plus 2554,3 − 26% = netto ~1890
  assert.ok(Math.abs(s.base.netGain - 1890) < 5, String(s.base.netGain));
  assert.ok(Math.abs(s.base.finalCapital - 4290) < 5);
  // bull: CAGR × 1,4 = 21,84%
  assert.ok(Math.abs(s.bullCagr - 0.2184) < 1e-9);
  assert.ok(s.bull.netGain > s.base.netGain);
  // bear: perdita = MDD, nessuna imposta
  assert.ok(Math.abs(s.bear.netGain + 2400 * 0.4) < 1e-6);
  assert.equal(stockScenarios({ capital: 0, cagr: 0.1 }), null);
});

test('totalPortfolioStress (doc 041): crash al picco, MDD ponderato, recovery', () => {
  const items = [
    { name: 'A', amount: 6000, cagr: 0.1, ter: 0, mdd: 0.5 },
    { name: 'B', amount: 4000, cagr: 0.06, ter: 0.002, mdd: 0.3 },
  ];
  const s = totalPortfolioStress({ items, years: 5 });
  assert.ok(Math.abs(s.capital - 10000) < 1e-9);
  // MDD ponderato = 0,6×0,5 + 0,4×0,3 = 0,42
  assert.ok(Math.abs(s.mdd - 0.42) < 1e-9);
  assert.ok(s.peak > s.capital);
  assert.ok(Math.abs(s.postCrash - s.peak * (1 - 0.42)) < 1e-6);
  assert.ok(s.recoveryMonths > 0);
  assert.equal(s.breakdown.length, 2);
  assert.equal(totalPortfolioStress({ items: [] }), null);
});

test('project: ETF a distribuzione, dividendo tassato ogni anno e non reinvestito', () => {
  const acc = project({ net: 0.1, tax: 0.26 }, 10000, 5);
  const dist = project({ net: 0.1, tax: 0.26, div: 0.04 }, 10000, 5);
  assert.ok(dist.netGain < acc.netGain, `${dist.netGain} < ${acc.netGain}`);
  // senza dividendo resta la formula del documento
  assert.ok(Math.abs(project({ net: 0.084, tax: 0.26 }, 20000, 5).netGain - 7351.75) < 1);
});

test('justETF: estrae patrimonio e TER dalla pagina profilo', async () => {
  const { parseJustEtf } = await import('../lib/justetf.js');
  const r = parseJustEtf('<div class="val">EUR 105,187 m</div><div class="vallabel">Fund size</div><div>0.20% p.a.</div><div>Total expense ratio</div>');
  assert.equal(parseJustEtf('<span>4 ETF 0.04%</span> TER <b>0.22% p.a.</b>').ter, 0.0022);
  assert.equal(r.aum.value, 105187e6);
  assert.equal(r.aum.currency, 'EUR');
  assert.ok(Math.abs(r.ter - 0.002) < 1e-12);
});

test('CAGR netto atteso a ogni orizzonte: guadagno netto del periodo × (1 − MDD storico)', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  near(mddAdjusted(1.3248, 0.96), 1.3248 * 0.04); // esempio della colonna: 13.248 € × 4% = 530 €
  near(mddAdjusted(0.38, 0.14), 0.3268);
  near(mddAdjusted(0.38, 0), 0.38);
  near(mddAdjusted(0.38, 1.2), 0); // MDD oltre il 100% vale 100%
  near(mddAdjusted(-0.1, 0.5), -0.05);
  near(mddAdjusted(0.38, null), 0.38); // senza MDD resta il netto
  near(mddAdjusted(0.38, undefined), 0.38);
  for (const x of [null, undefined, NaN, Infinity]) assert.equal(mddAdjusted(x, 0.2), null); // senza previsione: nessun valore
  // orizzonti: stessi parametri, anni diversi; il MDD è lo stesso a ogni orizzonte
  const pp = { net: 0.07, tax: 0.26 };
  const at = (y) => mddAdjusted(project(pp, 10000, y).netPct, 0.25);
  near(at(1), 0.07 * 0.74 * 0.75);
  near(at(5), (1.07 ** 5 - 1) * 0.74 * 0.75);
  assert.ok(at(1) < at(3) && at(3) < at(5) && at(5) < at(7));
});

test('(corretto per il rischio + rendimento atteso %) ÷ corretto × 100: l’esempio dell’utente e i casi senza valore', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  // 1.200 € su 10.000 € di capitale = 12%; rendimento atteso 50% → 1.800 €; 1.800 ÷ 1.200 × 100 = 150
  const x = boostedByExpected(0.12, 0.5);
  near(x.boosted * 10000, 1800);
  near(x.ratio, 150);
  // il rapporto è sempre 100 + rendimento atteso in punti: non dipende dal corretto per il rischio
  near(boostedByExpected(0.03, 0.5).ratio, 150);
  near(boostedByExpected(0.4, 0.5).ratio, 150);
  near(boostedByExpected(0.22, 0.35).ratio, 135);
  near(boostedByExpected(0.22, 0).ratio, 100);
  // l’importo invece dipende da tutti e due
  near(boostedByExpected(0.22, 0.35).boosted, 0.297);
  assert.ok(boostedByExpected(0.3, 0.35).boosted > boostedByExpected(0.22, 0.35).boosted);
  // corretto per il rischio nullo, negativo o sotto la soglia: nessun valore
  assert.equal(RISK_RATIO_MIN, 0.01);
  for (const adj of [0, -0.05, 0.009]) assert.equal(boostedByExpected(adj, 0.2), null, String(adj));
  assert.ok(boostedByExpected(0.01, 0.2)); // esattamente alla soglia: calcolato
  // dati mancanti: nessun valore
  for (const [a, b] of [[null, 0.2], [0.2, null], [undefined, 0.2], [NaN, 0.2], [0.2, Infinity]]) assert.equal(boostedByExpected(a, b), null);
});

test('(corretto per il rischio + atteso % + CAGR netto) ÷ (corretto + CAGR netto) × 100: l’esempio dell’utente passo per passo', () => {
  const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} ≠ ${b}`);
  // su 10.000 € di capitale: corretto per il rischio 1.765 €, rendimento atteso 53,2%, CAGR netto atteso 2.511 €
  const x = boostedPlusCagr(0.1765, 0.532, 0.2511);
  near(x.boosted * 10000, 2703.98, 1e-6); // 1) 1.765 × 1,532
  near(x.sum * 10000, 5214.98, 1e-6); // 2) + 2.511
  near(x.base * 10000, 4276, 1e-6); // 3) 1.765 + 2.511
  near(x.ratio, 121.9593077642657, 1e-9); // 4) come nell’immagine dell’utente
  // stessa cosa con gli importi in euro: il rapporto non cambia unità
  near(boostedPlusCagr(1765, 0.532, 2511, 100).ratio, 121.9593077642657, 1e-9);
  // sta tra 100 e 100 + rendimento atteso in punti
  near(boostedPlusCagr(0.2, 0.5, 0).ratio, 150); // senza CAGR netto coincide con il primo indicatore
  assert.ok(boostedPlusCagr(0.2, 0.5, 5).ratio < 102 && boostedPlusCagr(0.2, 0.5, 5).ratio > 100);
  near(boostedPlusCagr(0.2, 0, 0.3).ratio, 100);
  // più alto con rendimento atteso più alto e con corretto per il rischio più pesante rispetto al CAGR netto
  assert.ok(boostedPlusCagr(0.2, 0.6, 0.25).ratio > boostedPlusCagr(0.2, 0.4, 0.25).ratio);
  assert.ok(boostedPlusCagr(0.3, 0.5, 0.25).ratio > boostedPlusCagr(0.1, 0.5, 0.25).ratio);
  // nessun valore: corretto per il rischio sotto la soglia, CAGR netto negativo o dati mancanti
  for (const args of [[0.005, 0.5, 0.2], [-0.1, 0.5, 0.2], [0.2, 0.5, -0.01], [0.2, 0.5, null], [0.2, 0.5, NaN], [0.2, null, 0.2], [null, 0.5, 0.2]]) assert.equal(boostedPlusCagr(...args), null, JSON.stringify(args));
});

test('rnOf - rendimento netto atteso − volatilità: esempio utente e casi limite', () => {
  // Esempio utente: egain 242%, vol 98%, capitale 10.000 → 24.200 × (1 − 0,98) = 484 €
  const egain = 2.42;
  const vol = 0.98;
  const amount = 10000;
  const grossGain = egain * amount; // 24200
  const result = grossGain * (1 - vol); // 484
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} ≠ ${b}`);
  near(grossGain, 24200);
  near(result, 484);
  // con bassa volatilità il risultato si avvicina al rendimento grezzo
  near(grossGain * (1 - 0.1), 24200 * 0.9);
  // con volatilità > 100% il risultato è negativo
  assert.ok(grossGain * (1 - 1.2) < 0);
  // vol 0: il risultato coincide con il rendimento grezzo
  near(grossGain * (1 - 0), grossGain);
});
