import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {sendSnapshot,summarize,selectSegnaliTarget} from '../autorun/mobile/segnali/mobile-sync.mjs';
const now=Date.now(),endpoint='https://test.invalid/selected',other='https://test.invalid/other',sha=s=>createHash('sha256').update(s).digest('hex');
const subscription=ep=>({endpoint:ep,keys:{p256dh:'SYNTHETIC_PUBLIC',auth:'SYNTHETIC_AUTH'}});
const config=()=>({channel:'segnali',verifiedBy:'user_device_id',endpointHash:sha(endpoint)});
const source=()=>({source:{kind:'trade-republic-session',collectedAt:now,portfolioComplete:false,portfolioWidgetComplete:true,scope:'brokerage_visible_panel',quoteTimeKnown:false},positions:[{id:'TESTPOSITION',name:'Synthetic example',type:'etf',marketValueEUR:1000,quantity:10,costBasisKnown:false}],cashEUR:null,candidates:[],horizonDays:365});
async function setup(t,{status=201,ok=true,fail=false}={}){
 const native=await fs.mkdtemp(path.join(os.tmpdir(),'tr-segnali-test-')),dir=path.join(native,'push');
 await fs.mkdir(dir);t.after(()=>fs.rm(native,{recursive:true,force:true}));
 const cache=path.join(dir,'data/cache');await fs.mkdir(cache,{recursive:true});await fs.mkdir(path.join(dir,'lib'));await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({type:'module'}));
 await fs.writeFile(path.join(cache,'push-iscritti.json'),JSON.stringify([subscription(other),subscription(endpoint),subscription(endpoint)]));
 await fs.writeFile(path.join(cache,'push-portafoglio.json'),'{INVALID AND MUST NEVER BE READ');
 await fs.writeFile(path.join(cache,'push-segnali-target.json'),JSON.stringify(config()));
 await fs.writeFile(path.join(cache,'push-vapid.json'),JSON.stringify({publicKey:'SYNTHETIC',privateKey:'SYNTHETIC'}));
 const calls=path.join(dir,'calls.jsonl'),state=path.join(cache,'segnali-mobile-sync-state.json'),input=path.join(dir,'source.json');await fs.writeFile(input,JSON.stringify(source()));
 await fs.writeFile(path.join(dir,'lib/webpush.js'),`import fs from 'node:fs/promises';export async function sendPush(sub,message,keys,options){await fs.appendFile(${JSON.stringify(calls)},JSON.stringify({endpoint:sub.endpoint,message,options})+'\n');${fail?"throw Error('synthetic transport failure')":`return {ok:${ok},status:${status}}`};}`.replace("+'\n'", "+'\\n'"));
 return{dir,cache,calls,state,input};
}
async function writeStableEvidence(pushRoot,at,isins){
 const step=5*60000,end=at-60000,first=end-312*step;
 const prices=Array.from({length:313},(_,index)=>100*Math.pow(1.00005,index));
 const bars=prices.slice(1).map((close,index)=>({startAt:first+index*step,endAt:first+(index+1)*step,
  open:prices[index],high:close*1.00005,low:prices[index]*.99995,close}));
 const rows=Object.fromEntries(isins.map(isin=>[isin,{schema:'tr-stable-intraday-v1',isin,exchange:'TIB',currency:'EUR',
  source:'trade_republic',priceBasis:'trade_ohlc',cadenceMs:step,collectedAt:at-500,
  calendar:{source:'exchange_calendar',exchange:'TIB',fromAt:first-step,toAt:at+3600000,
   sessions:[{openAt:first-step,closeAt:at+3600000}]},bars}]));
 const privateRoot=path.join(path.dirname(pushRoot),'mobile/private');
 await fs.mkdir(privateRoot,{recursive:true});
 await fs.writeFile(path.join(privateRoot,'stable-growth-evidence.json'),JSON.stringify({schema:1,rows}));
}
test('only the selected Segnali device receives one encrypted-message input, despite two registrations and duplicate',async t=>{
 const f=await setup(t),r=await sendSnapshot(f.input,f.dir,{now});assert.equal(r.status,'accepted_by_push_service');assert.equal(r.sent,1);assert.equal(r.lastHttp,201);assert.equal(r.deviceReceiptVerified,false);
 const calls=(await fs.readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse);assert.equal(calls.length,1);assert.equal(calls[0].endpoint,endpoint);assert.match(calls[0].message.url,/\/segnali\/mobile\/$/);assert.doesNotMatch(calls[0].message.title+calls[0].message.body,/TESTPOSITION|1000|Synthetic/);
 const snapshot=JSON.parse(gunzipSync(Buffer.from(calls[0].message.data,'base64')));assert.equal(snapshot.positions[0].costBasisKnown,false);assert.equal(snapshot.positions[0].unitCostBasisEUR,null);assert.equal(snapshot.reallocation.status,'blocked');assert.equal(snapshot.source.scope,'brokerage_visible_panel');assert.equal(snapshot.source.quoteTimeKnown,false);assert.equal(snapshot.source.portfolioWidgetComplete,true);
 const state=JSON.parse(await fs.readFile(f.state,'utf8'));assert.equal(state.endpointHash,sha(endpoint));assert.doesNotMatch(JSON.stringify(state),/TESTPOSITION|test.invalid/);assert.equal((await sendSnapshot(f.input,f.dir,{now:now+1000})).status,'unchanged');
 const changed=source();changed.positions[0].marketValueEUR=1001;await fs.writeFile(f.input,JSON.stringify(changed));assert.equal((await sendSnapshot(f.input,f.dir,{now:now+2000})).status,'throttled');
});
test('missing selection and changed target fail closed even after a successful send',async t=>{
 const f=await setup(t);await sendSnapshot(f.input,f.dir,{now});await fs.unlink(path.join(f.cache,'push-segnali-target.json'));await assert.rejects(sendSnapshot(f.input,f.dir,{now:now+1000}),/Telefono TR Segnali da verificare/);
 await fs.writeFile(path.join(f.cache,'push-segnali-target.json'),JSON.stringify({...config(),endpointHash:sha('https://test.invalid/not-registered')}));await assert.rejects(sendSnapshot(f.input,f.dir,{now:now+1000}),/assente o cambiato/);assert.equal((await fs.readFile(f.calls,'utf8')).trim().split('\n').length,1);
});
test('wrong channel, wrong verification, invalid subscriptions and missing keys are rejected',()=>{
 for(const c of [null,{...config(),channel:'portafoglio'},{...config(),verifiedBy:'automatic'}])assert.throws(()=>selectSegnaliTarget([subscription(endpoint)],c),/da verificare/);
 assert.throws(()=>selectSegnaliTarget([],config()),/assente o cambiato/);assert.throws(()=>selectSegnaliTarget([{endpoint}],config()),/assente o cambiato/);assert.throws(()=>selectSegnaliTarget(null,config()),/Registro/);
});
test('HTTP rejection or transport error never records successful delivery',async t=>{
 for(const setting of [{status:410,ok:false},{status:500,ok:true},{fail:true}]){const f=await setup(t,setting),r=await sendSnapshot(f.input,f.dir,{now});assert.equal(r.status,'failed');assert.equal(r.sent,0);assert.equal(r.failed,1);await assert.rejects(fs.stat(f.state),{code:'ENOENT'});}
});
test('allocation describes only observed positions and never invents cost basis or global coverage',()=>{
 const s=source();s.positions.push({id:'SECOND',name:'Second example',type:'stock',marketValueEUR:3000,costBasisKnown:false});const r=summarize(s,now);assert.equal(r.observedAllocation.totalObservedEUR,4000);assert.equal(r.observedAllocation.denominator,'observed_positions_only');assert.equal(r.observedAllocation.coverageKnown,false);assert.deepEqual(r.observedAllocation.positions.map(x=>x.weightObservedPositionsPct),[25,75]);assert.ok(r.positions.every(x=>x.unitCostBasisEUR===null));assert.equal(r.reallocation.proposals.length,0);
});
test('proposal adapter preserves profits rather than presenting final capital as net profit',()=>{
 const asset=(id,grossReturnPct)=>({id,name:id,type:'stock',forecasts:[{horizonDays:365,asOf:now,validated:false,scenarios:[{grossReturnPct,grossIncomePct:0,probability:1}]}],costs:{buyFeeEUR:0,sellFeeEUR:0,buySpreadPct:0,sellSpreadPct:0,source:'observed',asOf:now},tax:{capitalGainsRate:.26,feesDeductible:false,annualHoldingRate:0,incomeRate:.26},risk:{annualVolatilityPct:20,sector:'broad',region:'global'}});
 const s={source:{kind:'trade-republic-session',collectedAt:now,portfolioComplete:true},positions:[{...asset('HELD',10),marketValueEUR:9000,quantity:90,unitCostBasisEUR:50,costBasisKnown:true}],cashEUR:1000,candidates:[asset('TARGET',20)],horizonDays:365};
 const p=summarize(s,now).reallocation.proposals[0];assert.equal(p.amountEUR,1500);assert.equal(p.holdNetExpectedEUR,-84);assert.equal(p.reallocateNetExpectedEUR,-1.86);assert.equal(p.expectedIncrementalNetEUR,82.14);assert.equal(p.saleTaxEUR,195);assert.equal(p.holdExpectedFinalEUR,undefined);
});

