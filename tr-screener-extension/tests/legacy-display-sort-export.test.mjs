import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(process.env.TR_INDICATORS_SOURCE||new URL('../content.js', import.meta.url),'utf8');
const slice=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i+a.length);assert.ok(i>=0&&j>i,a);return source.slice(i,j);};
const line=name=>{const s=source.split('\n').find(l=>l.startsWith(`  const ${name} =`));assert.ok(s,name);return s;};
const ctx=vm.createContext({convScore:r=>r.cs,convCalc:c=>!!c&&(c.sc!==null||c.wpct!==null||c.evita),perf:{},r2:n=>Math.round(n*100)/100,PERF_BY_ID:{},CAPITALE:10000,convTxt:c=>`${c.sc}/${c.full} · ${c.wpct}%${c.evita?' · evitare':''}`,scenari:r=>r.scenario,m2Net:r=>r.loading?undefined:{},val:(r,k)=>r[k],perfVal:(r,k)=>r[k]});
vm.runInContext([line('convSortKey'),line('convPct'),line('exportSnapshot'),line('exportTry'),slice('  const rapScen =','  // undefined = in caricamento; null = storia troppo corta'),slice('  function sortVal(','  function cmp('),slice('  function exportIndicatorRecord(','  async function exportCompleteScreener('),'globalThis.api={convSortKey,convPct,rapScen,sortVal,exportIndicatorRecord};'].join('\n'),ctx);
const a=ctx.api;
const stock=(score,percent,avoid=false)=>({cs:{sc:score,wpct:percent,full:8,evita:avoid,giud:'nella media',key:score*1000+percent-(avoid?1e6:0)}});
const conv={id:'expConv',fmt:'conv',calc:a.convPct,sortCalc:a.convSortKey};ctx.PERF_BY_ID.expConv=conv;
test('actual AN8068571086 composite -995950 is exported as displayed50%, with sortKey and score separate',()=>{
 const r=stock(4,50,true),e=a.exportIndicatorRecord(conv,r);
 assert.equal(e.value,50);assert.equal(e.sortKey,-995950);assert.equal(e.details.score,4);assert.equal(e.details.scoreMax,8);assert.equal(e.details.avoid,true);assert.equal(e.status,'available');
});
test('legacy avoidance penalty and ETF secondary ordering remain exactly compatible',()=>{
 const rows=[stock(8,100,true),stock(1,12.5),stock(4,50),stock(5,62.5),{cs:{sc:5,wpct:88,full:6,evita:false,key:5280}}];
 const old=[...rows].sort((a,b)=>b.cs.key-a.cs.key),next=[...rows].sort((x,y)=>a.sortVal(y,'expConv')-a.sortVal(x,'expConv'));
 assert.deepEqual(next,old);assert.equal(a.sortVal(rows[0],'expConv'),-991900);
});
test('display missingness does not destroy available legacy sort key',()=>{
 const r={cs:{sc:3,wpct:null,full:6,evita:false,key:-7}};const e=a.exportIndicatorRecord(conv,r);assert.equal(e.value,null);assert.equal(e.status,'missing');assert.equal(e.sortKey,-7);assert.equal(e.details.score,3);
 assert.equal(a.exportIndicatorRecord(conv,{isin:'NO'}).status,'loading_or_unavailable');ctx.perf.NO={};assert.equal(a.exportIndicatorRecord(conv,{isin:'NO'}).status,'missing');
});
test('actual extreme expDelta3 is ratio -57.94/.16x100; flag sensitivity but preserve numeric ratio and order',()=>{
 const r={scenario:{mod:.16,sfav:-57.94}},c={id:'expDelta3',fmt:'rap',hz:3,calc:r=>a.rapScen(r,3)},e=a.exportIndicatorRecord(c,r);
 assert.equal(e.value,-36212.5);assert.equal(e.details.moderateNetPct,.16);assert.equal(e.details.adverseNetPct,-57.94);assert.equal(e.details.denominatorNearZero,true);assert.match(e.details.meaning,/non rendimento/);assert.equal(e.sortKey,null);
});
test('scenario ratio never converts zero or negative moderate net into a favorable score',()=>{
 for(const mod of [0,-1])assert.equal(a.rapScen({scenario:{mod,sfav:-20}},3),null);
 assert.equal(a.rapScen({loading:true},3),undefined);
});
test('all ordinary scalar values and missing/nonfinite statuses remain unchanged',()=>{
 for(const [x,status] of [[0,'available'],[-5,'available'],[null,'missing'],[undefined,'loading_or_unavailable'],[Infinity,'nonfinite']]){const e=a.exportIndicatorRecord({id:'ordinary',calc:()=>x},{});assert.equal(e.status,status);assert.equal(e.value,status==='available'?x:null);assert.equal(e.sortKey,null);}
});
test('export schema declares corrected semantics and sorting uses separate accessor',()=>{
 assert.match(source,/const dec = arr\.map\(\(r, i\) => \[sortVal\(r, vc, key\)/);assert.match(source,/indicatorSemantics: \{ version: 2/);assert.match(source,/indicatorSortKeys, indicatorDetails, pg/);assert.match(source,/id: 'expConv', calc: convPct, sortCalc: convSortKey/);
});
