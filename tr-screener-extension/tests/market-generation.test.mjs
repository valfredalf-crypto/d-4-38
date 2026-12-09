import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {readMarketGeneration,commitMarketGeneration} from '../autorun/mobile/segnali/market-generation.mjs';
import {receivePortfolio,acquireCaptureLock} from '../autorun/mobile/segnali/mobile-host.mjs';
import {readSwitchInputs} from '../autorun/mobile/segnali/switch-scenarios.mjs';
import {readScreenReport} from '../autorun/mobile/segnali/screen-rankings.mjs';
const now=Date.now();
const gen=(at,active=true)=>{const held=at-2000;
 return {schema:1,asOf:at,screenReport:{asOf:at,held:{asOf:held},rows:active?[{isin:'stock'}]:[]},
  heldData:{asOf:held,rows:active?{owned:{}}:{}},heldTargetData:{asOf:held,rows:{}},
  candidateData:{asOf:at,rows:active?{target:{}}:{}},targetData:{asOf:at,rows:{}}};};
async function env(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'coherent-markets-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const root=path.join(dir,'push'),cache=path.join(root,'data','cache','balanced-candidates'),mobile=path.join(dir,'mobile','private');
 await Promise.all([fs.mkdir(cache,{recursive:true}),fs.mkdir(mobile,{recursive:true})]);
 return {dir,root,mobile,cache,save:(name,value)=>fs.writeFile(path.join(cache,name),JSON.stringify(value))};
}
test('split cache races never replace a complete market; the next genuine zero is published with original timestamps',async t=>{
 const e=await env(t),old=gen(now-45000),next=gen(now,false);
 assert.equal(await commitMarketGeneration(e.cache,old,acquireCaptureLock),true);
 await e.save('held-scenarios.json',next.heldData);
 await e.save('held-target-horizons.json',next.heldTargetData);
 const stable=await readSwitchInputs(e.root);
 assert.equal(stable.marketReady,true);assert.equal(stable.screenReport.asOf,old.asOf);assert.deepEqual(stable.heldData,old.heldData);assert.deepEqual(await readScreenReport(e.root),old.screenReport);
 assert.equal(await commitMarketGeneration(e.cache,{...next,heldTargetData:old.heldTargetData},acquireCaptureLock),false);
 assert.deepEqual((await readMarketGeneration(e.root)).screenReport,old.screenReport);
 for(const unavailable of [{screenCoverage:[]},{reason:'balanced_cache_unavailable'},{examined:1,errors:{sample:'market_request_failed'}}]){
  assert.equal(await commitMarketGeneration(e.cache,{...next,screenReport:{...next.screenReport,...unavailable}},acquireCaptureLock),false);
 }
 assert.equal(await commitMarketGeneration(e.cache,next,acquireCaptureLock),true);
 assert.deepEqual((await readSwitchInputs(e.root)).candidateData.rows,{});assert.equal((await readMarketGeneration(e.root)).asOf,now);
 assert.equal(await commitMarketGeneration(e.cache,old,acquireCaptureLock),false);
});
test('during legacy transition a new signed portfolio is persisted while the previously published phone snapshot remains unchanged',async t=>{
 const e=await env(t),old=gen(now-30000),next=gen(now);
 for(const [file,content] of Object.entries({'screen-live.json':old.screenReport,'held-scenarios.json':next.heldData,'held-target-horizons.json':next.heldTargetData,'screen-gross.json':old.candidateData,'screen-target-horizons.json':old.targetData}))await e.save(file,content);
 const prior={id:'existing-snapshot',generatedAt:now-10000};await fs.writeFile(path.join(e.mobile,'portfolio-snapshot.json'),JSON.stringify(prior));
 const scope='binding-unique-to-this-account',raw={kind:'tr-portfolio-dom-v1',source:{kind:'trade-republic-session',method:'passive_visible_dom',collectedAt:now,portfolioWidgetComplete:true,accountContext:scope},
  positions:[{id:'IE00BP3QZB59',marketValueEUR:100}],portfolioValueEUR:100,cashEUR:-.03,cashAccountContext:scope,cashObservedAt:now-500};
 const r=await receivePortfolio(raw,e.dir,{now});assert.equal(r.stored,true);assert.equal(r.pushStatus,'market_generation_pending');assert.equal(r.sent,0);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(e.mobile,'portfolio-snapshot.json'),'utf8')),prior);
 const source=JSON.parse(await fs.readFile(path.join(e.mobile,'portfolio-source.json'),'utf8'));assert.equal(source.cashEUR,-.03);assert.equal(source.cashObservedAt,now-500);
 await e.save('held-scenarios.json',old.heldData);await e.save('held-target-horizons.json',old.heldTargetData);
 assert.equal((await readMarketGeneration(e.root)).marketReady,true);
 await e.save('screen-live.json',{...old.screenReport,held:null,errors:{market:'market socket acknowledgement timeout'},examined:0});
 assert.equal((await readMarketGeneration(e.root)).marketReady,false);
});
