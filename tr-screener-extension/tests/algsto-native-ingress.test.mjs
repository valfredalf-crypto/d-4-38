import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const content=readFileSync(new URL('../content.js',import.meta.url),'utf8');
const read=(a,b)=>{const i=content.indexOf(a),j=content.indexOf(b,i);assert.ok(i>=0&&j>i);return content.slice(i,j);};
const apple='US0378331005', fund='IE00B4L5Y983';
function fixture(kind){
 const a={kind,mode:'live',byId:new Map(),seq:0,catalogRevision:4,rankKey:'test'};
 const calls=[], catalog={stock:new Map(),etf:new Map()}, archived=new Map([[kind,{}]]);
 const c={algNativeCaptureReady:true,algActive:a,algNative:catalog,algRecent:archived,algRecords:new Map([[apple,{kind:'stock'}],[fund,{kind:'etf'}]]),
   algIsin:i=>/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(i),algKind:s=>s,algScheduleRanking:()=>calls.push(1)};
 const run=runInNewContext(read('  function algStoreNative(','  async function algLoadCatalog')+'algStoreNative',c);
 return {c,run,a,calls,catalog,archived};
}
test('new stock rows schedule only the mounted category; partial, duplicated, stale-cache or wrong-kind data cannot erase a scale reference',()=>{
 const {run,a,calls,catalog,archived}=fixture('stock');
 const r={isin:apple,name:'Apple',price:'100','technical.quoteLastPriceToday':101};
 run('stock',[r]);assert.equal(a.catalogRevision,-1);assert.equal(calls.length,1);assert.equal(archived.size,0);
 a.byId.set(apple,{isin:apple,native:catalog.stock.get(apple)});a.catalogRevision=5;
 run('stock',[{...r,price:'100.00',peRatio:22}]);run('stock',[{isin:apple,name:'',price:null}]);
 run('stock',[{isin:apple,name:'Apple old',price:95}],true);
 assert.equal(calls.length,1);assert.equal(catalog.stock.get(apple).name,'Apple');assert.equal(a.byId.get(apple).native.price,100);
 run('etf',[{isin:apple,price:200},{isin:fund,name:'ETF'}]);assert.equal(catalog.etf.has(apple),false);assert.equal(calls.length,1);
 run('stock',[{isin:apple,price:102}]);assert.equal(calls.length,2);assert.equal(a.catalogRevision,5);assert.equal(a.byId.get(apple).native.price,102);
 assert.equal(a.byId.get(apple).native['technical.quoteLastPriceToday'],101);
});
test('ETF ingress captures new or changed observations only, including in-place mutation; a batch without changes does not schedule another ranking',()=>{
 const {c,run,calls,catalog,a}=fixture('etf'); const forwards=[];
 c.algStoreNative=(k,rows)=>{forwards.push(rows.length);run(k,rows);};
 const capture=runInNewContext(read('  const etfReceived = new WeakMap();','  const viviDi =')+'captureEtfReceived',c);
 const ast={}, row={isin:fund,name:'World',price:101}, batch=[row];
 capture(ast,batch);a.byId.set(fund,{isin:fund,native:catalog.etf.get(fund)});
 capture(ast,batch);row.peRatio=14;capture(ast,batch);
 assert.deepEqual(forwards,[1]);assert.equal(calls.length,1);
 row.price=102;capture(ast,batch);assert.deepEqual(forwards,[1,1]);assert.equal(calls.length,2);assert.equal(a.byId.get(fund).native.price,102);
 capture(ast,[{isin:fund}]);assert.equal(calls.length,2);assert.equal(a.byId.get(fund).native.name,'World');
});
test('both completed stock query paths and the confirmed complete ETF ingestion notify the local adapter',()=>{
 for(const [a,b] of [['  async function fullStockResponse','  const isSelEtf'],['  async function selUniverse','  async function selStockResponse']]){
  const block=read(a,b);assert.ok(block.indexOf("algStoreNative('stock',ent.items)")>block.indexOf('ent.items = all.filter'));
 }
 assert.match(content,/sourceReceived:[^\n]+\n    if\(typeof algStoreNative==='function'\) algStoreNative\('etf',allRows\)/);
});
