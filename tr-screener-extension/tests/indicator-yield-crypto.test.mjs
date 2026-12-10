import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {pgNetDistribution} from './helpers/pg-math.mjs';
const yieldSource=readFileSync(process.env.TR_INDICATORS_SOURCE||new URL('../content.js', import.meta.url),'utf8');
const cryptoSource=readFileSync(process.env.TR_INDICATORS_SOURCE||new URL('../content.js', import.meta.url),'utf8');
const between=(src,start,end)=>{const a=src.indexOf(start),b=src.indexOf(end,a+start.length);assert.ok(a>=0&&b>a,start);return src.slice(a,b);};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
function yieldHarness(){
 const SN=(r,k)=>Number.isFinite(r[k])?r[k]:null;
 const h=vm.createContext({SN,S100:(r,k)=>SN(r,k)===null?null:SN(r,k)*100,isEtfR:r=>r.etfType!==undefined,isBondEtf:r=>r.etfType==='Bond',priceDev:()=>null,etfRangePos:()=>null,trC:{},etfH:{},clamp:(v,a,b)=>Math.max(a,Math.min(v,b)),etfKind:()=>2,r2:x=>Math.round(x*100)/100,F:(r,k)=>r[k],isLev:()=>false,raCrescita:()=>({G2:1}),peFix:()=>undefined});
 vm.runInContext(between(yieldSource,'  const ETF_YIELD_UNIT_CONTRACT =','  // netto sull\'orizzonte:')+'\n'+between(yieldSource,'  function m2InRaw(','  // criteri tabella utente')+'\n'+between(yieldSource,'  function raRaw(','  // rialzo di PREZZO atteso')+'\nfunction m2In(r){return m2InRaw(r)};globalThis.api={etfYieldInfo,etfGross,m2InRaw,raRaw};',h);return h.api;
}
const y=yieldHarness();
const etf=(yieldValue,extra={})=>({isin:'TEST',name:'Test ETF',etfType:'Equity',peRatio:20,yield:yieldValue,ter:.002,...extra});
test('ETF fraction contract converts ordinary, zero and actual high distribution consistently',()=>{
 near(y.etfYieldInfo(etf(.025)).pct,2.5);near(y.etfYieldInfo(etf(0)).pct,0);
 near(y.etfYieldInfo(etf(.501718542,{__trsortUnits:{yield:'fraction'}})).pct,50.1718542);
 assert.match(y.etfYieldInfo(etf(.02)).basis,/non verificato indipendentemente/);
});
test('live adjusted yield crossing .3 stays continuous instead of changing unit by 100x',()=>{
 const a=y.m2InRaw(etf(.299)),b=y.m2InRaw(etf(.301));near(a.dy,29.9);near(b.dy,30.1);near(b.dy-a.dy,.2);
});
test('explicit conflicting or unknown unit is unavailable and cannot generate fallback expected upside',()=>{
 for(const unit of ['percent','unknown',null]){const r=etf(.02,{__trsortUnits:{yield:unit}});assert.equal(y.etfYieldInfo(r).pct,null);assert.ok(y.m2InRaw(r).bad);assert.equal(y.raRaw(r).P,null);}
});
test('missing yield remains missing, zero is observed zero and excessive distribution blocks fallback',()=>{
 assert.equal(y.m2InRaw(etf(undefined)).dy,null);near(y.m2InRaw(etf(0)).dy,0);
 const a=y.raRaw(etf(.501718542));assert.equal(a.P,null);assert.equal(a.Tot,null);assert.match(a.why,/fuori scala/);
 assert.equal(y.m2InRaw({isin:'STOCK','fundamental.dividendYield':null}).dy,null);
});
test('legacy bond formula rejects high fraction and still accepts ordinary 4% coupon',()=>{
 assert.equal(y.etfGross(etf(.4,{etfType:'Bond'})),null);near(y.etfGross(etf(.04,{etfType:'Bond'})),3.8);
});
const now=Date.UTC(2026,11,9,12),N=1827,day=86400000;
const history=Array.from({length:N},(_,i)=>({x:now-(N-1-i)*day,c:100*Math.exp(.25*i/365.25)}));
const row={isin:'XFTEST',history,price:349.5,quoteAt:now,bid:349,ask:350,bidAt:now,askAt:now,historyRetrievedAt:now,quoteCurrency:'EUR',bidCurrency:'EUR',askCurrency:'EUR',historyCurrency:'EUR',quoteExchange:'TRTEST',historyExchange:'TRTEST'};
const c=vm.createContext({pgNetDistribution,Math,Number,Date,Map});
vm.runInContext(between(cryptoSource,'  // Crypto: independent','  // Scheda crypto locale')+'\nglobalThis.forecast=cryptoForecast;',c);
test('all six crypto horizons have reproducible cumulative price return from current ask to expected future mid',()=>{
 for(const h of [7/365.25,1/12,.25,1,3,5]){const a=c.forecast(row,h,5000,{now,taxRate:.33}),b=c.forecast(row,h,5000,{now,taxRate:.33});assert.deepEqual(a,b);assert.equal(a.status,'conditional_uncalibrated');near(a.pricePerformancePct,(a.model.grossMean*((349+350)/2)/350-1)*100);assert.equal(a.model.calibrated,false);}
});
test('crypto price performance excludes taxes, capital and commissions while net recomputes',()=>{
 const a=c.forecast(row,1,5000,{now,taxRate:.33}),b=c.forecast(row,1,100,{now,taxRate:.26});near(a.pricePerformancePct,b.pricePerformancePct);assert.notEqual(a.meanNetPct,b.meanNetPct);assert.match(a.pricePerformanceBasis,/tasse e commissioni escluse/);
});
test('crypto missing source provenance stays n.d. for price columns as for net columns',()=>{
 const a=c.forecast({...row,historyCurrency:'USD'},.25,5000,{now,taxRate:.33});assert.equal(a.status,'unavailable');assert.equal(a.pricePerformancePct,undefined);
});
test('crypto algsto preserves one-year default and 7-day/5-year options, with five price columns',()=>{
 const line=name=>cryptoSource.split('\n').find(l=>l.startsWith(`  const ${name} =`));
 const ui=vm.createContext({});vm.runInContext(line('CRYPTO_UI_H')+'\n'+line('CRYPTO_PRICE_H')+'\nglobalThis.h=CRYPTO_UI_H;globalThis.p=CRYPTO_PRICE_H;',ui);
 const i=Number(cryptoSource.match(/let cryptoHorizon = (\d+)/)[1]);assert.equal(ui.h[i][0],1);
 assert.deepEqual(Array.from(ui.h,v=>v[0]),[7/365.25,1/12,.25,.5,1,3,5]);assert.deepEqual(Array.from(ui.p,v=>v[0]),[1/12,.25,.5,1,3]);
 assert.match(cryptoSource,/CRYPTO_PRICE_H\.map\(\(\[, label\]\) => 'Performance prezzo attesa '/);assert.match(cryptoSource,/vals\.push\(fmt\(projection && projection\.pricePerformancePct/);
});
