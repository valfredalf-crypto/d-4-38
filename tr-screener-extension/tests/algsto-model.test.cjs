'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../algsto/algsto-model.cjs');
const DAY = 864e5;
const isin = 'US0378331005';
function input(cadence = 'daily') {
  const size = cadence === 'weekly' ? 350 : 1670;
  let t = Date.UTC(2018,0,1,21), close=100;
  const bars=[];
  for(let i=0;i<size;i++) {
    close*=Math.exp(.00023+.004*Math.sin(i/9)+.0013*Math.cos(i/17));
    bars.push({t,close});
    t += cadence==='weekly'?7*DAY:DAY;
    if(cadence==='daily')while([6,0].includes(new Date(t).getUTCDay()))t+=DAY;
  }
  return {isin,currency:'EUR',priceBasis:'split_adjusted_price',cadence,bars,dividendCoverage:'unknown'};
}
function fit(data,h='1w',index=data.bars.length-1,kind='stock'){
  return model.fit(model.prepare(data),h,{asOf:data.bars[index].t,assetType:kind});
}
function near(actual,expected,tol=1e-8){
  assert.ok(Math.abs(actual-expected)<tol,`Expected ${expected}, got ${actual}`);
}
const daily=input(), weekly=input('weekly');
const common={asOf:daily.bars.at(-1).t,capital:5000,assetType:'stock',spreadBps:20,mode:'backtest'};
test('nested windows/frequencies, shrinkage and compact serialization',()=>{
  const days=model.prepare(daily),weeks=model.prepare(weekly);
  for(const [h,nd,nw] of [['1w',5,1],['3m',63,13],['6m',126,26],['1y',252,52]]) {
    for(const [series,count,asOf] of [[days,nd,common.asOf],[weeks,nw,weekly.bars.at(-1).t]]) {
      const f=model.fit(series,h,{asOf,assetType:'stock'});
      assert.equal(f.status,'available',JSON.stringify(f));
      assert.equal(f.stepCount,count);assert.equal(f.factors.length,48);
      assert.ok(f.factors.every((x,i,a)=>x>0&&(!i||x>=a[i-1])));
      assert.ok(f.effectiveBlocks<f.historyCount/count);
      assert.deepEqual(model.price(f,{...common,asOf}),model.price(JSON.parse(JSON.stringify(f)),{...common,asOf}));
      if(h==='1w')assert.deepEqual(f.yearsUsed,[1,3,5]);
    }
  }
});
test('future close, splits, dividends and shocks cannot change a prior fit',()=>{
  const end=1375, cut=daily.bars[end].t;
  const raw={...daily,priceBasis:'unadjusted_price',splitCoverage:'observed',splits:[],dividendCoverage:'observed',dividends:[]};
  const changed={...raw,bars:raw.bars.map(x=>x.t<=cut?x:{...x,close:x.close*50}),splits:[{t:cut+DAY,ratio:20}],dividends:[{t:cut+DAY,amountEUR:1e6}]};
  const expected=fit({...raw,bars:raw.bars.slice(0,end+1)},'3m');
  assert.deepEqual(fit(changed,'3m',end),expected);
  // A real split inside training has no economic effect on the learned return factors.
  const splitIndex=800, adjusted={...raw,bars:raw.bars.map((x,i)=>({...x,close:i>=splitIndex?x.close/2:x.close})),splits:[{t:raw.bars[splitIndex].t,ratio:2}]};
  const after=fit(adjusted,'3m'), original=fit(raw,'3m');
  assert.deepEqual(after.factors,original.factors);near(after.referenceCloseEUR,original.referenceCloseEUR/2);
});
test('currency, target basis, ambiguous dividend policies and quoted identities fail closed',()=>{
  assert.equal(model.prepare({...daily,currency:'USD'}).code,'currency');
  assert.equal(model.prepare({...daily,priceBasis:'dividend_adjusted_total_return'}).code,'price_basis');
  assert.equal(model.prepare({...daily,priceBasis:'unadjusted_price'}).code,'price_basis');
  assert.equal(model.prepare({...daily,priceBasis:'native_price_observed',exchange:'LSX',dividendCoverage:'observed',dividends:[]}).code,'native_basis');
  assert.equal(model.prepare({...daily,priceBasis:'provider_price_observed',historySource:'provider',dividendCoverage:'accumulating',accumulationVerified:true}).status,'prepared');
  const f=fit({...daily,exchange:'XETRA'});
  const opts={asOf:f.historyAt,capital:5000,assetType:'stock',quote:{exchange:'LSX',currency:'EUR',bid:f.referenceCloseEUR*.999,ask:f.referenceCloseEUR*1.001,bidAt:f.historyAt,askAt:f.historyAt}};
  assert.equal(model.price(f,opts).code,'identity');
  assert.equal(model.price(f,{...opts,quote:{...opts.quote,isin}}).valuation,'live');
  assert.equal(model.price(f,{...opts,quote:{...opts.quote,isin,ask:2*f.referenceCloseEUR}}).code,'scale');
  assert.equal(model.price(f,{...opts,marketOpen:false}).code,'quote');
  assert.equal(model.price(f,{...opts,quote:{...opts.quote,isin,bidAt:f.historyAt-125000}}).code,'quote_stale');
  assert.equal(model.price(f,{...opts,quote:{...opts.quote,isin,askAt:f.historyAt+1}}).code,'quote_stale');
});
test('unverified native discontinuities restart the complete training segment',()=>{
  const native={...weekly,priceBasis:'native_price_observed',exchange:'LSX'};
  const breakIndex=190, shock={...native,bars:native.bars.map((x,i)=>({...x,close:x.close/(i>=breakIndex?2:1)}))};
  assert.deepEqual(fit(native,'1w',breakIndex-1),fit(shock,'1w',breakIndex-1));
  assert.equal(fit(shock,'1w',breakIndex+10).status,'unavailable');
  const f=fit(shock,'1w',breakIndex+76);
  assert.equal(f.status,'available');assert.deepEqual(f.yearsUsed,[1]);assert.equal(f.segmentStartAt,weekly.bars[breakIndex].t);
  assert.equal(f.quality,'native_adjustments_unverified');
  const f2=fit({...shock,bars:[...shock.bars,{...shock.bars.at(-1),close:2}]});
  assert.equal(f2.status,'unavailable');
});
test('realized losses, taxes, stamp, spread, dividends and flat-price baseline',()=>{
  const f={...fit(daily),referenceCloseEUR:100,factors:Array(48).fill(1),dividendYield:0};
  const options={...common,spreadBps:200};
  const b=model.baseline(f,options),qty=4999/101;
  const expected=qty*99-1-qty*100*.002*7/365.25-5000;
  near(b.meanNetEUR,expected);near(b.meanNetPriceOnlyEUR,expected);near(b.meanNetPct,expected/50);
  near(b.priceReturnPct,(100/101-1)*100);assert.equal(b.probabilityProfitPct,0);near(b.p10NetEUR,expected);
  near(model.realized(f,options,100).netEUR,expected);
  const upProfit=qty*120*.99,stockTax=.26*(upProfit-5001),etfTax=.26*(upProfit-4999),stamp=qty*120*.002*7/365.25;
  const stock=model.realized(f,options,120,4),etf=model.realized({...f,assetType:'etf'},{...options,assetType:'etf'},120,4);
  near(stock.netPriceOnlyEUR,upProfit-1-stockTax-stamp-5000);near(stock.netEUR-stock.netPriceOnlyEUR,qty*4*.85*.74);
  near(etf.netPriceOnlyEUR,upProfit-1-etfTax-stamp-5000);near(etf.netEUR-etf.netPriceOnlyEUR,qty*4*.74);
  const rich=model.price({...f,dividendCoverage:'observed',incomeBasis:'price_plus_cash_dividends',dividendYield:.1},options);
  near(rich.meanNetPriceOnlyEUR,expected);near(rich.meanNetEUR,expected+qty*10*.85*.74);
  assert.equal(rich.probabilityProfitPriceOnlyPct,0);assert.equal(rich.probabilityProfitPct,100);
  near(rich.p10NetPriceOnlyPct,expected/50);
});
test('separate price-only and after-cash cohorts with historical dividends only',()=>{
  const i=daily.bars.length-62, d=daily.bars[i].t;
  const have=fit({...daily,dividendCoverage:'observed',dividends:[{t:d,amountEUR:5}]});
  assert.ok(have.dividendYield>0);assert.equal(have.incomeBasis,'price_plus_cash_dividends');
  const unknown=fit(daily);assert.equal(unknown.dividendYield,0);assert.equal(unknown.incomeBasis,'price_only');
  const conflicting=fit({...daily,dividendCoverage:'accumulating',dividends:[{t:d,amountEUR:5}]});
  assert.equal(conflicting.dividendCoverage,'unknown');
});
test('weekly closes expire at 12 days, daily at seven, independently of live quotes',()=>{
  const w=fit(weekly),d=fit(daily);
  for(const [f,days] of [[w,12],[d,7]]) {
    const ex=model.priceAtClose(f,{...common,asOf:f.historyAt+days*DAY});
    assert.equal(ex.valuation,'last_close');assert.equal(ex.quoteAt,f.historyAt);
    assert.equal(model.priceAtClose(f,{...common,asOf:f.historyAt+days*DAY+1}).code,'fit_stale');
    assert.equal(model.priceAtClose(f,{...common,asOf:f.historyAt-1}).code,'fit_stale');
  }
});
test('weekly horizon follows actual dates across missed weeks; future bars cannot enter cutoff',()=>{
  const data={...weekly,bars:weekly.bars.filter((_,i)=>i!==61)};
  const hist=model.prepare(data), origin=60;
  assert.equal(model.terminalIndex(hist,origin,'1w'),-1);
  assert.equal(model.terminalIndex(hist,origin,'3m'),origin+12);
  assert.equal(hist.times[model.terminalIndex(hist,origin,'3m')]-hist.times[origin],13*7*DAY);
  assert.equal(model.terminalIndex(hist,origin,'3m',origin+11),-1);
  const a=model.fit(hist,'3m',{asOf:data.bars[200].t});
  const b=model.fit(model.prepare({...data,bars:data.bars.slice(0,201)}),'3m',{asOf:data.bars[200].t});
  assert.deepEqual(a,b);
});
