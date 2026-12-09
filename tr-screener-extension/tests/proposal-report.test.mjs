import test from 'node:test';
import assert from 'node:assert/strict';
import {formatProposalTerms,formatPortfolioReport} from '../autorun/report-portafoglio.mjs';

const proposal={targetPerformance:['1m','3m','6m','1y','3y'].map(horizon=>({
 horizon,status:'available',netEUR:22,netPct:2.2,capitalEUR:1000,comparison:{
  status:'available',baseEUR:1200,holdNetEUR:25,switchNetEUR:20,deltaEUR:-5,
  holdNetPct:25/12,switchNetPct:20/12,deltaPct:-5/12,taxBasisKnown:false,deltaMinEUR:-8,deltaMaxEUR:-2
 }
}))};
test('each proposal uses the paired euros and preserves a negative switch advantage',()=>{
 const rows=formatProposalTerms(proposal);
 assert.equal(rows.length,5);
 for(const line of rows){
  assert.match(line,/capitale totale netto previsto 1[.]?220,00/);
  assert.match(line,/mantenendo 25,00/);
  assert.match(line,/cambio 20,00/);
  assert.match(line,/in più\/in meno -5,00/);
  assert.doesNotMatch(line,/22,00/);
 }
 assert.match(rows[1],/^3 mesi/);assert.match(rows[4],/esplorativa/);
});
test('a missing or inconsistent paired forecast preserves explicit coverage without inventing a funded result',()=>{
 const p=structuredClone(proposal);delete p.targetPerformance[1].comparison;
 p.targetPerformance[2].comparison.deltaEUR=100;
 const rows=formatProposalTerms(p);
 for(const i of [1,2]){
  assert.match(rows[i],/guadagno del cambio e differenza indisponibili/);
  assert.doesNotMatch(rows[i],/differenza 100/);
 }
 assert.equal(formatProposalTerms({}).length,5);
});
test('dated forecasts remain readable after midnight for seven days, with simulated actions and the five original comparisons',()=>{
 const sampledAt=Date.UTC(2026,11,9,21,47),quoteAt=sampledAt-20000,fromId='ZZ0000000001';
 const rows=Array.from({length:3},(_,i)=>({...structuredClone(proposal),fromId,toId:'ZZ100000000'+(i+1),toName:'Alternativa '+(i+1),horizonDays:365,
  sellQty:12,sellBidEUR:100,amountEUR:1200,buyQty:10,buyAskEUR:99,buyValueEUR:990,holdNetEUR:25,switchNetEUR:20,incrementalEUR:-5,
  deltaMinEUR:-8,deltaMaxEUR:-2,holdP10EUR:1,switchP10EUR:2,feesNowEUR:2,cashAfterEUR:208,quoteAt,validUntil:quoteAt+120000,
  decision:'keep',executable:false,taxBasisKnown:false,quantityKnown:true}));
 const snapshot={positions:[{id:fromId,name:'Titolo posseduto',marketValueEUR:3000}],source:{collectedAt:sampledAt-60000},rankings:[],
  reallocation:{byPosition:[{fromId,horizons:[{horizonDays:365,decision:'keep',scenarios:[],lastComparison:{status:'last_observed',sampledAt,
   validUntil:Date.UTC(2026,11,9,23),archiveUntil:sampledAt+7*86400000,scenarios:rows}}]}]}};
 const nextDay=Date.UTC(2026,11,9,23,5),report=formatPortfolioReport(snapshot,{asOf:nextDay});
 assert.match(report,/Previsioni precedenti · 3 alternative/);assert.match(report,/Previsioni calcolate il 09\/12\/26, 22:47:00/);
 assert.match(report,/Vendita simulata: 12/);assert.match(report,/Acquisto simulato: 10/);
 assert.match(report,/Prezzi del 09\/12\/26, 22:46:40/);assert.match(report,/Quotazioni scadute/);
 assert.doesNotMatch(report,/\. Vendi |\. Acquista |· Mantieni · 3 alternative/);
 for(const line of formatProposalTerms(proposal))assert.equal(report.split(line).length-1,3);
 assert.equal(rows[0].validUntil,quoteAt+120000);
 const expired=formatPortfolioReport(snapshot,{asOf:sampledAt+7*86400000});
 assert.doesNotMatch(expired,/Previsioni precedenti · 3 alternative|Vendita simulata|Acquisto simulato/);
 const legacy=structuredClone(snapshot);delete legacy.reallocation.byPosition[0].horizons[0].lastComparison.archiveUntil;
 assert.match(formatPortfolioReport(legacy,{asOf:sampledAt+180000}),/Previsioni precedenti · 3 alternative/);
 assert.doesNotMatch(formatPortfolioReport(legacy,{asOf:nextDay}),/Previsioni precedenti · 3 alternative/);
});
