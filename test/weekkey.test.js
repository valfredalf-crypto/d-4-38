import test from 'node:test';
import assert from 'node:assert/strict';
import { weekKey, estimateBeta } from '../public/js/outlook.js';

const at = (iso) => Date.parse(iso) / 1000;

test('settimana di una barra: la stessa per tutte le fonti (Yahoo Europa, Tokyo, New York, LS Exchange)', () => {
  // settimana di lunedì 23 novembre 2026
  const same = [
    at('2026-11-22T23:00:00Z'), // Yahoo, borse europee: mezzanotte di lunedì a Berlino (domenica sera UTC)
    at('2026-11-22T22:00:00Z'), // idem con l'ora legale
    at('2026-11-22T15:00:00Z'), // Yahoo, Tokyo: mezzanotte di lunedì in Giappone
    at('2026-11-23T00:00:00Z'), // LS Exchange: lunedì 00:00 UTC
    at('2026-11-23T05:00:00Z'), // Yahoo, New York: mezzanotte di lunedì
    at('2026-11-25T16:30:00Z'), // ultima barra di LS: data dell'ultimo prezzo, a metà settimana
    at('2026-11-27T21:59:00Z'), // venerdì sera, ultima chiusura della settimana
  ];
  const k = weekKey(same[0]);
  for (const t of same) assert.equal(weekKey(t), k, new Date(t * 1000).toISOString());
  assert.equal(weekKey(at('2026-11-20T21:00:00Z')), k - 1); // venerdì prima
  assert.equal(weekKey(at('2026-11-29T23:00:00Z')), k + 1); // barra europea della settimana dopo
  assert.equal(weekKey(at('2026-11-30T00:00:00Z')), k + 1);
});

test('beta: stesso valore se il riferimento arriva da una fonte con le date spostate di qualche ora', () => {
  // mercato e strumento che lo segue con beta 1,5; lo strumento ha le date di LS Exchange (lunedì 00:00 UTC),
  // il riferimento quelle di Yahoo per le borse europee (domenica 23:00 UTC)
  const WEEK = 7 * 86400;
  const monday = at('2020-01-06T00:00:00Z');
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5);
  const tsLs = [];
  const tsYahoo = [];
  const mkt = [100];
  const stock = [50];
  for (let i = 0; i < 300; i++) {
    tsLs.push(monday + i * WEEK);
    tsYahoo.push(monday + i * WEEK - 3600);
    if (i) {
      const r = rnd() * 0.05;
      mkt.push(mkt[i - 1] * Math.exp(r));
      stock.push(stock[i - 1] * Math.exp(1.5 * r + rnd() * 0.004));
    }
  }
  const b = estimateBeta(tsLs, stock, tsYahoo, mkt);
  assert.ok(Math.abs(b.raw - 1.5) < 0.05, String(b.raw));
  // e resta lo stesso con le date identiche
  assert.ok(Math.abs(estimateBeta(tsLs, stock, tsLs, mkt).raw - b.raw) < 1e-9);
});
