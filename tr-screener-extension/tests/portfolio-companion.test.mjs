import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const source=readFileSync(new URL('../portfolio-companion-bg.js',import.meta.url),'utf8');
const base='https://app.traderepublic.com/boards/00000000-0000-0000-0000-000000000001';
function fixture(){
 const state={},tabs=[{id:7,windowId:3,incognito:false,active:true,url:base}],created=[];let listener;
 const chrome={runtime:{id:'local',onMessage:{addListener:fn=>{listener=fn;}}},storage:{session:{get:async k=>({[k]:state[k]}),set:async o=>Object.assign(state,o),remove:async k=>delete state[k]}},windows:{getAll:async()=>[{id:3,incognito:false}]},tabs:{onRemoved:{addListener(){}},query:async()=>tabs,get:async id=>tabs.find(t=>t.id===id),sendMessage:async id=>({marked:tabs.find(t=>t.id===id).url===base+'?tr-segnali-sync=1'}),create:async opts=>{const t={id:8+created.length,incognito:false,...opts};created.push(t);tabs.push(t);return t;}}};
 vm.runInNewContext(source,{URL,chrome,Promise,Number});
 const run=(type,sender={})=>new Promise(resolve=>{const async=listener({type},{url:base,frameId:0,tab:tabs[0],id:'local',...sender},resolve);if(!async)resolve(false);});
 return {created,run,state,tabs};
}
test('concurrent requests leave foreground unchanged and use just one inactive companion',async()=>{
 const f=fixture();await Promise.all([f.run('ensureDesktopPortfolio'),f.run('ensureDesktopPortfolio')]);await f.run('ensureDesktopPortfolio');assert.equal(f.created.length,1);assert.equal(f.created[0].active,false);assert.equal(f.created[0].windowId,3);assert.equal(f.tabs[0].active,true);
 const managed=await f.run('isDesktopPortfolio',{tab:f.created[0],url:f.created[0].url});assert.equal(managed.managed,true);
});
test('rejects foreign domain, subframe and unmarked user tabs',async()=>{
 const f=fixture();assert.equal(await f.run('ensureDesktopPortfolio',{id:'other'}),false);assert.equal(await f.run('ensureDesktopPortfolio',{url:'https://test.invalid/boards/00000000-0000-0000-0000-000000000001'}),false);assert.equal(await f.run('ensureDesktopPortfolio',{frameId:3}),false);assert.equal((await f.run('isDesktopPortfolio')).managed,false);assert.equal(f.created.length,0);
});
