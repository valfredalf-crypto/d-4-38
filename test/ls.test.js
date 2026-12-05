import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSeries, isLsSymbol, lsSymbol } from '../lib/ls.js';
import { lsTotalReturn } from '../lib/snapshot.js';

const WEEK = 7 * 86400;
// Serie settimanale tipo Yahoo (domenica 23:00 UTC = lunedì 00:00 CET) e tipo LS (lunedì 00:00 UTC)
const t0 = Date.UTC(2024, 0, 7, 23) / 1000; // domenica 7/1/2024 23:00 UTC
function series(n, f, offset = 0) {
  const timestamps = [];
  const closesEur = [];
  for (let k = 0; k < n; k++) {
    timestamps.push(t0 + offset + k * WEEK);
    closesEur.push(f(k));
  }
  return { timestamps, closesEur };
}
const wave = (k) => 100 * Math.exp(0.002 * k + 0.04 * Math.sin(k * 1.7) + 0.03 * Math.cos(k * 0.9));

test('LS: simboli', () => {
  assert.equal(lsSymbol(44039), 'LS:44039');
  assert.ok(isLsSymbol('LS:44039'));
  assert.ok(!isLsSymbol('EUNL.DE'));
  assert.ok(!isLsSymbol('LS:abc'));
});

test('LS: stessa quotazione → ok', () => {
  const a = series(104, wave);
  const ls = series(104, (k) => wave(k) * 1.003, 3600);
  const c = compareSeries(a, ls);
  assert.equal(c.ok, true);
  assert.ok(c.corr > 0.99);
  assert.ok(Math.abs(c.level - 1.003) < 1e-3);
});

test('LS: livello diverso (>5%) → da sostituire', () => {
  const a = series(104, wave);
  const ls = series(104, (k) => wave(k) * 1.3, 3600);
  assert.equal(compareSeries(a, ls).ok, false);
});

test('LS: andamento scorrelato (borsa illiquida) → da sostituire', () => {
  const a = series(104, wave);
  const ls = series(104, (k) => 100 * Math.exp(0.05 * Math.sin(k * 2.9 + 1) + 0.04 * Math.cos(k * 0.37)), 3600);
  const c = compareSeries(a, ls);
  assert.equal(c.ok, false);
  assert.ok(c.corr < 0.8);
});

test('LS: storico troppo corto → nessun giudizio', () => {
  assert.equal(compareSeries(series(5, wave), series(5, wave, 3600)).ok, null);
});

test('LS: rendimento totale con dividendo solo per i simboli LS', () => {
  const h = series(53, () => 100);
  const f = { dividendYield: 0.04 };
  const adj = lsTotalReturn({ symbol: 'LS:1' }, h, f);
  assert.equal(adj.closesEur.at(-1), 100);
  assert.ok(Math.abs(adj.closesEur[0] - 100 / 1.04) < 0.05); // un anno prima: prezzo scontato del dividendo
  assert.equal(lsTotalReturn({ symbol: 'EUNL.DE' }, h, f), h); // Yahoo: già aggiustato
  assert.equal(lsTotalReturn({ symbol: 'LS:1' }, h, { dividendYield: 0 }), h);
  assert.equal(lsTotalReturn({ symbol: 'LS:1' }, h, null), h);
});

test('borsa chiusa: punti della seduta, validità della quotazione raccolta e chiusura ricostruita', async () => {
  const { sessionPoints, staleQuoteMs, closeFromHistory, lsMarketOpen } = await import('../lib/ls.js');
  const at = (x) => Date.parse(x);
  const sat = at('2026-12-05T11:30:00Z');
  // sabato: valgono solo i punti di venerdì; i punti fermi del sabato si scartano
  const pts = [[at('2026-12-04T21:59:00Z'), 7.14], [at('2026-12-05T09:57:00Z'), 7.142], [at('2026-12-05T11:27:00Z'), 7.142]];
  assert.deepEqual(sessionPoints(pts, sat).map((p) => p[1]), [7.14]);
  assert.deepEqual(sessionPoints(pts.slice(1), sat), []);
  assert.equal(sessionPoints(pts, at('2026-12-04T12:00:00Z')).length, 1);
  assert.deepEqual([lsMarketOpen(at('2026-12-04T12:00:00Z')), lsMarketOpen(at('2026-12-04T22:30:00Z')), lsMarketOpen(sat), lsMarketOpen(at('2026-12-07T06:30:00Z'))], [true, false, false, true]);
  // a borsa chiusa resta valida la quotazione raccolta dalle 21:00 UTC di venerdì in poi
  assert.equal(staleQuoteMs(sat), sat - at('2026-12-04T21:00:00Z'));
  assert.equal(staleQuoteMs(at('2026-12-04T12:00:00Z')), 40 * 60e3);
  // chiusura di venerdì 7,142 (indicata da LS), giovedì 7,0585: +1,18%; il sabato e il venerdì stesso nello storico non contano
  const dTs = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'].map((d) => at(d + 'T22:00:00Z') / 1000);
  const c = closeFromHistory(7.142, dTs, [7.01, 7.0585, 7.142, 7.142], sat);
  assert.equal(c.price, 7.142);
  assert.equal(c.previousClose, 7.0585);
  assert.equal(new Date(c.marketTime * 1000).toISOString(), '2026-12-04T22:00:00.000Z');
  assert.equal(closeFromHistory(null, dTs, [7.01, 7.0585, 7.142, 7.142], sat), null);
  assert.equal(closeFromHistory(7.142, dTs.slice(2), [7.142, 7.142], sat), null);
});

test('borsa chiusa: vale solo la chiusura letta entro due ore o ricostruita dallo storico', async () => {
  const { trustedClose, lsLate } = await import('../lib/ls.js');
  const at = (x) => Date.parse(x);
  const sat = at('2026-12-05T11:30:00Z');
  const q = (read, trade, price = 10) => ({ at: at(read), value: { price, changePct: 0.01, marketTime: at(trade) / 1000 } });
  assert.equal(trustedClose(q('2026-12-04T21:40:00Z', '2026-12-04T21:39:00Z'), sat), true); // ultima ora della seduta
  assert.equal(trustedClose(q('2026-12-04T23:20:00Z', '2026-12-04T22:59:00Z'), sat), true); // entro due ore dalla chiusura
  assert.equal(trustedClose(q('2026-12-05T09:01:00Z', '2026-12-04T22:59:00Z'), sat), false); // riletta sabato: variazione azzerata
  assert.equal(trustedClose(q('2026-12-05T11:20:00Z', '2026-12-04T22:00:00Z'), sat), true); // ricostruita dallo storico
  assert.equal(trustedClose(q('2026-12-04T15:00:00Z', '2026-12-04T14:59:00Z'), sat), false); // metà seduta: non è la chiusura
  assert.equal(trustedClose(q('2026-12-05T11:20:00Z', '2026-12-05T10:30:00Z'), sat), false); // punti del sabato
  assert.equal(trustedClose(null, sat), false);
  assert.deepEqual([lsLate(at('2026-12-04T12:00:00Z')), lsLate(at('2026-12-04T23:00:00Z')), lsLate(at('2026-12-05T00:30:00Z')), lsLate(sat)], [false, false, true, true]);
});
