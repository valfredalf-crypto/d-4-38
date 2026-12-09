import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const file=process.argv[2]||new URL('../content.js',import.meta.url),s=fs.readFileSync(file,'utf8');
const part=(a,b)=>{const x=s.indexOf(a),y=s.indexOf(b,x+a.length);assert.ok(x>=0&&y>x);return s.slice(x,y);};
function fixture({capital=5000,etf=true}={}) {
 const now=1796824800000,row={isin:'IE00B4L5Y983',name:'Example','price':100};let open=true,home=null,lastInput,seenMid;
 const ctx={trackObservedExpiry(){},pgQueueRanks:()=>{},Math,Number,String,Map,WeakMap,Date,PG_CAP:capital,m2Bump:0,VALX:{ver:1,stato:new Map()},pgSortKey:'pg1y',perfDirty:false,
   isEtfR:()=>etf,SNb:()=>null,dataQualityId:r=>r.isin,raStima:()=>({P:10,src:'solo fondamentali'}),SN0:(r,k)=>r[k]??null,marketOpen:()=>open,q:async()=>home,fieldQuarantine:()=>false,qualityText:()=>'',
   m2In:()=>({etf,sig:.2,sigSrc:'historical'}),sigScen:()=>.2,pgErr:()=>.01,trC:{},rowByIsin:new Map(),baseRows:a=>a.rows,
   m2Net:(r,h)=>{seenMid=ctx.api.override.get(r)?.px;return{net:5,sig:.2,pgGrossMean:1.10,pgPriceOnlyMean:1.07,pgMeanTaxBasis:1.03,pgStampCost:.0022,tGain:.26};}};
 vm.createContext(ctx);
 vm.runInContext(part('  function pgForecastReason(', '  const PG_H = ')+part('  function pgNormalCdf(', '  function pgSourceText(')+part('  function cryptoCurrencyEvidence(', '  async function cryptoFetchRow(')+part('  // Executable prices are kept separate', '  function modelLiveQuote(')+'\nglobalThis.api={pgCaptureExecutable,pgExecutableQuote,pgLiveScenario,pgLivePrice,pgObservedRisk,pgLiveCoverage,quotes:pgExecutableQuotes,override:pgQuoteOverride};',ctx);
 const real=ctx.pgNetDistribution;ctx.pgNetDistribution=x=>{lastInput=x;return real(x);};
 const quote=(over={})=>({bid:99,ask:101,bidAt:now-1000,askAt:now-1000,bidCurrency:'EUR',askCurrency:'EUR',exchange:'TIB',retrievedAt:now,...over});
 ctx.api.quotes.set(row.isin,quote());
 return{ctx,now,row,quote,api:ctx.api,setOpen:x=>open=x,setHome:x=>home=x,input:()=>lastInput,mid:()=>seenMid};
}
test('current quote requires fresh synchronized bid/ask and explicit EUR venue evidence',()=>{
 const f=fixture();assert.equal(f.api.pgExecutableQuote(f.row,f.now).ok,true);
 for(const q of [{bidAt:f.now-120001},{askAt:f.now+60001},{bidAt:f.now-100000,askAt:f.now},{bidCurrency:null},{askCurrency:'USD'},{ask:98},{exchange:''}]){
  f.api.quotes.set(f.row.isin,f.quote(q));assert.equal(f.api.pgExecutableQuote(f.row,f.now).ok,false,JSON.stringify(q));
 }
 f.api.quotes.set(f.row.isin,f.quote());f.setOpen(false);assert.equal(f.api.pgLiveScenario(f.row,1,f.now).available,false);
});
test('mid anchoring is independent of last trade and exact execution spread is applied only once',()=>{
 const f=fixture(),z=f.api.pgLiveScenario(f.row,1,f.now);assert.equal(z.available,true);assert.equal(f.mid(),100);
 assert.equal(f.input().spread,1-99/101);assert.equal(f.input().taxBasis,1+100/101*.03);
 assert.equal(f.input().postTaxCost,.0022*(1-1/5000)*100/101);assert.ok(Math.abs(z.pricePerformancePct-(1.07*100/101-1)*100)<1e-12);
 const grossExpected=1.1*(1-1/5000)*99/101;
 const z2=f.ctx.pgNetDistribution(f.input());assert.ok(Math.abs(z2.meanFinal-grossExpected)<1e-12);
 assert.equal(f.api.override.has(f.row),false);assert.equal(f.row.price,100,'raw input unchanged');
});
test('new margin matches independent deterministic terminal tax and stamp arithmetic',()=>{
 const f=fixture({capital:1000,etf:false});f.ctx.sigScen=()=>0;f.ctx.pgErr=()=>0;
 const z=f.api.pgLiveScenario(f.row,1,f.now),i=.999,rho=100/101,final=1.1*i*99/101,basis=i*(1+.03*rho)+.002;
 const net=final-1-.001-.0022*i*rho-.26*Math.max(0,final-basis);
 assert.ok(Math.abs(z.meanNetPct-net*100)<1e-12);assert.ok(Math.abs(z.p10NetPct-net*100)<1e-12);
});
test('stale age is checked before memo lookup and never refreshed by acquisition time',()=>{
 const f=fixture();assert.equal(f.api.pgLiveScenario(f.row,1,f.now).available,true);
 const z=f.api.pgLiveScenario(f.row,1,f.now+121000);assert.equal(z.available,false);assert.match(z.why,/vecchi/);
});
test('raw capture preserves bid/ask and side times, does not reconstruct them from last',async()=>{
 const f=fixture();await f.api.pgCaptureExecutable(f.row.isin,{currency:'EUR',last:{price:109,time:f.now},bid:{price:98,time:f.now},ask:{price:102,time:f.now}},'TIB',f.now);
 const q=f.api.pgExecutableQuote(f.row,f.now);assert.equal(q.mid,100);assert.equal(q.bid,98);assert.equal(q.ask,102);assert.equal(q.quoteAt,f.now);
 await f.api.pgCaptureExecutable(f.row.isin,{currency:'EUR',bid:{price:90,time:f.now-5000},ask:{price:110,time:f.now-5000}},'TIB',f.now);assert.equal(f.api.quotes.get(f.row.isin).bid,98);
});
test('currency metadata must match exchange and conflicts never become EUR',async()=>{
 const f=fixture();f.api.quotes.clear();f.setHome({exchangeId:'OTHER',currencyId:'EUR'});
 await f.api.pgCaptureExecutable(f.row.isin,{bid:{price:99,time:f.now},ask:{price:101,time:f.now}},'TIB',f.now);
 assert.equal(f.api.pgExecutableQuote(f.row,f.now).ok,false);
 const g=fixture();g.api.quotes.clear();await g.api.pgCaptureExecutable(g.row.isin,{currency:'EUR',bid:{price:99,time:g.now,currency:'USD'},ask:{price:101,time:g.now}},'TIB',g.now);
 assert.equal(g.api.pgExecutableQuote(g.row,g.now).ok,false);
});
test('price-only path excludes paid cash dividends and compounds horizon-specific annual rates',()=>{
 const code=part('  function m2NetRaw(', '  function m2Up(');
 const ctx={pgQueueRanks:()=>{},Math,Number,raStima:()=>({P:100,T:k=>[12,8,6][k-1]??6,A:0,G1:0,G2:0,dpaid:3,govt:false,voci:[]}),
 m2In:()=>({etf:true,sig:.2,bond:false}),mddOf:()=>({v:20}),raPen:()=>0,convPrezzo:()=>null,perf:{},raCrescita:()=>null,
 clamp:(x,a,b)=>Math.max(a,Math.min(b,x)),RA:{sm:.15,phi:[1,.4,.15,0,0],pen:{e:{cap:1},s:{cap:2.5}}},
 sigAnno:()=>.2,sigScen:()=>.2,modelLiveQuote:()=>({sp:0}),azLim:x=>x,r2:x=>Math.round(x*100)/100,virg:String};
 vm.createContext(ctx);vm.runInContext(code,ctx);
 for(const h of [7/365.25,1/12,.25,1,3]){const n=ctx.m2NetRaw({isin:'XX'},h);const expected=h<=1?1.09**h:1.09*1.05*1.03;assert.ok(Math.abs(n.pgPriceOnlyMean-expected)<1e-12);assert.ok(n.pgGrossMean>n.pgPriceOnlyMean);}
 assert.notEqual(ctx.m2NetRaw({isin:'XX'},3).pgPriceOnlyMean,1.09**3);
});
test('observed risk never fills missing history with typical volatility or estimated drawdown',()=>{
 const f=fixture();assert.equal(f.api.pgObservedRisk(f.row).volatility,null);assert.equal(f.api.pgObservedRisk(f.row).maxDrawdown,null);
 f.ctx.trC[f.row.isin]={sig:.2,span:90,dda:12};assert.equal(f.api.pgObservedRisk(f.row).volatility,null);assert.equal(f.api.pgObservedRisk(f.row).maxDrawdown,12);
 f.ctx.trC[f.row.isin].span=365;assert.equal(f.api.pgObservedRisk(f.row).volatility,20);
});
test('visible new columns are covered by ticker polling and full price-path export',()=>{
 assert.match(s,/data-column-id\^="pg"/);for(const id of ['pgLiveMargin','pglPrice','pgObservedVol','pgObservedMdd','pgDataQuality'])assert.ok(s.includes(id));
 assert.match(s,/livePricePerformance:/);assert.match(s,/pgPriceOnlyMean/);assert.match(s,/LiveMargin\|1w/);
});

