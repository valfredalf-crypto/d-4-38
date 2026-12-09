import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {heldWeeklyFit,readHeldScenario,refreshHeldScenarios} from '../autorun/balanced-holdings.mjs';
const DAY=86400000, id='LU1829219390',now=Date.parse('2026-12-09T12:00Z');
const bars=Array.from({length:260},(_,i)=>({time:now-(260-i)*7*DAY,close:100+i/10}));
const chart={resolution:7*DAY,aggregates:bars};
function model(){
 return {modelId:'fixture',prepare(x){return x;},fit(input,period,opts){
   assert.equal(input.bars.length,258);assert.deepEqual(input.bars[0],{t:bars[2].time,close:bars[1].close});
   assert.deepEqual(input.bars.at(-1),{t:bars.at(-1).time,close:bars.at(-2).close});
   return {modelId:this.modelId,isin:input.isin,status:'available',historyExchange:input.exchange,historyCount:input.bars.length,fitAt:opts.asOf,period};
 },price(f,{quote,capital}){return {status:'available',meanNetEUR:capital*.02,p10NetEUR:-120,probabilityProfitPct:62.5,quoteAt:Math.min(quote.askAt,quote.bidAt)};}};
}
test('holds only app-compatible weekly boundaries and rejects out-of-order data, stale bars and currency inconsistency',()=>{
 assert.ok(heldWeeklyFit(model(),id,chart,now));
 for(const bad of [{...chart,resolution:DAY},{...chart,currencyId:'USD'},{...chart,aggregates:[...bars].reverse()}])assert.equal(heldWeeklyFit(model(),id,bad,now),null);
 assert.equal(heldWeeklyFit(model(),id,chart,now+30*DAY),null);
});
test('returns labelled public venue scenario for a currently observed UCITS holding and refuses unsynchronised or expired comparisons',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'held-book-')),root=path.join(dir,'push'),priv=path.join(dir,'mobile','private');
 const identity={isin:id,typeId:'fund',legalTypeId:'FUND',fundInfo:{ucits:true},tradable:true,jurisdictions:{IT:{active:true}},listings:[{slug:'TIB',currencyId:'EUR',active:true}]};
 const session={resolution:600000,expectedClosingTime:now+5*3600000,lastAggregateEndTime:now-120000,aggregates:[{time:now-7200000,close:100},{time:now-120000,close:101}]};
 const quote={qualityId:'realtime',bid:{price:101,size:1000,time:now-1500},ask:{price:101.1,size:1000,time:now-1000}};
 const wire={get:async req=>req.type==='instrument'?identity:req.type==='ticker'?quote:req.range==='1d'?session:chart};
 try{
  await fs.mkdir(priv,{recursive:true});await fs.writeFile(path.join(priv,'portfolio-source.json'),JSON.stringify({
    source:{kind:'trade-republic-session',method:'passive_visible_dom',portfolioWidgetComplete:true,collectedAt:now-30000},positions:[{id,type:'etf',marketValueEUR:800}]}));
  const result=await refreshHeldScenarios({root,wire,model:model(),now:()=>now});assert.equal(result.qualified,1);
  const a=await readHeldScenario(root,id,now,now-1700);assert.equal(a.netEUR,100);assert.equal(a.venueVerified,false);assert.equal(a.probability,.625);
  assert.equal(await readHeldScenario(root,id,now,now-90000),null);
  assert.equal(await readHeldScenario(root,id,now+130000,now),null);
  const accountVenues={rows:{[id]:{source:'authenticated_native_ticker_export',asOf:now,exchange:'LSX',currency:'EUR',requestId:id+'.LSX'}}};
  assert.equal((await refreshHeldScenarios({root,wire,model:model(),accountVenues,now:()=>now})).qualified,0);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
