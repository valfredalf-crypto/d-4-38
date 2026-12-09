import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
const full=fs.readFileSync(new URL('../portfolio-mobile.js',import.meta.url),'utf8');
const code=full.slice(full.indexOf('// Passive capture')).replace(/\n\}\)\(\);\s*$/, '');
async function fixture(){
 let now=Date.now(),value=1000,open=true,complete=true,callback;const sent=[];
 const view={getClientRects:()=>[{}]},document={hidden:false,querySelector:()=>null,querySelectorAll:s=>s==='.brokeragePortfolioView'&&open?[view]:[],addEventListener(){}};
 const chrome={storage:{local:{set(){}}},runtime:{lastError:null,sendMessage:(message,cb)=>{if(message.type==='desktopPortfolioPublication')return Promise.resolve({allow:true});sent.push(message.mobilePortfolio);cb({stored:true,pushStatus:'accepted_by_push_service'});}}};
 const location=new URL('https://app.traderepublic.com/boards/00000000-0000-0000-0000-000000000001');
 vm.runInNewContext(code,{document,chrome,location,URL,crypto:webcrypto,Date:{now:()=>now},setInterval:f=>{callback=f;},extractPortfolioDOM:(v,{collectedAt})=>({positions:[{id:'US1234567890',marketValueEUR:value}],portfolioValueEUR:value,portfolioComplete:complete,source:{collectedAt},errors:complete?[]:['mismatch']}),parseEUR:()=>null});
 await new Promise(resolve=>setImmediate(resolve));
 return {sent,tick:async(ms,{newValue,isOpen,isComplete}={})=>{now+=ms;if(newValue!==undefined)value=newValue;if(isOpen!==undefined)open=isOpen;if(isComplete!==undefined)complete=isComplete;await callback();}};
}
test('new visible prices trigger a fresh capture while unchanged data keep their observation time',async()=>{
 const f=await fixture();assert.equal(f.sent.length,1);const first=f.sent[0].source.collectedAt;
 await f.tick(120000,{newValue:1010});assert.equal(f.sent.length,2);assert.equal(f.sent[1].source.collectedAt,first+120000);
 await f.tick(120000);assert.equal(f.sent.length,2);
});
test('closed, invalid or aged widgets cannot silently freshen or resend old holdings',async()=>{
 const f=await fixture();await f.tick(120000,{isOpen:false,newValue:1050});assert.equal(f.sent.length,1);
 await f.tick(120000,{isOpen:true,isComplete:false});assert.equal(f.sent.length,1);
 await f.tick(20*60000,{isComplete:true,newValue:1000});assert.equal(f.sent.length,1);
});

test('a missing detail and overlay releases its pending row without producing a quantity',()=>{
 const start=full.indexOf('function releaseMissingDetail('),end=full.indexOf('function managedDetailStep(',start);
 const ctx=vm.createContext({pendingDetail:{id:'fixture',openedAt:100},selectedPosition:{id:'fixture'},attemptedDetails:new Map(),
  document:{querySelectorAll:()=>[]},visible:e=>e.visible,lastAction:'widget',lastOpenedAt:100});
 vm.runInContext(full.slice(start,end),ctx);
 vm.runInContext('releaseMissingDetail(12099)',ctx);assert.equal(ctx.pendingDetail.id,'fixture');
 ctx.document.querySelectorAll=()=>[{visible:true}];vm.runInContext('releaseMissingDetail(12100)',ctx);
 assert.equal(ctx.pendingDetail.id,'fixture');
 ctx.document.querySelectorAll=()=>[];vm.runInContext('releaseMissingDetail(12101)',ctx);
 assert.equal(ctx.pendingDetail,null);assert.equal(ctx.selectedPosition,null);assert.equal(ctx.attemptedDetails.get('fixture'),12101);
 assert.equal(ctx.lastAction,'');assert.equal(ctx.lastOpenedAt,0);
});
