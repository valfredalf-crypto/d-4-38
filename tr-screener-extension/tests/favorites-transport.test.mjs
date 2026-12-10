import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
const root=new URL('../',import.meta.url),bridge=readFileSync(new URL('bridge.js',root),'utf8'),bg=readFileSync(new URL('bg.js',root),'utf8');
const origin='https://app.traderepublic.com',extensionId='a'.repeat(32);
function bridgeFixture(originValue=origin){
 const messages=[],listeners=[],calls=[];
 const ctx={TextEncoder,crypto:webcrypto,btoa:x=>Buffer.from(x,'binary').toString('base64'),location:{origin:originValue},
 chrome:{runtime:{sendMessage:(message,reply)=>{calls.push(message.favoritesObserved);reply({ok:true,phase:message.favoritesObserved.phase});}}},
 addEventListener:(event,fn)=>listeners.push(fn)};
 ctx.window=ctx;ctx.postMessage=m=>messages.push(m);
 vm.createContext(ctx);
 const start=bridge.indexOf('  async function favoritesObservedBridge('),end=bridge.indexOf('\n  // Trasporto completo',start);
 vm.runInContext(bridge.slice(start,end),ctx);
 return {ctx,messages,listeners,calls};
}
function raw(){return {id:'page-correlation',schema:1,kind:'favorites-observed-snapshot',capturedAt:Date.now(),favoritesSource:{items:['IE00B94QLR02']},instruments:[{isin:'IE00B94QLR02',name:'€'.repeat(400000)}]};}
test('UTF-8 transport over 1 MiB reconstructs every byte and stays below native frame limit',async()=>{
 const f=bridgeFixture(),snapshot=raw(),ack=await f.ctx.favoritesObservedBridge(snapshot);
 assert.equal(ack.phase,'finish');assert.ok(f.calls.length>3);
 assert.ok(f.calls.every(x=>Buffer.byteLength(JSON.stringify(x))<750000));
 const rebuilt=Buffer.concat(f.calls.filter(x=>x.phase==='chunk').map(x=>Buffer.from(x.data,'base64'))).toString('utf8');
 assert.deepEqual(JSON.parse(rebuilt),snapshot);assert.equal(Buffer.byteLength(rebuilt),f.calls[0].expectedBytes);
 assert.equal(f.calls[0].expectedRows,1);assert.equal(f.calls.at(-1).chunks,f.calls[0].expectedChunks);
});
test('page bridge ignores foreign origins/windows and replies only to genuine same-origin page',async()=>{
 const f=bridgeFixture(),snapshot=raw(),send=event=>f.listeners[0](event);
 send({source:{},origin,data:{__trsortFavorites:snapshot}});send({source:f.ctx,origin:'https://example.invalid',data:{__trsortFavorites:snapshot}});
 assert.equal(f.calls.length,0);
 // Contextification preserves window identity only inside the VM realm.
 f.ctx.snapshot=snapshot;vm.runInContext('for(const fn of [])fn();',f.ctx);
 f.ctx.listener=f.listeners[0];vm.runInContext('listener({source:window,origin:location.origin,data:{__trsortFavorites:snapshot}})',f.ctx);
 for(let i=0;i<50&&!f.messages.length;i++)await new Promise(r=>setTimeout(r,5));
 assert.equal(f.messages.at(-1).__trsortFavoritesR.id,snapshot.id);assert.equal(f.messages.at(-1).__trsortFavoritesR.r.ok,true);
 const other=bridgeFixture('https://example.invalid');other.ctx.listener=other.listeners[0];other.ctx.snapshot=snapshot;
 vm.runInContext('listener({source:window,origin:location.origin,data:{__trsortFavorites:snapshot}})',other.ctx);assert.equal(other.calls.length,0);
});
test('oversize and incomplete snapshots fail explicitly without native begin',async()=>{
 const f=bridgeFixture();assert.equal((await f.ctx.favoritesObservedBridge({schema:1})).err,'favorites_snapshot_incomplete');
 const s=raw();s.instruments[0].name='x'.repeat(24*1024*1024);assert.equal((await f.ctx.favoritesObservedBridge(s)).err,'favorites_snapshot_over_24_mib');assert.equal(f.calls.length,0);
});
test('blocked authentication sends only explicit health metadata and no partial source',async()=>{
 const f=bridgeFixture(),at=Date.now();
 await f.ctx.favoritesObservedBridge({schema:1,kind:'favorites-observed-snapshot',favoritesSource:null,sourceStatus:'blocked_auth',capturedAt:at,reason:'private details'});
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].phase,'status');assert.equal(f.calls[0].status,'blocked_auth');assert.equal(f.calls[0].observedAt,at);assert.equal(f.calls[0].reason,undefined);
});
test('unavailable source forwards only bounded diagnostic codes, never raw page errors',async()=>{
 const f=bridgeFixture(),at=Date.now();
 await f.ctx.favoritesObservedBridge({schema:1,kind:'favorites-observed-snapshot',favoritesSource:null,sourceStatus:'source_unavailable',capturedAt:at,reason:'Preferiti GET HTTP 500'});
 await f.ctx.favoritesObservedBridge({schema:1,kind:'favorites-observed-snapshot',favoritesSource:null,sourceStatus:'source_unavailable',capturedAt:at+1,reason:'https://private.invalid/?token=secret'});
 assert.deepEqual(f.calls.map(x=>x.reason),['watchlist_get_http_500','source_error_unknown']);
 assert.equal(JSON.stringify(f.calls).includes('secret'),false);
});
function background(){
 const calls=[];let listener;
 const chrome={runtime:{id:extensionId,onMessage:{addListener:fn=>listener=fn},sendNativeMessage:(_host,message,reply)=>{calls.push(message);reply({ok:true});}}};
 vm.runInNewContext(bg,{chrome,URL,TextEncoder});
 const sender={id:extensionId,url:origin+'/boards/test',origin,frameId:0,tab:{id:7},documentId:'real-document'};
 const send=(changes={},payload={id:'fav-test',phase:'begin'})=>new Promise(resolve=>{const async=listener({favoritesObserved:payload},{...sender,...changes},resolve);if(!async)resolve({ok:false});});
 return {calls,send};
}
test('background requires exact origin, own extension, main frame and valid tab; browser owner overrides page',async()=>{
 const f=background();
 for(const changes of [{id:'b'.repeat(32)},{frameId:1},{tab:{id:-1}},{tab:null},{url:'https://app.traderepublic.com.example.invalid/'},{url:'http://app.traderepublic.com/'},{origin:'https://example.invalid'}])assert.equal((await f.send(changes)).ok,false);
 assert.equal(f.calls.length,0);
 assert.equal((await f.send({},{id:'fav-test',phase:'begin',owner:{tabId:999},token:'secret'})).ok,true);
 assert.equal(f.calls[0].favoritesObserved.owner.tabId,7);assert.equal(f.calls[0].favoritesObserved.owner.documentId,'real-document');assert.equal(f.calls[0].favoritesObserved.token,undefined);
 assert.equal((await f.send({}, {id:'fav-test',phase:'status',status:'source_unavailable',observedAt:Date.now(),reason:'watchlist_get_http_500'})).ok,true);
 assert.equal(f.calls.at(-1).favoritesObserved.reason,'watchlist_get_http_500');
});
