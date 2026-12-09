import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../content.js', import.meta.url), 'utf8');
function section(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}
const periods = [[1 / 52, '1 settimana'], [1 / 12, '1 mese'], [.25, '3 mesi'], [1, '1 anno'], [3, '3 anni'], [5, '5 anni']];
const ids = ['1w', '1m', '1y', '3y', '5y'];
const pg = ids.map(id => 'pg' + id);
const prices = ['1w', '1m', '3m', '1y', '3y'].map(id => 'pglPrice' + id);
const quality = ['pgObservedVol', 'pgObservedMdd', 'pgDataQuality'];
const observed = [15,30,60,120,720].map(min => 'pgObsRet' + min);
const orderedIds = ['1y','3y','5y','1w','1m'];
const expected = ['pg1y','pg3y','pg5y','pgLiveMargin','pg1w','pg1m', ...observed,
  ...orderedIds.flatMap(id => ['pgProb' + id, 'pgP10' + id]), ...prices, ...quality];
const observedCatalog = section('    ...[15, 30, 60, 120, 720].map(min =>', '    ...RIA_H.map(');
const netCatalog = section('    ...PG_H.map(([h, lbl], i)', '    ...PG_H.flatMap(');
const riskCatalog = section('    ...PG_H.flatMap(', '    ...[2, 3, 5].map(');
function fixture(saved = {}) {
  const store = new Map(Object.entries(saved));
  const localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, v) => store.set(key, v) };
  const tables = [{ scope: 4, id: 'stock' }, { scope: 2, id: 'etf' }];
  const states = new Map(tables.map(t => [t, { key: 'pg1y', dir: -1, filters: {} }]));
  const refresh = [];
  const ctx = vm.createContext({ PG_H: periods, PG_SORT_KEYS: pg, pgSortKey: 'pg1y', PG_CAP: 5000,
    PG_SORT_STORE: 'trsort.pg.h', localStorage, astCache: tables, state: states, colKind: t => t.scope,
    refreshProp: t => refresh.push(t.scope), findDT: () => null, requestPerfPaint() {}, save() {}, applyView() {},
    isSelStockAst: t => t.scope === 4, isSelEtf: t => t.scope === 2, getState: t => states.get(t), selVar: () => 2,
    restore: t => t.saved, sid: t => t.id, etfHistRun() {}, loadSelList() {}, selBar() {}, isEtfR: r => r.etf === true,
    probGuad: (row, h) => row.scenarios?.[h], fmtN: value => String(value),
    tpEur: v => v + ' €', entro: s => s, perfDirty: false, RIA_OBSERVED: new Set([15, 30, 60, 120, 720]),
    riaRankVal: (r, min) => r.observations?.[min]?.v ?? r.observations?.[min]?.lastVerified?.v ?? null, observedIntraday: (r, min) => r.observations?.[min] || { v: null, why: 'Storico insufficiente' } });
  // Use real metric definitions alongside the neighboring, existing columns from the freeze fixture.
  const samples = [...prices, ...quality, 'pgLiveMargin', 'raPma'].map(id => ({ id, label: id, fmt: pg.includes(id) ? 'pg' : 'other', ...(id === prices[0] ? { sel: 2 } : {}) }));
  vm.runInContext(`const PERF_COLS=[...${JSON.stringify(samples)},${netCatalog}${riskCatalog}${observedCatalog}];\nconst PERF_IDS=new Set(PERF_COLS.map(p=>p.id));const PERF_BY_ID=Object.fromEntries(PERF_COLS.map(p=>[p.id,p]));\n` +
    section('  let colVis = {};','  // colonne di Trade Republic con la variazione del giorno:') +
    section('  function showPgSortColumns() {','  function setPgSort(') + section('  function selTick() {','  // barra «Rialzi recenti»') +
    section('  const SEL2_LEADING_IDS =','  const patched =') +
    section('  function paintInd(','  // RIALZO ULTIMI ') + section('  function exportIndicatorRecord(', '\n  async function ') +
    'globalThis.api={colsFor,setSel2View,visibleColFor,chiaveOk,selTick,paintInd,exportIndicatorRecord,fixOrder,fixColumns,fixVisibility,column:id=>PERF_BY_ID[id]};',ctx);
  return { api: ctx.api, store, tables, states, refresh, list: scope => [...ctx.api.colsFor(scope)].map(c => c.id) };
}

