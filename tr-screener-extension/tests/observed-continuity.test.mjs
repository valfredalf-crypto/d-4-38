import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const src=readFileSync(new URL('../content.js',import.meta.url),'utf8');
const code=src.slice(src.indexOf('  const observedTicks ='),src.indexOf('  function recordObservedTick('));
const at=Date.UTC(2026,11,9,16), isin='DE0002635265';
const row={isin,ex:'TIB',currency:'EUR',time:at,receivedAt:at+13,bucket:Math.floor(at/30000),price:99,source:'Trade Republic ticker.last'};
const series=(times,prices,ex='TIB',currency='EUR')=>({kind:'ultimo scambio TR',ex,currency,times,prices});
function fixture(extra={}){const ctx=vm.createContext(extra);vm.runInContext(code+'\nthis.data=observedTicks;',ctx);return ctx;}
test('rehydration validates original source, trade and acquisition times, venue, currency and retention',()=>{
 const ctx=fixture(),now=at+60e3;assert.equal(ctx.validObservedTrade(row,now),true);
 for(const field of [{source:'legacy'},{price:0},{isin:'bad'},{currency:null},{ex:''},{time:at+60001},{receivedAt:at-1},{receivedAt:at+200000},{bucket:1}])assert.equal(ctx.validObservedTrade({...row,...field},now),false);
 assert.equal(ctx.validObservedTrade(row,at+725*60e3+1),false);
});
test('an overlapping persisted bucket cannot roll back a newer live trade or merge different venues or currencies',()=>{
 const ctx=fixture();ctx.data.set(isin,series([at,at+65000],[101,103]));
 ctx.mergeObservedSeries(isin,series([at-61000,at-1000,at+1000,at+62000],[80,90,102,104]));
 assert.deepEqual([...ctx.data.get(isin).prices],[80,90,102,103]);
 for (const [ex,currency] of [['XETR','EUR'],['TIB','USD']])ctx.mergeObservedSeries(isin,series([at],[17],ex,currency));
 assert.deepEqual([...ctx.data.get(isin).prices],[80,90,102,103]);
});
test('access can be denied on page start without breaking in-memory observations',()=>{
 const ctx=fixture({window:{},document:{},indexedDB:{open(){throw Error('Storage disabled');}}});
 assert.doesNotThrow(()=>ctx.rememberObservedTrade(isin,'TIB','EUR',at,10,at));
 assert.equal(vm.runInContext('observedPending.size',ctx),0);
});
