import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateSwitchScenarios,collectSwitchHistory,includeLastComparisons,switchTargetPerformance} from '../autorun/mobile/segnali/switch-scenarios.mjs';
const now=Date.now(),sourceIds=['ZZ0000000001','ZZ0000000002','ZZ0000000003','ZZ0000000004'],targets=['ZZ1000000001','ZZ1000000002','ZZ1000000003','ZZ1000000004'];
const days=[7,91,365];
function setup(){
 const name='ETF selezione 2';
 const source={source:{kind:'trade-republic-session',collectedAt:now-60000,portfolioWidgetComplete:true},cashEUR:-.03,positions:sourceIds.map(id=>({id,name:id,marketValueEUR:3000,quantity:null,costBasisKnown:false}))};
 const path=(isin,h,f,verified=true)=>({isin,horizonDays:h,modelId:'algsto-whs-eur-1.0.0',assetType:'etf',fitAt:now-1000,quoteAt:now-200,venueVerified:verified,book:{bid:99,ask:100,bidAt:now-200,askAt:now-200,exchange:'TIB',currency:'EUR',bidSize:100,askSize:100},gross:{kind:'terminal_mid_ratio',stampYears:h===365?1:h===91?.25:7/365.25,factors:Array.from({length:48},(_,i)=>f+i/100000)}});
 const report={schema:1,asOf:now,held:{asOf:now},examined:4,rows:[],rankingRows:[],screenCoverage:[{name,membershipAsOf:now-10000}]};
 const heldData={asOf:now,rows:{}},candidateData={asOf:now,rows:{}};
 for(const [i,id] of sourceIds.entries())heldData.rows[id]={scenarios:Object.fromEntries(days.map(h=>[h,path(id,h,1+i/100,i!==2)]))};
 for(const [i,id] of targets.entries()){candidateData.rows[id]={};for(const h of days){const p=path(id,h,1.02+i/100);candidateData.rows[id][h]=p;report.rankingRows.push({isin:id,name:id,sourceScreen:name,membershipAsOf:now-10000,horizonDays:h,assetType:'etf',fitAt:p.fitAt,quoteAt:p.quoteAt,bid:p.book.bid,ask:p.book.ask,venueVerified:true,validation:'scenario_only',balancedEligible:true,incomeBasis:'price_only'});}}
 return {source,heldData,candidateData,now,report};
}
test('each holding has three mutually exclusive, independently funded choices per horizon, including route-unconfirmed cases',()=>{
 const p=setup(),o=calculateSwitchScenarios(p);assert.equal(o.byPosition.length,4);assert.equal(o.scenarioCoverage.qualifiedPairs,48);assert.equal(o.scenarios.length,3);
 for(const pos of o.byPosition){for(const h of pos.horizons){const a=h.scenarios;assert.equal(a.length,3);assert.equal(new Set(a.map(x=>x.toId)).size,3);assert.deepEqual(a.map(x=>x.incrementalEUR),a.map(x=>x.incrementalEUR).sort((x,y)=>y-x));
  for(const x of a){assert.equal(x.executable,false);assert.equal(x.quantityKnown,false);assert.equal(x.taxBasisKnown,false);assert.equal(x.saleTaxEUR,0);assert.ok(x.amountEUR>=x.buyValueEUR+2+x.taxMaxEUR+.03-.01);assert.ok(x.sellQty<30&&Number.isInteger(x.buyQty));assert.ok(x.deltaMinEUR<=x.incrementalEUR&&x.incrementalEUR<=x.deltaMaxEUR);assert.ok(x.positionWeightAfterPct<=15);assert.ok(Math.abs(x.incrementalEUR-x.switchNetEUR+x.holdNetEUR)<=.011);if(pos.fromId===sourceIds[2])assert.equal(x.decision,'keep');}
 }}
});
test('books, timestamps and paths must attest the same instrument and horizon, and negative cash cannot add funding',()=>{
 const a=setup();for(const r of a.report.rankingRows)r.quoteAt-=130000;
 const missing=calculateSwitchScenarios(a);assert.equal(missing.scenarios.length,0);assert.equal(missing.byPosition.length,4);assert.ok(missing.byPosition.every(x=>x.horizons.every(h=>h.scenarios.length===0)));
 const b=setup();b.source.cashEUR=-11000;assert.equal(calculateSwitchScenarios(b).scenarios.length,0);
 const c=setup();c.candidateData.rows[targets[0]][365].isin=sourceIds[0];assert.ok(calculateSwitchScenarios(c).byPosition[0].horizons[2].scenarios.every(r=>r.toId!==targets[0]));
});
test('with known basis each route has a singleton fiscal sensitivity; a losing alternative remains visible as Keep',()=>{
 const a=setup();for(const p of a.source.positions){p.quantity=30;p.costBasisKnown=true;p.unitCostBasisEUR=80;}
 for(const r of Object.values(a.candidateData.rows))for(const k of Object.values(r))k.gross.factors=Array(48).fill(.85);
 const o=calculateSwitchScenarios(a);for(const row of o.scenarios){assert.ok(row.quantityKnown&&row.taxBasisKnown&&row.saleTaxEUR>0);assert.equal(row.deltaMinEUR,row.deltaMaxEUR);assert.equal(row.decision,'keep');assert.ok(row.incrementalEUR<0);}
});

