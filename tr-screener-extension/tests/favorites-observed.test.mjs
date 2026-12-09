import test from 'node:test';
import assert from 'node:assert/strict';
import {dailyEvidence, planFavoritesUpdate, buildFavoritesReport, favoritesSchedule, romeClock} from '../autorun/favorites-observed.mjs';

const now = Date.parse('2026-12-09T14:00:00Z'), minute = 60000;
const id = n => `DE${String(n).padStart(10, '0')}`;
function daily(isin, last = '102', previous = '100', at = now, changes = {}) {
  return {isin, status: 'fresh', lastPrice: last, previousClose: previous,
    valuePct: (Number(last) / Number(previous) - 1) * 100, tradeAt: at, receivedAt: at,
    referenceReportedAt: at, exchange: 'TIB', currency: 'EUR', source: 'Trade Republic ticker.last / ticker.pre',
    unit: 'percent_price_return', referenceBasis: 'previous-close field from the same ticker', ...changes};
}
function trade(price, at, changes = {}) {
  return {price, time: at, receivedAt: at, exchange: 'TIB', currency: 'EUR', source: 'Trade Republic ticker.last', basis: 'last_trade', ...changes};
}
function instrument(n, changes = {}) {
  const isin = id(n);
  return {isin, name: `Synthetic ${n}`, assetClass: 'ETF', daily: daily(isin), observations: [trade('100', now - 30 * minute)], ...changes};
}
function snapshot(instruments = [instrument(1)], at = now, changes = {}) {
  return {schema: 1, kind: 'favorites-observed-snapshot', source: 'Trade Republic authenticated watchlist API v2', capturedAt: at,
    favoritesSource: {listId: 'favorite-list-a', listName: 'Preferiti', statusVerified: true, complete: true, authenticated: true,
      checkedAt: at, items: instruments.map(x => x.isin)}, instruments, coverage: {catalogComplete: true}, ...changes};
}
const report = (rows, extra = {}) => buildFavoritesReport({snapshot: snapshot(rows), ...extra});
const owns = (isin, changes = {}) => ({watchlistId: 'favorite-list-a', isin, ownership: 'automatic-confirmed', beforeAbsent: true,
  postSucceeded: true, afterPresent: true, confirmedAt: now - 60 * minute, manualProtected: false, ...changes});

test('strict +1% threshold uses decimal prices rather than native floating artefact or displayed rounding', () => {
  for (const [last, prev, expected] of [['101','100',false],['10.1','10',false],['0.101','0.1',false],
    ['101.000000000001','100',true],['100.999999999999','100',false],['1.01e-7','1e-7',false]]) {
    assert.equal(dailyEvidence(daily(id(1), last, prev), id(1), now).aboveOne, expected, `${last}/${prev}`);
  }
  assert.equal(dailyEvidence(daily(id(1),'101'),id(1),now).valuePct, 1);
  const rows = [instrument(1,{daily:daily(id(1),'101')}), instrument(2,{daily:daily(id(2),'101.000000000001')})];
  const s = snapshot(rows); s.favoritesSource.items = [];
  assert.deepEqual(planFavoritesUpdate({snapshot:s}).add.map(x=>x.isin), [id(2)]);
});

test('original ticker decimal strings preserve precision while inconsistent raw/numeric pairs are rejected', () => {
  const native=daily(id(1),'101','100',now,{lastPriceDecimal:'101.000000000000000001',previousCloseDecimal:'100'});
  assert.equal(dailyEvidence(native,id(1),now).aboveOne,true);
  native.lastPriceDecimal='100.999999999999999999';
  assert.equal(dailyEvidence(native,id(1),now).aboveOne,false);
  native.lastPriceDecimal='200';
  assert.equal(dailyEvidence(native,id(1),now).status,'missing');
});

test('stale, malformed, missing, inconsistent, future and previous-day daily evidence do not become zero', () => {
  for (const changes of [{tradeAt:now-120001},{receivedAt:now+1},{lastPrice:null},{currency:'GBp'},
    {isin:id(2)},{source:'estimated'},{valuePct:99},{unit:undefined},{referenceBasis:undefined}]) {
    const d = dailyEvidence(daily(id(1),'102','100',now,changes),id(1),now);
    assert.notEqual(d.status,'fresh'); assert.equal(d.aboveOne,null);
    if (d.status==='missing') assert.equal(d.valuePct,null);
  }
  assert.equal(dailyEvidence(null,id(1),now).valuePct,null);
  const midnight=Date.parse('2026-12-09T23:00:05Z');
  assert.equal(dailyEvidence(daily(id(1),'102','100',midnight-10000),id(1),midnight).status,'stale');
  assert.equal(dailyEvidence(daily(id(1),'102','100',now-120000),id(1),now).status,'fresh');
});

