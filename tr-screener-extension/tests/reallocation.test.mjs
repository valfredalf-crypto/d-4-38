import test from 'node:test';
import assert from 'node:assert/strict';
import {BALANCED_DEFAULTS, rankNewInvestments, planBalancedReallocation} from '../autorun/mobile/reallocation.mjs';
const now=Date.parse('2026-12-09T14:00:00Z');
const asset=(id='a',returns=[0],options={})=>({id,name:id,type:'stock',forecasts:[{horizonDays:365,asOf:now,validated:false,scenarios:returns.map(grossReturnPct=>({grossReturnPct,grossIncomePct:0,probability:1/returns.length}))}],costs:{buyFeeEUR:0,sellFeeEUR:0,buySpreadPct:0,sellSpreadPct:0,source:'observed',asOf:now},tax:{capitalGainsRate:.26,feesDeductible:false,annualHoldingRate:0,incomeRate:.26},risk:{annualVolatilityPct:20,sector:'broad',region:'global'},...options});
const position=(id='held',returns=[0],options={})=>asset(id,returns,{marketValueEUR:9000,quantity:90,unitCostBasisEUR:100,costBasisKnown:true,...options});
const rank=(candidates,capitalEUR=1000,extra={})=>rankNewInvestments({candidates,capitalEUR,horizonDays:365,asOf:now,...extra});
const plan=(positions,candidates,extra={})=>planBalancedReallocation({positions,candidates,cashEUR:1000,horizonDays:365,asOf:now,...extra});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);

