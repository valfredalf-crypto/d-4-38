import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const start = source.indexOf('  // indicatori di uno strumento fuori dalle loro regole');
const end = source.indexOf('  // ogni cella e riquadro', start);
assert.ok(start >= 0 && end > start);

function check(fiveYears, direct = fiveYears) {
  const net = (h, result) => h === 5 ? result : {net: ({0.5:-69.53, 1:-90.36, 3:-99.9})[h]};
  const api = vm.createContext({
    SEL_Y:[0.5,1,3,5], m2Net:(_,h)=>net(h,fiveYears), m2NetRaw:(_,h)=>net(h,direct), m2Memo:new WeakMap(),
    r2:x=>Math.round(x*100)/100, raStima:()=>null, raVal:()=>null, scenari:()=>null, convScore:()=>null,
    m2ScoreVal:()=>null, baseM2:()=>null, trendScore:()=>null, crescita:()=>null, trendTot:()=>null, andTot:()=>null
  });
  vm.runInContext(source.slice(start,end),api);
  return [...api.fuoriRegola({isin:'US8999241040'},'US8999241040',2)];
}
test('legacy five-year returns rounded to −100.00% retain a valid positive residual or genuine zero',()=>{
  const V=0.1**5*(1-0.0022), rawNet=(V-1)*100;
  assert.ok(rawNet>-100 && Math.round(rawNet*100)/100===-100);
  assert.deepEqual(check({net:-100,V,B:1,tGain:0.26}),[]);
  assert.deepEqual(check({net:-100,V:0,B:1,tGain:0.26}),[]);
});
test('out-of-range, rounded impossible, contradictory or unsubstantiated values still fail the self-test',()=>{
  for(const z of [
    {net:-100.01,V:0,B:1,tGain:0.26},
    {net:-100,V:-0.00001,B:1,tGain:0.26}, // raw -100.001%, displayed -100.00%
    {net:-100,V:0.5,B:1,tGain:0.26}, {net:-100}, {net:-100,V:0,B:1,tGain:NaN},
    {net:-100,V:0,B:-1,tGain:0.26}, {net:-100,V:0,B:1,tGain:1.26},
    {net:NaN,V:1,B:1,tGain:0.26}
  ]) assert.deepEqual(check(z),['netto'],JSON.stringify(z));
  assert.deepEqual(check({net:-100,V:0,B:1,tGain:0.26},{net:-100,V:-0.00001,B:1,tGain:0.26}),['netto']);
  assert.deepEqual(check({net:-99,V:0.01,B:1,tGain:0.26},{net:-95,V:0.05,B:1,tGain:0.26}),['netto']);
});
