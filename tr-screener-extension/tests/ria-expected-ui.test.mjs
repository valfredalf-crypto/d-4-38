import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../content.js', import.meta.url), 'utf8');
function section(a, b) {
  const i = source.indexOf(a), j = source.indexOf(b, i + a.length);
  assert.ok(i >= 0 && j > i, a);
  return source.slice(i, j);
}
const keys = section('  const RIA_OBSERVED = ', '  const isRiaId =');
const periods = [ ['rzExpected1w',7/365.25,'7 giorni'], ['rzExpected1m',1/12,'1 mese'],
  ['rzExpected3m',.25,'3 mesi'], ['rzExpected1y',1,'1 anno'] ];
test('RIA forecast controls show one separate price horizon and preserve historical sort and unrelated tables', () => {
  const tables = ['Azioni rialzi recenti','ETF rialzi recenti','Azioni selezione 2'];
  const state = new Map(tables.map(t => [t,{key:'rz60',dir:-1,filters:{}}]));
  state.get(tables[0]).filters = {rzExpected1w:{min:'1'},change:{min:'0'}};
  state.get(tables[1]).key = 'rzExpected1w';
  state.get(tables[1]).dir = 1;
  const store = new Map([['trsort.ria.h','60']]), refresh = [], saves = [];
  const ctx=vm.createContext({astCache:tables, isRiaAst:t=>tables.indexOf(t)<2, getState:t=>state.get(t), save:t=>saves.push(t),
    findDT:t=>t, refreshProp:(t,k)=>refresh.push([t,k]), requestPerfPaint(){}, applyView(){},
    localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},visCol:()=>true,perSel:(p,sel)=>p.sel===sel,
    sel2View:{visibility:{},essential:true,allHorizons:false},pgSortKey:'pg1y',SEL2_CORE_COLS:[],PG_SORT_KEYS:[]});
  vm.runInContext(keys + section('  let riaH = ','  function riaBar()') + section('  function visibleColFor(p, sel)','  const colsFor =') +
    'globalThis.choices=RIA_EXPECTED_H;globalThis.selected=()=>riaExpectedId;globalThis.observed=()=>riaH;',ctx);
  assert.equal(ctx.selected(),'rzExpected1w');
  for(const [id,h,label] of periods.slice(1)){
    ctx.setRiaExpectedH(id);
    assert.deepEqual(ctx.choices.filter(p=>ctx.visibleColFor({...p,fmt:'riaExpected',sel:3},3)).map(p=>p.id).join(','),id);
    assert.ok(ctx.choices.some(p=>p.id===id&&p.h===h&&p.lbl===label));
    assert.equal(state.get(tables[0]).key, 'rz60');
    assert.deepEqual(state.get(tables[0]).filters, {change:{min:'0'}});
    assert.equal(state.get(tables[1]).key, id);
    assert.equal(state.get(tables[1]).dir,1);
    assert.equal(ctx.observed(),60);
    assert.equal(store.get('trsort.ria.expected'),id);
    assert.equal(ctx.visibleColFor({id,fmt:'riaExpected',sel:3},2),false);
  }
  ctx.setRiaExpectedH('bad');
  assert.equal(ctx.selected(),'rzExpected1y');
  assert.ok(!saves.includes(tables[2]));
  assert.ok(!refresh.some(([t])=>t===tables[2]));
  assert.equal(saves.filter(t=>t===tables[0]).length,1);
  assert.match(source,/el\('select', \{ id: 'trsort-ria-expected'/);
  for(const k of ['ra1w','ra1m','ra3m','ra1y']) assert.ok(source.includes("{ id: '"+k+"', no3: true"));
});
test('sort, renderer and snapshot agree on price-only cumulative return, preserve signs and explain missing data', () => {
  const now=Date.UTC(2026,11,9,12);
  const expiry=[],at=[];
  const ctx=vm.createContext({observedTimeFormat:new Intl.DateTimeFormat('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Europe/Rome'}),Intl,Number,Date,PG_EXECUTABLE_MAX_AGE:120000,
    pgLiveScenario:(r,h,t)=>{at.push([h,t]);return r.sample;},
    trackObservedExpiry:t=>expiry.push(t),fmtN:v=>(v>0?'+':'')+v.toFixed(2).replace('.',','),
    tpEur:v=>v.toFixed(2)+' €',document:{createElement:()=>({style:{},textContent:''})}});
  vm.runInContext(section('  function riaExpectedValue(', '  function modelLiveQuote(')+
    section('  function exportIndicatorRecord(', '  async function exportCompleteScreener('),ctx);
  const cell={querySelector(){return this.span},appendChild(s){this.span=s}};
  const row={sample:{available:true, meanNetPct:48, probabilityProfitPct:14, pricePerformancePct:-5,
    model:{priceOnlyGrossMean:.95,calculatedAt:now,version:'live-test'},quote:{bid:100,ask:100,mid:100,quoteAt:now,askAt:now,bidAt:now,exchange:'TIB'}}};
  for(const [id,h,lbl] of periods){
    const c={id,h,lbl,fmt:'riaExpected',unit:'estimated_price_return_pct_from_ask'};
    assert.equal(ctx.riaExpectedValue(row,h),-5);
    ctx.paintLiveMetric(cell,c,row);
    const record=ctx.exportIndicatorRecord(c,row,now);
    assert.equal(cell.span.textContent,'-5,00%');
    for(const text of [lbl,'95.00 €','TIB','100.00 €','proiezione','accuratezza']) assert.ok(cell.title.toLowerCase().includes(text.toLowerCase()),text);
    assert.equal(record.value,-5);
    assert.equal(record.status,'conditional_uncalibrated');
    assert.equal(record.details.expectedPrice,95);
    assert.equal(record.details.horizonYears,h);
    assert.equal(record.details.quoteAt,now);
    assert.equal(record.details.calibrated,false);
    assert.deepEqual(at.at(-1),[h,now]);
  }
  assert.ok(expiry.length&&expiry.every(t=>t===now+120001));
  for (const [v,display] of [[0,'0,00%'],[.06,'+0,06%']]) {
    row.sample.pricePerformancePct=v;ctx.paintLiveMetric(cell,{h:1,lbl:'1 anno',fmt:'riaExpected'},row);
    assert.equal(cell.span.textContent,display);
  }
  row.sample={available:false,why:'Quotazione scaduta'};
  ctx.paintLiveMetric(cell,{h:1,lbl:'1 anno',fmt:'riaExpected'},row);
  assert.equal(cell.span.textContent,'n.d.');
  assert.equal(cell.title,'Quotazione scaduta');
  assert.equal(ctx.riaExpectedValue(row,1),null);
  const no=ctx.exportIndicatorRecord({h:1,lbl:'1 anno',fmt:'riaExpected'},row,now);
  assert.equal(no.value,null);
  assert.equal(no.details.reason,'Quotazione scaduta');
});
test('bid/ask-only refresh and expiry rerank only the RIA tables using the forecast as sort or filter',()=>{
  let timers=[],paint=0;
  const a={},b={},other={},past={}, recalc=[];
  const ctx=vm.createContext({Date, state:new Map([[a,{key:'rzExpected1w'}],[b,{key:'price',filters:{rzExpected1m:{min:'0'}}}],[other,{key:'pg1y'}],[past,{key:'rz60'}]]),
    isRiaAst:t=>t!==other,isSelEtf:()=>false,activeFilters:s=>Object.entries(s.filters||{}),
    document:{hidden:false},setTimeout:f=>{timers.push(f);return timers.length},clearTimeout(){},
    applyView:t=>recalc.push(t),requestPerfPaint:()=>paint++});
  vm.runInContext(keys + section('  let pgStreamPauseUntil =','  function pgRankLive('),ctx);
  ctx.pgQueueRanks();
  ctx.pgQueueRanks();
  assert.equal(timers.length,1);timers.shift()();
  assert.deepEqual(recalc,[a,b]);
  recalc.length=0;
  ctx.observedColumnsChanged();
  timers.shift()();
  assert.deepEqual(recalc,[past,a,b]); assert.equal(paint,2);
});