test('historical groups keep original times, never fill a partial or live group and do not cross portfolio observations',()=>{
 const at=Date.UTC(2026,11,9,16),observed=at-60000;
 const from=sourceIds[0],to=targets.slice(0,3),key=from+'|365';
 const original={source:{kind:'trade-republic-session',scope:'brokerage_visible_panel',collectedAt:observed,portfolioWidgetComplete:true},cashEUR:-.03,generatedAt:at,positions:[{id:from,quantity:null,costBasisKnown:false}],reallocation:{byPosition:[{fromId:from,horizons:[{horizonDays:365,scenarios:to.map(toId=>({fromId:from,toId,horizonDays:365,quoteAt:at-20000,portfolioAt:observed,decision:'conditional_review',executable:false}))}]}]}};
 const history=collectSwitchHistory(original,{},at);assert.equal(history.groups[key].validUntil,Date.UTC(2026,11,9,23));
 const current=structuredClone(original);current.generatedAt=at+180000;const group=current.reallocation.byPosition[0].horizons[0];group.scenarios=[];
 includeLastComparisons(current,{history,priorSnapshot:original},current.generatedAt);
 assert.equal(group.scenarios.length,0);assert.equal(group.lastComparison.sampledAt,at);assert.equal(group.lastComparison.portfolioAt,observed);
 assert.ok(group.lastComparison.scenarios.every(s=>s.decision==='keep'&&s.quoteAt===at-20000));
 delete group.lastComparison;group.scenarios=original.reallocation.byPosition[0].horizons[0].scenarios.slice(0,1);includeLastComparisons(current,{history},current.generatedAt);assert.equal(group.lastComparison,undefined);
 group.scenarios=[];current.source.collectedAt++;includeLastComparisons(current,{history},current.generatedAt);assert.equal(group.lastComparison,undefined);
 current.source.collectedAt=observed;includeLastComparisons(current,{history},Date.UTC(2026,11,9,23));assert.equal(group.lastComparison,undefined);
 const known=structuredClone(original);known.positions[0].quantity=82;const hKnown=collectSwitchHistory(known,{},at);const fresh=structuredClone(known);fresh.generatedAt+=180000;fresh.source.collectedAt+=180000;fresh.reallocation.byPosition[0].horizons[0].scenarios=[];
 includeLastComparisons(fresh,{history:hKnown},fresh.generatedAt);assert.equal(fresh.reallocation.byPosition[0].horizons[0].lastComparison.portfolioAt,observed);
 delete fresh.reallocation.byPosition[0].horizons[0].lastComparison;fresh.positions[0].quantity++;includeLastComparisons(fresh,{history:hKnown},fresh.generatedAt);assert.equal(fresh.reallocation.byPosition[0].horizons[0].lastComparison,undefined);
});

