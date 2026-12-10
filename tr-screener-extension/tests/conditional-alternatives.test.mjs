import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conditionalAlternatives} from '../autorun/conditional-alternatives.mjs';
import {formatPortfolioReport} from '../autorun/report-portafoglio.mjs';

const at=Date.UTC(2026,11,10,13,27),sourceAt=at-4000;
const held='IE0009QS7W62',targets=['IE00B5MTXJ97','IE00BZ0PKV06','AT0000908504'];
const source={source:{collectedAt:sourceAt},positions:[{id:held,name:'Health Care',marketValueEUR:4412.22,costBasisKnown:false}]};
const referenceTopFive={rows:{etf:targets.slice(0,2).map((isin,i)=>({isin,name:'ETF '+i,assetType:'etf',capitalEUR:5000,horizonDays:365,purchaseEligible:false,
 exchange:'TIB',currency:'EUR',quoteAt:at-1000,netMeanEUR:100-i*10,netP10EUR:-200,probabilityGain:.7,bidEUR:99,askEUR:100})),
 stock:[{isin:targets[2],name:'Azione',assetType:'stock',capitalEUR:5000,horizonDays:365,purchaseEligible:false,
 exchange:'TIB',currency:'EUR',quoteAt:at-1000,netMeanEUR:120,netP10EUR:-500,probabilityGain:.6,bidEUR:10,askEUR:10.1}]}};

test('ogni posizione riceve riferimenti datati senza convertirli in confronti sulla vendita',()=>{
 const rows=conditionalAlternatives({source,referenceTopFive,asOf:at});
 assert.deepEqual(rows[0].alternatives.map(x=>x.toId),[targets[0],targets[1],targets[2]]);
 assert.ok(rows[0].alternatives.every(x=>x.purchaseEligible===false&&x.kind==='standard_capital_reference'));
 const snapshot={source:{collectedAt:sourceAt},positions:source.positions,observedAllocation:{totalObservedEUR:4412.22},cashEUR:0,
  reallocation:{byPosition:[],scenarios:[]},rankings:[]};
 const text=formatPortfolioReport(snapshot,{asOf:at,conditionalAlternatives:rows,referenceTopFive,news:[]});
 assert.match(text,/Migliori alternative condizionali/);
 assert.match(text,/Health Care/);assert.match(text,/Azione \(AT0000908504\)/);
 assert.match(text,/non proposte di acquisto corrente/);
 assert.match(text,/non calcolabili senza due curve/);
 assert.doesNotMatch(text,/vendi 4412|acquista 4412/i);
});

test('preferisce un confronto sul lotto coerente, non sceglie lo stesso ISIN, scarta i book scaduti',()=>{
 const row={fromId:held,toId:targets[0],toName:'ETF 0',sourceScreen:'ETF selezione 2',horizonDays:365,portfolioAt:sourceAt,quoteAt:at-1000,
  executable:false,decision:'keep',amountEUR:1000,buyValueEUR:900,feesNowEUR:2,holdNetEUR:20,switchNetEUR:30,incrementalEUR:10,
  sellQty:10,buyQty:9,targetPerformance:[]};
 const snapshot={source:{collectedAt:sourceAt},reallocation:{byPosition:[{fromId:held,horizons:[{horizonDays:365,scenarios:[row,{...row,toId:held},{...row,toId:targets[1],quoteAt:at-121000}]}]}]}};
 const result=conditionalAlternatives({snapshot,source,referenceTopFive,asOf:at,screenIds:new Map(targets.map(id=>[id,['ETF selezione 2']]))});
 assert.equal(result[0].alternatives[0].kind,'paired_sale_model');
 assert.deepEqual(result[0].alternatives.map(x=>x.toId),[targets[0],targets[1],targets[2]]);
 assert.equal(result[0].alternatives[1].kind,'standard_capital_reference');
});

test('riferimenti diversi quando il settore nel nome coincide con quello della posizione',()=>{
 const holdings={source:{collectedAt:sourceAt},positions:[
  {id:held,name:'Europe Health Care',marketValueEUR:4000},
  {id:'LU1829219390',name:'Europe Insurance',marketValueEUR:1000}]};
 const refs={rows:{etf:[
  {...referenceTopFive.rows.etf[0],name:'Europe Insurance',netMeanEUR:400},
  {...referenceTopFive.rows.etf[1],name:'Europe Health Care',netMeanEUR:300}],
  stock:[referenceTopFive.rows.stock[0]]}};
 const rows=conditionalAlternatives({source:holdings,referenceTopFive:refs,asOf:at});
 assert.equal(rows[0].alternatives.some(x=>x.toId===targets[1]),false);
 assert.equal(rows[1].alternatives.some(x=>x.toId===targets[0]),false);
 assert.notDeepEqual(rows[0].alternatives.map(x=>x.toId),rows[1].alternatives.map(x=>x.toId));
 for(const group of rows)for(const item of group.alternatives){
  assert.equal(item.correlationVerified,false);assert.equal(item.purchaseEligible,false);
  assert.equal(item.exposureInferredFromName,true);
 }
});