test('the two complete views show identical ordered defaults without leaking new metrics into RIA or other tables', () => {
  const f = fixture();
  assert.deepEqual(f.list(4), expected);
  assert.deepEqual(f.list(2), expected); assert.equal(expected.length,29);
  for (const scope of [0, 1, 3]) for (const id of ['pgProb1w','pgP103y','pglPrice1w',...observed]) assert.ok(!f.list(scope).includes(id));
  assert.equal(f.api.chiaveOk('pgP103y',4),'pgP103y');
  assert.equal(f.api.chiaveOk('pgP103y',2),'pgP103y');
});

test('one-time migration retains explicit manual choices and subsequent stock/ETF profiles do not overwrite each other', () => {
  const old = JSON.stringify({ allHorizons: false, visibility: { raPma: true, pgObservedVol: false, pg5y: false, pg3y: false } });
  const f = fixture({ 'trsort.sel2View.v1': old });
  for (const scope of [2,4]) assert.ok(['pg1y','pg3y','pg5y'].every(id => f.list(scope).includes(id)));
  assert.ok(f.list(4).includes('raPma') && f.list(4).includes('pg5y') && !f.list(4).includes('pgObservedVol'));
  f.api.setSel2View({ visibility: { pg5y: false, pgProb3y: false, pgLiveMargin: false, pgObservedVol: true } },true,4);
  assert.equal(f.store.get('trsort.sel2View.v1'),old);
  assert.deepEqual([...new Set(f.refresh)],[4]);
  const loaded = fixture(Object.fromEntries(f.store));
  assert.ok(!loaded.list(4).includes('pg5y') && loaded.list(2).includes('pg5y'));
  assert.deepEqual(loaded.list(4),f.list(4));
  assert.ok(!loaded.list(4).includes('pgProb3y') && loaded.list(2).includes('raPma'));
  loaded.api.setSel2View(null,true,4);
  assert.deepEqual(loaded.list(4),expected);
});

test('loading a named stock table restores the saved risk sort even if initially unrecognized and keeps a hidden live margin hidden', () => {
  const f = fixture({'trsort.liveMargin.v1.stock': '1','trsort.stock2View.v1': JSON.stringify({ visibility: { pgLiveMargin: false } })});
  const stock = f.tables[0]; stock.saved = {key:'pgP103y'}; f.states.get(stock).key = null;
  f.api.selTick();
  assert.equal(f.states.get(stock).key,'pgP103y');
  assert.ok(!f.list(4).includes('pgLiveMargin'));
  assert.ok(f.list(2).includes('pgLiveMargin'));
});

test('probabilities and signed percentiles agree across sort, cell and export, including zero and missing inputs', () => {
  const f = fixture();
  for (const id of ids) {
    for (const [prefix, field, value] of [['pgProb','v',70.1], ['pgP10','p10',-12.5], ['pgP10','p10',0], ['pgProb','v',0]]) {
      const c = f.api.column(prefix + id), row = { scenarios: { [c.h]: { v: 50, [field]: value } } };
      const span = { textContent: '', style: {} }, cell = { querySelector: () => span };
      assert.match(c.label,/modello/); assert.equal(c.calc(row),value);
      f.api.paintInd(cell,c,row); assert.equal(span.textContent,value + '%'); assert.match(cell.title,/modello/);
      const exported = f.api.exportIndicatorRecord(c,row,100);
      assert.equal(exported.value,value); assert.equal(exported.status,'conditional_uncalibrated'); assert.equal(exported.details.calibrated,false);
      assert.equal(f.api.exportIndicatorRecord(c,{...row,etf:true},100).value,value);
      assert.equal(f.api.exportIndicatorRecord(c,{etf:true},100).status,'missing');
      const missing = { scenarios: { [c.h]: { v: null, why: 'Storico insufficiente' } } };
      assert.equal(c.calc(missing),null); f.api.paintInd(cell,c,missing); assert.equal(span.textContent,'n.d.'); assert.match(cell.title,/Storico insufficiente/);
      assert.equal(f.api.exportIndicatorRecord(c,missing,100).value,null);
    }
  }
});

test('native column arrays and saved partial/old order are reassembled with adjacent compact net fields', () => {
  const f = fixture();
  for (const scope of [2,4]) {
    const native = scope === 4 ? ['core.shortName','fundamental.peRatio','technical.quoteLastPriceToday'] : ['name','ter','price'];
    const raw = [...native, ...expected.toReversed()].map(id => ({id,header:id,size:390}));
    const desired = [native[0],native[2],...expected,native[1]];
    const columns = f.api.fixColumns(raw,scope);
    assert.deepEqual([...columns].map(c=>c.id),desired);
    for (const id of pg) assert.equal(columns.find(c=>c.id===id).size,154);
    assert.deepEqual([...f.api.fixOrder(raw.map(c=>c.id),scope)],desired);
    assert.deepEqual([...f.api.fixOrder([native[1],...expected],scope,columns)],desired);
    assert.equal(f.api.fixOrder(desired,scope),desired);
    assert.equal(f.api.fixColumns(columns,scope),columns);
  }
});