test('five target-only price-performance amounts use bought whole units, both fees, actual bid, tax and cumulative stamp',()=>{
 const a=setup(),id=targets[0],old=a.candidateData.rows[id][365];const years={30:1/12,91:.25,183:.5,365:1,1095:3};
 const ratios={30:1.04,91:1.06,183:.96,365:1.10,1095:1.30};old.gross.factors=Array(48).fill(ratios[365]);a.candidateData.rows[id][91].gross.factors=Array(48).fill(ratios[91]);
 const terms={};for(const [k,y] of Object.entries(years))terms[k]={...old,curveVersion:'native-target-terms-v1',status:'available',horizonDays:Number(k),historyCount:256,historySpanYears:4.8,nonOverlappingOutcomes:k==='1095'?1:10,gross:{...old.gross,stampYears:y,factors:Array(48).fill(ratios[k])}};
 a.targetData={asOf:a.report.asOf,rows:{[id]:terms}};
 for(const qty of [1,7]){
  const table=switchTargetPerformance({toId:id,horizonDays:365,buyQty:qty,buyAskEUR:100},a);
  assert.deepEqual(table.map(r=>r.horizonDays),[30,91,183,365,1095]);assert.equal(table[4].quality,'exploratory');assert.equal(table[4].nonOverlappingOutcomes,1);assert.equal(table[4].historySpanYears,4.8);
  for(const r of table){assert.equal(r.status,'available');const factor=ratios[r.horizonDays],gross=qty*99*factor,capital=qty*100+1;
   const expected=gross-1-.26*Math.max(0,gross-qty*100)-qty*99.5*factor*.002*years[r.horizonDays]-capital;
   assert.equal(r.capitalEUR,capital);assert.ok(Math.abs(r.netEUR-expected)<.0051);assert.ok(Math.abs(r.netPct-100*expected/capital)<.0051);assert.equal(r.p10EUR,r.netEUR);assert.equal(r.p10Pct,r.netPct);
  }
 }
 const annual=switchTargetPerformance({toId:id,horizonDays:365,buyQty:7,buyAskEUR:100},a)[3];
 const z=calculateSwitchScenarios(a);for(const p of z.byPosition)for(const h of p.horizons)for(const scenario of h.scenarios){
  assert.equal(scenario.targetPerformance.length,5);
  if(h.horizonDays===365){const t=scenario.targetPerformance.find(x=>x.horizon==='1y');assert.equal(t.status,'available');assert.ok(Math.abs(t.netEUR-scenario.switchNetEUR-1-scenario.saleTaxEUR)<.021);}
 }
 assert.equal(annual.status,'available');
});
test('independent horizon required, stale or mismatched multi-term books never substitute for the annual fit',()=>{
 const a=setup(),id=targets[0],leg=a.candidateData.rows[id][365],row={toId:id,horizonDays:91,buyQty:2,buyAskEUR:100};
 const missing={status:'unavailable',reason:'Mancano barre settimanali per tre anni.'};
 const wrong={...leg,horizonDays:30,quoteAt:leg.quoteAt-170,book:{...leg.book,ask:100.01},gross:{...leg.gross,stampYears:1/12}};
 const td={asOf:now,rows:{[id]:{30:wrong,1095:missing}}};const result=switchTargetPerformance(row,{...a,targetData:td});
 assert.deepEqual(result.map(v=>v.status),['unavailable','available','unavailable','available','unavailable']);assert.equal(result[4].reason,missing.reason);assert.equal(result[4].netEUR,null);
 assert.ok(switchTargetPerformance({...row,buyQty:null},{...a,targetData:td}).every(v=>v.netEUR===null&&v.capitalEUR===null));
 const stale=switchTargetPerformance(row,{...a,targetData:{...td,asOf:now-1}});assert.equal(stale[4].status,'unavailable');
 const tampered={...leg,modelId:'other_model',horizonDays:30,gross:{...leg.gross,stampYears:1/12}};
 assert.equal(switchTargetPerformance(row,{...a,targetData:{...td,rows:{[id]:{30:tampered}}}})[0].status,'unavailable');
});