test('fresh membership, observed quantity and observed cash changes bypass the price-only interval',async t=>{
 const f=await setup(t);const s=source();s.cashEUR=123;await fs.writeFile(f.input,JSON.stringify(s));await sendSnapshot(f.input,f.dir,{now});
 const update=async at=>{s.source.collectedAt=at;await fs.writeFile(f.input,JSON.stringify(s));return (await sendSnapshot(f.input,f.dir,{now:at})).status;};
 s.positions[0].marketValueEUR++;assert.equal(await update(now+10000),'throttled');
 s.positions[0].quantity++;assert.equal(await update(now+11000),'accepted_by_push_service');
 s.cashEUR=130;assert.equal(await update(now+12000),'accepted_by_push_service');
 s.cashEUR=null;assert.equal(await update(now+13000),'throttled');
 s.positions.push({...s.positions[0],id:'SECOND'});assert.equal(await update(now+14000),'accepted_by_push_service');
 s.cashEUR=130;assert.equal(await update(now+15000),'throttled');
 s.positions.pop();assert.equal(await update(now+16000),'accepted_by_push_service');
});
test('stale or regressive source cannot be recast as fresh, even on a forced send',async t=>{
 const f=await setup(t);const s=source();await sendSnapshot(f.input,f.dir,{now});
 s.source.collectedAt=now-20;await fs.writeFile(f.input,JSON.stringify(s));
 assert.equal((await sendSnapshot(f.input,f.dir,{now:now+1000,force:true})).status,'older_source');
 assert.equal((await sendSnapshot(f.input,f.dir,{now:now+16*60000,force:true})).status,'source_expired');
 assert.equal((await fs.readFile(f.calls,'utf8')).trim().split('\n').length,1);
});
test('unchanged fresh captures renew the device age only after a new observation',async t=>{
 const f=await setup(t);const s=source();await sendSnapshot(f.input,f.dir,{now});
 s.source.collectedAt=now+1000;await fs.writeFile(f.input,JSON.stringify(s));
 assert.equal((await sendSnapshot(f.input,f.dir,{now:now+1000})).status,'unchanged');
 s.source.collectedAt=now+10*60000;await fs.writeFile(f.input,JSON.stringify(s));
 assert.equal((await sendSnapshot(f.input,f.dir,{now:now+10*60000})).status,'accepted_by_push_service');
});