test('true price return is distinct from difference in daily percentage points', () => {
  const r=report([instrument(1,{daily:daily(id(1),'102'),observations:[trade('101',now-30*minute)]})]);
  assert.equal(r.rankings.ETF.length,1);
  assert.equal(r.rankings.ETF[0].returnPct,100/101);
  assert.notEqual(r.rankings.ETF[0].returnPct,1);
  assert.equal(r.rankings.ETF[0].dailyPct,2);
  assert.equal(r.rankings.ETF[0].actualIntervalMs,30*minute);
});

test('baseline is at/before actual endpoint minus30min, within90s and without interpolation', () => {
  const cases=[[-1,true],[0,true],[90000,true],[90001,false]];
  for(const [offset,expected] of cases) {
    const r=report([instrument(1,{observations:[trade('100',now-30*minute-offset)]})]);
    assert.equal(r.rankings.ETF.length,offset===-1?0:Number(expected));
  }
  const noBaseline=report([instrument(1,{observations:[]})]);
  assert.equal(noBaseline.rankings.ETF.length,0); assert.equal(noBaseline.coverage.missing30m,1);
  assert.equal(noBaseline.exclusions[0].reason,'baseline_30m_missing');
  const old=report([instrument(1,{daily:daily(id(1),'102','100',now-120001)})]);
  assert.equal(old.coverage.staleDaily,1); assert.equal(old.rankings.ETF.length,0);
});

test('two actual trades with the same venue/currency/source/basis/session are mandatory', () => {
  for(const changed of [{exchange:'LSX'},{currency:'USD'},{currency:null},{source:'chart'},
    {basis:'midpoint'},{receivedAt:undefined},{receivedAt:now+1},{receivedAt:now},
    {sessionDate:'2026-12-08'},{time:now+1},{price:0}]) {
    const r=report([instrument(1,{observations:[trade('100',now-30*minute,changed)]})]);
    assert.equal(r.rankings.ETF.length,0,JSON.stringify(changed));
  }
  const midnight=Date.parse('2026-12-09T23:10:00Z');
  const s=snapshot([instrument(1,{daily:daily(id(1),'102','100',midnight),observations:[trade('100',midnight-30*minute)]})],midnight);
  assert.equal(buildFavoritesReport({snapshot:s}).rankings.ETF.length,0);
});

test('old snapshot daily fields can provide real baseline with original timestamps', () => {
  const current=snapshot([instrument(1,{observations:[]})]);
  const old=snapshot([instrument(1,{daily:daily(id(1),'100','98',now-30*minute),observations:[]})],now-30*minute);
  const r=buildFavoritesReport({snapshot:current,history:[old]});
  assert.equal(r.rankings.ETF[0].returnPct,2);
  old.favoritesSource.listId='other-account-list';
  assert.equal(buildFavoritesReport({snapshot:current,history:[old]}).rankings.ETF.length,0);
});

test('only current favorites above1% enter rankings, separated by type and sorted without padding', () => {
  const rows=Array.from({length:15},(_,i)=>instrument(i+1,{daily:daily(id(i+1),String(102+i))}));
  rows.push(instrument(30,{assetClass:'stock',daily:daily(id(30),'105')}),
    instrument(31,{assetClass:'stock',daily:daily(id(31),'104')}),
    instrument(32,{assetClass:'stock',daily:daily(id(32),'103'),observations:[trade('104',now-30*minute)]}),
    instrument(33,{assetClass:'crypto'}),instrument(34,{daily:daily(id(34),'101')}));
  const s=snapshot(rows); s.favoritesSource.items=s.favoritesSource.items.filter(i=>i!==id(15));
  const r=buildFavoritesReport({snapshot:s});
  assert.equal(r.rankings.ETF.length,10); assert.equal(r.rankings.ETF[0].isin,id(14));
  assert.deepEqual(r.rankings.stock.map(x=>x.isin),[id(30),id(31)]);
  assert.equal(r.coverage.unsupportedAssetClass,1);
  assert.ok(r.exclusions.some(x=>x.isin===id(32)&&x.reason==='non_positive_30m_return'));
  assert.ok(r.exclusions.some(x=>x.isin===id(34)&&x.reason==='daily_not_strictly_above_one'));
});

test('uncertain, incomplete, unauthenticated, stale or wrong-list memberships block all actions and rankings', () => {
  const changes=[{complete:false},{statusVerified:false},{authenticated:false},{checkedAt:now-120001},
    {checkedAt:now+1},{listName:'Some other list'},{items:[id(1),id(1)]},{items:['bad-id']}];
  for(const changed of changes) {
    const s=snapshot(); Object.assign(s.favoritesSource,changed);
    const p=planFavoritesUpdate({snapshot:s,ledger:{entries:[owns(id(1))]}}), r=buildFavoritesReport({snapshot:s});
    assert.equal(p.status,'blocked'); assert.deepEqual(p.add,[]); assert.deepEqual(p.remove,[]);
    assert.equal(r.status,'blocked'); assert.deepEqual(r.rankings,{ETF:[],stock:[]});
  }
  const renamed=snapshot(); Object.assign(renamed.favoritesSource,{listName:'My favorite list',identityVerified:true});
  assert.notEqual(buildFavoritesReport({snapshot:renamed}).status,'blocked');
});