test('all five observed columns use the same signed price return in sort and export for stocks and ETFs',()=>{
  const f=fixture();
  for (const min of [15,30,60,120,720]) {
    const c=f.api.column('pgObsRet'+min);
    assert.equal(c.fmt,'ria'); assert.equal(c.min,min); assert.equal(c.unit,'percent_price_return');
    for (const etf of [true,false]) {
      const row={etf,observations:{[min]:{v:-2,pThen:100,pNow:98,tThen:10000,tNow:10000+min*60000,source:'TR',ex:'XETRA',currency:'EUR'}}};
      assert.equal(c.calc(row),-2);
      const exported=f.api.exportIndicatorRecord(c,row,10000+min*60000);
      assert.equal(exported.value,-2); assert.equal(exported.status,'available');
      assert.equal(exported.details.minutes,min); assert.equal(exported.details.currency,'EUR');
      assert.equal(c.calc({etf}),null); assert.equal(f.api.exportIndicatorRecord(c,{etf},0).status,'missing');
    }
  }
});


test('only selection2 uses compact net captions, including recycled columns and custom profiles',()=>{
  const f=fixture(), native=[{id:'name',header:'Nome'},{id:'price',header:'Prezzo'}];
  const heading=(cols,id)=>cols.find(c=>c.id===id).header;
  for(const scope of [2,4]) {
    const compact=f.api.fixColumns(native,scope);
    for(const id of ['pg1y','pg3y','pg5y']) {
      const p=f.api.column(id);
      assert.equal(heading(compact,id),'Netto atteso '+p.lbl+' (modello)');
      for(const other of [0,1,3]) assert.equal(heading(f.api.fixColumns(compact,other),id),'Stima netta modello '+p.lbl+' (% · € · probabilità · mediana)');
    }
    f.api.setSel2View({essential:false},true,scope);
    const custom=f.api.fixColumns(native,scope);
    assert.equal(heading(custom,'pg3y'),'Netto atteso 3 anni (modello)');
    assert.equal(custom.find(c=>c.id==='pg3y').size,154);
  }
});


test('native daily change leads old hidden or unordered stock and ETF profiles without changing any source return',()=>{
  const f=fixture();
  for(const [scope,name,price,day] of [[4,'core.shortName','technical.quoteLastPriceToday','technical.deltaClosingPricePct1d'],[2,'name','price','change']]) {
    const raw=[{id:'fundamental.marketCap'}, {id:day,header:'Variazione',cell:()=>'-0,50%',accessorFn:r=>r[day]}, {id:'isin'}, {id:price}, {id:name}];
    const columns=f.api.fixColumns(raw,scope);
    assert.deepEqual([...columns].slice(0,7).map(c=>c.id),[name,'isin',price,day,'pg1y','pg3y','pg5y']);
    assert.equal(columns[3],raw[1]);
    assert.equal(columns[3].accessorFn({[day]:0}),0);
    const saved={[day]:false,isin:false,'fundamental.marketCap':false};
    const visible=f.api.fixVisibility(saved,scope,raw);
    assert.equal(visible[day],true); assert.equal(visible.isin,false); assert.equal(visible['fundamental.marketCap'],false);
    assert.equal(saved[day],false);
    const oldOrder=['fundamental.marketCap','technical.deltaClosingPricePctToday',...raw.map(c=>c.id).filter(k=>k!=='fundamental.marketCap')];
    assert.deepEqual([...f.api.fixOrder(oldOrder,scope,raw)].slice(0,7),[name,'isin',price,day,'pg1y','pg3y','pg5y']);
    f.api.setSel2View({essential:false,dailyVisible:false},true,scope);
    assert.equal(f.api.fixVisibility({[day]:true},scope,raw)[day],false);
  }
  const both=[{id:'price'}, {id:'technical.deltaClosingPricePctToday'},{id:'technical.deltaClosingPricePct1d'}];
  f.api.setSel2View(null,true,4);
  const v=f.api.fixVisibility({[both[1].id]:false,[both[2].id]:false},4,both);
  assert.equal(v[both[1].id],true); assert.equal(v[both[2].id],false);
});