test('first observed debit is sent immediately and cannot fund any reallocation',async t=>{
  const f=await setup(t),s=source();await sendSnapshot(f.input,f.dir,{now});
  s.cashEUR=-12.34;s.source.collectedAt=now+1000;await fs.writeFile(f.input,JSON.stringify(s));
  assert.equal((await sendSnapshot(f.input,f.dir,{now:now+1000})).status,'accepted_by_push_service');
  const message=JSON.parse((await fs.readFile(f.calls,'utf8')).trim().split('\n').at(-1)).message;
  const snapshot=JSON.parse(gunzipSync(Buffer.from(message.data,'base64')));
  assert.equal(snapshot.cashEUR,-12.34);assert.equal(snapshot.reallocation.status,'blocked');
  assert.match(snapshot.reallocation.blockedReasons.join(' '),/Saldo negativo/);
  assert.deepEqual(snapshot.reallocation.proposals,[]);
});

test('selected device receives exact verified and current named-screen outcomes for each available horizon',async t=>{
 const f=await setup(t),label='Azioni selezione 2',membershipAsOf=now-3600000, base={isin:'US29084Q1004',name:'Emcor',assetType:'stock',sourceScreen:label.toUpperCase(),membershipAsOf,horizonDays:365,quoteAt:now-1600,
  bid:225,ask:225.2,currency:'EUR',exchange:'TIB',venueVerified:true,netEUR:467.53,p10EUR:-234,probability:.71,capitalEUR:5000,validation:'scenario_only',incomeBasis:'price_only',priceGrowthPct:12.331};
 const report={schema:1,asOf:now-1000,examined:3,screenCoverage:[{name:label,expected:45,received:30,selectedLive:3,membershipAsOf}],rows:[base,{...base,horizonDays:91},{...base,isin:'US9581021055',quoteAt:now-125000},
  {...base,isin:'DE000A0H08L5',sourceScreen:'Other'},{...base,isin:'IE00BP3QZB59',validation:'unavailable'}]};
 await fs.mkdir(path.join(f.cache,'balanced-candidates'));await fs.writeFile(path.join(f.cache,'balanced-candidates/screen-live.json'),JSON.stringify(report));
 await writeStableEvidence(f.dir,now,[base.isin]);
 let r=await sendSnapshot(f.input,f.dir,{now});assert.equal(r.rankingsIncluded,2);assert.equal(r.sent,1);
 const msg=JSON.parse((await fs.readFile(f.calls,'utf8')).trim()).message,snapshot=JSON.parse(gunzipSync(Buffer.from(msg.data,'base64')));
 assert.deepEqual(snapshot.rankings.map(r=>[r.id,r.horizonDays,r.rank,r.netP90EUR,r.quoteAt]),[[base.isin,91,1,null,base.quoteAt],[base.isin,365,1,null,base.quoteAt]]);
 assert.equal(snapshot.coverage.screeners[0].examined,3);assert.equal(snapshot.coverage.rankGroups.find(r=>r.horizonDays===7&&r.assetType==='stock').status,'no_eligible');
 assert.equal(snapshot.reallocation.proposals.length,0);assert.equal((await sendSnapshot(f.input,f.dir,{now:now+10})).status,'unchanged');
 const stale=summarize(source(),now+123000,report);assert.equal(stale.rankings.length,0);
 assert.equal(stale.coverage.rankGroups.find(r=>r.horizonDays===365&&r.assetType==='stock').status,'stale_book');
});