test('matched alternatives at five terms are funded by only the released net cash, with consistent percentages and actual rates',()=>{
 const a=setup(),from=a.source.positions[0],id=targets[0],saleQty=5,buyQty=3,held=a.heldData.rows[from.id].scenarios,leg=a.candidateData.rows[id];
 const targetTerms={},heldTerms={},years=new Map([[30,1/12],[91,.25],[183,.5],[365,1],[1095,3]]);
 for(const [i,[days,y]] of [...years].entries()){
  for(const [paths,out,f] of [[leg,targetTerms,1.12-i*.04],[held,heldTerms,1.01+i*.03]]){
   const v={...paths[365],horizonDays:days,status:'available',curveVersion:'native-target-terms-v1',gross:{kind:'terminal_mid_ratio',stampYears:y,factors:Array(48).fill(f)}};
   out[days]=v;if([91,365].includes(days))paths[days]=v;
  }
 }
 a.targetData={asOf:a.report.asOf,rows:{[id]:targetTerms}};
 a.heldTargetData={asOf:a.heldData.asOf,rows:{[from.id]:heldTerms}};
 Object.assign(from,{costBasisKnown:true,unitCostBasisEUR:80,quantity:31});
 const row={fromId:from.id,toId:id,sellQty:saleQty,buyQty,sellBidEUR:99,buyAskEUR:100,horizonDays:91,portfolioAt:a.source.source.collectedAt};
 const base=saleQty*99,tax=.26*(base-saleQty*80),netSale=base-1-tax,buyCapital=buyQty*100+1,residual=netSale-buyCapital;
 const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<.0051,actual+' vs '+expected);
 const performance=switchTargetPerformance(row,a);
 assert.equal(performance.length,5);
 for(const term of performance){
  const c=term.comparison,years=targetTerms[term.horizonDays].gross.stampYears;
  const factor=targetTerms[term.horizonDays].gross.factors[0],heldFactor=heldTerms[term.horizonDays].gross.factors[0];
  const targetGross=buyQty*99*factor,oldGross=saleQty*99*heldFactor;
  const targetDest=targetGross-1-.26*Math.max(0,targetGross-buyQty*100)-buyQty*99.5*factor*.002*years;
  const oldDest=oldGross-.26*Math.max(0,oldGross-saleQty*80)-saleQty*99.5*heldFactor*.002*years;
  const swapNet=targetDest+residual-base,holdNet=oldDest-base;
  assert.equal(c.status,'available');
  for(const [actual,expected] of [[c.baseEUR,base],[c.saleProceedsEUR,netSale],[c.saleProceedsMinEUR,netSale],[c.saleProceedsMaxEUR,netSale],[c.buyCapitalEUR,buyCapital],[c.residualCashEUR,residual],[c.saleTaxEUR,tax],[c.holdNetEUR,holdNet],[c.switchNetEUR,swapNet],[c.deltaEUR,swapNet-holdNet],[c.holdNetPct,100*holdNet/base],[c.switchNetPct,100*swapNet/base],[c.deltaPct,100*(swapNet-holdNet)/base]])close(actual,expected);
  assert.equal(c.validUntil,heldTerms[term.horizonDays].quoteAt+120000);assert.equal(c.holdP10EUR,c.holdNetEUR);assert.equal(c.switchP10EUR,c.switchNetEUR);
 }
 const incomplete=switchTargetPerformance(row,{...a,heldTargetData:{...a.heldTargetData,asOf:now-1}});
 assert.deepEqual(incomplete.map(r=>r.comparison.status),['unavailable','available','unavailable','available','unavailable']);
 assert.ok(incomplete.every(r=>r.status==='available'));
 const wrongBatch=switchTargetPerformance(row,{...a,report:{...a.report,held:{asOf:now-1}}});assert.ok(wrongBatch.every(r=>r.comparison.status==='unavailable'));
 const noTarget={...a,targetData:{asOf:now,rows:{[id]:{30:{status:'unavailable',reason:'Storia target breve'}}}}};
 const heldOnly=switchTargetPerformance(row,noTarget)[0].comparison;
 assert.equal(heldOnly.status,'unavailable');assert.equal(heldOnly.targetReason,'Storia target breve');assert.equal(heldOnly.heldStatus,'available');
 assert.equal(heldOnly.holdNetEUR,performance[0].comparison.holdNetEUR);assert.equal(heldOnly.deltaEUR,undefined);
 const incorrectPosition=switchTargetPerformance({...row,portfolioAt:now-5},a);assert.ok(incorrectPosition.every(r=>r.comparison.status==='unavailable'));
 from.costBasisKnown=false;
 const uncertain=switchTargetPerformance(row,a)[1].comparison;assert.equal(uncertain.taxBasisKnown,false);
 assert.ok(uncertain.saleProceedsMinEUR<uncertain.saleProceedsEUR&&uncertain.saleProceedsEUR===uncertain.saleProceedsMaxEUR);
});
test('the source stock closing fee is common to both whole portfolios, including the marginal tax deduction near break-even',()=>{
 const a=setup(),from=a.source.positions[0],to=targets[0],hold=a.heldData.rows[from.id].scenarios[91];
 Object.assign(from,{costBasisKnown:true,unitCostBasisEUR:99.88,quantity:10});
 hold.assetType='stock';hold.gross.factors=Array(48).fill(100/99);
 const row={fromId:from.id,toId:to,sellQty:5,buyQty:3,sellBidEUR:99,buyAskEUR:100,horizonDays:91,portfolioAt:a.source.source.collectedAt};
 const entireTax=.26*Math.max(0,10*100-1-10*from.unitCostBasisEUR),remainingTax=.26*Math.max(0,5*100-1-5*from.unitCostBasisEUR);
 const stamp=5*99.5*(100/99)*.002*.25,expected=500-(entireTax-remainingTax)-stamp-495;
 const result=switchTargetPerformance(row,a)[1].comparison;
 assert.equal(result.exitFeeBasis,'partial_sale_common_source_exit');assert.ok(Math.abs(result.holdNetEUR-expected)<.0051);
 assert.equal(result.deltaMinEUR,result.deltaMaxEUR);
});

