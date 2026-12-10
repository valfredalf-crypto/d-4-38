import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {NOTICE,inspectSource,inWindow,receipt,migrateLegacy,cycle,atomicJSON,acquireProcessLock,validState} from '../autorun/session-login-watch.mjs';
const now=Date.parse('2026-12-10T08:30:00Z');
const source={t:now,titolo:'Trade Republic · accesso richiesto'};
const accepted={status:'accepted_by_push_service',accepted:true,lastHttp:201};
async function tick(state={},at=now,src={...source,t:at},result=accepted){const writes=[];let sends=0;const out=await cycle({state,source:src,now:at,save:s=>writes.push({...s}),send:async n=>{assert.deepEqual(n,NOTICE);assert.equal(writes.at(-1).deliveryStatus,'pending');sends++;return result;}});return {out,writes,sends};}
test('only fresh explicit login title triggers; no price freshness implies auth',()=>{
 assert.equal(inspectSource(source,now).status,'login_required');
 for(const titolo of ['Trade Republic · collegato','Trade Republic · aggiornato 09:30 · 100/100'])assert.equal(inspectSource({t:now,titolo},now).status,'authentication_unverified');
 assert.equal(inspectSource({...source,t:now-120001},now).status,'stale_source');
 assert.equal(inspectSource({...source,t:now+1},now).status,'future_source');
 assert.equal(inspectSource({...source,t:String(now)},now).status,'source_unavailable');
});
test('Rome window includes weekends and DST, excludes 23:00',()=>{
 assert.equal(inWindow(Date.parse('2026-12-13T06:30:00Z')),true);
 assert.equal(inWindow(Date.parse('2026-12-13T06:29:59Z')),false);
 assert.equal(inWindow(Date.parse('2026-12-13T22:00:00Z')),false);
 assert.equal(inWindow(Date.parse('2026-07-12T05:30:00Z')),true);
});
test('first confirmed login sends once after durable pending; repeat suppressed',async()=>{
 const first=await tick();assert.equal(first.sends,1);assert.equal(first.out.lastAcceptedAt,now);
 const next=await tick(first.out,now+30000);assert.equal(next.sends,0);
 const reminder=await tick(first.out,now+7200000);assert.equal(reminder.sends,1);
});
test('stale or absent source never sends or claims recovered auth',async()=>{
 const a=await tick({},now,null);assert.equal(a.sends,0);
 const b=await tick({},now,{...source,t:now-120001});assert.equal(b.sends,0);
 const c=await tick({episodeAt:now-5000,deliveryStatus:'pending'},now,{t:now,titolo:'Trade Republic · collegato'});assert.equal(c.sends,0);assert.equal(c.out.deliveryStatus,'pending');
});
test('uncertain or crash-pending delivery is never resent automatically',async()=>{
 for(const deliveryStatus of ['pending','uncertain']){const r=await tick({episodeAt:now-1000,deliveryStatus},now+10800000);assert.equal(r.sends,0);}
});
test('known rejection retries only after 3 minutes and is never marked accepted',async()=>{
 const first=await tick({},now,source,{status:'failed',accepted:false,lastHttp:503});assert.equal(first.out.lastAcceptedAt,undefined);
 assert.equal((await tick(first.out,now+30000)).sends,0);assert.equal((await tick(first.out,now+180000)).sends,1);
});
test('cannot send if pending receipt cannot be persisted',async()=>{
 let sends=0;await assert.rejects(cycle({state:{},source,now,save(){throw Error('disk');},send(){sends++;}}));assert.equal(sends,0);
});
test('transport exception remains uncertain',async()=>{
 const r=await cycle({state:{},source,now,save(){},send(){throw Error('network');}});assert.equal(r.deliveryStatus,'uncertain');assert.equal(r.lastAcceptedAt,undefined);
});
test('receipt verifies exit code and exact accepted fields, not just HTTP201',()=>{
 const r={status:'accepted_by_push_service',sent:1,failed:0,lastHttp:201};assert.equal(receipt(r,0).accepted,true);
 for(const [x,code] of [[r,1],[{...r,sent:0},0],[{...r,failed:1},0],[{...r,lastHttp:503},0],['bad',0]])assert.equal(receipt(x,code).accepted,false);
 assert.equal(receipt({status:'failed',sent:0,lastHttp:503},1).status,'failed');
});
test('legacy migration preserves recent recorded or ambiguous attempts',async()=>{
 const legacy={loginDa:new Date(now-60000).toISOString(),loginAvviso:new Date(now-1000).toISOString()};
 const state=migrateLegacy(legacy,now);assert.equal((await tick(state)).sends,0);
 assert.equal(migrateLegacy({...legacy,loginEsito:'pending'},now).deliveryStatus,'uncertain');
 assert.equal(migrateLegacy({},now).lastAcceptedAt,undefined);
 for(const x of [null,false,0,[]])assert.throws(()=>migrateLegacy(x,now));
});
test('atomic JSON preserves valid final document and no temp files',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tr-login-'));try{const file=path.join(dir,'state.json');atomicJSON(file,{x:1});atomicJSON(file,{x:2});assert.deepEqual(JSON.parse(fs.readFileSync(file)),{x:2});assert.deepEqual(fs.readdirSync(dir),['state.json']);}finally{fs.rmSync(dir,{recursive:true});}
});
test('malformed existing state is never reinitialized',()=>{
 for(const x of [null,false,0,[],{}, {version:1,createdAt:now,lastAcceptedAt:'bad'},{version:1,createdAt:now,deliveryStatus:'unknown'}])assert.throws(()=>validState(x));
 assert.deepEqual(validState(migrateLegacy({},now)),migrateLegacy({},now));
});
test('exclusive OS lock rejects second monitor and releases on close',async()=>{
 const first=await acquireProcessLock('/test',{host:'127.0.0.1',port:0});const endpoint={host:'127.0.0.1',port:first.address().port};
 await assert.rejects(acquireProcessLock('/test',endpoint),{code:'EADDRINUSE'});await new Promise(r=>first.close(r));const next=await acquireProcessLock('/test',endpoint);await new Promise(r=>next.close(r));
});
test('Windows native named pipe excludes another monitor', {skip:process.platform!=='win32'},async()=>{
 const root=path.join(os.tmpdir(),'tr-login-lock-'+process.pid);
 const first=await acquireProcessLock(root);try{await assert.rejects(acquireProcessLock(root),{code:'EADDRINUSE'});}finally{await new Promise(r=>first.close(r));}
});
