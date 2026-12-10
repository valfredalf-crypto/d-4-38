import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {nativeObservationEvidence,loadStableGrowthContext,stableDecision,stableFilterReceipt,stableFilterText,filterStableSnapshot} from '../autorun/stable-growth-filter.mjs';
import {weeklyEvidenceFromNative} from '../autorun/weekly-trend-evidence.mjs';

const ISIN='IE00BK5BQT80',HOUR=3600000,ASOF=Date.UTC(2026,11,10,20,30);
async function fixture(t,weekly){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'stable-wiring-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const privateDir=path.join(dir,'mobile','private');await fs.mkdir(privateDir,{recursive:true});
 if(weekly!==undefined)await fs.writeFile(path.join(privateDir,'stable-weekly-trend.json'),typeof weekly==='string'?weekly:JSON.stringify(weekly));
 return {dir,privateDir};
}
function weekly(){
 const aggregates=[];let i=0;
 for(const day of [4,7,8,9,10])for(let h=8;h<20;h++){
  const time=Date.UTC(2026,11,day,h),close=100+i++*.04;
  aggregates.push({time,open:close-.01,high:close+.02,low:close-.02,close});
 }
 return weeklyEvidenceFromNative({isin:ISIN,requestId:ISIN+'.TIB',routeVerified:true,
  identity:{isin:ISIN,listings:[{slug:'TIB',active:true,currencyId:'EUR'}]},
  chart:{resolution:HOUR,lastAggregateEndTime:aggregates.at(-1).time+HOUR,aggregates},receivedAt:ASOF-10000,quoteAt:ASOF-30000});
}
test('current reader uses only the authenticated Trade Republic five-day series',async t=>{
 const evidence=weekly(),{dir,privateDir}=await fixture(t,{schema:1,asOf:ASOF,rows:{[ISIN]:evidence}});
 const original=await fs.readFile(path.join(privateDir,'stable-weekly-trend.json'));
 const context=await loadStableGrowthContext(dir,ASOF),decision=stableDecision(context,ISIN);
 assert.equal(context.reason,'trade_republic_5d_loaded');assert.equal(decision.eligible,true);
 assert.equal(decision.metrics.observations,60);assert.equal(decision.metrics.substantialDates,5);
 assert.equal(context.inputStatus['stable-weekly-trend.json'].status,'loaded');
 assert.match(stableFilterText(context),/grafico Trade Republic a 5 giorni/);
 assert.deepEqual(await fs.readFile(path.join(privateDir,'stable-weekly-trend.json')),original);
});
test('absent and corrupt weekly archives cannot produce a purchase proposal',async t=>{
 const a=await fixture(t),b=await fixture(t,'{bad json');
 const absent=await loadStableGrowthContext(a.dir,ASOF),corrupt=await loadStableGrowthContext(b.dir,ASOF);
 assert.equal(stableDecision(absent,ISIN).reason,'series_absent');
 assert.equal(absent.inputStatus['stable-weekly-trend.json'].status,'absent');
 assert.equal(corrupt.inputStatus['stable-weekly-trend.json'].status,'invalid');
 assert.equal(stableDecision(corrupt,ISIN).eligible,false);
});
test('wrong venue and aged chart fail the current weekly reader',async t=>{
 const wrong=weekly();wrong.exchange='LSX';const a=await fixture(t,{schema:1,rows:{[ISIN]:wrong}});
 assert.equal(stableDecision(await loadStableGrowthContext(a.dir,ASOF),ISIN).reason,'weekly_identity_unverified');
 const b=await fixture(t,{schema:1,rows:{[ISIN]:weekly()}});
 assert.equal(stableDecision(await loadStableGrowthContext(b.dir,ASOF+16*60000),ISIN).reason,'stale_collection');
});
test('report and app snapshot carry the same weekly reason and never promote missing charts',async t=>{
 const {dir}=await fixture(t),context=await loadStableGrowthContext(dir,ASOF);
 const snapshot={rankings:[{id:ISIN,exchange:'TIB',quoteAt:ASOF}],reallocation:{scenarios:[{toId:ISIN,quoteAt:ASOF}],proposals:[],byPosition:[{horizons:[{scenarios:[{toId:ISIN,quoteAt:ASOF}]}]}]}};
 const filtered=filterStableSnapshot(snapshot,context),receipt=stableFilterReceipt(context);
 assert.deepEqual(filtered.rankings,[]);assert.deepEqual(filtered.reallocation.scenarios,[]);
 assert.deepEqual(filtered.stableGrowthFilter.exclusions,{series_absent:1});
 assert.equal(filtered.stableGrowthFilter.diagnostics[0].reason,receipt.decisions[0].reason);
 assert.match(filtered.reallocation.reason,/Grafico Trade Republic a 5 giorni non disponibile/);
});
test('legacy intraday archive cannot invent a verified venue calendar',()=>{
 const row={schema:'tr-native-intraday-retention-v1',isin:ISIN,exchange:'TIB',currency:'EUR',source:'Trade Republic aggregateHistoryLight 1d',requestId:ISIN+'.TIB',cadenceMs:600000,receivedAt:ASOF,bars:[],receipts:[{receivedAt:ASOF,requestId:ISIN+'.TIB',rawSha256:'a'.repeat(64),identitySha256:'b'.repeat(64)}]};
 const evidence=nativeObservationEvidence(row,ISIN);
 assert.equal(evidence.calendar,null);assert.equal(evidence.priceBasis,null);
});
