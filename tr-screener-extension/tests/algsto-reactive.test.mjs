import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import model from '../algsto/algsto-model.cjs';

const content = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const ui = content.slice(content.indexOf('  // Algsto screener views.'), content.indexOf('  const cryptoCacheReady'));
const ingress = content.slice(content.indexOf('  async function pgCaptureExecutable'), content.indexOf('  const pgSelectedH'));
const start = Date.UTC(2026, 11, 9, 14);
const assets = {
  stock: ['US0378331005', 'US02079K3059'],
  etf: ['IE00B4L5Y983', 'IE00B3XXRP09']
};

function historicalFit(isin, kind) {
  const bars = [];
  for (let day = 580; day >= 1; day--) {
    const t = start - day * 86400000;
    if ([0, 6].includes(new Date(t).getUTCDay())) continue;
    bars.push({ t, close: 100 - day * 0.006 + 0.5 * Math.sin(day / 7) });
  }
  const prepared = model.prepare({ isin, bars, currency: 'EUR', cadence: 'daily',
    priceBasis: 'split_adjusted_price', dividendCoverage: 'unknown' });
  const result = model.fit(prepared, '1w', { asOf: bars.at(-1).t, assetType: kind });
  assert.equal(result.status, 'available');
  return result;
}

function element() {
  return {
    children: [], dataset: {}, style: {}, isConnected: true,
    appendChild(child) { this.children.push(child); child.parentElement = this; },
    setAttribute(key, value) { this[key] = value; }
  };
}

function fixture(kind) {
  let now = start;
  const timeouts = new Map(), calls = [];
  let timerId = 0;
  const ids = assets[kind];
  const rows = Object.fromEntries(ids.map((isin, i) => [isin, { name: ['A', 'B'][i], kind,
    fits: { '1w': historicalFit(isin, kind) } }]));
  const controls = Object.fromEntries(['prev','next','page','priceHeading','timeHeading','sort',
    'status','basisNote','body','empty'].map(name => [name, element()]));
  controls.sort.parentElement = element();
  const quotes = new Map();
  class Clock extends Date { static now() { return now; } }
  const api = runInNewContext(ingress + ui + `
    ({ rank:algRank, fresh:algLiveQuotes, schedule:(id)=>algScheduleRanking(id),
       capture:pgCaptureExecutable, activate:(a,c)=>{algActive=a;algControls=c;} })
  `, {
    ALGSTO_SEED: { rows }, ALGSTO_ENGINE: { ...model,
      price(fit, options) { calls.push(fit.isin); return model.price(fit, options); }
    },
    pgExecutableQuotes: quotes, pgQuoteMetadata: new Map(), pgQueueRanks() {}, captureDailyTicker() {},
    cryptoResponseExchange: (ticker, venue) => ticker.exchangeId === venue,
    cryptoCurrencyEvidence: fields => ({ currency: fields.find(([,value]) => value?.currency)?.[1].currency }),
    SN0: () => 100, PG_CAP: 5000, PG_EXECUTABLE_MAX_AGE: 120000, marketOpen: () => true,
    el: element, Date: Clock, Intl, Map, Set, performance: { now: () => 0 },
    document: { hidden: false, addEventListener() {} }, window: {}, addEventListener() {}, setInterval() {},
    setTimeout(cb, delay) { const id = ++timerId; timeouts.set(id, { cb, due: now + delay }); return id; },
    clearTimeout(id) { timeouts.delete(id); }
  });
  const state = { kind, h:'1w', mode:'live', basis:'price', onlyRanked:false, search:'', order:'desc',
    page:0, pageRows:[], matches:[], ordered:[], rows:[], ranks:new Map(), results:new Map(), byId:new Map(),
    cache:new Map(), catalogRevision:-1, displayRevision:0, seq:0, widget:element(), group:element() };
  api.activate(state, controls);
  function put(id, bid, ask, stamp = start) {
    quotes.set(id, { bid, ask, bidAt:stamp, askAt:stamp, exchange:'LSX', bidCurrency:'EUR', askCurrency:'EUR' });
  }
  async function advance(ms) {
    const until = now + ms;
    while (true) {
      const first = [...timeouts.entries()].sort((a,b) => a[1].due - b[1].due)[0];
      if (!first || first[1].due > until) break;
      now = first[1].due;
      timeouts.delete(first[0]);
      await first[1].cb();
    }
    now = until;
  }
  function displayedIds() { return controls.body.children.map(tr => tr.dataset.algIsin); }
  function net(id) { return state.results.get(id)?.z?.meanNetEUR; }
  return { api, calls, state, quotes, ids, put, displayedIds, net, advance, controls, pending:() => timeouts.size, now:() => now };
}

