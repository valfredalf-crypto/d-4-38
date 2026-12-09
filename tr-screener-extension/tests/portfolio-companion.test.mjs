import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const source=readFileSync(new URL('../portfolio-companion-bg.js',import.meta.url),'utf8');
const base='https://app.traderepublic.com/boards/00000000-0000-0000-0000-000000000001';
function fixture({secondary=true,frozen=false,refuseTab=false}={}){
 const health=[],minimized=[],updated=[];
 const state={},tabs=[{id:7,windowId:3,incognito:false,active:true,url:base}],created=[];let listener;
 if(frozen)tabs.push({id:99,windowId:9,incognito:false,active:false,url:'https://test.invalid/'});
 const chrome={runtime:{id:'local',sendNativeMessage:(_id,r,cb)=>{health.push(r.mobileCompanion);cb();},onMessage:{addListener:fn=>{listener=fn;}}},storage:{session:{get:async k=>({[k]:state[k]}),set:async o=>Object.assign(state,o),remove:async k=>delete state[k]}},windows:{get:async id=>({id,focused:true,state:'normal'}),getAll:async()=>[{id:3,incognito:false},...(secondary?[{id:5,incognito:false}]:[])],create:async opts=>{const t=opts.tabId?tabs.find(t=>t.id===opts.tabId):{id:88,windowId:77,incognito:false,url:opts.url};t.windowId=77;minimized.push(opts);if(!opts.tabId)tabs.push(t);return {id:77,tabs:[t]};}},tabs:{onRemoved:{addListener(){}},query:async()=>tabs,get:async id=>tabs.find(t=>t.id===id),sendMessage:async id=>{const t=tabs.find(t=>t.id===id);if(id===99)return new Promise(()=>{});const url=t.documentURL||t.url;return {marked:url===base+'?tr-segnali-sync=1',board:url?.startsWith(base),signInRequired:url==='https://app.traderepublic.com/login'};},update:async(id,options)=>{const t=tabs.find(t=>t.id===id);updated.push({id,...options});Object.assign(t,options);return t;},create:async opts=>{if(refuseTab)throw Error('single-tab window');const t={id:8+created.length,incognito:false,...opts};created.push(t);tabs.push(t);return t;}}};
 vm.runInNewContext(source,{URL,chrome,Promise,Number,setTimeout,clearTimeout});
 const run=(type,sender={},fields={})=>new Promise(resolve=>{const async=listener({type,...fields},{url:base,frameId:0,tab:tabs[0],id:'local',...sender},resolve);if(!async)resolve(false);});
 return {created,run,state,tabs,health,minimized,updated};
}
test('concurrent requests create one unfocused normal window and leave the primary tab unchanged',async()=>{
 const f=fixture();await Promise.all([f.run('ensureDesktopPortfolio'),f.run('ensureDesktopPortfolio')]);await f.run('ensureDesktopPortfolio');
 assert.equal(f.created.length,0);assert.equal(f.minimized.length,1);assert.equal(f.minimized[0].focused,false);assert.equal(f.minimized[0].state,'normal');assert.equal(f.tabs[0].active,true);
 const passive=f.tabs.find(tab=>tab.id===f.state['trsort.desktopPortfolioTab']);
 const managed=await f.run('isDesktopPortfolio',{tab:passive,url:passive.url});assert.equal(managed.managed,true);
});
test('rejects foreign domain, subframe and unmarked user tabs',async()=>{
 const f=fixture();assert.equal(await f.run('ensureDesktopPortfolio',{id:'other'}),false);assert.equal(await f.run('ensureDesktopPortfolio',{url:'https://test.invalid/boards/00000000-0000-0000-0000-000000000001'}),false);assert.equal(await f.run('ensureDesktopPortfolio',{frameId:3}),false);assert.equal((await f.run('isDesktopPortfolio')).managed,false);assert.equal(f.created.length,0);
});

test('an installed PWA presented as a normal window never gains a passive tab alongside the user screener',async()=>{
 for(const args of [{secondary:false},{refuseTab:true}]){
  const f=fixture(args);
  assert.equal((await f.run('ensureDesktopPortfolio')).ok,true);
  assert.equal(f.created.length,0);assert.equal(f.minimized.length,1);
  assert.equal(f.minimized[0].state,'normal');assert.equal(f.minimized[0].focused,false);
  assert.equal(f.tabs[0].active,true);
 }
});
test('a silent tab cannot indefinitely block creation, and only the diagnostic phase is recorded',async()=>{
 const f=fixture({frozen:true});
 assert.equal((await f.run('ensureDesktopPortfolio')).ok,true);
 assert.equal(f.minimized.length,1);
 assert.deepEqual(f.health.map(h=>h.role+':'+h.phase),['board:requested','worker:created']);
});

