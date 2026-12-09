import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildReview} from '../autorun/revisione-portafoglio.mjs';
const at=Date.UTC(2026,11,9,19,45);
const ids=['LU1829219390','IE00BK5BQT80','US29084Q1004'];
const source={source:{kind:'trade-republic-session',collectedAt:at-3000,portfolioWidgetComplete:true},cashEUR:-.03,positions:[{id:ids[0],name:'Banks',marketValueEUR:200}]};
const refs={asOf:at,screens:[{name:'ETF selezione 2',id:'ETF',verified:true,membershipAsOf:at-3600000,expected:2,ranked:1,rows:[{isin:ids[1]}]},{name:'Altra',id:'A',verified:true,membershipAsOf:at,rows:[{isin:ids[2]}]}]};
test('la revisione vincola le alternative alla scheda corretta, spiega copertura e liquidità',async()=>{
 const review=await buildReview({asOf:at,source,refs,context:{items:[]},market:{rows:ids.slice(1).map(isin=>({isin,quoteAt:at-1000}))},resolve:async({readMarket})=>{
 const m=await readMarket();assert.deepEqual(m.rows.map(x=>x.isin),[ids[1]]);
 return {kind:'new_money',toIsin:ids[1]};}});
 assert.equal(review.positions.length,1);assert.equal(review.positions[0].alternative.sourceScreen,'ETF selezione 2');assert.match(review.summary,/-0,03/);
 assert.match(review.summary,/spendibile 0,00/);assert.match(review.screenCoverage['Azioni selezione 2'],/non verificata/);
});
test('un portafoglio vecchio non crea indicazioni live né chiama il modello',async()=>{
 const hold={...source,source:{...source.source,collectedAt:at-3600000}};let called=false;
 const r=await buildReview({asOf:at,source:hold,resolve:()=>{called=true;}});
 assert.equal(called,false);assert.equal(r.positions[0].action,'Aggiorna i dati');assert.equal(r.portfolioFresh,false);
});
test('snapshot assente, duplicati e notizie senza data non producono valori inventati',async()=>{
 for(const s of [undefined,{...source,positions:[source.positions[0],source.positions[0]]}]){
  const r=await buildReview({asOf:at,source:s,context:{items:[{source:'Fonte',title:'Titolo',url:'https://example.com'}]}});
  assert.equal(r.positions.length,0);assert.equal(r.news.length,0);assert.match(r.summary,/aggiornare/);
 }
});