test('only proven automatic additions to this exact list are removed; manual and unknown members survive', () => {
  const rows=Array.from({length:8},(_,i)=>instrument(i+1,{daily:daily(id(i+1),'100')}));
  rows.push(instrument(9,{daily:daily(id(9),'103')}));
  const s=snapshot(rows); s.favoritesSource.items=s.favoritesSource.items.filter(i=>i!==id(9));
  const ledger={entries:[owns(id(1)),owns(id(2),{manualProtected:true}),owns(id(3),{beforeAbsent:false}),
    owns(id(4),{postSucceeded:false}),owns(id(5),{afterPresent:false}),owns(id(6),{watchlistId:'other-list'}),
    owns(id(7),{revokedAt:now-minute})]};
  const before=JSON.stringify({s,ledger});
  const p=planFavoritesUpdate({snapshot:s,ledger});
  assert.deepEqual(p.remove.map(x=>x.isin),[id(1)]); assert.deepEqual(p.add.map(x=>x.isin),[id(9)]);
  assert.equal(p.preserve.length,7); assert.equal(JSON.stringify({s,ledger}),before);
  s.instruments[0].daily.tradeAt=now-120001;
  assert.deepEqual(planFavoritesUpdate({snapshot:s,ledger}).remove,[]);
  s.instruments[0].daily=daily(id(1),'101');
  assert.deepEqual(planFavoritesUpdate({snapshot:s,ledger}).remove.map(x=>x.isin),[id(1)]);
});

test('duplicate ownership claims, duplicate rows and conflicting actual prices are not resolved arbitrarily', () => {
  const s=snapshot([instrument(1,{daily:daily(id(1),'100')})]);
  assert.equal(planFavoritesUpdate({snapshot:s,ledger:{entries:[owns(id(1)),owns(id(1))]}}).remove.length,0);
  s.instruments.push(instrument(1));
  assert.equal(buildFavoritesReport({snapshot:s}).coverage.excludedConflicts,1);
  for(const at of [now-30*minute,now]) {
    const r=report([instrument(1,{observations:[trade('100',now-30*minute),trade('500',at)]})]);
    assert.equal(r.rankings.ETF.length,0);
  }
});

test('Rome schedule includes weekends, handles DST and resets day at local midnight without invented weekend prices', () => {
  for(const iso of ['2026-12-12T06:30:00Z','2026-06-13T05:30:00Z']) {
    const schedule=favoritesSchedule(Date.parse(iso));
    assert.equal(schedule.time,'07:30:00'); assert.equal(schedule.withinWindow,true);
    assert.equal(schedule.hourlyFavoritesBoundary,true); assert.equal(schedule.everyDay,true);
  }
  assert.equal(favoritesSchedule(Date.parse('2026-12-12T22:00:00Z')).endOfDayBoundary,true);
  assert.equal(favoritesSchedule(Date.parse('2026-12-12T22:01:00Z')).withinWindow,false);
  assert.equal(romeClock(Date.parse('2026-12-09T23:00:00Z')).day,'2026-12-10');
  const saturday=Date.parse('2026-12-12T14:00:00Z');
  const s=snapshot([instrument(1)],saturday);
  const r=buildFavoritesReport({snapshot:s});
  assert.equal(r.rankings.ETF.length,0); assert.equal(r.coverage.staleDaily,1);
  assert.equal(r.endOfDay.maximumObservedDaily.ETF.length,0);
});