const key='trsort.desktopPortfolioTab', login='https://app.traderepublic.com/login', marked=base+'?tr-segnali-sync=1';
function tab(f,id,url,active=false) {
 const t={id,windowId:5,incognito:false,url,active};f.tabs.push(t);return t;
}
test('owned login is recognized without a marker and recovered once per five minutes on primary ensure only',async()=>{
 const f=fixture(),t=tab(f,12,login);f.state[key]=12;
 const state=await f.run('isDesktopPortfolio',{tab:t,url:login});
 assert.equal(state.owned,true);assert.equal(state.managed,false);assert.equal(f.updated.length,0);
 assert.equal(await f.run('ensureDesktopPortfolio',{tab:t,url:login}),false);
 await Promise.all([f.run('ensureDesktopPortfolio'),f.run('ensureDesktopPortfolio')]);
 assert.deepEqual(f.updated,[{id:12,url:marked,active:false}]);
 t.url=login;await f.run('ensureDesktopPortfolio');assert.equal(f.updated.length,1);
 f.state['trsort.desktopPortfolioLastRecovery'].at-=301000;
 await f.run('ensureDesktopPortfolio');assert.equal(f.updated.length,2);
 assert.equal(f.created.length+f.minimized.length,0);assert.equal(f.tabs[0].url,base);
});
test('a visible user login is preserved, whether owned or unowned',async()=>{
 for (const owns of [false,true]) {
  const f=fixture(),user=tab(f,12,login,true);if(owns)f.state[key]=user.id;
  await f.run('ensureDesktopPortfolio');assert.equal(user.url,login);assert.equal(f.created.length+f.minimized.length+f.updated.length,0);
 }
 const f=fixture();tab(f,12,login);tab(f,13,login,true);f.state[key]=12;
 await f.run('ensureDesktopPortfolio');assert.equal(f.created.length+f.minimized.length+f.updated.length,0);
});
test('recover ownership of a marked board when stored ID is stale, foreign or redirected',async()=>{
 for (const priorURL of [null,'https://example.invalid/login',login]){
  const f=fixture();if(priorURL)tab(f,12,priorURL);
  f.state[key]=12;const dest=tab(f,13,marked);
  assert.equal((await f.run('isDesktopPortfolio',{tab:dest,url:marked})).managed,true);
  await f.run('ensureDesktopPortfolio');assert.equal(f.state[key],13);
  assert.equal(f.created.length+f.updated.length,0);assert.equal(f.minimized[0]?.tabId,13);
 }
});
test('an inactive owned login is detected with redacted tab URL; stale source and foreign navigation cannot be redirected',async()=>{
 const f=fixture();const t=tab(f,12,undefined);t.documentURL=login;f.state[key]=12;
 f.tabs[0].url='https://example.invalid/';await f.run('ensureDesktopPortfolio');
 assert.equal(f.updated.length+f.created.length+f.minimized.length,0);
 f.tabs[0].url=base;t.pendingUrl='https://example.invalid/login';await f.run('ensureDesktopPortfolio');
 assert.equal(f.updated.length,0);assert.notEqual(f.state[key],12);assert.equal(f.minimized.length,1);
 const good=fixture();const hidden=tab(good,12,undefined);hidden.documentURL=login;good.state[key]=12;
 await good.run('ensureDesktopPortfolio');assert.equal(good.updated[0].id,12);
});
test('registered foreground primary is never navigated; parallel marked claims only select one owner',async()=>{
 const f=fixture();f.state[key]=7;
 const one=tab(f,12,marked),two=tab(f,13,marked);
 const result=await Promise.all([one,two].map(t=>f.run('isDesktopPortfolio',{tab:t,url:marked})));
 assert.equal(result.filter(r=>r.managed===true).length,1);
 await f.run('ensureDesktopPortfolio');assert.equal(f.updated.length,0);assert.equal(f.tabs[0].url,base);
});

test('companion diagnostics come only from the registered marked tab',async()=>{
 const f=fixture();f.state[key]=12;
 for(const id of [13,12]){const sender=tab(f,id,marked);await f.run('desktopPortfolioPhase',{tab:sender,url:marked},{phase:id===12?'captured':'unmanaged'});}
 assert.deepEqual(f.health.map(x=>x.phase),['captured']);
});