test('net taxes are integrated over the distribution, not applied to mean return',()=>{
 const result=rank([asset('volatile',[100,-50])]).ranked[0];
 near(result.netExpectedEUR,120);near(result.expectedCapitalGainsTaxEUR,130);near(result.probabilityProfit,.5);near(result.probabilityLoss,.5);near(result.lowerNetEUR,-500);near(result.expectedLossEUR,250);
 assert.equal(result.status,'scenario_only');assert.equal(result.probabilitiesCalibrated,false);
});
test('fixed commissions are recomputed for the requested capital, not scaled from 5000',()=>{
 const a=asset();a.costs.buyFeeEUR=a.costs.sellFeeEUR=1;
 const small=rank([a],5000).ranked[0],large=rank([a],10000).ranked[0];
 near(small.netExpectedEUR,-2);near(large.netExpectedEUR,-2);near(small.netExpectedPct,large.netExpectedPct*2);
});
test('one-sided spreads use exact ask and bid arithmetic without duplicate roundtrip cost',()=>{
 const a=asset();a.costs.buySpreadPct=a.costs.sellSpreadPct=1;
 const r=rank([a]).ranked[0];near(r.expectedFinalEUR,1000/1.01*.99);near(r.netExpectedEUR,1000/1.01*.99-1000);
 near(r.expectedTotalEconomicCostsEUR,1000-r.expectedFinalEUR);
});
test('cash distributions and post-tax holding provision are separate from capital gain',()=>{
 const a=asset();a.forecasts[0].scenarios[0].grossIncomePct=10;a.tax.incomeRate=.3;a.tax.annualHoldingRate=.002;
 const r=rank([a]).ranked[0];near(r.expectedIncomeTaxEUR,30);near(r.expectedCapitalGainsTaxEUR,0);near(r.netExpectedEUR,70-1000*.002*365/365.25);
});
test('missing tax, cost basis, scenarios, stale quotes and mixed horizons never invent estimates',()=>{
 const missingTax=asset('missingTax');delete missingTax.tax.capitalGainsRate;
 const precomputed=asset('precomputed');precomputed.forecasts[0]={horizonDays:365,asOf:now,netExpectedEUR:999,capitalEUR:5000};
 const wrongHorizon=asset('wrongHorizon');wrongHorizon.forecasts[0].horizonDays=30;
 const stale=asset('stale');stale.costs.asOf=now-16*60000;
 const out=rank([missingTax,precomputed,wrongHorizon,stale]);assert.equal(out.ranked.length,0);assert.deepEqual(out.unavailable.map(r=>r.code),['missing_tax','missing_gross_distribution','horizon_mismatch','stale_costs']);
 const p=position();p.costBasisKnown=false;const blocked=plan([p],[asset('target',[100])],{cashEUR:0});assert.equal(blocked.status,'blocked');assert.equal(blocked.proposals.length,0);assert.equal(blocked.unavailable[0].code,'unknown_cost_basis');
});
test('probabilities must total one and income tax cannot be silently omitted',()=>{
 const a=asset();a.forecasts[0].scenarios[0].probability=.7;assert.equal(rank([a]).unavailable[0].code,'invalid_probability_mass');
 const b=asset();b.forecasts[0].scenarios[0].grossIncomePct=1;delete b.tax.incomeRate;assert.equal(rank([b]).unavailable[0].code,'missing_income_tax');
});
test('ranks expected net descending and keeps incompatible assets unavailable',()=>{
 const r=rank([asset('less',[10]),asset('more',[20]),asset('loss',[-10])]);assert.deepEqual(r.ranked.map(x=>x.id),['more','less','loss']);
});
test('balanced defaults and concrete proposal respect position and turnover constraints',()=>{
 const r=plan([position('held',[-20])],[asset('new',[20])]);assert.equal(r.proposals.length,1);
 const p=r.proposals[0];assert.equal(p.fromId,'held');assert.equal(p.toId,'new');near(p.amountEUR,1500);near(r.turnoverWeight,.15);assert.ok(p.concentrationAfter.largestPositionWeight<=p.concentrationBefore.largestPositionWeight);assert.equal(p.status,'scenario_only');assert.equal(r.constraintsStatus,'provisional_editable_not_optimal');assert.equal(BALANCED_DEFAULTS.maxCryptoWeight,.1);
 assert.ok(p.expectedIncrementalNetEUR>p.uncertaintyMarginEUR);assert.ok(p.downsideIncrementalEUR>p.uncertaintyMarginEUR);
});
test('selling actual low-basis holdings includes current tax and forgone tax deferral once',()=>{
 const old=position('held',[10],{unitCostBasisEUR:50});const r=plan([old],[asset('new',[20])]);assert.equal(r.proposals.length,1);
 const p=r.proposals[0];near(p.amountEUR,1500);near(p.taxBasisSoldEUR,750);near(p.saleTaxEUR,195);near(p.buyBudgetEUR,1305);near(p.holdExpectedFinalEUR,1416);near(p.reallocateExpectedFinalEUR,1498.14);near(p.expectedIncrementalNetEUR,82.14);near(p.totalImmediateCostsEUR,195);
});
test('unchanged economic exposure cannot manufacture a gain by resetting the tax basis',()=>{
 const old=position('held',[0],{unitCostBasisEUR:50});const r=plan([old],[asset('same-economics',[0])],{cashEUR:500,constraints:{uncertaintyMarginPct:0,minIncrementEUR:0}});
 assert.equal(r.proposals.length,0);assert.ok(r.rejected.some(x=>x.reason==='advantage_not_robust_after_costs'));
});
test('large expected return with adverse marginal downside fails robustness screen',()=>{
 const r=plan([position('held',[0])],[asset('risky',[-20,100])]);assert.equal(r.proposals.length,0);assert.ok(r.rejected.some(x=>x.reason==='advantage_not_robust_after_costs'));
});
test('crypto cap, editable turnover and cash reserve are enforced',()=>{
 const crypto=asset('coin',[100],{type:'crypto',tax:{capitalGainsRate:.33,feesDeductible:false,annualHoldingRate:0,incomeRate:.33}});
 const a=plan([position('held',[-10])],[crypto]);assert.equal(a.proposals.length,1);near(a.proposals[0].amountEUR,1000);assert.ok(a.resultingWeights.cryptoWeight<=.1+1e-8);
 const b=plan([position('held',[-10])],[asset('new',[30])],{constraints:{maxTurnoverWeight:.08}});near(b.turnoverEUR,800);
 const cash=plan([],[asset('new',[20])],{cashEUR:10000});assert.equal(cash.proposals.length,1);assert.ok(cash.resultingWeights.cashWeight>=.05);assert.ok(cash.resultingWeights.positions[0].weight<=.15+1e-8);
});
test('explicit sector constraints fail closed when diversification metadata is missing',()=>{
 const missing=asset('new',[100],{risk:{annualVolatilityPct:20}});const r=plan([position('held',[-50])],[missing],{constraints:{maxSectorWeight:.4}});assert.equal(r.proposals.length,0);assert.ok(r.rejected.some(x=>x.reason==='diversification_metadata_missing'));
});
test('assumed costs require disclosure and inputs remain immutable',()=>{
 const p=position('held',[-20]),a=asset('new',[30]);a.costs.source='assumed';assert.equal(rank([a]).unavailable[0].code,'undisclosed_cost_assumption');a.costs.assumption='Spread ipotizzato costante';const before=JSON.stringify([p,a]);const r=plan([p],[a]);assert.equal(r.proposals.length,1);assert.equal(JSON.stringify([p,a]),before);assert.ok(r.proposals[0].assumptions.includes('Spread ipotizzato costante'));
});
test('invalid portfolio values are not silently excluded from allocation denominator',()=>{
 const p=position();delete p.marketValueEUR;assert.equal(plan([p],[asset('a',[100])]).code,'invalid_portfolio');assert.throws(()=>plan([],[],{constraints:{maxPositionWeight:1.2}}),/Invalid constraint/);
});

