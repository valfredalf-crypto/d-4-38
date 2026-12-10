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
 assert.equal(review.positions.length,1);assert.equal(review.positions[0].alternative,null);assert.match(review.summary,/-0,03/);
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
test('leader distinti a 7 giorni e 1 anno, prezzi superati esclusi e soglia di costo verificata',async()=>{
 const {priceLeaders}=await import('../autorun/revisione-portafoglio.mjs');
 const candidates=new Map([[ids[0],['ETF selezione 2']],[ids[1],['ETF selezione 2']],[ids[2],['Azioni selezione 2']]]);
 const row={isin:ids[0],name:'A',horizonDays:7,capitalEUR:5000,exchange:'TIB',bid:99.99,ask:100,askSize:100,quoteAt:at-3000,currency:'EUR',netEUR:28,priceGrowthPct:2,p10EUR:-80,probability:.62};
 const markets={7:{rows:[row,{...row,isin:ids[1],netEUR:24,priceGrowthPct:3},{...row,isin:ids[2],netEUR:500,quoteAt:at-150000}]},365:{rows:[{...row,horizonDays:365,netEUR:1.5}]}};
 const actual=priceLeaders({markets,ids:candidates,asOf:at});
 assert.deepEqual(actual.map(x=>[x.horizonDays,x.metric,x.status]),[[7,'net','available'],[7,'growth','available'],[365,'both','unavailable']]);
 assert.equal(actual[0].isin,ids[0]);assert.equal(actual[1].isin,ids[1]);
});
test('una vendita ipotetica finanzia il cambio e rimane distinta dal capitale nuovo in notifica',async()=>{
 const {reviewSwitches}=await import('../autorun/revisione-portafoglio.mjs');
 const {fitPortfolioReview}=await import('../autorun/portfolio-review-push.mjs');
 const {gunzipSync}=await import('node:zlib');
 const row={fromId:ids[0],fromName:'Banche',toId:ids[1],toName:'Azionario globale',sourceScreen:'ETF selezione 2',amountEUR:400,buyValueEUR:390,
  feesNowEUR:2,holdNetEUR:7,switchNetEUR:11,incrementalEUR:4,deltaMinEUR:-1,deltaMaxEUR:8,holdP10EUR:-22,switchP10EUR:-32,
  horizonDays:365,quoteAt:at-10000,portfolioAt:source.source.collectedAt,decision:'conditional_review',taxBasisKnown:false,quantityKnown:false,executable:false};
 const snapshot={source:source.source,reallocation:{scenarios:[row]}};
 const screenIds=new Map([[ids[1],['ETF selezione 2']]]),heldIds=new Set([ids[0]]);
 const run=()=>reviewSwitches(snapshot,source.source.collectedAt,heldIds,screenIds,at);
 const review=await buildReview({snapshot,source,refs,asOf:at});
 assert.equal(review.switches.length,1);
 const result=fitPortfolioReview(review,at);
 const body=JSON.parse(gunzipSync(Buffer.from(result.message.data,'base64'))).body;
 for(const expected of ['Banche','Azionario globale','400,00','390,00','7,00','11,00','4,00','Base fiscale ignota','Decimo percentile','Quantità vendibile da verificare'])assert.ok(body.includes(expected),expected);
 row.quoteAt=at-125000;assert.match(run()[0].brief,/scaduti/);
 row.quoteAt=at-901000;assert.equal(run().length,0);
 row.quoteAt=at-9000;row.portfolioAt-=1;assert.equal(run().length,0);
});

test('una posizione non riceve la proposta generica su nuova liquidità, un autocambio o tre copie della stessa alternativa',async()=>{
 const sourceAt=source.source.collectedAt, target=ids[1],second=ids[2];
 const base={fromId:ids[0],toId:target,fromName:'Banche',toName:'Globale',horizonDays:365,quoteAt:at-1000,portfolioAt:sourceAt,sourceScreen:'ETF selezione 2',
  executable:false,decision:'keep',holdNetEUR:7,switchNetEUR:9,incrementalEUR:2,deltaMinEUR:-2,deltaMaxEUR:2,amountEUR:100,buyValueEUR:90,feesNowEUR:2};
 const snapshot={source:source.source,reallocation:{byPosition:[{fromId:ids[0],horizons:[{horizonDays:365,scenarios:[base,{...base},{...base,toId:ids[0]}, {...base,toId:second,toName:'Altro',incrementalEUR:1,switchNetEUR:8}]}]}]}};
 const {holdingChoices}=await import('../autorun/revisione-portafoglio.mjs');
 const screens=new Map(ids.map(id=>[id,['ETF selezione 2']]));
 assert.deepEqual(holdingChoices(snapshot,ids[0],sourceAt,screens,at).map(r=>r.toId),[target,second]);
 assert.deepEqual(holdingChoices(snapshot,second,sourceAt,screens,at),[]);
 const r=await buildReview({asOf:at,source,snapshot,refs,market:{rows:[{isin:target},{isin:ids[0]}]},resolve:async()=>({kind:'switch',sourceIsin:ids[0],toIsin:ids[0]})});
 assert.equal(r.positions[0].alternative,null);assert.match(r.positions[0].detail,/Globale/);
});

test('il riferimento standard non si presenta come cambio personalizzato nella notifica',async()=>{
 const candidate={isin:ids[1],name:'ETF generico',assetType:'etf',capitalEUR:5000,horizonDays:365,
  purchaseEligible:false,exchange:'TIB',currency:'EUR',quoteAt:at-1000,netMeanEUR:100,
  netP10EUR:-200,probabilityGain:.7,bidEUR:99,askEUR:100};
 const review=await buildReview({asOf:at,source,referenceTopFive:{rows:{etf:[candidate],stock:[]}}});
 assert.equal(review.conditionalAlternatives[0].alternatives[0].kind,'standard_capital_reference');
 assert.match(review.positions[0].detail,/riferimenti di mercato su 5.000/);
 assert.doesNotMatch(review.positions[0].detail,/ETF generico|Scenario condizionale sul lotto/);
});