test('EOD distinguishes final daily performance from largest sampled daily rise and excludes other lists/days', () => {
  const close=Date.parse('2026-12-09T22:00:00Z');
  const at=(time,last,extra={})=>snapshot([instrument(1,{daily:daily(id(1),last,'100',time),observations:[]})],time,extra);
  const current=at(close,'103'), opening=at(close-10*60*minute,'102'), peak=at(close-3*60*minute,'110');
  const yesterday=at(close-24*60*minute,'150');
  const otherList=at(close-60*minute,'200'); otherList.favoritesSource.listId='unrelated-list';
  const r=buildFavoritesReport({snapshot:current,history:[opening,peak,yesterday,otherList]});
  assert.equal(r.endOfDay.finalDaily.ETF[0].observedDailyPct,3);
  assert.equal(r.endOfDay.maximumObservedDaily.ETF[0].observedDailyPct,10);
  assert.equal(r.endOfDay.maximumObservedDaily.ETF[0].peakAt,peak.capturedAt);
  assert.equal(r.endOfDay.maximumObservedDaily.ETF[0].observationCount,3);
  assert.equal(r.endOfDay.coverage.completeDayCoverage,false);
  assert.match(r.endOfDay.disclaimer,/non massimo assoluto/);
  const later=buildFavoritesReport({snapshot:{...current,capturedAt:close+3*minute,
    favoritesSource:{...current.favoritesSource,checkedAt:close+3*minute}},history:[opening,peak,current]});
  assert.equal(later.endOfDay.finalDaily.ETF.length,0);
  assert.equal(later.endOfDay.maximumObservedDaily.ETF[0].observedDailyPct,10);
  assert.equal(later.endOfDay.coverage.unavailableFreshFinal,1);
});

test('EOD remembers former qualifying favorites, but never instruments that were not qualifying favorites', () => {
  const old=snapshot([instrument(1,{daily:daily(id(1),'108','100',now-30*minute)}),
    instrument(2,{daily:daily(id(2),'199','100',now-30*minute)})],now-30*minute);
  old.favoritesSource.items=[id(1)];
  const current=snapshot([instrument(1,{daily:daily(id(1),'100')}),instrument(2,{daily:daily(id(2),'199')})]);
  current.favoritesSource.items=[];
  const r=buildFavoritesReport({snapshot:current,history:[old]});
  assert.equal(r.endOfDay.maximumObservedDaily.ETF[0].isin,id(1));
  assert.equal(r.endOfDay.maximumObservedDaily.ETF.length,1);
  assert.equal(r.endOfDay.maximumObservedDaily.ETF[0].latestObservedDailyPct,0);
});

test('EOD blocks reference-close/venue/currency changes instead of mixing incomparable day series', () => {
  for(const changed of [{previousClose:'101',valuePct:(110/101-1)*100},{exchange:'LSX'},{currency:'USD'}]) {
    const old=snapshot([instrument(1,{daily:daily(id(1),'110','100',now-30*minute,changed)})],now-30*minute);
    const r=buildFavoritesReport({snapshot:snapshot(),history:[old]});
    assert.equal(r.endOfDay.maximumObservedDaily.ETF.length,0); assert.equal(r.endOfDay.coverage.conflictingSeries,1);
  }
});

test('snapshot time is immutable: data received after capture cannot enter a current report or update plan', () => {
  const s=snapshot([instrument(1,{daily:daily(id(1),'102','100',now+1)})]);
  const r=buildFavoritesReport({snapshot:s,asOf:now+1000});
  assert.equal(r.rankings.ETF.length,0); assert.equal(r.coverage.missingDaily,1);
  s.favoritesSource.items=[];
  assert.equal(planFavoritesUpdate({snapshot:s,asOf:now+1000}).add.length,0);
});

test('all output is JSON serializable and deterministic, and input is unchanged', () => {
  const s=snapshot(), before=JSON.stringify(s), a=buildFavoritesReport({snapshot:s}), b=buildFavoritesReport({snapshot:s});
  assert.deepEqual(a,b); assert.deepEqual(JSON.parse(JSON.stringify(a)),a); assert.equal(JSON.stringify(s),before);
});

test('catalog additions have no historical500 cap or leveraged/type-specific exclusion', () => {
  const rows=Array.from({length:1201},(_,i)=>instrument(i+1,{assetClass:i%2?'stock':'ETF',leverage:3}));
  rows.push(instrument(9999,{assetClass:'crypto'}));
  const s=snapshot(rows); s.favoritesSource.items=[];
  const p=planFavoritesUpdate({snapshot:s});
  assert.equal(p.add.length,1202); assert.equal(p.coverage.catalogRows,1202);
  assert.ok(p.add.some(x=>x.isin===id(9999)));
});

test('500 favorites across60 minute snapshots are indexed once and retain complete observed coverage', t => {
  const make=at=>snapshot(Array.from({length:500},(_,i)=>instrument(i+1,{daily:daily(id(i+1),'102','100',at),observations:[]})),at);
  const history=Array.from({length:60},(_,i)=>make(now-(60-i)*minute));
  const start=performance.now(), r=buildFavoritesReport({snapshot:make(now),history}), elapsed=performance.now()-start;
  assert.equal(r.coverage.comparable30m,500); assert.equal(r.coverage.missing30m,0);
  assert.equal(r.endOfDay.coverage.qualifiedInstruments,500);
  assert.equal(r.endOfDay.maximumObservedDaily.ETF[0].observationCount,61);
  t.diagnostic(`500 favorites x60 history snapshots: ${elapsed.toFixed(1)} ms`);
});