test('ETF without a screener price uses only the same-ticker EUR reference close; absent or ambiguous reference stays unavailable',async()=>{
 const f=fixture();delete f.row.price;f.api.quotes.clear();
 const tick={currency:'EUR',pre:{price:100},bid:{price:99,time:f.now},ask:{price:101,time:f.now}};
 await f.api.pgCaptureExecutable(f.row.isin,tick,'TIB',f.now);assert.equal(f.api.pgExecutableQuote(f.row,f.now).ok,true);assert.equal(f.api.pgExecutableQuote(f.row,f.now).base,100);
 f.api.quotes.get(f.row.isin).previousCloseCurrency=null;assert.equal(f.api.pgExecutableQuote(f.row,f.now).ok,false);
});
test('cross-source PB quarantine blocks both current net margin and forward price performance',()=>{
 const f=fixture();f.row.pbRatio=2;f.ctx.VALX.stato.set(f.row.isin+'|pb',{stato:'discorde, escluso'});
 assert.equal(f.api.pgLiveScenario(f.row,1,f.now).available,false);assert.equal(f.input(),undefined);
});

test('price-only and fixed-prior fallback sources never enter live net or price rankings',()=>{
 for(const source of ['base prudente (P/E non disponibile)','andamento del prezzo','']) {const f=fixture();f.ctx.raStima=()=>({P:3,src:source});for(const h of [1/52,1/12,.25,1,3,5])assert.equal(f.api.pgLiveScenario(f.row,h,f.now).available,false);assert.equal(f.input(),undefined);}
});
test('standard probability also vetoes a positive return invented from a fixed prior',()=>{
 const f=fixture();f.ctx.raStima=()=>({P:2.9,src:'base prudente (P/E non disponibile)'});
 vm.runInContext(part('  function probGuad(', '  // Ordinamento per la media netta'),f.ctx);
 const result=f.ctx.probGuad(f.row,1);assert.equal(result.v,null);assert.match(result.why,/ripiego/);
});

