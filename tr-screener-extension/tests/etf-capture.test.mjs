import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const capture = source.slice(source.indexOf('  const etfReceived = new WeakMap();'), source.indexOf('  const viviDi =', source.indexOf('  const etfReceived = new WeakMap();')));
function fixture(expected = 3) {
  const ast = { props: {}, isUnmounted: false }, old = { isin: 'ETF1', peRatio: 7 }, rows = [{ isin: 'ETF1', peRatio: 20 }, { isin: 'ETF2', peRatio: 30, leveraged: true }];
  const ctx = { Date, ast, rows, astCache: [ast], etfC: { v: 3, rows: [old], t: 1 }, sid: () => 'ETF-screen', screenerIdOf: () => 'ETF-screen',
    isSelEtf: () => true, riaEtfIntera: () => false, total: () => expected, baseRows: () => rows, viviDi: () => new Set(rows.map(r => r.isin)) };
  vm.createContext(ctx); vm.runInContext(capture + '\ncaptureEtfReceived(ast,rows);', ctx);
  const start = source.indexOf('      const observedEtfSources = [], observedEtfCoverage = [];');
  const end = source.indexOf('      if (!etfLoad.completeEndpoint) errors.push', start);
  vm.runInContext('function coverage(){\n' + source.slice(start, end) + '\nreturn {observedEtfSources, observedEtfCoverage, etfLoad};}', ctx);
  return { ctx, ast, rows };
}
test('partial fresh ETF rows, including leverage, remain exported with unreconciled count and old cache version', () => {
  const {ctx} = fixture(); const z = ctx.coverage();
  assert.equal(z.etfLoad.completeEndpoint, false); assert.equal(z.etfLoad.cacheVersion, 3);
  assert.equal(z.observedEtfSources.find(s => s.name.startsWith('ETF.receivedRaw:')).rows.length, 2);
  assert.equal(z.observedEtfSources.find(s => s.name.startsWith('ETF.receivedRaw:')).rows[1].leveraged, true);
  assert.equal(z.observedEtfCoverage[0].countGapUnexplained, 1);
  assert.equal(z.observedEtfCoverage[0].capturedRawUnique, 2);
});
test('raw pre-merge snapshot preserves delivered values and duplicate-count evidence', () => {
  const {ctx, rows} = fixture();
  rows[0].peRatio = 999; // later mutation cannot rewrite the already captured source value
  assert.equal(ctx.coverage().observedEtfSources[1].rows[0].peRatio, 20);
  vm.runInContext('captureEtfReceived(ast,rows)', ctx); // an explicitly observed in-place app update is captured
  assert.equal(ctx.coverage().observedEtfSources[1].rows[0].peRatio, 999);
  ctx.rows2 = [{ isin: 'ETF1', peRatio: 22 }, { isin: 'ETF2' }, { isin: 'ETF2' }];
  vm.runInContext('captureEtfReceived(ast,rows2)', ctx);
  const z = ctx.coverage(); assert.equal(z.observedEtfSources[1].rows[0].peRatio, 22);
  assert.equal(z.observedEtfCoverage[0].largestRawBatchRows, 3);
  assert.equal(z.observedEtfCoverage[0].largestRawBatchUnique, 2);
  assert.equal(z.etfLoad.completeEndpoint, false);
});
test('current ETF endpoint count mismatch invalidates a superficially complete cached universe', () => {
  const {ctx, rows} = fixture();
  ctx.etfC = {v: 4, complete: true, rows, allRows: rows, sourceTotal: 2, sourceReceived: 2, t: 2};
  assert.equal(ctx.coverage().etfLoad.completeEndpoint, false);
  const complete = fixture(2); complete.ctx.etfC = ctx.etfC;
  assert.equal(complete.ctx.coverage().etfLoad.completeEndpoint, true);
});
test('rowByIsin enrichment cannot overwrite newly received raw fields; original variants remain', () => {
  const start = source.indexOf('      const add = (r, source) => {'), end = source.indexOf('      for (const s of sourceRows)', start);
  const ctx = { etfSourceIds: new Set(), ISIN_RE:/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/, byIsin: new Map(), exportSnapshot: x => JSON.parse(JSON.stringify(x)) };
  vm.createContext(ctx); vm.runInContext(source.slice(start, end) + '\nglobalThis.addRow=add;', ctx);
  ctx.addRow({isin:'ETF1',peRatio:7}, {name:'etfC.rows',type:'ETF',t:1});
  ctx.addRow({isin:'ETF1',peRatio:20}, {name:'ETF.receivedRaw',type:'ETF',t:2});
  ctx.addRow({isin:'ETF1',peRatio:7,name:'ETF'}, {name:'rowByIsin',type:'ETF',enrichOnly:true});
  const row=ctx.byIsin.get('ETF1'); assert.equal(row.raw.peRatio,20); assert.equal(row.raw.name,'ETF'); assert.equal(row.variants.length,3);
});
test('source identity classifies a sparse ETF for the model without inferring a fund from its name or filling fundamentals',()=>{
  const marker=source.indexOf('      const add = (r, source) => {'), end=source.indexOf('      for (const s of sourceRows)',marker);
  const a=source.indexOf('  const isEtfR ='),b=source.indexOf('  const VAD_BANK',a);
  const ctx=vm.createContext({etfSourceIds:new Set(),byIsin:new Map(),exportSnapshot:x=>JSON.parse(JSON.stringify(x)),ISIN_RE:/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/});
  vm.runInContext(source.slice(a,b)+source.slice(marker,end)+';this.add=add;this.classify=isEtfR;',ctx);
  const raw={id:'IE0002VV7CV3',name:'JPM EUR 1-5 yr IG Corporate Bond Active UCITS ETF',currency:'EUR'};
  assert.equal(ctx.classify(raw),false);
  ctx.add(raw,{type:'ETF',name:'ETF.receivedRaw:board'});
  const fund=ctx.byIsin.get(raw.id);assert.equal(fund.type,'ETF');assert.equal(fund.isin,raw.id);
  assert.equal(ctx.classify({...fund.raw}),true);assert.equal(fund.raw.ter,undefined);assert.equal(fund.raw.name,raw.name);
  ctx.add({id:'invalid',name:'Some ETF'},{type:'ETF',name:'ETF.receivedRaw:board'});assert.equal(ctx.byIsin.size,1);
});
