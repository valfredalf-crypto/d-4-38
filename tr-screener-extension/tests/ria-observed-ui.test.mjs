import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(process.argv[2] || new URL('../content.js', import.meta.url), 'utf8');
function section(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, start);
  return source.slice(i, j);
}
const tick = new Date('2026-12-09T15:15:40Z').getTime();
function observed(v) {
  return { v, pNow: 99.1, pThen: 100.5, tNow: tick, tThen: tick - 20 * 60000,
    currency: 'CHF', ex: 'SWX', source: 'TR · ultimo scambio', expiresAt: tick + 120001 };
}
const keys = section('  const RIA_OBSERVED = ', '  const RIA_H = ');
const uiSource = section('  const observedPriceFormat = ', '  function paintRia(');
function uiFixture() {
  const scheduled = [], calls = [];
  const ctx = vm.createContext({ Intl, Date,
    observedIntraday(r,m,at) { calls.push({r,m,at}); return r.quote; }, riaZ:r=>r.quote,
    trackObservedExpiry: t => scheduled.push(t), fmtN: v => (v > 0 ? '+' : '') + v.toFixed(2).replace('.', ','),
    document: { createElement: () => ({textContent: '', style: {color: ''}}) } });
  vm.runInContext(keys + uiSource + section('  const riaVal = ', '  const observedPriceFormat = ') + section('  function exportIndicatorRecord(', '  async function exportCompleteScreener(') +
    section('  function cmp(a, b, dir)', '  const total =')+';globalThis.riav=riaVal;globalThis.rank=(r,m,mode)=>riaRankVal(r,m,mode);', ctx);
  const cell = { title: '', child: null, querySelector() { return this.child; }, replaceChildren(s) { this.child = s; } };
  return {ctx,cell,calls,scheduled};
}
test('observed return shows a signed percentage, true local times, venue and observed currency', () => {
  const {ctx,cell} = uiFixture();
  const row = {quote: observed(-1.39)};
  ctx.paintObservedReturn(cell, row, 20);
  assert.equal(cell.child.textContent, '-1,39%');
  for (const value of ['15:55:40','16:15:40','99,1 CHF','100,5 CHF','SWX','ultimo scambio']) assert.ok(cell.title.includes(value),value);
  row.quote = {...row.quote,v:0.25,currency:null};
  ctx.paintObservedReturn(cell, row, 20);
  assert.equal(cell.child.textContent, '+0,25%');
  assert.doesNotMatch(cell.title,/EUR|CHF/);
  row.quote = {v:null,why:'Quotazione scaduta'};
  ctx.paintObservedReturn(cell, row, 20);
  assert.equal(cell.child.textContent,'n.d.');
  assert.equal(cell.child.style.color,'');
  assert.equal(cell.title,'Quotazione scaduta');
});
test('sort keeps nulls last in both directions and preserves precision, zero and negative returns', () => {
  const {ctx,scheduled} = uiFixture();
  const rows = [null, 0, -.2, .002, .001].map(v=>({quote:v===null?{v:null}:observed(v)}));
  for (const [direction, expected] of [[-1,[.002,.001,0,-.2,null]],[1,[-.2,0,.001,.002,null]]]) {
    const values=rows.map(r=>ctx.riav(r,15));
    assert.deepEqual(values.sort((a,b)=>ctx.cmp(a,b,direction)),expected);
  }
  assert.equal(scheduled.length,8);
});
test('export records both raw prices and market times as of the row timestamp; missing cannot turn into zero', () => {
  const {ctx,calls,scheduled} = uiFixture(), c = {fmt:'ria',min:120};
  const row={quote:observed(-2.12345)}, r=ctx.exportIndicatorRecord(c,row,tick);
  assert.equal(r.value,-2.12345);
  assert.equal(r.status,'available');
  assert.equal(r.details.currency,'CHF');
  assert.equal(r.details.exchange,'SWX');
  assert.equal(r.details.timeThen,row.quote.tThen);
  assert.equal(r.details.timeNow,row.quote.tNow);
  assert.equal(r.details.priceNow,row.quote.pNow);
  assert.equal(r.details.priceThen,row.quote.pThen);
  assert.equal(r.details.minutes,120);
  assert.equal(calls.length,1);
  assert.equal(calls[0].at,tick);
  assert.deepEqual(scheduled,[]);
  row.quote={v:null,why:'Serie insufficiente'};
  const missing=ctx.exportIndicatorRecord(c,row,tick);
  assert.equal(missing.value,null);
  assert.equal(missing.status,'missing');
  assert.equal(missing.details.reason,'Serie insufficiente');
});
test('tick bursts and expiry reorder only active tables, including observed filters, and repaint once', () => {
  const sorted={}, filtered={}, pg={}, regular={};
  const state=new Map([[sorted,{key:'rz120'}],[filtered,{key:'pgLiveMargin',filters:{rz15:{min:0}}}],
    [pg,{key:'pgLiveMargin'}],[regular,{key:'name'}]]);
  const timers=new Map(), rendered=[], painted=[];
  let id=0, now=tick;
  const ctx=vm.createContext({state, isRiaAst:()=>true, Date:{now:()=>now}, selVar:()=>2, pgActiveRanks:()=>[[filtered],[pg]],
    activeFilters:s=>Object.entries(s.filters||{}), document:{hidden:false}, setTimeout:(f,n)=>{timers.set(++id,{f,n});return id;},
    clearTimeout:key=>timers.delete(key), applyView:a=>rendered.push(a), requestPerfPaint:()=>painted.push(1)});
  vm.runInContext(keys+'let pgRefreshTimer=null;\n'+section('  function observedRankingViews()', '  function pgRankLive('),ctx);
  const run=()=>{const [key,x]=timers.entries().next().value;timers.delete(key);now+=x.n;x.f();};
  ctx.observedColumnsChanged();
  ctx.observedColumnsChanged();
  ctx.pgQueueRanks();
  assert.equal(timers.size,1);
  run();
  assert.deepEqual(new Set(rendered),new Set([pg,filtered,sorted]));
  assert.equal(rendered.length,3);
  assert.equal(painted.length,1);
  rendered.length=0;
  ctx.trackObservedExpiry(now+10000);
  ctx.trackObservedExpiry(now+20000);
  ctx.trackObservedExpiry(now+1000);
  assert.equal(timers.size,1);
  run(); run();
  assert.deepEqual(new Set(rendered),new Set([filtered,sorted]));
  assert.equal(painted.length,2);
});
test('visible returns have priority over a mounted background margin sort and stream budget remains bounded', () => {
  const formatId=n=>'IE'+String(n).padStart(10,'0');
  const background={props:{rows:Array.from({length:50},(_,i)=>({isin:formatId(i)})),screener:{name:'ETF selezione 2'}}};
  const visibleIds=Array.from({length:30},(_,i)=>formatId(100+i)), sent=[];
  const row=id=>({getAttribute:()=>id,getClientRects:()=>[{}]});
  const cells=visibleIds.map(id=>({closest:()=>row(id),getClientRects:()=>[{}]}));
  const ctx=vm.createContext({window:{addEventListener(){}}, document:{hidden:false,addEventListener(){},
    querySelectorAll:selector=>selector.includes('rz60')?cells:background.props.rows.map(r=>row(r.isin))},
    state:new Map([[background,{key:'pgLiveMargin'}]]),marketOpen:()=>true,isSelEtf:()=>true,isSelStockAst:()=>false,selVar:()=>2,
    baseRows:a=>a.props.rows,nid:70,tkEx:new Map(),pgQuoteMetadata:new Map(),ws:{readyState:1,send:f=>sent.push(f)}});
  vm.runInContext(keys+'const riaH=60;'+section('  // Streams belong only','  function attachListener(s)'),ctx);
  for(let i=0;i<12;i++)ctx.pgSyncStreams(tick+i*800);
  const subscribed=sent.filter(s=>s.startsWith('sub ')).map(s=>JSON.parse(s.slice(s.indexOf('{'))).id.split('.')[0]);
  assert.deepEqual(subscribed.slice(0,24),visibleIds.slice(0,24));
  assert.equal(subscribed.length,36);
  assert.equal(new Set(subscribed).size,subscribed.length);
});
test('RIA period controls replace the value column and sort both original screeners descending', () => {
  const etf={name:'ETF rialzi recenti'}, stock={name:'Azioni rialzi recenti'}, selection={name:'Azioni selezione 2'};
  const states=new Map([[etf,{key:'rz60',dir:1}],[stock,{key:'rz30',dir:1}],[selection,{key:'pgLiveMargin',dir:-1}]]);
  const stored=new Map([['trsort.ria.h','30']]), refreshed=[], sorted=[];
  const ctx=vm.createContext({astCache:[etf,stock,selection], isRiaAst:x=>x!==selection,
    localStorage:{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)},getState:a=>states.get(a),
    refreshProp:(a,key)=>refreshed.push([a,key]),findDT:a=>a,save(){},applyView:a=>sorted.push(a),
    riaBar(){},paintPerf(){},visCol:()=>true,perSel:(p,sel)=>!p.sel||p.sel===sel,
    sel2View:{visibility:{},essential:true,allHorizons:false},pgSortKey:'pg1y',SEL2_CORE_COLS:['pgLiveMargin'],PG_SORT_KEYS:[]});
  vm.runInContext(section('  const RIA_OBSERVED = ','  const isRiaId =')+
    section('  let riaH = ','  function riaBar()')+
    section('  function visibleColFor(p, sel)', '  const colsFor =')+'this.getH=()=>riaH;this.periods=RIA_H;',ctx);
  assert.equal(ctx.getH(),30);
  for(const min of [15,20,60,90,120,1080]) {
    ctx.setRiaH(min);
    assert.deepEqual(ctx.periods.filter(([n])=>ctx.visibleColFor({id:'rz'+n,min:n,sel:3,fmt:'ria'},3)).map(([n])=>n).join(','),String(min));
    assert.equal(stored.get('trsort.ria.h'),String(min));
    for (const a of [stock,etf]) {
      assert.equal(states.get(a).key,'rz'+min);assert.equal(states.get(a).dir,-1);
      assert.ok(refreshed.some(([target,key])=>target===a&&key==='columnOrder'));
    }
    assert.equal(ctx.visibleColFor({id:'rz'+min,min,sel:3,fmt:'ria'},2),false);
  }
  ctx.setRiaH(42);
  assert.equal(ctx.getH(),1080);
  assert.equal(sorted.includes(selection),false);
  assert.equal(states.get(selection).key,'pgLiveMargin');
});
test('native saved RIA rankings use the same observed percentages and exclude missing or leveraged ETFs', () => {
  const prices=new Map([['A',-.24],['B',.155],['C',null],['D',.156],['L',1.8]]);
  const rows=new Map([...prices].map(([id])=>[id,{tipo:'E',lev:id==='L'}]));
  function observedIntraday(r,min,when) {
    assert.equal(min,20);assert.equal(when,tick);return {v:prices.get(r.isin),source:'chiusura barra TR'};
  }
  const ctx=vm.createContext({regUniverso:()=>rows,observedIntraday});
  vm.runInContext(keys+section('  function regRialzo(isin,', '  function regRialzoSerie(')+
    section('  function regClassifica(', '  // file sul PC (ogni 2 minuti)'),ctx);
  const x=ctx.regClassifica('E',20,tick,false,10);
  assert.deepEqual(Array.from(x.righe,r=>r[1]),['D','B','A']);
  assert.equal(x.nd,1);
  assert.equal(x.calcolati,3);
  assert.equal(x.righe[0][3].modo,'rendimento_osservato');
});

