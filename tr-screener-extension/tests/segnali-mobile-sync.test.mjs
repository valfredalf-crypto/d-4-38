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
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-segnali-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const cache=path.join(dir,'data/cache');await fs.mkdir(cache,{recursive:true});await fs.mkdir(path.join(dir,'lib'));await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({type:'module'}));
 await fs.writeFile(path.join(cache,'push-iscritti.json'),JSON.stringify([subscription(other),subscription(endpoint),subscription(endpoint)]));
 await fs.writeFile(path.join(cache,'push-portafoglio.json'),'{INVALID AND MUST NEVER BE READ');
 await fs.writeFile(path.join(cache,'push-segnali-target.json'),JSON.stringify(config()));
 await fs.writeFile(path.join(cache,'push-vapid.json'),JSON.stringify({publicKey:'SYNTHETIC',privateKey:'SYNTHETIC'}));
 const calls=path.join(dir,'calls.jsonl'),state=path.join(cache,'segnali-mobile-sync-state.json'),input=path.join(dir,'source.json');await fs.writeFile(input,JSON.stringify(source()));
 await fs.writeFile(path.join(dir,'lib/webpush.js'),`import fs from 'node:fs/promises';export async function sendPush(sub,message,keys,options){await fs.appendFile(${JSON.stringify(calls)},JSON.stringify({endpoint:sub.endpoint,message,options})+'\n');${fail?"throw Error('synthetic transport failure')":`return {ok:${ok},status:${status}}`};}`.replace("+'\n'", "+'\\n'"));
 return{dir,cache,calls,state,input};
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
