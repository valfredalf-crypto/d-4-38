/**
 * Pure, non-executing portfolio scenarios. All money is EUR.
 *
 * planBalancedReallocation({positions, candidates, cashEUR, horizonDays, asOf,
 *   constraints?, cashAnnualRatePct?=0, cashTaxRate?=0})
 * rankNewInvestments({candidates, capitalEUR, horizonDays, asOf, constraints?})
 *
 * Asset: {id, type:'stock'|'etf'|'crypto', name?,
 *   forecasts:[{horizonDays, asOf, validated:false,
 *     scenarios:[{grossReturnPct, probability, grossIncomePct?:0}],
 *     uncertaintyMarginPct?:0}],
 *   costs:{buyFeeEUR,sellFeeEUR,buySpreadPct,sellSpreadPct,
 *          source:'observed'|'assumed', asOf?, assumption?},
 *   tax:{capitalGainsRate, feesDeductible:boolean, annualHoldingRate,
 *        incomeRate?}, risk?:{annualVolatilityPct, sector?, region?}}
 * Position additionally: {marketValueEUR, quantity, unitCostBasisEUR,
 *                         costBasisKnown:true}.
 *
 * grossReturnPct is PRICE appreciation, not an already-taxed/net return.
 * grossIncomePct is separate, non-reinvested cash income relative to the
 * reference price exposure. The adapter must not supply total return as price
 * return AND repeat its dividends as income. Missing income means zero and is
 * disclosed as a scenario assumption. All scenario probabilities refer to the
 * same horizon; no annualizing or interpolation between horizons.
 *
 * Spreads are ONE-SIDED percentages: ask/reference-1, and 1-bid/reference.
 * An already-combined round-trip spread must not be passed as both sides.
 * Tax basis of existing shares is the ACTUAL taxable cost per unit, including
 * previously deductible acquisition costs. Unknown basis blocks sales.
 * annualHoldingRate is a decimal rate, e.g. .002, reserved on the initial
 * reference exposure, after tax. Loss offsets are NOT credited.
 *
 * Expected amounts are recomputed from gross scenarios and actual allocation,
 * never scaled from a precomputed net result for another capital.
 * The allocation procedure is a greedy scenario heuristic, not an optimizer
 * or an instruction/order to trade. No connector or network calls exist here.
 */

export const BALANCED_DEFAULTS = Object.freeze({
  maxPositionWeight: 0.15,
  maxCryptoWeight: 0.10,
  maxTurnoverWeight: 0.20,
  minCashWeight: 0.05,
  uncertaintyMarginPct: 1,
  minIncrementEUR: 10,
  minTradeEUR: 50,
  maxProposals: 5,
  lowerQuantile: 0.10,
  upperQuantile: 0.90,
  maxForecastAgeMs: 86400000,
  maxObservedCostAgeMs: 15 * 60000,
});
const TYPES = new Set(['stock', 'etf', 'crypto']);
const EPS = 1e-8;
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const nonnegative = (n) => finite(n) && n >= 0;
const rate = (n) => finite(n) && n >= 0 && n <= 1;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const time = (v) => typeof v === 'string' ? Date.parse(v) : finite(v) ? v : NaN;
const unavailable = (code, reason, id) => ({ status: 'unavailable', code, reason, ...(id ? { id } : {}) });

