import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const dir=new URL('../',import.meta.url);
const base='https://app.traderepublic.com/boards/00000000-0000-0000-0000-000000000001';
const main={id:'fixture-extension',url:base,tab:{id:1},frameId:0};
const managed={...main,url:base+'?tr-segnali-sync=1',tab:{id:2}};
function fixture({waitForHost=false}={}){
 const listeners=[],calls=[],state={'trsort.desktopPortfolioTab':2},responses=[];let now=Date.now();
 const chrome={runtime:{id:main.id,onMessage:{addListener:f=>listeners.push(f)},sendNativeMessage:(host,payload,reply)=>{
  calls.push({host,payload});if(waitForHost)responses.push(reply);else reply({ok:true,stored:true});
 }},storage:{session:{get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,state[k]])),set:async values=>Object.assign(state,values),remove:async key=>delete state[key]}},tabs:{onRemoved:{addListener(){}}}};
 const ctx=vm.createContext({chrome,console,URL,Promise,JSON,Date:class extends Date{static now(){return now;}},Map,Set,setTimeout,clearTimeout});
 ctx.importScripts=file=>vm.runInContext(fs.readFileSync(new URL(file,dir),'utf8'),ctx);
 vm.runInContext(fs.readFileSync(new URL('bg.js',dir),'utf8'),ctx);
 const call=(msg,sender=main)=>new Promise(resolve=>{let keep=false;for(const listener of listeners)if(listener(msg,sender,resolve))keep=true;if(!keep)resolve(null);});
 function raw({time=now,detailAt=time,quantities=4,cash=true,context='test-context-same-doc',cashContext=context}={}){
  return {mobilePortfolio:{kind:'tr-portfolio-dom-v1',source:{collectedAt:time,accountContext:context,portfolioWidgetComplete:true},
   positions:Array.from({length:4},(_,i)=>({id:'fixture-'+i,quantity:i<quantities?1:null,quantityObservedAt:i<quantities?detailAt:null})),
   cashEUR:cash?0:null,cashObservedAt:cash?detailAt:null,cashAccountContext:cashContext}};
 }
 return {call,calls,state,raw,responses,advance:ms=>now+=ms,time:()=>now};
}
test('add-on retains exact permission list and existing broker origin',()=>{const m=JSON.parse(fs.readFileSync(new URL('manifest.json',dir)));assert.deepEqual(m.permissions,['storage','nativeMessaging']);assert.equal(m.host_permissions,undefined);for(const s of m.content_scripts)assert.deepEqual(s.matches,['https://app.traderepublic.com/*']);const mobile=m.content_scripts.find(x=>x.js.includes('portfolio-mobile.js'));assert.ok(!mobile.world||mobile.world==='ISOLATED');});
test('native capture requires the extension, board, top frame and exact broker origin',async()=>{
 const f=fixture();for(const sender of [{...main,id:'other'},{...main,url:base.replace('.com/','.com.evil.invalid/')},{...main,url:base.replace('https:','http:')},{...main,frameId:3},{}])await f.call(f.raw(),sender);
 assert.equal(f.calls.length,0);const original=f.raw();assert.equal((await f.call(original)).stored,true);assert.equal(f.calls.length,1);assert.equal(f.calls[0].host,'it.trsort.push');assert.deepEqual(f.calls[0].payload.mobilePortfolio,original.mobilePortfolio);
});
test('oversize capture is rejected before native forwarding',async()=>{const f=fixture(),m=f.raw();m.mobilePortfolio.text='a'.repeat(200000);const r=await f.call(m);assert.equal(f.calls.length,0);assert.equal(r.ok,false);});
test('managed rich source survives new partial, primary complete, stale, forged and unowned publications',async()=>{
 const f=fixture(),old=f.time();await f.call(f.raw(),managed);f.advance(60000);
 const pre=await f.call({type:'desktopPortfolioPublication',complete:false,positions:4,observedAt:f.time()});assert.equal(pre.allow,false);assert.equal(pre.nextAt,old+900001);
 for(const item of [f.raw({quantities:0}),f.raw(),f.raw({cashContext:'other-account-uuid'}),f.raw({time:old-1})]){
  assert.equal((await f.call(item)).stored,false);
 }
 assert.equal((await f.call(f.raw(),{...managed,tab:{id:6}})).stored,false);assert.equal(f.calls.length,1);
 f.advance(840000);assert.equal((await f.call(f.raw({quantities:0}))).stored,false);f.advance(1);const raw=f.raw({quantities:0,cash:false,context:'new-account-context'});assert.equal((await f.call(raw)).stored,true);
 assert.deepEqual(f.calls.at(-1).payload.mobilePortfolio,raw.mobilePortfolio);
});
test('preserve rich primary while companion warms; same-observation retries never extend its expiry',async()=>{
 const f=fixture(),original=f.raw(),old=f.time();await f.call(original);f.advance(60000);
 assert.equal((await f.call(f.raw({quantities:1}),managed)).stored,false);
 await f.call(original);f.advance(840000);assert.equal((await f.call(f.raw({quantities:3}),managed)).stored,false);f.advance(1);
 assert.equal((await f.call(f.raw({quantities:1}),managed)).stored,true);
 assert.equal(f.state['trsort.desktopPortfolioPublication'].observedAt,old+900001);
});
test('partial observations can improve until a complete source is available, with no claim on failed native save',async()=>{
 const f=fixture();await f.call(f.raw({quantities:1,cash:false}),main);
 f.advance(1000);assert.equal((await f.call(f.raw({quantities:0,cash:false}),managed)).stored,false);
 assert.equal((await f.call(f.raw({quantities:2,cash:true}),managed)).stored,true);assert.equal((await f.call(f.raw(),main)).stored,true);
 assert.equal((await f.call(f.raw(),managed)).stored,true);
 const fail=fixture({waitForHost:true});const pending=fail.call(fail.raw(),managed);await new Promise(setImmediate);
 fail.responses.shift()({ok:false,stored:false});await pending;
 assert.equal(fail.state['trsort.desktopPortfolioPublication'],undefined);
});
test('native forwarding rechecks both racing captures and persists priority only after acknowledgement',async()=>{
 const f=fixture({waitForHost:true});
 assert.equal((await f.call({type:'desktopPortfolioPublication',complete:false,positions:4,observedAt:f.time()})).allow,true);
 const strong=f.call(f.raw(),managed),weak=f.call(f.raw({quantities:0}));await new Promise(setImmediate);assert.equal(f.calls.length,1);
 f.responses.shift()({ok:true,stored:true});assert.equal((await strong).stored,true);assert.equal((await weak).stored,false);assert.equal(f.calls.length,1);
});

test('a confirmed account exit only releases the proof from that publishing tab',async()=>{
 const f=fixture(),old=f.time();await f.call(f.raw(),managed);f.advance(1000);
 await f.call({type:'desktopPortfolioScopeEnded'},main);
 assert.equal((await f.call(f.raw({quantities:0}))).stored,false);
 await f.call({type:'desktopPortfolioScopeEnded'},{...managed,url:'https://app.traderepublic.com/login'});
 const partial=f.raw({quantities:0,cash:false,context:'fixture-next-account'});
 assert.equal((await f.call(partial,managed)).stored,true);
 assert.equal(f.calls.at(-1).payload.mobilePortfolio.source.collectedAt,old+1000);
 assert.equal(f.calls.at(-1).payload.mobilePortfolio.cashEUR,null);
});