test('each holding has a fixed personal lot across its three alternatives, while structured products never enter',()=>{
 const a=setup();a.source.positions[0].quantity=8.4;a.source.positions[1].quantity=15;
 const ignored=targets[3];for(const row of a.report.rankingRows)if(row.isin===ignored)row.balancedEligible=false;
 const result=calculateSwitchScenarios(a);
 for(const [i,p] of result.byPosition.entries())for(const g of p.horizons){
  const expected=i===0?8:i===1?14:24;
  assert.equal(g.saleBasis.sellQty,expected);assert.equal(g.saleBasis.baseEUR,99*expected);
  assert.equal(g.objective,'max_switch_net_same_sale');assert.equal(g.coverage.eligibleCandidates,3);assert.equal(g.coverage.evaluatedCandidates,3);
  assert.ok(g.scenarios.every(s=>s.sellQty===expected&&s.toId!==ignored&&s.saleProceedsEUR===g.saleBasis.saleProceedsEUR));
  assert.deepEqual(g.scenarios.map(s=>s.switchNetEUR),g.scenarios.map(s=>s.switchNetEUR).sort((x,y)=>y-x));
  assert.ok(g.scenarios.every(s=>s.cashReserveTargetMet)||g.reserveFallback);
 }
});

test('increasing another held position requires both book and known tax lots and credits only marginal terminal tax and fees',()=>{
 const a=setup(),existing=a.source.positions[1],source=a.source.positions[0],oldTargets=a.candidateData.rows[targets[0]];
 existing.quantity=2;existing.unitCostBasisEUR=130;existing.costBasisKnown=true;existing.marketValueEUR=200;
 const replacing=structuredClone(a.report.rankingRows.filter(r=>r.isin===targets[0]));
 a.candidateData.rows[existing.id]={};
 for(const r of replacing){
  const days=r.horizonDays;r.isin=existing.id;r.name='Already in portfolio';
  const leg={...oldTargets[days],isin:existing.id,gross:{...oldTargets[days].gross,factors:Array(48).fill(1.2)}};
  a.candidateData.rows[existing.id][days]=leg;a.heldData.rows[existing.id].scenarios[days]=leg;
 }
 a.report.rankingRows=replacing;
 const z=calculateSwitchScenarios(a),g=z.byPosition.find(p=>p.fromId===source.id).horizons.find(g=>g.horizonDays===365);
 assert.equal(g.scenarios.length,1);const r=g.scenarios[0],comparison=r.targetPerformance.find(t=>t.horizonDays===365).comparison;
 assert.equal(r.targetAlreadyHeld,true);assert.equal(comparison.targetExitFeeBasis,'shared_existing_holding');
 const gross=r.buyQty*99*1.2,prior=existing.quantity*99*1.2,priorBasis=existing.quantity*130;
 const marginalTax=.26*(Math.max(0,prior+gross-priorBasis-r.buyQty*100)-Math.max(0,prior-priorBasis));
 const pnl=gross-marginalTax-r.buyQty*99.5*1.2*.002+r.residualCashEUR-r.amountEUR;
 assert.ok(Math.abs(pnl-comparison.switchNetEUR)<.012);
 existing.costBasisKnown=false;
 const unknown=calculateSwitchScenarios(a).byPosition[0].horizons[2];
 assert.equal(unknown.scenarios.length,0);assert.equal(unknown.coverage.existingHoldingsUnconfirmed,1);
});

test('a missing holding quote reports the acquisition reason without generating a false sellable lot',()=>{
 const a=setup(),id=sourceIds[0];delete a.heldData.rows[id];
 a.heldData.coverage={[id]:{status:'unavailable',code:'quote_time',reason:'Bid o ask scaduti.',stage:'ticker',attempts:2,checkedAt:now-100}};
 const first=calculateSwitchScenarios(a).byPosition[0];for(const group of first.horizons){
  assert.equal(group.scenarios.length,0);assert.equal(group.saleBasis,undefined);
  assert.equal(group.coverage.sourceIssue.code,'quote_time');assert.equal(group.coverage.sourceIssue.attempts,2);assert.equal(group.reason,'Bid o ask scaduti.');
 }
});