test('ambiguous duplicate identities and conflicting asset classes fail closed',()=>{
 const duplicates=rank([asset('same',[10]),asset('same',[100])]);assert.equal(duplicates.ranked.length,0);assert.equal(duplicates.unavailable[0].code,'duplicate_id');
 const conflict=asset('held',[100],{type:'crypto'});const r=plan([position('held',[-50])],[conflict]);assert.equal(r.proposals.length,0);assert.ok(r.unavailable.some(x=>x.code==='asset_type_mismatch'));
});

test('partial sale keeps the residual future exit fee in both alternatives',()=>{
 const old=position('held',[0]);old.costs.sellFeeEUR=20;
 const r=plan([old],[asset('new',[1.5])]);
 assert.equal(r.proposals.length,0);assert.ok(r.rejected.some(x=>x.reason==='advantage_not_robust_after_costs'));
});
test('adding to an existing holding does not charge its future fixed exit fee twice',()=>{
 const source=position('source',[-20],{marketValueEUR:8000,quantity:80});
 const existing=position('target',[20],{marketValueEUR:1000,quantity:10});existing.costs.sellFeeEUR=20;
 const target=asset('target',[20]);target.costs.sellFeeEUR=20;
 const r=plan([source,existing],[target]);assert.equal(r.proposals.length,1);
 const p=r.proposals[0];near(p.amountEUR,500);near(p.costs.newExpectedExitFeeEUR,0);near(p.reallocateExpectedFinalEUR,574);near(p.expectedIncrementalNetEUR,174);
});
test('sale tax cannot create a new concentration breach in an untouched position',()=>{
 const positions=[position('at-cap',[0],{marketValueEUR:1500,quantity:15,costBasisKnown:false}),...Array.from({length:6},(_,i)=>position('p'+i,[-50],{marketValueEUR:1250,quantity:12.5,unitCostBasisEUR:50}))];
 const r=plan(positions,[asset('new',[100])],{constraints:{minCashWeight:.1}});
 assert.equal(r.initialBreaches.length,0);assert.equal(r.proposals.length,0);assert.ok(r.rejected.some(x=>x.reason==='post_cost_concentration_limit'));
});
test('reallocation loss probability uses the same original amount as its downside',()=>{
 const r=plan([position('held',[10],{unitCostBasisEUR:50})],[asset('new',[20])]);
 const p=r.proposals[0];near(p.reallocateNetExpectedEUR,-1.86);near(p.risk.newLowerNetEUR,-1.86);near(p.risk.newProbabilityLoss,1);near(p.risk.probabilityBaselineEUR,1500);near(p.risk.newPositionProbabilityLossAfterSaleTax,0);
});
