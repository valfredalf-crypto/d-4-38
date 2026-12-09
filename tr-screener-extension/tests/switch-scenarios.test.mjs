import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateSwitchScenarios} from '../autorun/mobile/segnali/switch-scenarios.mjs';
const now=Date.now(),sourceIds=['LU1681037518','LU1829219390','IE00BP3QZB59','US29084Q1004'],targets=['IE00B4L5Y983','IE00B4WXJJ64','IE00B6R52259','IE00BDBRDM35'];
const days=[7,91,365];
function setup(){
 const name='ETF selezione 2';
 const source={source:{kind:'trade-republic-session',collectedAt:now-60000,portfolioWidgetComplete:true},cashEUR:-.03,positions:sourceIds.map(id=>({id,name:id,marketValueEUR:3000,quantity:null,costBasisKnown:false}))};
 const path=(isin,h,f,verified=true)=>({isin,horizonDays:h,modelId:'algsto-whs-eur-1.0.0',assetType:'etf',fitAt:now-1000,quoteAt:now-200,venueVerified:verified,book:{bid:99,ask:100,bidAt:now-200,askAt:now-200,exchange:'TIB',currency:'EUR',bidSize:100,askSize:100},gross:{kind:'terminal_mid_ratio',stampYears:h===365?1:h===91?.25:7/365.25,factors:Array.from({length:48},(_,i)=>f+i/100000)}});
 const report={schema:1,asOf:now,examined:4,rows:[],rankingRows:[],screenCoverage:[{name,membershipAsOf:now-10000}]};
 const heldData={rows:{}},candidateData={asOf:now,rows:{}};
 for(const [i,id] of sourceIds.entries())heldData.rows[id]={scenarios:Object.fromEntries(days.map(h=>[h,path(id,h,1+i/100,i!==2)]))};
 for(const [i,id] of targets.entries()){candidateData.rows[id]={};for(const h of days){const p=path(id,h,1.02+i/100);candidateData.rows[id][h]=p;report.rankingRows.push({isin:id,name:id,sourceScreen:name,membershipAsOf:now-10000,horizonDays:h,assetType:'etf',fitAt:p.fitAt,quoteAt:p.quoteAt,bid:p.book.bid,ask:p.book.ask,venueVerified:true,validation:'scenario_only',incomeBasis:'price_only'});}}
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