test('quote-side refresh reuses the actual portfolio timestamp and delivers the first ranked snapshot immediately',async t=>{
 const {updateScreenSnapshot}=await import('../autorun/mobile/segnali/mobile-host.mjs');
 const f=await setup(t),native=path.join(f.dir,'native'),push=path.join(native,'push'),priv=path.join(native,'mobile/private');
 await fs.mkdir(push,{recursive:true});await fs.mkdir(priv,{recursive:true});
 await fs.cp(f.cache,path.join(push,'data/cache'),{recursive:true});await fs.cp(path.join(f.dir,'lib'),path.join(push,'lib'),{recursive:true});
 const input=path.join(priv,'portfolio-source.json');await fs.copyFile(f.input,input);
 assert.equal((await sendSnapshot(input,push,{now})).sent,1);
 const at=now+10000,stock='Azioni selezione 2';
 const report={schema:1,asOf:at,examined:1,screenCoverage:[{name:stock,received:20,expected:40,selectedLive:1,membershipAsOf:now}],rows:[{isin:'US29084Q1004',name:'Sample',assetType:'stock',horizonDays:365,sourceScreen:stock,membershipAsOf:now,quoteAt:at,capitalEUR:5000,currency:'EUR',exchange:'TIB',venueVerified:true,validation:'scenario_only',incomeBasis:'price_only',bid:10,ask:10.2,netEUR:23,p10EUR:-12,probability:.61}]};
 const cache=path.join(push,'data/cache/balanced-candidates');await fs.mkdir(cache);await fs.writeFile(path.join(cache,'screen-live.json'),JSON.stringify(report));
 await writeStableEvidence(push,at,['US29084Q1004']);
 const first=await updateScreenSnapshot(native,report,at);assert.equal(first.rankingsSent,1);assert.equal(first.sent,1);
 const s=JSON.parse(await fs.readFile(path.join(priv,'portfolio-snapshot.json')));assert.equal(s.rankings.length,1);assert.equal(s.generatedAt,at);assert.equal(s.source.collectedAt,now);
 assert.equal((await updateScreenSnapshot(native,report,at)).pushStatus,'unchanged');
 assert.equal((await updateScreenSnapshot(native,report,at+900001)).pushStatus,'source_expired');
});

