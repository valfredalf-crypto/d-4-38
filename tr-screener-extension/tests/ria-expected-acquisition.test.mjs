import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../content.js', import.meta.url), 'utf8');
function section(first, last) {
  const i = source.indexOf(first);
  const j = source.indexOf(last, i + first.length);
  assert.ok(i >= 0 && j > i);
  return source.slice(i, j);
}
function board(type, count, start) {
  const etf = type === 'riaEtf' || type === 'selEtf';
  const rows = Array.from({length: count}, (_, i) => ({isin: 'DE' + String(start + i).padStart(10,'0'), etf}));
  return {type, rows, props:{columns: etf ? [{id:'ter'}] : []}};
}
function fixture(astCache) {
  const history=[], trend=[], details=[];
  let now=1700000000000;
  let ctx = {
    Date: {now:()=>now}, performance:{now:()=>150000}, document:{querySelectorAll:()=>[]},
    astCache, isRiaAst:a=>a.type.startsWith('ria'), isRiaEtf:a=>a.type==='riaEtf',
    isSelEtf:a=>a.type==='selEtf', isSelStockAst:a=>a.type==='selStock', isServer:a=>a.type.endsWith('Stock'),
    state:new Map(), baseRows:a=>a.rows, isEtfR:r=>r.etf, hot:new Set(), pgStreamIds:new Map(),
    riaOk:(_,r)=>!r.leveraged, ISIN_RE:/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/, isLeader:true, ws:{readyState:1},
    raProvate:new Map(), raVuoti:{}, raDiag:{az:{},etf:{}}, raChiave:r=>r.isin, raComp:new Map(),
    raTgNuovi:false,raCalcT:now, raCambi:false, raSalvate:now, raVuotiNuovi:false,
    raBusy:false, localStorage:{setItem(){}}, raCompCarica:async()=>{},raObiettivi:async()=>{},
    raCompLeggi:async()=>null, raFetch:async(kind,id)=>details.push([kind,id]), sleep:async()=>{}, raSalva(){},
    m2ScItems:[], m2Up:r=>r.noTarget?null:1,m2In:()=>({bond:false}), isLev:r=>!!r.leveraged, fwdC:{}, etfLtC:{},
    RA_FRESCO:100,RA_NORMALE:200,RA_COMP:999, selH:0,selVar:()=>2,etfStatic:r=>!r.leveraged,
    etfHBusy:false,etfH:{},etfHSaved:now,etfHDirty:false,badge(){},saveEtfH(){},fetchHist:async id=>history.push(id),
    trBusy:false,trC:{},marketOpen:()=>true,activeFilters:()=>[],fetchTrend:async(id,long)=>trend.push([id,long]),
    riaAperte:()=>astCache.filter(a=>a.type.startsWith('ria')&&!a.isUnmounted),saveTrend(){}
  };
  vm.createContext(ctx);
  vm.runInContext(
    section('  const riaInputRotation','  const riaGraphCursor')+
    section('  async function etfHistRun()', '  // barra orizzonte')+
    section('  const usaAndamento =','  window.__trsortTrend =')+
    section('  function raDaLeggere()', '  async function raFetch(')+
    section('  async function raRun()', '  // NETTO ATTESO'),
    ctx
  );
  return {ctx,history,trend,details,advance:()=>{now+=61000;}};
}

test('standalone RIA queues observed ETF and stock, prioritizes fresh streams, rotates both boards, respects exclusions', async()=>{
  const funds=board('riaEtf',160,0),stocks=board('riaStock',160,1000),closed=board('riaStock',1,2000);
  closed.isUnmounted=true;
  const f=fixture([funds,stocks,closed]), c=f.ctx;
  const [quotedFund, quotedStock]=[funds.rows[144].isin,stocks.rows[159].isin];
  c.pgStreamIds.set(quotedFund,1);c.pgStreamIds.set(quotedStock,2);
  c.hot.add(stocks.rows[120].isin);
  funds.rows[3].leveraged=true;stocks.rows[1].noTarget=true;
  c.m2ScItems.push(...closed.rows);
  const wanted=c.raDaLeggere().want;
  assert.deepEqual([...wanted.slice(0,2)].map(w=>[w[0],w[1],w[3]]),[['etf',quotedFund,3],['az',quotedStock,3]]);
  assert.equal(wanted[2][1],stocks.rows[120].isin);
  assert.equal(wanted.length,25);
  await c.raRun();
  assert.ok(f.details.some(x=>x[1]===quotedStock)&&f.details.some(x=>x[1]===quotedFund));
  assert.ok(!f.details.some(x=>[closed.rows[0].isin,stocks.rows[1].isin,funds.rows[3].isin].includes(x[1])));
  await c.etfHistRun(); await c.trendRun();
  assert.ok(f.history.includes(quotedFund)); assert.ok(f.trend.some(([id,long])=>id===quotedStock&&long));
  assert.equal(f.history.length,12);assert.ok(f.trend.length<30);
  f.advance();
  const next=c.raDaLeggere().want;
  for(const a of [stocks,funds]){
    assert.ok(next.some(w=>w[1]===a.rows[12].isin));
    assert.ok(!next.some(w=>w[1]===a.rows[0].isin));
  }
});
test('selection boards retain full-universe coverage and ordinary standalone boards do not start collection',async()=>{
  const etf=board('selEtf',180,0),stock=board('selStock',200,1000),extra=board('plain',1,2000);
  const f=fixture([etf,stock]);f.ctx.m2ScItems=extra.rows;
  assert.equal(f.ctx.raDaLeggere().want.length,381);
  await f.ctx.etfHistRun();assert.equal(f.history.length,180);
  await f.ctx.trendRun();assert.equal(f.trend.length,380);
  const ordinary=fixture([extra]);await ordinary.ctx.raRun();assert.equal(ordinary.details.length,0);
});
