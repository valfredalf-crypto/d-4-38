import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const runtime=readFileSync(new URL('../content.js',import.meta.url),'utf8');
const source=runtime.slice(runtime.indexOf('  // Scheda crypto locale'),runtime.indexOf('  setInterval(tick, 700);')); 
const between=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const catalog=between('  async function cryptoFetchCatalog()','  function cryptoCurrencyEvidence(');
const rank=between('  function cryptoRank(','  function cryptoClose(');
const fetchRow=between('  function cryptoCurrencyEvidence(','  async function cryptoRefresh(');
const rowContext=(q)=>{const context=vm.createContext({q,cryptoPaintVersion:0,cryptoCacheSave:async()=>{}});vm.runInContext(fetchRow,context);return context;};
const quote=(now,more={})=>({last:{price:'2',time:now},bid:{price:'1.99',time:now-10},ask:{price:'2.01',time:now-5},...more});
const home=(currency='EUR',exchangeId='TIB')=>({exchangeId,currencyId:currency});
const hist=(now,more={})=>({aggregates:[{time:now-864e5,close:100},{time:now,close:2}],...more});
test('ordinary crypto defaults to verified 33% and explicit scenario overrides remain editable',()=>{
 const init=source.slice(0,source.indexOf('  function cryptoDb()'));
 for(const [saved,expected] of [[null,.33],['0.26',.26],['invalid',.33]]){
  const ctx=vm.createContext({localStorage:{getItem:()=>saved}});vm.runInContext(init+'\nglobalThis.initialTax=cryptoTax;',ctx);assert.equal(ctx.initialTax,expected);
 }
 assert.match(source,/legge:2024-12-30;207!vig=2026-12-09~art1/);
 assert.match(source,/nessuna eccezione applicata automaticamente/);
 assert.doesNotMatch(source,/D\.Lgs\. 117/);
});
test('invalid tax entry reports the error and restores the actually used value',()=>{
 const start=source.indexOf('tax.onchange = () =>'),end=source.indexOf('\n    controls.appendChild',start);
 const tax={value:'150',validity:'',reported:false,setCustomValidity(s){this.validity=s},reportValidity(){this.reported=true}};
 const ctx=vm.createContext({tax,cryptoTax:.33,cryptoPaintVersion:0,cryptoPaint(){},localStorage:{setItem(){},removeItem(){}}});vm.runInContext(source.slice(start,end),ctx);tax.onchange();
 assert.equal(tax.value,'33');assert.equal(ctx.cryptoTax,.33);assert.ok(tax.reported);assert.match(tax.validity,/0 e 100/);
 tax.value='26';tax.onchange();assert.equal(ctx.cryptoTax,.26);assert.equal(tax.validity,'');
});
test('catalog exhausts actual pages despite server returning fewer than requested pageSize',async()=>{
 const calls=[];const ctx=vm.createContext({q:async req=>{calls.push(req);const page=req.data.page;return {results:page<4?Array.from({length:3},(_,i)=>({isin:`XF000${page}${i}`,name:`Coin ${page}-${i}`})):[]};}});
 vm.runInContext(catalog,ctx);const rows=await ctx.cryptoFetchCatalog();assert.equal(rows.length,9);assert.equal(calls.length,4);assert.ok(calls.every(c=>c.type==='neonSearch'&&c.data.filter[0].value==='crypto'));
});
test('catalog never promotes a network failure or repeated page to complete',async()=>{
 const repeated=vm.createContext({q:async()=>({results:[{isin:'XF0001',name:'Coin'}]})});vm.runInContext(catalog,repeated);await assert.rejects(repeated.cryptoFetchCatalog(),/ripetuta/);
 const absent=vm.createContext({q:async()=>null});vm.runInContext(catalog,absent);await assert.rejects(absent.cryptoFetchCatalog(),/incompleto/);
});
test('ranking sorts actual expected net descending, preserves missing rows and does not weight by probability',()=>{
 const ctx=vm.createContext({cryptoForecast:(r,h,cap,o)=>({meanNetEUR:r.value,probabilityProfitPct:r.prob})});vm.runInContext(rank,ctx);
 const rows=[{name:'missing',value:null},{name:'large',value:100,prob:40},{name:'likely',value:70,prob:95},{name:'loss',value:-3}];
 assert.deepEqual(Array.from(ctx.cryptoRank(rows,1,5000,.33),x=>x.row.name),['large','likely','loss','missing']);
});
test('missing model or explicit unknown tax stays unavailable instead of using stock forecasts',()=>{
 const ctx=vm.createContext({});vm.runInContext(rank,ctx);const result=ctx.cryptoRank([{name:'BTC'}],1,5000,null)[0].result;assert.equal(result.status,'unavailable');
 const ctx2=vm.createContext({cryptoForecast:(r,h,capital,{taxRate})=>({meanNetEUR:taxRate===null?null:1})});vm.runInContext(rank,ctx2);assert.equal(ctx2.cryptoRank([{name:'BTC'}],1,5000,null)[0].result.meanNetEUR,null);
});
test('raw history keeps crashes, daily takes precedence and currency/provenance are preserved',async()=>{
 const now=Date.now(),calls=[];
 const ctx=rowContext(async req=>{calls.push(req);if(req.type==='ticker')return quote(now);if(req.type==='homeInstrumentExchange')return home();return req.range==='1y'?hist(now):{aggregates:[{time:now-2*864e5,close:200},{time:now,close:3}]};});
 const row={isin:'XF0001',name:'Coin'};await ctx.cryptoFetchRow(row);
 assert.equal(row.price,2);assert.equal(row.history.length,3);assert.equal(row.history.at(-1).c,2);assert.equal(row.history[0].c,200);assert.equal(row.history[1].c,100);assert.equal(row.bid,1.99);assert.equal(row.ask,2.01);
 assert.equal(row.bidAt,now-10);assert.equal(row.askAt,now-5);assert.equal(row.quoteCurrency,'EUR');assert.equal(row.historyCurrency,'EUR');assert.equal(row.quoteExchange,'TIB');assert.equal(row.historyExchange,'TIB');
 assert.equal(row.quoteProvenance.currencyEvidence.bid.fields[0].source,'homeInstrumentExchange:TIB');assert.equal(row.historyProvenance.length,2);
 assert.ok(calls.filter(r=>r.type==='aggregateHistoryLight').every(r=>r.id==='XF0001.TIB'));
});
test('native crypto quote retains only actual quality and depth fields',async()=>{
 const now=Date.now();
 const ctx=rowContext(async req=>req.type==='ticker'
   ?quote(now,{qualityId:'realtime',marketOpen:true,bid:{price:'1.99',time:now,size:'5'},ask:{price:'2.01',time:now},bidDepthEUR:'9.95'})
   :req.type==='homeInstrumentExchange'?home():hist(now));
 const row={isin:'XF0001',name:'Coin'};await ctx.cryptoFetchRow(row);
 assert.equal(row.nativeBook.qualityId,'realtime');assert.equal(row.nativeBook.marketOpen,true);
 assert.deepEqual({...row.nativeBook.bidSize},{field:'size',value:5});
 assert.equal(row.nativeBook.askSize,null);assert.equal(row.nativeBook.bidDepthEUR,9.95);
 assert.equal(row.nativeBook.askDepthEUR,null);
});
test('missing currency or metadata from another exchange never becomes assumed EUR',async()=>{
 const now=Date.now();for(const metadata of [{exchangeId:'TIB'},home('EUR','LSX')]){
  const ctx=rowContext(async req=>req.type==='ticker'?quote(now):req.type==='homeInstrumentExchange'?metadata:hist(now));
  const row={isin:'XF0001'};await ctx.cryptoFetchRow(row);assert.equal(row.quoteCurrency,null);assert.equal(row.bidCurrency,null);assert.equal(row.historyCurrency,null);assert.equal(row.history.length,0);
 }
});
test('explicit response currency conflicts and different history exchanges are rejected',async()=>{
 const now=Date.now();const ctx=rowContext(async req=>req.type==='ticker'?quote(now,{currencyId:'EUR',bid:{price:1.99,time:now,currencyId:'USD'}}):req.type==='homeInstrumentExchange'?home():hist(now,{exchangeId:'LSX',currencyId:'EUR'}));
 const row={isin:'XF0001'};await ctx.cryptoFetchRow(row);assert.equal(row.quoteCurrency,'EUR');assert.equal(row.bidCurrency,null);assert.ok(row.quoteProvenance.currencyEvidence.bid.conflict);assert.equal(row.historyCurrency,null);assert.equal(row.history.length,0);
});
test('fallback exchange is used consistently for quote, history and currency metadata',async()=>{
 const now=Date.now(),calls=[];const ctx=rowContext(async req=>{calls.push(req);return req.type==='ticker'?(req.id.endsWith('.TIB')?null:quote(now)):req.type==='homeInstrumentExchange'?home('EUR','CRP'):hist(now);});
 const row={isin:'XF0001'};await ctx.cryptoFetchRow(row);assert.equal(row.quoteExchange,'CRP');assert.equal(row.historyExchange,'CRP');assert.equal(row.historyCurrency,'EUR');assert.ok(calls.filter(r=>r.type==='aggregateHistoryLight').every(r=>r.id==='XF0001.CRP'));
});
test('out-of-order and future quotes do not overwrite the last observed quote',async()=>{
 const now=Date.now();for(const t of [now-10000,now+120000]){
  const ctx=rowContext(async req=>req.type==='ticker'?quote(t):home());
  const row={isin:'XF0001',price:2,quoteAt:now,history:[{x:now,c:2}],historyRetrievedAt:now,historyCurrency:'EUR',historyExchange:'TIB'};await ctx.cryptoFetchRow(row);assert.equal(row.price,2);assert.equal(row.quoteAt,now);
 }
});
test('feature never calls watchlist/order APIs and uses text nodes for external instrument names',()=>{
 assert.doesNotMatch(source,/wlReq|prefApplica|orderId|createOrder|innerHTML\s*=/);
 assert.match(source,/document\.createDocumentFragment/);assert.match(source,/textContent: String\(value\)/);assert.match(source,/cryptoForecast\(row, h, capital, \{ taxRate, now \}\)/);
 assert.match(source,/textContent: 'crypto algsto'/);
 assert.match(source,/#crypto-algsto/);
 assert.match(source,/widget\.querySelector\('\.trsortAlgstoTabs'\)/);
});
