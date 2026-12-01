import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mulberry32 } from '../public/js/montecarlo.js';
import { analyze, DEFAULT_SETTINGS } from '../public/js/analyze.js';

test('fonte dei prezzi: gli ISIN della mappa prendono prezzi e storico da LS Exchange, il simbolo resta lo stesso', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsmap-'));
  const w = (name, obj) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, JSON.stringify(obj));
    return f;
  };
  process.env.UNIVERSE = w('universe.json', {
    meta: {},
    instruments: [
      { symbol: 'AAA.DE', isin: 'IE00AAAAAAA1', name: 'Core ETF', type: 'etf' },
      { symbol: 'BBB', isin: 'US0000000002', name: 'Azione senza LS', type: 'stock' },
      { symbol: 'BTC-EUR', isin: 'XC0000000003', name: 'Bitcoin', type: 'crypto' },
    ],
  });
  process.env.EXTRA_INSTRUMENTS = w('extra.json', []);
  process.env.IMPORTED = w('imported.json', [{ symbol: 'LS:77', isin: 'DE0000000007', name: 'Già su LS', type: 'stock', outlookSymbol: 'GGG.DE' }]);
  process.env.RADAR_INSTRUMENTS = w('radar.json', []);
  process.env.USER_INSTRUMENTS = path.join(dir, 'user.json');
  process.env.LS_MAP = w('ls-map.json', { IE00AAAAAAA1: 123, XC0000000003: 5, DE0000000007: 77 });
  const { listInstruments } = await import('../lib/store.js');
  const by = Object.fromEntries(listInstruments().map((i) => [i.symbol, i]));
  assert.equal(by['AAA.DE'].priceSymbol, 'LS:123');
  assert.equal(by.BBB.priceSymbol, undefined); // non in mappa: fonte attuale
  assert.equal(by['BTC-EUR'].priceSymbol, undefined); // le crypto non sono su LS Exchange
  assert.equal(by['LS:77'].priceSymbol, undefined); // già su LS con il proprio simbolo
});

test('previsione stabile: stesso ISIN e stessi dati → stesso risultato anche se cambia il simbolo della fonte dei prezzi', () => {
  const r = mulberry32(11);
  const closesEur = [50];
  const timestamps = [1_500_000_000];
  for (let i = 1; i < 521; i++) {
    closesEur.push(closesEur[i - 1] * Math.exp(0.0015 + (r() - 0.5) * 0.05));
    timestamps.push(1_500_000_000 + i * 7 * 86400);
  }
  const history = { timestamps, closesEur };
  const run = (symbol, isin) => analyze({ instrument: { symbol, isin, type: 'stock', name: 'Prova' }, history, benchmark: null }, DEFAULT_SETTINGS).sim;
  const a = run('PRV.DE', 'DE000PROVA01');
  const b = run('LS:4242', 'DE000PROVA01');
  assert.ok(a.ok && b.ok);
  assert.equal(a.netMedian, b.netMedian);
  assert.equal(a.maxLoss, b.maxLoss);
  assert.notEqual(a.netMedian, run('PRV.DE', 'DE000ALTRO02').netMedian); // un altro strumento ha i suoi scenari
});
