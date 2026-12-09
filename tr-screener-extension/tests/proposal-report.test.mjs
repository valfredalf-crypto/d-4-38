import test from 'node:test';
import assert from 'node:assert/strict';
import {formatProposalTerms} from '../autorun/report-portafoglio.mjs';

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
  assert.match(line,/nuovo titolo 22,00/);
  assert.match(line,/mantieni 25,00/);
  assert.match(line,/cambia 20,00/);
  assert.match(line,/differenza -5,00/);
  assert.match(line,/da -8,00.*a -2,00/);
 }
 assert.match(rows[1],/^3 mesi/);assert.match(rows[4],/esplorativa/);
});
test('a missing or inconsistent paired forecast preserves target and explicit coverage',()=>{
 const p=structuredClone(proposal);delete p.targetPerformance[1].comparison;
 p.targetPerformance[2].comparison.deltaEUR=100;
 const rows=formatProposalTerms(p);
 for(const i of [1,2]){
  assert.match(rows[i],/nuovo titolo 22,00/);
  assert.match(rows[i],/confronto con il titolo attuale indisponibile/);
  assert.doesNotMatch(rows[i],/differenza 100/);
 }
 assert.equal(formatProposalTerms({}).length,5);
});
