import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {pgNetDistribution} from './helpers/pg-math.mjs';
const runtime=readFileSync(new URL('../content.js',import.meta.url),'utf8');
const source=runtime.slice(runtime.indexOf('  // Crypto: independent'),runtime.indexOf('  // Scheda crypto locale')); 
const ctx=vm.createContext({pgNetDistribution,Math,Number,Date,Map});
vm.runInContext(source+'\nglobalThis.api={cryptoForecast,cryptoFit,cryptoModelSeries,cryptoWalkForward};',ctx);
const {cryptoForecast,cryptoFit,cryptoModelSeries,cryptoWalkForward}=ctx.api;
const day=86400000,now=Date.UTC(2026,11,9,12),N=1827;
const rising=Array.from({length:N},(_,i)=>({x:now-(N-1-i)*day,c:100*Math.exp(.25*i/365.25)}));
const row={isin:'XF0000000001',history:rising,price:rising.at(-1).c,quoteAt:now,bid:349,ask:350,historyRetrievedAt:now,
 bidAt:now,askAt:now,quoteCurrency:'EUR',bidCurrency:'EUR',askCurrency:'EUR',historyCurrency:'EUR',quoteExchange:'TRTEST',historyExchange:'TRTEST'};
const options={now,taxRate:.33};
test('crypto tax must be explicit; quote and observed spread required',()=>{
 assert.equal(cryptoForecast(row,1,5000,{now}).status,'unavailable');
 for(const change of [{bid:null},{ask:Infinity},{quoteAt:now-121000},{quoteAt:now+120000},{price:Infinity}]) assert.equal(cryptoForecast({...row,...change},1,5000,options).status,'unavailable');
});
test('insufficient history stays unavailable, no stock/category fallback',()=>{
 assert.equal(cryptoForecast({...row,history:rising.slice(-120)},1,5000,options).status,'unavailable');
});
test('crypto annualization uses elapsed calendar years and retains real jumps',()=>{
 const a=Array.from({length:366},(_,i)=>({x:now-(365-i)*day,c:100*Math.exp((i%2?.1:-.1)+.15*i/365.25)}));
 const fit=cryptoFit(a);assert.ok(fit.vol>3);assert.equal(fit.observations,366);
 const doubled=a.map((p,i)=>({...p,c:p.c*(i>200?2:1)}));assert.ok(cryptoFit(doubled).vol>fit.vol);
});
test('fit uses longest actually covered five-, three-, or one-year window',()=>{
 const weekly=Array.from({length:261},(_,i)=>({x:now-(260-i)*7*day,c:100*Math.exp(.12*i/52)}));
 assert.equal(cryptoFit(weekly).windowYears,5);
 assert.equal(cryptoFit(weekly.slice(-157)).windowYears,3);
 assert.equal(cryptoFit(weekly.slice(-53)).windowYears,1);
 assert.equal(cryptoFit(weekly.slice(-27)).windowYears,.5);
 const withOldGap=weekly.filter(p=>p.x<now-4*365.25*day||p.x>now-3.8*365.25*day);
 assert.equal(cryptoFit(withOldGap).windowYears,3);
});
test('walk-forward has non-overlapping holdouts and future prefixes do not affect earlier fits',()=>{
 const a=cryptoWalkForward(rising);assert.ok(a.folds>=8);assert.ok(a.signalEnabled);
 const short=cryptoWalkForward(rising.slice(-365));assert.equal(short.signalEnabled,false);
 const prefix=rising.slice(0,800),before=JSON.stringify(cryptoFit(prefix));
 const future=rising.slice(800).map(p=>({...p,c:p.c*100}));assert.equal(JSON.stringify(cryptoFit([...prefix,...future].slice(0,800))),before);
});
test('same snapshot is reproducible and every requested horizon has a finite net distribution',()=>{
 for(const h of [7/365.25,1/12,1,3,5]){
 const a=cryptoForecast(row,h,5000,options),b=cryptoForecast(row,h,5000,options);
 assert.deepEqual(a,b);assert.equal(a.status,'conditional_uncalibrated');
 for(const k of ['meanNetEUR','probabilityProfitPct','p10NetEUR','volatilityPct','maxDrawdownPct'])assert.ok(Number.isFinite(a[k]),k);
 assert.ok(a.probabilityProfitPct>=0&&a.probabilityProfitPct<=100);assert.ok(a.p10NetPct<=a.medianNetPct);assert.equal(a.model.calibrated,false);
 }
});
test('capital changes recompute fixed fees and net percentage',()=>{
 const a=cryptoForecast(row,1,100,options),b=cryptoForecast(row,1,5000,options);
 assert.ok(b.meanNetPct>a.meanNetPct);assert.notEqual(a.meanNetEUR*50,b.meanNetEUR);
});
test('price arrival changes the series and long horizon drift does not compound forever',()=>{
 const a=cryptoForecast(row,1,5000,options),b=cryptoForecast({...row,price:row.price*.95,quoteAt:now+1000,bid:row.bid*.95,ask:row.ask*.95,bidAt:now+1000,askAt:now+1000},1,5000,{...options,now:now+1000});
 assert.notEqual(a.volatilityPct,b.volatilityPct);
 const c=cryptoForecast(row,5,5000,options);assert.ok(c.model.grossMean<Math.exp(c.model.meanRateUsed*5));
});
test('bid/ask time, EUR currency and exchange congruency are mandatory',()=>{
 for(const change of [{bidAt:null},{askAt:now-16*60000},{bidAt:now+120000},{bidAt:now-120000},{quoteCurrency:'USD'},{bidCurrency:null},{askCurrency:'USD'},{historyCurrency:'USD'},{historyExchange:'OTHER'},{quoteExchange:''}]){
  assert.equal(cryptoForecast({...row,...change},1,5000,options).status,'unavailable',JSON.stringify(change));
 }
});
test('exact ask/bid cost differs from quoted midpoint spread',()=>{
 const z=cryptoForecast({...row,bid:90,ask:110},1,5000,options);
 assert.ok(Math.abs(z.quotedSpreadPct-20)<1e-12);
 assert.ok(Math.abs(z.roundTripCostPct-(1-90/110)*100)<1e-12);
 assert.notEqual(z.quotedSpreadPct,z.roundTripCostPct);
});
test('stamp provision is after tax with no tax shield, including deductible commission option',()=>{
 for(const deductibleFees of [false,true])for(const h of [1,3,5]){
 const a=cryptoForecast(row,h,5000,{...options,annualStamp:0,deductibleFees});
 const b=cryptoForecast(row,h,5000,{...options,annualStamp:.002,deductibleFees});
 assert.ok(Math.abs(a.meanNetEUR-b.meanNetEUR-5000*.002*h)<1e-10);
 assert.equal(a.model.expectedCapitalGainsTaxEUR,b.model.expectedCapitalGainsTaxEUR);
 assert.ok(b.probabilityProfitPct<=a.probabilityProfitPct);
 }
});
test('a verified five-year crash influences the fit and is never scrubbed',()=>{
 const history=rising.map((p,i)=>({...p,c:i<100?p.c*10:p.c}));
 const z=cryptoForecast({...row,history},1,5000,options);
 assert.ok(z.maxDrawdownPct>80);
 assert.equal(z.model.fit.windowYears,5);
 assert.ok(z.model.fit.maxDrawdown>.8);
 assert.equal(z.drawdownWindow.start,history[0].x);
});
test('deduplication and chronology are deterministic',()=>{
 const a=cryptoModelSeries([{x:now,c:10},{x:now-1,c:9},{x:now-day,c:8},{x:now+120000,c:100}],now);
 assert.equal(a.length,2);assert.equal(a[1].c,10);
});