test('main snapshot delivery without intraday evidence removes purchase proposals and rankings but preserves holdings',async t=>{
 const f=await setup(t);
 const asset=(id,grossReturnPct)=>({id,name:id,type:'stock',forecasts:[{horizonDays:365,asOf:now,validated:false,scenarios:[{grossReturnPct,grossIncomePct:0,probability:1}]}],
  costs:{buyFeeEUR:0,sellFeeEUR:0,buySpreadPct:0,sellSpreadPct:0,source:'observed',asOf:now},
  tax:{capitalGainsRate:.26,feesDeductible:false,annualHoldingRate:0,incomeRate:.26},risk:{annualVolatilityPct:20,sector:'broad',region:'global'}});
 const s={source:{kind:'trade-republic-session',collectedAt:now,portfolioComplete:true},
  positions:[{...asset('US29084Q1004',10),marketValueEUR:9000,quantity:90,unitCostBasisEUR:50,costBasisKnown:true}],
  cashEUR:1000,candidates:[asset('IE00BK5BQT80',20)],horizonDays:365};
 const prepared=summarize(s,now),original=structuredClone(prepared);
 assert.ok(prepared.reallocation.proposals.length>0,'unfiltered fixture contains a proposed purchase');
 assert.ok(prepared.rankings.length>0,'unfiltered fixture contains a ranked target');
 await fs.writeFile(f.input,JSON.stringify(s));
 const result=await sendSnapshot(f.input,f.dir,{now,preparedSnapshot:prepared});
 assert.equal(result.status,'accepted_by_push_service');assert.equal(result.rankingsIncluded,0);
 const calls=(await fs.readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse);
 const delivered=JSON.parse(gunzipSync(Buffer.from(calls[0].message.data,'base64')));
 assert.deepEqual(delivered.rankings,[]);assert.deepEqual(delivered.reallocation.proposals,[]);
 assert.deepEqual(delivered.positions,original.positions);assert.equal(delivered.cashEUR,original.cashEUR);
 assert.deepEqual(prepared,original,'filtering delivery does not mutate the source snapshot');
});

test('first funded delivery needs a live comparison, all five terms and observed cash',async()=>{
 const {includesFundedComparison}=await import('../autorun/mobile/segnali/mobile-sync.mjs');
 const points=[30,91,183,365,1095].map(horizonDays=>({horizonDays,comparison:{status:'unavailable'}}));
 const row={fromId:'FROM',toId:'TO',targetPerformance:points};
 const group={scenarios:[row]},snapshot={cashEUR:-.03,reallocation:{byPosition:[{fromId:'FROM',horizons:[group]}]}};
 assert.equal(includesFundedComparison(snapshot),false);
 points[1].comparison.status='available';assert.equal(includesFundedComparison(snapshot),true);
 snapshot.cashEUR=null;assert.equal(includesFundedComparison(snapshot),false);snapshot.cashEUR=0;
 group.scenarios=[];group.lastComparison={scenarios:[row]};assert.equal(includesFundedComparison(snapshot),false);
 group.scenarios=[row];points.pop();assert.equal(includesFundedComparison(snapshot),false);
});
