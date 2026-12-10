import {test} from 'node:test';
import assert from 'node:assert/strict';
import {descriptiveTopFive} from '../autorun/revisione-portafoglio.mjs';
import {formatPortfolioReport} from '../autorun/report-portafoglio.mjs';

const at=Date.UTC(2026,11,10,13,14,38);
const base={assetType:'etf',horizonDays:365,capitalEUR:5000,validation:'scenario_only',incomeBasis:'price_only',
 venueVerified:true,balancedEligible:true,eligibleForPurchase:true,exchange:'TIB',currency:'EUR',
 bid:99,ask:100,quoteAt:at-30000,membershipAsOf:at-3600000,netEUR:100,p10EUR:-200,probability:.7};
const row=(isin,rest={})=>({...base,isin,name:isin,...rest});

test('descriptive five uses only recent verified source rows, sorts net and never marks a purchase',()=>{
 const rows=[row('IE00B5MTXJ97',{netEUR:158.42}),row('IE00BZ0PKV06',{netEUR:138.88}),
  row('IE00BNC1G707',{netEUR:101.98}),row('IE00B14X4M10',{netEUR:90.98}),
  row('IE00B14X4N27',{netEUR:78.41}),row('IE00B5MTXJ97',{netEUR:10}),
  row('IE00B3RBWM25',{netEUR:60}),row('AT0000908504',{assetType:'stock',netEUR:369.38,p10EUR:-732.86}),
  row('US67066G1040',{assetType:'stock',netEUR:500,quoteAt:at-121000}),
  row('US0378331005',{assetType:'stock',netEUR:999,venueVerified:false})];
 const result=descriptiveTopFive({schema:1,asOf:at-1000,rows},at);
 assert.deepEqual(result.rows.etf.map(x=>x.isin),['IE00B5MTXJ97','IE00BZ0PKV06','IE00BNC1G707','IE00B14X4M10','IE00B14X4N27']);
 assert.deepEqual(result.rows.stock.map(x=>x.isin),['AT0000908504']);
 assert.equal(result.purchaseEligible,false);
 assert.ok([...result.rows.etf,...result.rows.stock].every(x=>x.purchaseEligible===false&&x.modelStatus==='scenario_only'));
 assert.equal(descriptiveTopFive({schema:1,asOf:at-121000,rows},at).rows.etf.length,0);
});

test('report keeps filtered Top empty and labels the dated descriptive list separately',()=>{
 const referenceTopFive=descriptiveTopFive({schema:1,asOf:at-1000,rows:[row('IE00B5MTXJ97',{netEUR:158.42}),
  row('AT0000908504',{assetType:'stock',netEUR:369.38})]},at);
 const snapshot={source:{collectedAt:at-1000},positions:[],observedAllocation:{totalObservedEUR:0},cashEUR:0,
  reallocation:{byPosition:[],scenarios:[]},rankings:[],coverage:{rankGroups:[]}};
 const txt=formatPortfolioReport(snapshot,{asOf:at,referenceTopFive,news:[]});
 assert.match(txt,/Graduatoria descrittiva prima del filtro settimanale/);
 assert.match(txt,/Top ETF descrittiva · 1 strumenti/);
 assert.match(txt,/Top Azioni descrittiva · 1 strumenti/);
 assert.match(txt,/netto medio atteso 158,42/);
 assert.match(txt,/non sono proposte di acquisto/);
 assert.match(txt,/Nessuna stima comparabile disponibile/);
});