for (const kind of Object.keys(assets)) {
  test(kind + ' aggiornamento senza cambio di oggetto o timestamp e rendering a ogni riordino', async () => {
    const f = fixture(kind), [first, second] = f.ids;
    f.put(first, 99.99, 100); f.put(second, 99.90, 100);
    await f.api.rank(f.state, f.now());
    assert.deepEqual(f.displayedIds(), [first, second]);
    const oldNet = f.net(first), other = f.state.results.get(second);
    const original = f.quotes.get(first);
    // The streamer can change a quote in place; timestamp and object identity remain equal.
    original.ask = 102;
    const queued = f.pending();
    f.api.schedule(first); f.api.schedule(first); f.api.schedule(first);
    assert.equal(f.pending(), queued + 1);
    await f.advance(100);
    assert.deepEqual(f.displayedIds(), [first, second]);
    assert.deepEqual([...f.calls].sort(), [...f.ids].sort());
    await f.advance(101);
    assert.deepEqual(f.displayedIds(), [second, first]);
    assert.ok(f.net(first) < oldNet);
    assert.equal(f.quotes.get(first), original);
    assert.equal(f.state.results.get(second), other);
    assert.equal(f.calls.filter(id => id === second).length, 1);
    assert.equal(f.calls.filter(id => id === first).length, 2);
    // Tighten the spread by moving only the bid. This reverses the order again.
    original.bid = 101.999;
    f.api.schedule(first); await f.advance(201);
    assert.deepEqual(f.displayedIds(), [first, second]);
    assert.equal(f.calls.filter(id => id === second).length, 1);
    assert.equal(f.calls.filter(id => id === first).length, 3);
    await f.api.rank(f.state, f.now());
    assert.equal(f.calls.length, 4);
  });

  test(kind + ' ticker ricevuto aggiorna il DOM e le quotazioni future o scadute escono', async () => {
    const f = fixture(kind), [first, second] = f.ids;
    f.put(first, 99.99, 100); f.put(second, 99.90, 100);
    await f.api.rank(f.state, f.now());
    assert.deepEqual(f.displayedIds(), [first, second]);
    await f.api.capture(first, { exchangeId:'LSX', currency:'EUR',
      bid: { price:99.99, time:f.now(), currency:'EUR' },
      ask: { price:102, time:f.now(), currency:'EUR' } }, 'LSX', f.now());
    // Simulates only ticker delivery and elapsed debounce time; no periodic ranking call.
    await f.advance(201);
    assert.deepEqual(f.displayedIds(), [second, first]);
    assert.equal(f.controls.body.children[1].children[3].textContent, '102 €');
    const future = f.now() + 40000;
    f.put(first, 99.90, 100, future);
    await f.api.rank(f.state, f.now());
    assert.ok(!f.state.ranks.has(first));
    assert.deepEqual([...f.api.fresh(f.state, f.now()).keys()], [second]);
    const futureRow = f.controls.body.children.find(tr => tr.dataset.algIsin === first);
    assert.equal(futureRow.children[3].textContent, 'n.d.');
    assert.equal(futureRow.children[4].textContent, 'n.d.');
    await f.advance(40000);
    await f.api.rank(f.state, f.now());
    assert.ok(f.state.ranks.has(first));
    await f.advance(120001);
    assert.equal(f.state.ranks.size, 0);
    assert.equal(f.api.fresh(f.state, f.now()).size, 0);
    assert.ok(f.controls.body.children.every(tr => [3,4,7].every(col => tr.children[col].textContent === 'n.d.')));
  });
}
