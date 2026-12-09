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
const expected = ['pgLiveMargin', ...ids.flatMap(id => ['pg' + id, 'pgProb' + id, 'pgP10' + id]), ...prices, ...quality];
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
    probGuad: (row, h) => row.scenarios?.[h], fmtN: Number.prototype.toString.call.bind(Number.prototype.toString),
    tpEur: v => v + ' €', entro: s => s, perfDirty: false });
  // Use real metric definitions alongside the neighboring, existing columns from the freeze fixture.
  const samples = [...pg, ...prices, ...quality, 'pgLiveMargin', 'raPma'].map(id => ({ id, ...(id === prices[0] ? { stock2Only: true, sel: 2 } : {}) }));
  vm.runInContext(`const PERF_COLS=[...${JSON.stringify(samples)},${riskCatalog}];\nconst PERF_BY_ID=Object.fromEntries(PERF_COLS.map(p=>[p.id,p]));\n` +
    section('  let colVis = {};','  // colonne di Trade Republic con la variazione del giorno:') +
    section('  function showPgSortColumns() {','  function setPgSort(') + section('  function selTick() {','  // barra «Rialzi recenti»') +
    section('  function paintInd(','  // RIALZO ULTIMI ') + section('  function exportIndicatorRecord(', '\n  async function ') +
    'globalThis.api={colsFor,setSel2View,visibleColFor,chiaveOk,selTick,paintInd,exportIndicatorRecord,column:id=>PERF_BY_ID[id]};',ctx);
  return { api: ctx.api, store, tables, states, refresh, list: scope => [...ctx.api.colsFor(scope)].map(c => c.id) };
}

test('stock full view groups all five model scenarios and preserves the ETF default', () => {
  const f = fixture();
  assert.deepEqual(f.list(4), expected);
  assert.deepEqual(f.list(2), ['pgLiveMargin', ...prices.slice(1), ...quality, 'pg1y']);
  for (const scope of [0, 1, 2, 3]) for (const id of ['pgProb1w','pgP103y','pglPrice1w']) assert.ok(!f.list(scope).includes(id));
  assert.equal(f.api.chiaveOk('pgP103y',4),'pgP103y');
  assert.equal(f.api.chiaveOk('pgP103y',2),null);
});

test('one-time migration retains explicit manual choices and subsequent stock/ETF profiles do not overwrite each other', () => {
  const old = JSON.stringify({ allHorizons: false, visibility: { raPma: true, pgObservedVol: false } });
  const f = fixture({ 'trsort.sel2View.v1': old });
  assert.ok(f.list(4).includes('raPma') && f.list(4).includes('pg5y') && !f.list(4).includes('pgObservedVol'));
  f.api.setSel2View({ visibility: { pgProb3y: false, pgLiveMargin: false, pgObservedVol: true } },true,4);
  assert.equal(f.store.get('trsort.sel2View.v1'),old);
  assert.deepEqual([...new Set(f.refresh)],[4]);
  const loaded = fixture(Object.fromEntries(f.store));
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
      assert.equal(f.api.exportIndicatorRecord(c,{etf:true},100).status,'not_applicable');
      const missing = { scenarios: { [c.h]: { v: null, why: 'Storico insufficiente' } } };
      assert.equal(c.calc(missing),null); f.api.paintInd(cell,c,missing); assert.equal(span.textContent,'n.d.'); assert.match(cell.title,/Storico insufficiente/);
      assert.equal(f.api.exportIndicatorRecord(c,missing,100).value,null);
    }
  }
});
