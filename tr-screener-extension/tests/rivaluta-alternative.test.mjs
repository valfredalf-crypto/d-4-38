import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveRivaluta} from '../autorun/rivaluta-alternative.mjs';
import {prepareObservedNotice,buildSignalPayload} from '../autorun/tr-push.mjs';
const now=Date.parse('2026-12-09T19:00:00Z'),held='LU1829219390',target='IE00B4L5Y983',other='IE00B3RBWM25',tag='tr-portafoglio-calo-'+held;
const body='EURO STOXX Banks EUR (Acc): -2% dal massimo (100 € alle 15:00) · ora 98 € · oggi -1%\nISIN '+held;
const noticeArgs={title:'🔻 In calo: EURO STOXX Banks EUR (Acc)',tag,body};
const marketRow=(isin=target,netEUR=185)=>({isin,name:'Fondo '+isin,capitalEUR:5000,netEUR,p10EUR:-550,probability:.68,assetType:'etf',sourceScreen:'etf2',membershipAsOf:now-12000,
  quoteAt:now-1200,fitAt:now-86400000,exchange:'TIB',validation:'scenario_only'});
const asset=(id,grossReturnPct)=>({id,name:'Fondo '+id,type:'etf',forecasts:[{horizonDays:365,asOf:now,validated:true,scenarios:[{grossReturnPct,grossIncomePct:0,probability:1}]}],
  costs:{buyFeeEUR:1,sellFeeEUR:1,buySpreadPct:.1,sellSpreadPct:.1,source:'observed',asOf:now-1200},tax:{capitalGainsRate:.26,feesDeductible:false,annualHoldingRate:.002,incomeRate:.26},
  risk:{annualVolatilityPct:14,sector:'broad',region:'global'}});
function source(complete=false){return {source:{kind:'trade-republic-session',collectedAt:now-2000,portfolioWidgetComplete:true,portfolioComplete:complete,method:'passive_visible_dom',accountContext:'fixture-same-document'},
 positions:[{...asset(held,-10),name:'EURO STOXX Banks EUR (Acc)',quantity:90,unitCostBasisEUR:50,costBasisKnown:complete,marketValueEUR:9000}],
 candidates:[asset(target,20)],cashEUR:1000,cashAccountContext:'fixture-same-document',cashObservedAt:now-3000};}
const resolve=(s,rows,args={})=>resolveRivaluta({tag,body,now:()=>now,readPortfolio:async()=>s,
 readMarket:async()=>({rows,examined:rows.length,scopeCounts:{etf2:120,stock2:200}}),...args});
test('unknown tax basis or incomplete holdings show best distinct fresh balanced new-money scenario and its downside',async()=>{
 const a=await resolve(source(),[marketRow(held,999),{...marketRow(other,320),quoteAt:now-120001},marketRow()]);
 assert.equal(a.kind,'new_money');assert.equal(a.sourceScreen,'ETF SELEZIONE 2');assert.equal(a.quality,'scenario_only');assert.equal(a.toIsin,target);assert.equal(a.p10EUR,-550);
 assert.equal(a.examined,3);assert.equal(a.eligible,1);assert.match(a.reason,/fiscale/);assert.equal(a.incrementalEUR,undefined);
 const empty=await resolve(source(),[{...marketRow(),fitAt:now-20*86400000}]);assert.equal(empty.kind,'none');
 assert.equal((await resolve(source(),[{...marketRow(),quoteAt:now+1},{...marketRow(other),exchange:'LSX'}])).kind,'none');
});
test('conditional switch only for the precise owned ISIN, fresh full data and robust plan, with current tax and execution costs',async()=>{
 const row={...marketRow(),validation:'validated'},s=source(true);
 const a=await resolve(s,[row]);assert.equal(a.kind,'switch');assert.equal(a.sourceIsin,held);assert.equal(a.toIsin,target);
 assert.ok(a.incrementalEUR>0 && a.saleTaxEUR>0 && a.costsEUR>0);
 assert.ok(Math.abs((a.netEUR-a.holdNetEUR)-a.incrementalEUR)<.02);
 assert.equal((await resolve(s,[marketRow()])).kind,'new_money');
 s.source.collectedAt=now-20*60000;assert.equal((await resolve(s,[row])).kind,'new_money');
});
test('grouped notice excludes all observed positions and never suggests a sale based on a name match',async()=>{
 const a=await resolve(source(true),[marketRow(held),marketRow()],{tag:'tr-portafoglio-calo-g123',body});
 assert.equal(a.kind,'new_money');assert.equal(a.sourceIsin,null);assert.match(a.reason,/più posizioni/);
});
test('lookup is called only for Rivaluta and preserved in private payload within push size limit',async()=>{
 let calls=0;const alt=await resolve(source(),[marketRow()]);
 const lookup=async()=>{calls++;return alt;};
 const notice=await prepareObservedNotice(noticeArgs,lookup);assert.equal(notice.action,'Rivaluta');
 const payload=buildSignalPayload({notice,tag});assert.equal(calls,1);
 assert.equal(payload.detail.alternative.toIsin,target);assert.doesNotMatch(payload.title+payload.body,new RegExp(target));
 const bulk=buildSignalPayload({tag:'tr-portafoglio-calo-g333',notice:{...notice,body:Array(80).fill(body).join('\n')}});
 assert.ok(Buffer.byteLength(JSON.stringify(bulk))<=3000);assert.equal(bulk.detail.alternative.toIsin,target);assert.match(bulk.detail.body,/omesse/);
 await prepareObservedNotice({...noticeArgs,body:'Riga incompleta'},lookup);assert.equal(calls,1);
});

test('membership in the two preferred live screens is required and a qualifying stock can win on the same horizon',async()=>{
 const stock={...marketRow(other,255),sourceScreen:'AZIONI SELEZIONE 2',assetType:'stock',probabilityPct:68};
 const chosen=await resolve(source(),[stock,marketRow()]);
 assert.equal(chosen.toIsin,other);assert.equal(chosen.sourceScreen,'AZIONI SELEZIONE 2');assert.equal(chosen.probability,.68);
 const none=await resolve(source(),[{...stock,membershipAsOf:now-86400001},{...marketRow(),sourceScreen:'catalogo'}]);
 assert.equal(none.eligible,0);assert.equal(none.kind,'none');
 const missing=await resolve(source(),[],{readMarket:async()=>({rows:[stock],examined:1})});
 assert.equal(missing.kind,'none');assert.match(missing.reason,/schede ETF/);
});