test('four live upside horizons use the future modeled price relative to the ask and share a quote', () => {
  const f = fixture();
  const horizons = [7 / 365.25, 1 / 12, 0.25, 1];
  const calculate = f.ctx.m2Net;
  const evaluated = [];
  f.ctx.m2Net = (row, h) => {
    evaluated.push(row);
    return { ...calculate(row, h), pgPriceOnlyMean: 1.12 ** h, pgGrossMean: 1.19 ** h };
  };
  for (let pass = 0; pass < 2; pass++) {
    for (const h of horizons) {
      const expected = (100 * 1.12 ** h / 101 - 1) * 100;
      assert.ok(Math.abs(f.api.pgLivePrice(f.row, h, f.now) - expected) < 1e-12);
      assert.equal(f.api.pgLiveScenario(f.row, h, f.now).model.calibrated, false);
    }
  }
  assert.equal(evaluated.length, horizons.length);
  assert.equal(new Set(evaluated).size, 1);
  assert.ok(f.api.pgLivePrice(f.row, horizons[0], f.now) < 0);
  assert.ok(f.api.pgLivePrice(f.row, 1, f.now) > 0);

  f.api.quotes.set(f.row.isin, f.quote({ bid: 100, ask: 102 }));
  for (const h of horizons) {
    const expected = (101 * 1.12 ** h / 102 - 1) * 100;
    assert.ok(Math.abs(f.api.pgLivePrice(f.row, h, f.now) - expected) < 1e-12);
    assert.equal(f.api.pgLivePrice(f.row, h, f.now + 121000), null);
  }
  assert.equal(evaluated.length, 2 * horizons.length);
  assert.equal(new Set(evaluated).size, 2);
});

test('a different exchange never inherits forecast attribution from an equal quote on another venue', () => {
  const f = fixture();
  const old = f.api.pgLiveScenario(f.row, 1, f.now);
  f.api.quotes.set(f.row.isin, f.quote({ exchange: 'TEST' }));
  const fresh = f.api.pgLiveScenario(f.row, 1, f.now);
  assert.equal(old.quote.exchange, 'TIB');
  assert.equal(fresh.quote.exchange, 'TEST');
  assert.equal(fresh.pricePerformancePct, old.pricePerformancePct);
});
test('coverage counts the actual filtered rows at the same timestamp and distinguishes the underlying quote universe',()=>{
 const f=fixture(), isin=f.row.isin, second={...f.row,isin:'US0000000001'}, noQuote={...f.row,isin:'US0000000002'};
 const clock=Date.now();const quote={...f.quote(),bidAt:clock,askAt:clock};
 f.api.quotes.set(isin,quote);f.api.quotes.set(second.isin,quote);
 const ast={rows:[f.row,second,noQuote],props:{rows:[second,noQuote]}};
 const z=f.api.pgLiveCoverage(ast);assert.equal(z.available,2);assert.equal(z.total,3);assert.equal(z.estimates,1);
 assert.equal(z.viewTotal,2);assert.match(z.scopeLabel,/1\/2 in vista.*2\/3 prima dei filtri/);
 ast.props.rows=[];assert.match(f.api.pgLiveCoverage(ast).scopeLabel,/Nessuna riga in vista/);
 ast.props.rows=[f.row];f.api.quotes.set(isin,{...quote,bidAt:clock-120001});assert.equal(f.api.pgLiveCoverage(ast).estimates,0);
});