test('closed-bar return carries its time and expiry while live sorting still receives null', () => {
  const {ctx,cell,scheduled} = uiFixture();
  const delayed = {...observed(1.25), source:'TR · ultima barra chiusa', expiresAt:tick+12*60000};
  const row = {quote:{v:null,why:'Ultimo prezzo scaduto',delayed}};
  ctx.paintObservedReturn(cell,row,30);
  assert.match(cell.child.textContent,/\+1,25% · rit\. 16:15/);
  assert.match(cell.title,/Esclusa da classifica e filtri live/);
  assert.deepEqual(scheduled,[delayed.expiresAt]);
  assert.equal(ctx.riav(row,30),null);
  row.quote={v:null,why:'Ultima barra scaduta'};
  ctx.paintObservedReturn(cell,row,30);
  assert.equal(cell.child.textContent,'n.d.');
});

test('last verified mode ranks a timestamped fallback; live mode withholds the same row',()=>{
 const {ctx,cell}=uiFixture();
 const lastVerified={...observed(-2.127),source:'Yahoo Finance',ex:'XETR',status:'last_verified'};
 const row={quote:{v:null,why:'Quotazione live assente',lastVerified}};
 const ranked=ctx.rank(row,15,'verified');assert.equal(ranked,-2.127);assert.equal(ctx.rank(row,15,'live'),null);
 ctx.paintObservedReturn(cell,row,15,'verified');assert.match(cell.child.textContent,/−?\-2,13% · ult\. 09\/12, 16:15/);assert.match(cell.title,/Yahoo Finance · XETR/);
 ctx.paintObservedReturn(cell,row,15,'live');assert.equal(cell.child.textContent,'n.d.');
 const exp=ctx.exportIndicatorRecord({id:'pgObsRet15',fmt:'ria',min:15},row,tick);
 assert.equal(exp.value,-2.127);assert.equal(exp.status,'last_verified_excluded_from_live');assert.equal(exp.details.timeNow,lastVerified.tNow);
});
