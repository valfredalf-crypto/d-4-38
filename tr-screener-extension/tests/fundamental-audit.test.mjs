import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const source = readFileSync(process.argv[2] || new URL('../content.js', import.meta.url), 'utf8');
function section(a, b) { const i = source.indexOf(a), j = source.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return source.slice(i, j); }
const isin = 'TEST';
function harness(ext, primary) {
  const x = vm.createContext({VALX:{c:{[isin]:ext}, stato:new Map(), memo:new Map()}, VAL_K:{peRatio:['pe',.2,0,1,true],pbRatio:['pb',.2,0,-1,true]},VAL_OK:{pe:v=>v>0&&v<250,pb:v=>v>0&&v<60},
    VAL_ETA:345600000,DATA_QUALITY_EVIDENCE:primary?{[isin]:primary}:{},peFix:()=>null,SN0:(r,k)=>r[k]??null,Date, row:{isin,peRatio:24.56,pbRatio:4.02}});
  vm.runInContext(section('  function valida(r, k, n)', '  function valTxt'),x);
  return x;
}
const ext = (extra={})=>({etf:true,td:Date.now()-2000,pe:13,pb:2,...extra});
test('ETF forward P/E does not reprice or independently certify a reported multiple',()=>{
  const x=harness(ext());
  assert.equal(x.valida(x.row,'peRatio',24.56),24.56);
  assert.match(x.VALX.stato.get('TEST|pe').nota,/forward 13/);
  assert.equal(x.valida(x.row,'peRatio',null),null);
});
test('incompatible P/B is excluded with preserved raw source and comparison',()=>{
  const x=harness(ext());
  assert.equal(x.valida(x.row,'pbRatio',4.02),null); assert.equal(x.row.pbRatio,4.02);
  assert.equal(x.VALX.stato.get('TEST|pb').y,2);
});
test('P/B confirmed by primary source survives a conflicting secondary observation',()=>{
  const x=harness(ext(),{confirmedPB:4.02,asOf:new Date().toISOString().slice(0,10)}); assert.equal(x.valida(x.row,'pbRatio',4.02),4.02);
  assert.equal(x.valida({...x.row,pbRatio:4.55},'pbRatio',4.55),null);
});
test('no external value, expired, future or error: retain the ETF P/B at its published scale',()=>{
  for(const external of [null,ext({td:Date.now()+50000}),ext({td:1}),ext({err:true})]){
    const x=harness(external);assert.equal(x.valida(x.row,'pbRatio',4.02),4.02);
  }
});
test('comparable P/B is preserved; excluded negative or infinite secondary cannot validate',()=>{
  for(const pb of [3.99,-12,Infinity]){const x=harness(ext({pb}));assert.equal(x.valida(x.row,'pbRatio',4.02),4.02);
    assert.equal(x.VALX.stato.get('TEST|pb').stato,pb===3.99?'coerente con Yahoo entro tolleranza':'dato TR');}
});
test('live multiple needs a reference on the record and uses the selected ticker',()=>{
  const x=vm.createContext({fieldQuarantine:()=>false,SN0:(r,k)=>r[k]??null,peFix:()=>null,VAL_K:{},LIVE_K:{peRatio:2,price:1},modelLiveQuote:()=>({px:102,base:100}),perf:{TEST:{px:98}},r:{isin,peRatio:20,price:100}});
  vm.runInContext(section('  const SN = (r, k, senzaVal)', '  const SP ='),x);
  assert.equal(vm.runInContext('SN(r,"peRatio")',x),20.4);
  delete x.r.price;
  assert.equal(vm.runInContext('SN(r,"peRatio")',x),20);
  assert.equal(vm.runInContext('SN(r,"price")',x),102);
});
test('incomplete history draws an actual value node, accessible title, and stable repaint',()=>{
  const block=section('  function paintCell(c, pc, rid, row)', '    const v = pc.calc ?')+'}';
  const x=vm.createContext({historyQuarantine:()=> 'Storico insufficiente',dataQualityId:()=>isin,perf:{},trC:{}, document:{createElement:()=>({style:{}})}});
  vm.runInContext(block,x);
  const c={querySelector:s=>s==='.trsort-pv'?c.node:null,replaceChildren:n=>{c.node=n}};
  x.paintCell(c,{},isin,{});const node=c.node;x.paintCell(c,{},isin,{});
  assert.equal(node,c.node);assert.equal(c.node.textContent,'n.d.');assert.equal(c.title,'Storico insufficiente');
});

test('primary P/B exception expires after seven days and rejects missing or future dates',()=>{
 for(const asOf of [undefined,new Date(Date.now()-8*864e5).toISOString().slice(0,10),new Date(Date.now()+2*864e5).toISOString().slice(0,10)]) {const x=harness(ext(),{confirmedPB:4.02,asOf});assert.equal(x.valida(x.row,'pbRatio',4.02),null);}
});
