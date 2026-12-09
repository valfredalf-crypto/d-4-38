import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {pgNetDistribution} from './helpers/pg-math.mjs';
const source=fs.readFileSync(process.argv[2]||new URL('../content.js', import.meta.url),'utf8');
const read=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i);assert.ok(i>=0&&j>i,a);return source.slice(i,j);};
const now=Date.now(), day=86400000;
function setup(opts={}){
 const x=vm.createContext({Date,Map,Math,Number,pgNetDistribution,cryptoCacheReady:Promise.resolve(),cryptoCatalog:{complete:true,count:1,isins:['XF0000000001'],t:now-6000},cryptoRows:new Map([['XF0000000001',{isin:'XF0000000001',name:'Coin',price:99}],['XF0000000002',{isin:'XF0000000002'}]]),cryptoFetchCatalog:async()=>{throw Error('offline')},ensureWs:()=>true,exportSnapshot:x=>JSON.parse(JSON.stringify(x)),...opts});
 vm.runInContext(read('  const CRYPTO_MODEL_VERSION','  // Scheda crypto locale')+read('  async function cryptoExportCatalog()','  async function exportCompleteScreener('),x);
 return x;
}
test('fresh membership excludes removed coin while preserving every currently visible raw row',async()=>{
 const x=setup();const {rows,coverage}=await x.cryptoExportCatalog();
 assert.equal(rows.length,1);assert.equal(rows[0].price,99);assert.equal(coverage.from,'cache');assert.equal(coverage.completeEndpoint,true);
});
test('failed reprobe keeps stale rows and reports partial catalog',async()=>{
 const x=setup({cryptoCatalog:{complete:true,count:1,isins:['XF0000000001'],t:now-7*3600000}});
 const {rows,coverage}=await x.cryptoExportCatalog();assert.equal(rows.length,1);assert.equal(coverage.completeEndpoint,false);assert.equal(coverage.error,'offline');
});
test('fresh endpoint extends cache without dropping history or guessing missing prices',async()=>{
 const x=setup({cryptoCatalog:{complete:false},cryptoFetchCatalog:async()=>[{isin:'XF0000000001',name:'Updated'},{isin:'XF0000000002',name:'New'}]});
 const {rows,coverage}=await x.cryptoExportCatalog();assert.equal(rows.length,2);assert.equal(rows[0].price,99);assert.equal(rows[1].price,undefined);assert.equal(coverage.completeEndpoint,true);
});
test('missing quotes preserve raw crypto and expose six missing horizons',()=>{
 const x=setup(),r=x.cryptoExportRow({isin:'XF0000000001',name:'Coin'},5000,.33,now);
 assert.equal(r.assetType,'crypto');assert.equal(r.name,'Coin');assert.equal(Object.keys(r.pg).length,6);
 for(const p of Object.values(r.pg)){assert.equal(p.meanNetEUR,null);assert.match(p.reason,/Quotazione/);assert.equal(p.input,null);}
 assert.equal('peRatio' in r.raw,false);
});
test('all six crypto estimates and unrounded published values reproduce from exported inputs',()=>{
 const days=1827,history=Array.from({length:days},(_,n)=>({x:now-(days-1-n)*day,c:100*Math.exp(.25*n/365.25)}));
 const obs={isin:'XF0000000001',name:'Coin',history,price:350,bid:349,ask:350,quoteAt:now,bidAt:now,askAt:now,historyRetrievedAt:now,quoteCurrency:'EUR',bidCurrency:'EUR',askCurrency:'EUR',historyCurrency:'EUR',quoteExchange:'TRTEST',historyExchange:'TRTEST'};
 const r=setup().cryptoExportRow(obs,5000,.33,now);
 assert.equal(r.raw.history.length,1827);
 for(const p of Object.values(r.pg)){
   assert.equal(p.status,'conditional_uncalibrated',p.reason);const z=pgNetDistribution(p.input);
   assert.ok(Math.abs(z.meanNetEur-p.meanNetEUR)<1e-8);assert.ok(Math.abs(z.medianNetEur-p.medianNetEUR)<1e-8);
   assert.ok(Math.abs(z.probabilityProfit*100-p.probabilityProfitPct)<1e-8);assert.ok(Math.abs(z.p90Net*5000-p.p90NetEUR)<1e-8);
 }
});
