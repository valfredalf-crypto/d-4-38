import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {heldWeeklyFit,readHeldScenario,refreshHeldScenarios} from '../autorun/balanced-holdings.mjs';
import engine from '../algsto/algsto-model.cjs';
import {privatePathScenario} from '../autorun/balanced-paths.mjs';
const DAY=86400000, id='LU1829219390',now=Date.parse('2026-12-09T12:00Z');
const bars=Array.from({length:260},(_,i)=>({time:now-(260-i)*7*DAY,close:100+i/10}));
const chart={resolution:7*DAY,aggregates:bars};
function model(){
 return {modelId:'fixture',prepare(x){return {...x,status:"prepared",times:x.bars.map(b=>b.t),feature:x.bars.length};},fit(input,period,opts){
   assert.equal(input.bars.length,258);assert.deepEqual(input.bars[0],{t:bars[2].time,close:bars[1].close});
   assert.deepEqual(input.bars.at(-1),{t:bars.at(-1).time,close:bars.at(-2).close});
   return {modelId:this.modelId,isin:input.isin,status:'available',historyExchange:input.exchange,historyCount:input.bars.length,referenceCloseEUR:101,fitAt:opts.asOf,period};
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
  let calls=0,heldEvidence;
 const intermittent={get:async req=>{if(req.type==='ticker'&&++calls===1)throw Error('market request timeout');return wire.get(req);}};
 const recovered=await refreshHeldScenarios({root,wire:intermittent,model:model(),now:()=>now,onCaptured:v=>heldEvidence=v.heldData});
 assert.equal(recovered.qualified,1);assert.equal(calls,2);
 assert.equal(heldEvidence.coverage[id].firstFailure.stage,'ticker');assert.equal(heldEvidence.coverage[id].firstFailure.code,'request_timeout');
 assert.equal(heldEvidence.coverage[id].attempts,2);assert.equal(heldEvidence.coverage[id].bidAt,quote.bid.time);
 const expired={...quote,bid:{...quote.bid,time:now-121000},ask:{...quote.ask,time:now-121000}};
 const noRecent={get:req=>req.type==='ticker'?Promise.resolve(expired):wire.get(req)};
 await refreshHeldScenarios({root,wire:noRecent,model:model(),now:()=>now,onCaptured:v=>heldEvidence=v.heldData});
 assert.equal(heldEvidence.rows[id],undefined);assert.equal(heldEvidence.coverage[id].code,'quote_time');
 assert.equal(heldEvidence.coverage[id].bidAt,now-121000);assert.equal(heldEvidence.coverage[id].attempts,2);
 const accountVenues={rows:{[id]:{source:'authenticated_native_ticker_export',asOf:now,exchange:'LSX',currency:'EUR',requestId:id+'.LSX'}}};
  assert.equal((await refreshHeldScenarios({root,wire,model:model(),accountVenues,now:()=>now})).qualified,0);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('private scenarios preserve the 48 exact paths of the pinned model across all three horizons',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'held-paths-')),root=path.join(dir,'push'),priv=path.join(dir,'mobile','private');
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 await fs.mkdir(priv,{recursive:true});await fs.writeFile(path.join(priv,'portfolio-source.json'),JSON.stringify({
  source:{kind:'trade-republic-session',method:'passive_visible_dom',portfolioWidgetComplete:true,collectedAt:now-1000},
  positions:[{id,marketValueEUR:400}]}));
 const instrument={isin:id,typeId:'stock',tradable:true,jurisdictions:{IT:{active:true}},listings:[{slug:'TIB',currencyId:'EUR',active:true}]};
 const session={resolution:600000,expectedClosingTime:now+3600000,lastAggregateEndTime:now-1000,aggregates:[{time:now-3600000,close:125},{time:now-1000,close:126}]};
 const quote={qualityId:'realtime',bid:{price:125.8,size:1000,time:now-300},ask:{price:126,size:500,time:now-100}};
 let historyRequests=0;
 const wire={get:async req=>{if(req.type==='instrument')return instrument;if(req.type==='ticker')return quote;if(req.range==='1d')return session;historyRequests++;return chart;}};
 const accountVenues={rows:{[id]:{source:'authenticated_native_ticker_export',asOf:now-2000,exchange:'TIB',currency:'EUR',requestId:id+'.TIB'}}};
 const options={root,wire,model:engine,accountVenues,now:()=>now};
 assert.equal((await refreshHeldScenarios(options)).qualified,1);
 assert.equal((await refreshHeldScenarios(options)).qualified,1);
 assert.equal(historyRequests,1);
 const data=JSON.parse(await fs.readFile(path.join(root,'data/cache/balanced-candidates/held-scenarios.json'),'utf8'));
 const terms=JSON.parse(await fs.readFile(path.join(root,'data/cache/balanced-candidates/held-target-horizons.json'),'utf8'));
 assert.equal(terms.asOf,data.asOf);
 assert.deepEqual(Object.keys(terms.rows[id]),['30','91','183','365','1095']);
 for(const [days,leg] of Object.entries(terms.rows[id])){
  assert.equal(leg.status,'available');assert.equal(leg.venueVerified,true);assert.equal(leg.gross.factors.length,48);
  assert.equal(leg.quoteAt,now-300);if(data.rows[id].scenarios[days])assert.deepEqual(leg.gross,data.rows[id].scenarios[days].gross);
 }
 for(const [days,key] of [[7,'1w'],[91,'3m'],[365,'1y']]){
  const output=data.rows[id].scenarios[days],fit=heldWeeklyFit(engine,id,chart,now,'stock',key);
  assert.equal(output.venueVerified,true);assert.equal(output.book.bidSize,1000);
  assert.equal(output.gross.factors.length,48);assert.deepEqual(output.gross.factors,[...fit.factors].sort((a,b)=>a-b));
  assert.equal(output.gross.p10,output.gross.factors[4]);
  assert.equal(output.gross.stampYears,days===7?7/365.25:days===91?.25:1);
  const mismatch=privatePathScenario(fit,{...output.book,isin:id},{status:'available',isin:id,key,modelId:fit.modelId,exchange:'TIB',quoteAt:now},true);
  assert.equal(mismatch,null);
 }
});
