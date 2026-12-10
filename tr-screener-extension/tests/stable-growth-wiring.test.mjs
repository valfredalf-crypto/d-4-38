import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {nativeObservationEvidence,loadStableGrowthContext,stableDecision,stableFilterReceipt,stableFilterText,evaluateStableGrowth,scanHistoricalStableGrowth,filterStableSnapshot} from '../autorun/stable-growth-filter.mjs';
const ISIN='IE00BK5BQT80',STEP=600000,HOUR=3600000,ASOF=Date.UTC(2026,11,10,12,1),END=ASOF-60000;
function native(){
 const first=END-26*HOUR,bars=Array.from({length:156},(_,i)=>({startAt:first+i*STEP,endAt:first+(i+1)*STEP,open:100+i*.001,high:100+(i+1)*.001,low:100+i*.001,close:100+(i+1)*.001}));
 return {schema:'tr-native-intraday-retention-v1',isin:ISIN,exchange:'TIB',currency:'EUR',source:'Trade Republic aggregateHistoryLight 1d',requestId:ISIN+'.TIB',cadenceMs:STEP,receivedAt:ASOF,bars,calendarStatus:'unverified',priceBasisStatus:'provider_ohlc_not_independently_reconciled',receipts:[{receivedAt:ASOF,requestId:ISIN+'.TIB',rawSha256:'a'.repeat(64),identitySha256:'b'.repeat(64)}]};
}
function verified(){const r=native();return {schema:'tr-stable-intraday-v1',isin:ISIN,exchange:'TIB',currency:'EUR',source:'trade_republic',cadenceMs:STEP,collectedAt:ASOF,priceBasis:'trade_ohlc',calendar:{source:'exchange_calendar',exchange:'TIB',fromAt:END-27*HOUR,toAt:ASOF+HOUR,sessions:[{openAt:END-27*HOUR,closeAt:ASOF+HOUR}]},bars:r.bars};}
async function fixture(t,{observations,evidence}={}){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'stable-wiring-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const privateDir=path.join(dir,'mobile','private');await fs.mkdir(privateDir,{recursive:true});if(observations!==undefined)await fs.writeFile(path.join(privateDir,'stable-intraday-observations.json'),typeof observations==='string'?observations:JSON.stringify(observations));if(evidence!==undefined)await fs.writeFile(path.join(privateDir,'stable-growth-evidence.json'),JSON.stringify(evidence));return {dir,privateDir};}
test('normal reader sees actual native bars and identifies both missing metadata without inventing coverage',async t=>{
 const row=native(),{dir,privateDir}=await fixture(t,{observations:{schema:1,asOf:ASOF,rows:{[ISIN]:row}}});
 const before=await fs.readFile(path.join(privateDir,'stable-intraday-observations.json'));
 const ctx=await loadStableGrowthContext(dir,ASOF),d=stableDecision(ctx,ISIN);
 assert.equal(ctx.reason,'native_observations_metadata_unverified');assert.equal(d.eligible,false);assert.equal(d.reason,'missing_verified_metadata');assert.deepEqual(d.diagnostics.missingMetadata,['price_basis','calendar']);
 assert.deepEqual(d.diagnostics.windows.map(w=>w.observations),[72,144]);assert.ok(d.diagnostics.windows.every(w=>w.expectedObservations===null&&w.coverage===null));
 assert.equal(d.diagnostics.lastBarAgeMs,60000);assert.equal(d.diagnostics.inputKind,'native_observations');assert.equal(ctx.inputStatus.nativeAdapted,1);
 assert.match(stableFilterText(ctx),/metadato calendario\/base di prezzo mancante/);assert.match(stableFilterText(ctx),/72 barre osservate/);
 assert.equal(stableFilterReceipt(ctx).decisions[0].historical.reason,'calendar_or_price_basis_unverified');
 assert.deepEqual(await fs.readFile(path.join(privateDir,'stable-intraday-observations.json')),before);assert.equal(await fs.stat(path.join(privateDir,'stable-growth-evidence.json')).catch(()=>null),null);
});
test('absent and corrupt archives have separate input status, no fabricated series',async t=>{
 const a=await fixture(t),b=await fixture(t,{observations:'invalid'});
 const ca=await loadStableGrowthContext(a.dir,ASOF),cb=await loadStableGrowthContext(b.dir,ASOF);
 assert.equal(stableDecision(ca,ISIN).reason,'series_absent');assert.equal(ca.inputStatus['stable-intraday-observations.json'].status,'absent');assert.equal(cb.inputStatus['stable-intraday-observations.json'].status,'invalid');assert.equal(stableDecision(cb,ISIN).eligible,false);
});
test('adapter does not invent a verified calendar from first bar or expected closing time',()=>{
 const n=native();n.calendar={source:'exchange_calendar',exchange:'TIB',sessions:[]};n.priceBasis='trade_ohlc';n.calendarStatus='verified';n.receipts[0].expectedClosingTime=ASOF+HOUR;
 const e=nativeObservationEvidence(n,ISIN);assert.equal(e.calendar,null);assert.equal(e.priceBasis,null);
 for(const patch of [{isin:'US0378331005'},{exchange:'LSX'},{currency:'USD'},{requestId:ISIN+'.LSX'},{receipts:[]},{source:'cache'}])assert.equal(nativeObservationEvidence({...n,...patch},ISIN),null);
});
test('explicit same-venue verified evidence is still evaluated by the same normal reader',async t=>{
 const {dir}=await fixture(t,{observations:{schema:1,rows:{[ISIN]:native()}},evidence:{schema:1,rows:{[ISIN]:verified()}}});
 const ctx=await loadStableGrowthContext(dir,ASOF),d=stableDecision(ctx,ISIN);assert.equal(d.eligible,true);assert.equal(d.diagnostics.inputKind,'verified_evidence');assert.deepEqual(d.windows.map(w=>w.expectedObservations),[72,144]);
});
test('a verified completed window from earlier remains retrospective and cannot approve a current purchase',async t=>{
 const current=ASOF+5*60000,row=verified();
 const historical=scanHistoricalStableGrowth(row,{isin:ISIN,exchange:'TIB',asOf:current});
 assert.equal(historical.status,'historical_window_found');assert.equal(historical.currentPurchaseEligible,false);
 assert.equal(historical.lastHistoricalEndAt,END);assert.deepEqual(historical.windows.map(w=>w.hours),[12,24]);
 const {dir}=await fixture(t,{evidence:{schema:1,rows:{[ISIN]:row}}});
 const ctx=await loadStableGrowthContext(dir,current),out=filterStableSnapshot({rankings:[{id:ISIN,exchange:'TIB',quoteAt:current}]},ctx);
 assert.equal(stableDecision(ctx,ISIN).reason,'stale_collection');assert.deepEqual(out.rankings,[]);
 assert.equal(out.stableGrowthFilter.diagnostics[0].historical.status,'historical_window_found');
 assert.equal(out.stableGrowthFilter.diagnostics[0].historical.currentPurchaseEligible,false);
});
test('metadata belonging to another venue cannot approve TIB observations',async t=>{
 const e=verified();e.exchange='LSX';e.calendar.exchange='LSX';const {dir}=await fixture(t,{observations:{schema:1,rows:{[ISIN]:native()}},evidence:{schema:1,rows:{[ISIN]:e}}});
 const d=stableDecision(await loadStableGrowthContext(dir,ASOF),ISIN);assert.equal(d.eligible,false);assert.equal(d.reason,'intraday_identity_mismatch');
});
test('both 12h and 24h coverage figures survive a missing path rejection',()=>{
 const e=verified();e.bars.splice(-8,4);const d=evaluateStableGrowth(e,{isin:ISIN,exchange:'TIB',asOf:ASOF});assert.equal(d.eligible,false);assert.equal(d.reason,'incomplete_12h_path');assert.equal(d.windows.length,2);assert.deepEqual(d.windows.map(w=>[w.observations,w.expectedObservations]),[[68,72],[140,144]]);assert.ok(d.windows.every(w=>w.maxMissingOpenMs===4*STEP));
});
test('insufficient window history retains counts without computing synthetic returns',()=>{
 const e=verified();e.bars=e.bars.filter(b=>b.startAt>=END-2*HOUR);const d=evaluateStableGrowth(e,{isin:ISIN,exchange:'TIB',asOf:ASOF});assert.equal(d.eligible,false);assert.equal(d.windows.length,2);assert.ok(d.windows.every(w=>w.returnPct===undefined));assert.deepEqual(d.windows.map(w=>w.observations),[12,12]);
});
test('review receipt and app snapshot carry the same explicit diagnostic reason',async t=>{
 const {dir}=await fixture(t,{observations:{schema:1,rows:{[ISIN]:native()}}}),ctx=await loadStableGrowthContext(dir,ASOF);
 const out=filterStableSnapshot({rankings:[{id:ISIN,exchange:'TIB',quoteAt:ASOF}],positions:[]},ctx),receipt=stableFilterReceipt(ctx);
 assert.deepEqual(out.rankings,[]);assert.deepEqual(out.stableGrowthFilter.exclusions,{missing_verified_metadata:1});assert.equal(out.stableGrowthFilter.diagnostics[0].reason,receipt.decisions[0].reason);assert.deepEqual(out.stableGrowthFilter.diagnostics[0].diagnostics.windows,receipt.decisions[0].diagnostics.windows);
});
test('missing verified metadata is named precisely without changing purchase eligibility',async t=>{
 const {dir}=await fixture(t,{observations:{schema:1,rows:{[ISIN]:native()}}}),ctx=await loadStableGrowthContext(dir,ASOF);
 const snapshot={rankings:[{id:ISIN,exchange:'TIB',quoteAt:ASOF}],reallocation:{
  scenarios:[{toId:ISIN,quoteAt:ASOF}],proposals:[],
  byPosition:[{horizons:[{scenarios:[{toId:ISIN,quoteAt:ASOF}]}]}]
 }};
 const out=filterStableSnapshot(snapshot,ctx);
 assert.deepEqual(out.rankings,[]);assert.deepEqual(out.reallocation.scenarios,[]);
 assert.deepEqual(out.reallocation.byPosition[0].horizons[0].scenarios,[]);
 assert.match(out.reallocation.byPosition[0].horizons[0].reason,/calendario e base del prezzo non verificati/);
 assert.doesNotMatch(out.reallocation.byPosition[0].horizons[0].reason,/soglie non superate/);
 assert.match(out.reallocation.reason,/piccole oscillazioni/);
 assert.deepEqual(out.stableGrowthFilter.exclusions,{missing_verified_metadata:1});
});