function settings(given = {}) {
  const c = { ...BALANCED_DEFAULTS, ...given };
  for (const k of ['maxPositionWeight', 'maxCryptoWeight', 'maxTurnoverWeight', 'minCashWeight']) {
    if (!rate(c[k])) throw new RangeError(`Invalid constraint: ${k}`);
  }
  for (const k of ['uncertaintyMarginPct', 'minIncrementEUR', 'minTradeEUR', 'maxForecastAgeMs', 'maxObservedCostAgeMs']) {
    if (!nonnegative(c[k])) throw new RangeError(`Invalid constraint: ${k}`);
  }
  if (!Number.isInteger(c.maxProposals) || c.maxProposals < 1 || c.maxProposals > 100) throw new RangeError('Invalid maxProposals');
  if (!rate(c.lowerQuantile) || !rate(c.upperQuantile) || c.lowerQuantile >= c.upperQuantile) throw new RangeError('Invalid quantiles');
  for (const k of ['maxSectorWeight', 'maxRegionWeight']) if (c[k] !== undefined && !rate(c[k])) throw new RangeError(`Invalid constraint: ${k}`);
  if (c.maxCandidateVolatilityPct !== undefined && !nonnegative(c.maxCandidateVolatilityPct)) throw new RangeError('Invalid volatility constraint');
  return c;
}
function validateAsset(asset, horizonDays, now, c, existing = false) {
  if (!asset || typeof asset.id !== 'string' || !asset.id || !TYPES.has(asset.type)) return unavailable('invalid_asset', 'Identità o tipo dello strumento non validi', asset?.id);
  if (!Array.isArray(asset.forecasts)) return unavailable('missing_gross_distribution', 'Servono scenari lordi per questo orizzonte; un netto precomputato non è riutilizzabile', asset.id);
  const matching = asset.forecasts.filter((f) => f?.horizonDays === horizonDays);
  if (matching.length !== 1) return unavailable('horizon_mismatch', 'Orizzonte assente o ambiguo: nessuna interpolazione tra scadenze', asset.id);
  const f = matching[0], ft = time(f.asOf);
  if (!finite(ft) || ft > now + 60000 || now - ft > c.maxForecastAgeMs) return unavailable('stale_forecast', 'Data previsione mancante, scaduta o futura', asset.id);
  if (!Array.isArray(f.scenarios) || !f.scenarios.length || f.scenarios.length > 10000) return unavailable('missing_gross_distribution', 'Distribuzione lorda non disponibile', asset.id);
  if (f.scenarios.some((s) => !s || !finite(s.grossReturnPct) || s.grossReturnPct < -100 || !nonnegative(s.probability) || !nonnegative(s.grossIncomePct ?? 0))) return unavailable('invalid_scenarios', 'Scenari lordi o probabilità non validi', asset.id);
  const mass = sum(f.scenarios.map((s) => s.probability));
  if (Math.abs(mass - 1) > 1e-6) return unavailable('invalid_probability_mass', 'Le probabilità degli scenari devono sommare a 1', asset.id);
  if (f.uncertaintyMarginPct !== undefined && !nonnegative(f.uncertaintyMarginPct)) return unavailable('invalid_uncertainty', 'Margine di incertezza non valido', asset.id);
  const costs = asset.costs;
  if (!costs || !['observed', 'assumed'].includes(costs.source) || !['buyFeeEUR', 'sellFeeEUR', 'buySpreadPct', 'sellSpreadPct'].every((k) => nonnegative(costs[k])) || costs.sellSpreadPct >= 100 || costs.buySpreadPct >= 100) return unavailable('missing_costs', 'Commissioni e spread sui due lati devono essere espliciti', asset.id);
  if (costs.source === 'observed') {
    const ct = time(costs.asOf);
    if (!finite(ct) || ct > now + 60000 || now - ct > c.maxObservedCostAgeMs) return unavailable('stale_costs', 'Costi osservati privi di timestamp valido o scaduti', asset.id);
  } else if (typeof costs.assumption !== 'string' || !costs.assumption.trim()) return unavailable('undisclosed_cost_assumption', 'La stima dei costi richiede una descrizione esplicita', asset.id);
  const tax = asset.tax;
  if (!tax || !rate(tax.capitalGainsRate) || typeof tax.feesDeductible !== 'boolean' || !rate(tax.annualHoldingRate)) return unavailable('missing_tax', 'Aliquota, trattamento commissioni e imposta patrimoniale devono essere espliciti', asset.id);
  if (f.scenarios.some((s) => (s.grossIncomePct ?? 0) > 0) && !rate(tax.incomeRate)) return unavailable('missing_income_tax', 'Aliquota sui proventi distribuiti mancante', asset.id);
  if (existing && (asset.costBasisKnown !== true || !finite(asset.quantity) || asset.quantity <= 0 || !nonnegative(asset.unitCostBasisEUR))) return unavailable('unknown_cost_basis', 'Costo fiscale effettivo della posizione sconosciuto: vendita e riallocazione bloccate', asset.id);
  return { status: 'ok', asset, forecast: { ...f, scenarios: f.scenarios.filter((s) => s.probability > 0).map((s) => ({ ...s, probability: s.probability / mass })) }, costs, tax };
}
function quantile(outcomes, q, field = 'finalEUR') {
  const ordered = [...outcomes].sort((a, b) => a[field] - b[field]);
  let mass = 0;
  for (const s of ordered) { mass += s.probability; if (mass + 1e-12 >= q) return s[field]; }
  return ordered.at(-1)?.[field] ?? null;
}
function aggregate(outcomes, startingValueEUR, c) {
  const mean = (key) => sum(outcomes.map((s) => s[key] * s.probability));
  const expectedFinalEUR = mean('finalEUR');
  return {
    startingValueEUR, expectedFinalEUR, netExpectedEUR: expectedFinalEUR - startingValueEUR,
    netExpectedPct: (expectedFinalEUR / startingValueEUR - 1) * 100,
    lowerQuantile: c.lowerQuantile, lowerFinalEUR: quantile(outcomes, c.lowerQuantile),
    lowerNetEUR: quantile(outcomes, c.lowerQuantile) - startingValueEUR,
    medianNetEUR: quantile(outcomes, .5) - startingValueEUR,
    upperQuantile: c.upperQuantile, upperFinalEUR: quantile(outcomes, c.upperQuantile),
    upperNetEUR: quantile(outcomes, c.upperQuantile) - startingValueEUR,
    probabilityProfit: sum(outcomes.filter((s) => s.finalEUR > startingValueEUR + EPS).map((s) => s.probability)),
    probabilityLoss: sum(outcomes.filter((s) => s.finalEUR < startingValueEUR - EPS).map((s) => s.probability)),
    expectedLossEUR: sum(outcomes.map((s) => Math.max(0, startingValueEUR - s.finalEUR) * s.probability)),
    worstNetEUR: Math.min(...outcomes.map((s) => s.finalEUR)) - startingValueEUR,
    expectedCapitalGainsTaxEUR: mean('capitalGainsTaxEUR'), expectedIncomeTaxEUR: mean('incomeTaxEUR'),
    expectedExitSpreadEUR: mean('exitSpreadEUR'), expectedExitFeeEUR: mean('exitFeeEUR'),
    expectedHoldingTaxProvisionEUR: mean('holdingTaxEUR'),
  };
}
function project(valid, exposureEUR, basisEUR, horizonDays, c) {
  const { forecast: f, costs, tax } = valid;
  const outcomes = f.scenarios.map((s) => {
    const grossFinalEUR = exposureEUR * (1 + s.grossReturnPct / 100);
    const incomeEUR = exposureEUR * (s.grossIncomePct ?? 0) / 100;
    const exitSpreadEUR = grossFinalEUR * costs.sellSpreadPct / 100;
    const saleEUR = grossFinalEUR - exitSpreadEUR;
    const gainTaxBase = saleEUR - basisEUR - (tax.feesDeductible ? costs.sellFeeEUR : 0);
    const capitalGainsTaxEUR = Math.max(0, gainTaxBase) * tax.capitalGainsRate;
    const incomeTaxEUR = incomeEUR * (tax.incomeRate ?? 0);
    const holdingTaxEUR = exposureEUR * tax.annualHoldingRate * horizonDays / 365.25;
    return { probability: s.probability, finalEUR: saleEUR - costs.sellFeeEUR - capitalGainsTaxEUR + incomeEUR - incomeTaxEUR - holdingTaxEUR,
      capitalGainsTaxEUR, incomeTaxEUR, exitSpreadEUR, exitFeeEUR: costs.sellFeeEUR, holdingTaxEUR };
  });
  return { outcomes, ...aggregate(outcomes, exposureEUR, c) };
}
function marginalProject(valid, addedExposureEUR, addedBasisEUR, existingExposureEUR, existingBasisEUR, horizonDays, c) {
  const combined = project(valid, existingExposureEUR + addedExposureEUR, existingBasisEUR + addedBasisEUR, horizonDays, c);
  if (!(existingExposureEUR > EPS)) return combined;
  const existing = project(valid, existingExposureEUR, existingBasisEUR, horizonDays, c);
  // One future exit order per instrument in BOTH alternatives. Its fixed fee
  // cancels while a residual/pre-existing position remains. Taxes are evaluated
  // on each whole position before taking the difference (including deductible fees).
  const fields = ['finalEUR', 'capitalGainsTaxEUR', 'incomeTaxEUR', 'exitSpreadEUR', 'exitFeeEUR', 'holdingTaxEUR'];
  const outcomes = combined.outcomes.map((scenario, i) => Object.fromEntries([
    ['probability', scenario.probability], ...fields.map((key) => [key, scenario[key] - existing.outcomes[i][key]]),
  ]));
  return { outcomes, ...aggregate(outcomes, addedExposureEUR, c) };
}
function acquire(valid, budgetEUR, horizonDays, c, existingExposureEUR = 0, existingBasisEUR = 0) {
  if (!(budgetEUR > valid.costs.buyFeeEUR)) return null;
  const paidForAssetEUR = budgetEUR - valid.costs.buyFeeEUR;
  const exposureEUR = paidForAssetEUR / (1 + valid.costs.buySpreadPct / 100);
  const basisEUR = paidForAssetEUR + (valid.tax.feesDeductible ? valid.costs.buyFeeEUR : 0);
  const projected = marginalProject(valid, exposureEUR, basisEUR, existingExposureEUR, existingBasisEUR, horizonDays, c);
  return { ...projected, ...aggregate(projected.outcomes, budgetEUR, c), budgetEUR, exposureEUR, basisEUR,
    entryFeeEUR: valid.costs.buyFeeEUR, entrySpreadEUR: paidForAssetEUR - exposureEUR };
}
function sellNow(valid, marketValueEUR, basisEUR) {
  const spreadEUR = marketValueEUR * valid.costs.sellSpreadPct / 100;
  const saleEUR = marketValueEUR - spreadEUR;
  const taxEUR = Math.max(0, saleEUR - basisEUR - (valid.tax.feesDeductible ? valid.costs.sellFeeEUR : 0)) * valid.tax.capitalGainsRate;
  return { marketValueEUR, taxBasisEUR: basisEUR, spreadEUR, feeEUR: valid.costs.sellFeeEUR, taxEUR,
    proceedsEUR: saleEUR - valid.costs.sellFeeEUR - taxEUR };
}
function assumptions(valid) {
  return [
    valid.forecast.validated === true ? 'Validazione dichiarata dal fornitore; questa funzione non la certifica' : 'Modello non validato: scenario condizionato, non raccomandazione',
    'Spread e commissioni di uscita futuri assunti uguali agli input',
    'Nessun credito fiscale sulle perdite; imposta patrimoniale accantonata sul valore iniziale',
    ...(valid.forecast.scenarios.some((s) => s.grossIncomePct === undefined) ? ['Proventi distribuiti non forniti: assunti pari a zero'] : []),
    ...(valid.costs.source === 'assumed' ? [valid.costs.assumption] : []),
  ];
}
function publicEstimate(valid, estimate, capitalEUR, horizonDays) {
  const { outcomes, ...result } = estimate;
  return { id: valid.asset.id, name: valid.asset.name ?? valid.asset.id, type: valid.asset.type,
    status: valid.forecast.validated === true ? 'conditional_estimate' : 'scenario_only', capitalEUR, horizonDays,
    ...result, risk: valid.asset.risk ?? null, forecastAsOf: valid.forecast.asOf,
    costsSource: valid.costs.source, taxAssumptions: { ...valid.tax }, assumptions: assumptions(valid),
    expectedTotalEconomicCostsEUR: estimate.entryFeeEUR + estimate.entrySpreadEUR + estimate.expectedExitFeeEUR + estimate.expectedExitSpreadEUR + estimate.expectedHoldingTaxProvisionEUR,
    probabilitiesCalibrated: valid.forecast.validated === true };
}
export function rankNewInvestments({ candidates = [], capitalEUR, horizonDays, asOf = Date.now(), constraints = {} } = {}) {
  const c = settings(constraints), now = time(asOf);
  if (!finite(capitalEUR) || capitalEUR <= 0 || !finite(horizonDays) || horizonDays <= 0 || !finite(now)) return { ...unavailable('invalid_request', 'Capitale, orizzonte o data non validi'), ranked: [], unavailable: [] };
  if (!Array.isArray(candidates)) return { ...unavailable('invalid_candidates', 'Elenco candidati non valido'), ranked: [], unavailable: [] };
  const ranked = [], blocked = [], seen = new Set(), counts = new Map();
  for (const asset of candidates) counts.set(asset?.id, (counts.get(asset?.id) ?? 0) + 1);
  for (const asset of candidates) {
    if (counts.get(asset?.id) > 1) { if (!seen.has(asset?.id)) blocked.push(unavailable('duplicate_id', 'Identificatore candidato duplicato: nessuna versione selezionata arbitrariamente', asset?.id)); seen.add(asset?.id); continue; }
    seen.add(asset?.id);
    const valid = validateAsset(asset, horizonDays, now, c);
    if (valid.status !== 'ok') { blocked.push(valid); continue; }
    const estimate = acquire(valid, capitalEUR, horizonDays, c);
    if (!estimate) { blocked.push(unavailable('insufficient_capital', 'Capitale inferiore alla commissione di acquisto', asset.id)); continue; }
    ranked.push(publicEstimate(valid, estimate, capitalEUR, horizonDays));
  }
  ranked.sort((a, b) => b.netExpectedEUR - a.netExpectedEUR || b.lowerNetEUR - a.lowerNetEUR || a.id.localeCompare(b.id));
  return { status: ranked.length ? 'conditional_ranking' : 'unavailable', capitalEUR, horizonDays, calculatedAt: new Date(now).toISOString(),
    sort: 'netExpectedEUR descending; costs and taxes already included', ranked, unavailable: blocked };
}
function portfolioWeights(values, cashEUR) {
  const totalEUR = cashEUR + sum(values.map((p) => p.marketValueEUR));
  const groups = (key) => {
    const result = {};
    for (const p of values) { const g = p.risk?.[key] ?? 'unknown'; result[g] = (result[g] ?? 0) + p.marketValueEUR; }
    return Object.fromEntries(Object.entries(result).map(([k, v]) => [k, totalEUR ? v / totalEUR : 0]));
  };
  return { totalEUR, cashWeight: totalEUR ? cashEUR / totalEUR : 0,
    cryptoWeight: totalEUR ? sum(values.filter((p) => p.type === 'crypto').map((p) => p.marketValueEUR)) / totalEUR : 0,
    positions: values.map((p) => ({ id: p.id, weight: totalEUR ? p.marketValueEUR / totalEUR : 0 })), sectors: groups('sector'), regions: groups('region') };
}
function breaches(weights, c) {
  return [
    ...weights.positions.filter((p) => p.weight > c.maxPositionWeight + EPS).map((p) => ({ code: 'position_limit', id: p.id, weight: p.weight, limit: c.maxPositionWeight })),
    ...(weights.cryptoWeight > c.maxCryptoWeight + EPS ? [{ code: 'crypto_limit', weight: weights.cryptoWeight, limit: c.maxCryptoWeight }] : []),
    ...(weights.cashWeight + EPS < c.minCashWeight ? [{ code: 'cash_reserve', weight: weights.cashWeight, limit: c.minCashWeight }] : []),
  ];
}
export function planBalancedReallocation({ positions = [], candidates = [], cashEUR = 0, horizonDays, asOf = Date.now(), constraints = {}, cashAnnualRatePct = 0, cashTaxRate = 0 } = {}) {
  const c = settings(constraints), now = time(asOf);
  const base = { profile: 'balanced', constraints: c, constraintsStatus: 'provisional_editable_not_optimal', horizonDays,
    method: 'greedy conditional scenarios; no orders; no global-optimum claim', proposals: [], unavailable: [], rejected: [] };
  if (!Array.isArray(positions) || !Array.isArray(candidates) || !finite(cashEUR) || !finite(horizonDays) || horizonDays <= 0 || !finite(now) || !finite(cashAnnualRatePct) || !rate(cashTaxRate)) return { ...base, ...unavailable('invalid_request', 'Portafoglio o parametri non validi') };
  if (cashEUR < 0) return { ...base, status: 'blocked', blockedReasons: ['Saldo negativo: nessuna liquidità disponibile per nuovi acquisti.'] };
  if (positions.some((p) => !p || !TYPES.has(p.type) || typeof p.id !== 'string' || !p.id || !nonnegative(p.marketValueEUR)) || new Set(positions.map((p) => p.id)).size !== positions.length) return { ...base, ...unavailable('invalid_portfolio', 'Valori di mercato o identificatori posizioni mancanti, invalidi o duplicati') };
  const total = cashEUR + sum(positions.map((p) => p.marketValueEUR));
  if (!(total > 0)) return { ...base, ...unavailable('empty_portfolio', 'Valore del portafoglio non disponibile') };
  const working = positions.map((p) => ({ ...p })), initialWeights = portfolioWeights(working, cashEUR);
  const sourceMap = new Map(), targetMap = new Map();
  for (const p of positions.filter((p) => p.marketValueEUR > 0)) {
    const valid = validateAsset(p, horizonDays, now, c, true);
    if (valid.status !== 'ok') base.unavailable.push({ ...valid, role: 'funding_position' }); else sourceMap.set(p.id, valid);
  }
  const candidateCounts = new Map();
  for (const p of candidates) candidateCounts.set(p?.id, (candidateCounts.get(p?.id) ?? 0) + 1);
  for (const p of candidates) {
    if (candidateCounts.get(p?.id) > 1) { if (!base.unavailable.some((r) => r.id === p?.id && r.code === 'duplicate_id')) base.unavailable.push({ ...unavailable('duplicate_id', 'Identificatore candidato duplicato: tutte le versioni escluse', p?.id), role: 'candidate' }); continue; }
    const held = positions.find((v) => v.id === p?.id);
    if (held?.marketValueEUR > 0 && (held.costBasisKnown !== true || !finite(held.quantity) || held.quantity <= 0 || !nonnegative(held.unitCostBasisEUR))) { base.unavailable.push({ ...unavailable('unknown_target_cost_basis', 'Costo fiscale della posizione già posseduta sconosciuto: confronto marginale dell’acquisto bloccato', p.id), role: 'candidate' }); continue; }
    if (held && held.type !== p.type) { base.unavailable.push({ ...unavailable('asset_type_mismatch', 'Lo stesso identificatore ha tipi diversi nel portafoglio e nei candidati', p.id), role: 'candidate' }); continue; }
    const valid = validateAsset(p, horizonDays, now, c);
    if (valid.status !== 'ok') base.unavailable.push({ ...valid, role: 'candidate' });
    else if (targetMap.has(p.id)) base.unavailable.push({ ...unavailable('duplicate_id', 'Identificatore candidato duplicato', p.id), role: 'candidate' });
    else targetMap.set(p.id, valid);
  }
  let remainingTurnover = c.maxTurnoverWeight * total, currentCash = cashEUR;
  const usedSources = new Set(), usedTargets = new Set();
  const summarizeRejection = (reason, sourceId, targetId) => {
    if (!base.rejected.some((r) => r.reason === reason && r.sourceId === sourceId && r.targetId === targetId)) base.rejected.push({ reason, sourceId, targetId });
  };
  for (let iteration = 0; iteration < c.maxProposals && remainingTurnover >= c.minTradeEUR; iteration++) {
    const choices = [];
    const sources = [...sourceMap.values()].filter((v) => !usedSources.has(v.asset.id));
    const freeCash = Math.max(0, currentCash - c.minCashWeight * total);
    if (freeCash >= c.minTradeEUR) sources.push({ cash: true, asset: { id: '$cash', type: 'cash' } });
    for (const to of targetMap.values()) {
      if (usedTargets.has(to.asset.id)) continue;
      if (c.maxCandidateVolatilityPct !== undefined && (!nonnegative(to.asset.risk?.annualVolatilityPct) || to.asset.risk.annualVolatilityPct > c.maxCandidateVolatilityPct)) { summarizeRejection('volatility_limit_or_unknown', null, to.asset.id); continue; }
      for (const from of sources) {
        if (from.asset.id === to.asset.id || usedTargets.has(from.asset.id)) continue;
        const source = working.find((p) => p.id === from.asset.id);
        let amount = Math.min(remainingTurnover, from.cash ? freeCash : source?.marketValueEUR ?? 0);
        const target = working.find((p) => p.id === to.asset.id);
        amount = Math.min(amount, Math.max(0, c.maxPositionWeight * total - (target?.marketValueEUR ?? 0)));
        if (to.asset.type === 'crypto') amount = Math.min(amount, Math.max(0, c.maxCryptoWeight * total - sum(working.filter((p) => p.type === 'crypto').map((p) => p.marketValueEUR))));
        let groupUnknown = false;
        for (const [field, limit] of [['sector', c.maxSectorWeight], ['region', c.maxRegionWeight]]) if (limit !== undefined) {
          const group = to.asset.risk?.[field];
          if (!group || working.some((p) => !p.risk?.[field])) { groupUnknown = true; break; }
          const existingGroup = sum(working.filter((p) => p.risk?.[field] === group).map((p) => p.marketValueEUR));
          const sourceSameGroup = !from.cash && source?.risk?.[field] === group;
          if (!sourceSameGroup) amount = Math.min(amount, Math.max(0, limit * total - existingGroup));
        }
        if (groupUnknown) { summarizeRejection('diversification_metadata_missing', from.asset.id, to.asset.id); continue; }
        amount = Math.floor(amount * 100) / 100;
        if (amount < c.minTradeEUR) { summarizeRejection('allocation_limits', from.asset.id, to.asset.id); continue; }
        const basisEUR = from.cash ? amount : from.asset.quantity * from.asset.unitCostBasisEUR * amount / from.asset.marketValueEUR;
        const sale = from.cash ? { marketValueEUR: amount, taxBasisEUR: amount, spreadEUR: 0, feeEUR: 0, taxEUR: 0, proceedsEUR: amount } : sellNow(from, amount, basisEUR);
        const targetBasisEUR = target?.marketValueEUR > 0 ? target.quantity * target.unitCostBasisEUR : 0;
        const buy = acquire(to, sale.proceedsEUR, horizonDays, c, target?.marketValueEUR ?? 0, targetBasisEUR);
        if (!buy) { summarizeRejection('insufficient_proceeds', from.asset.id, to.asset.id); continue; }
        const hold = from.cash ? (() => {
          const grossInterest = amount * cashAnnualRatePct / 100 * horizonDays / 365.25;
          const final = amount + grossInterest - Math.max(0, grossInterest) * cashTaxRate;
          return { expectedFinalEUR: final, lowerFinalEUR: final, upperFinalEUR: final, netExpectedEUR: final - amount, probabilityLoss: final < amount ? 1 : 0 };
        })() : marginalProject(from, amount, basisEUR, source.marketValueEUR - amount, from.asset.quantity * from.asset.unitCostBasisEUR * (source.marketValueEUR - amount) / from.asset.marketValueEUR, horizonDays, c);
        const expectedIncrementalNetEUR = buy.expectedFinalEUR - hold.expectedFinalEUR;
        const lowerIncrementalEUR = buy.lowerFinalEUR - hold.upperFinalEUR;
        const marginPct = Math.max(c.uncertaintyMarginPct, to.forecast.uncertaintyMarginPct ?? 0, from.forecast?.uncertaintyMarginPct ?? 0);
        const uncertaintyMarginEUR = Math.max(c.minIncrementEUR, amount * marginPct / 100);
        // Both alternatives already include their own actual costs and tax: do not subtract them a second time.
        if (expectedIncrementalNetEUR <= uncertaintyMarginEUR + EPS || lowerIncrementalEUR <= uncertaintyMarginEUR + EPS) { summarizeRejection('advantage_not_robust_after_costs', from.asset.id, to.asset.id); continue; }
        const projectedValues = working.map((p) => ({ ...p, marketValueEUR: p.marketValueEUR - (p.id === from.asset.id ? amount : 0) + (p.id === to.asset.id ? buy.exposureEUR : 0) }));
        if (!target) projectedValues.push({ id: to.asset.id, type: to.asset.type, risk: to.asset.risk, marketValueEUR: buy.exposureEUR });
        const cashAfter = currentCash - (from.cash ? amount : 0), after = portfolioWeights(projectedValues, cashAfter), before = portfolioWeights(working, currentCash);
        const newOrWorsePositionBreach = after.positions.some((p) => {
          if (p.weight <= c.maxPositionWeight + EPS) return false;
          const oldWeight = before.positions.find((old) => old.id === p.id)?.weight ?? 0;
          return oldWeight <= c.maxPositionWeight + EPS || p.weight >= oldWeight - EPS;
        });
        if (newOrWorsePositionBreach || after.cashWeight + EPS < c.minCashWeight || (after.cryptoWeight > c.maxCryptoWeight + EPS && after.cryptoWeight >= before.cryptoWeight - EPS)) { summarizeRejection('post_cost_concentration_limit', from.asset.id, to.asset.id); continue; }
        if (c.maxSectorWeight !== undefined && Object.values(after.sectors).some((w) => w > c.maxSectorWeight + EPS) || c.maxRegionWeight !== undefined && Object.values(after.regions).some((w) => w > c.maxRegionWeight + EPS)) { summarizeRejection('post_cost_diversification_limit', from.asset.id, to.asset.id); continue; }
        choices.push({ from, to, amount, basisEUR, sale, buy, hold, after, projectedValues, cashAfter, expectedIncrementalNetEUR, lowerIncrementalEUR, uncertaintyMarginEUR });
      }
    }
    choices.sort((a, b) => b.expectedIncrementalNetEUR - a.expectedIncrementalNetEUR || b.lowerIncrementalEUR - a.lowerIncrementalEUR || a.to.asset.id.localeCompare(b.to.asset.id));
    const best = choices[0];
    if (!best) break;
    const { from, to, amount, sale, buy, hold } = best;
    const modelValidated = to.forecast.validated === true && (from.cash || from.forecast.validated === true);
    const concentration = (w) => ({ largestPositionWeight: Math.max(0, ...w.positions.map((p) => p.weight)), cryptoWeight: w.cryptoWeight, cashWeight: w.cashWeight, unknownSectorWeight: w.sectors.unknown ?? 0, unknownRegionWeight: w.regions.unknown ?? 0 });
    base.proposals.push({ status: modelValidated ? 'conditional_proposal' : 'scenario_only', sourceId: from.asset.id, targetId: to.asset.id, fromId: from.asset.id, toId: to.asset.id, horizonDays,
      amountEUR: amount, saleTaxEUR: sale.taxEUR,
      immediateExecutionCostsEUR: sale.feeEUR + sale.spreadEUR + buy.entryFeeEUR + buy.entrySpreadEUR,
      totalImmediateCostsEUR: sale.feeEUR + sale.spreadEUR + sale.taxEUR + buy.entryFeeEUR + buy.entrySpreadEUR,
      immediateCostDefinition: 'Fees + spreads + sale tax, already included in expected incremental net; saleTaxEUR is a component, not an extra charge',
      downsideIncrementalEUR: best.lowerIncrementalEUR,
      concentrationBefore: concentration(portfolioWeights(working, currentCash)), concentrationAfter: concentration(best.after),
      why: 'Il vantaggio netto atteso e il confronto conservativo degli scenari superano il margine di incertezza, dopo costi e imposte', blockedReasons: [],
      sourceMarketValueEUR: amount, quantityToSell: from.cash ? 0 : from.asset.quantity * amount / from.asset.marketValueEUR,
      buyBudgetEUR: sale.proceedsEUR, buyReferenceExposureEUR: buy.exposureEUR, taxBasisSoldEUR: best.basisEUR,
      holdExpectedFinalEUR: hold.expectedFinalEUR, reallocateExpectedFinalEUR: buy.expectedFinalEUR,
      holdNetExpectedEUR: hold.expectedFinalEUR - amount, reallocateNetExpectedEUR: buy.expectedFinalEUR - amount,
      expectedIncrementalNetEUR: best.expectedIncrementalNetEUR, conservativeIncrementalEUR: best.lowerIncrementalEUR,
      uncertaintyMarginEUR: best.uncertaintyMarginEUR, costsAlreadyIncluded: true,
      confidenceInterpretation: `Marginal q${Math.round(c.lowerQuantile * 100)}(new) minus q${Math.round(c.upperQuantile * 100)}(hold); conservative scenario comparison, not a calibrated confidence interval`,
      costs: { saleNowFeeEUR: sale.feeEUR, saleNowSpreadEUR: sale.spreadEUR, saleNowCapitalGainsTaxEUR: sale.taxEUR,
        buyNowFeeEUR: buy.entryFeeEUR, buyNowSpreadEUR: buy.entrySpreadEUR,
        newExpectedExitFeeEUR: buy.expectedExitFeeEUR, newExpectedExitSpreadEUR: buy.expectedExitSpreadEUR,
        newExpectedCapitalGainsTaxEUR: buy.expectedCapitalGainsTaxEUR, newExpectedIncomeTaxEUR: buy.expectedIncomeTaxEUR,
        newExpectedHoldingTaxProvisionEUR: buy.expectedHoldingTaxProvisionEUR },
      risk: { source: from.asset.risk ?? null, target: to.asset.risk ?? null,
        newProbabilityLoss: sum(buy.outcomes.filter((s) => s.finalEUR < amount - EPS).map((s) => s.probability)),
        newProbabilityProfit: sum(buy.outcomes.filter((s) => s.finalEUR > amount + EPS).map((s) => s.probability)),
        probabilityBaselineEUR: amount, newPositionProbabilityLossAfterSaleTax: buy.probabilityLoss,
        newLowerNetEUR: buy.lowerFinalEUR - amount, diversificationComplete: !Object.hasOwn(best.after.sectors, 'unknown') && !Object.hasOwn(best.after.regions, 'unknown'),
        resultingWeights: best.after },
      assumptions: [...(from.cash ? ['Liquidità alternativa: interesse semplice e tassazione espliciti negli input'] : assumptions(from)), ...assumptions(to)],
    });
    working.splice(0, working.length, ...best.projectedValues);
    currentCash = best.cashAfter; remainingTurnover -= amount;
    usedSources.add(from.asset.id); usedTargets.add(to.asset.id);
  }
  const finalWeights = portfolioWeights(working, currentCash);
  return { ...base, status: base.proposals.length ? 'conditional_scenarios' : base.unavailable.length && !sourceMap.size && cashEUR <= c.minCashWeight * total ? 'blocked' : 'no_robust_proposals',
    calculatedAt: new Date(now).toISOString(), initialPortfolioEUR: total, initialWeights, resultingWeights: finalWeights,
    blockedReasons: [...new Set([...base.unavailable.map((r) => r.code), ...base.rejected.map((r) => r.reason)])],
    turnoverEUR: c.maxTurnoverWeight * total - remainingTurnover,
    turnoverWeight: (c.maxTurnoverWeight * total - remainingTurnover) / total,
    turnoverDefinition: 'Source market notional reallocated / initial portfolio NAV; the two trade legs are not counted twice',
    initialBreaches: breaches(initialWeights, c), remainingBreaches: breaches(finalWeights, c),
    cashAssumptions: { cashAnnualRatePct, cashTaxRate, convention: 'simple interest, no compounding' },
    limitations: ['Constraints are provisional and editable, not an optimal allocation.', 'No correlation matrix is inferred; portfolio volatility and joint probabilities are not claimed.', 'Marginal scenario bounds are not independently calibrated confidence intervals.', 'Missing tax basis blocks selling that holding.', 'No orders are created or transmitted.'] };
}
