import test from 'node:test';
import assert from 'node:assert/strict';
import { lsIdOf, overlay } from '../lib/sentinella.js';

test('identificativo LS dal simbolo, dal simbolo del prezzo o dall’ISIN', () => {
  assert.equal(lsIdOf({ symbol: 'LS:12' }), '12');
  assert.equal(lsIdOf({ symbol: 'EUNL.DE', priceSymbol: 'LS:34' }), '34');
  assert.equal(lsIdOf({ symbol: 'AAPL', isin: 'US' }, { US: 56 }), '56');
  assert.equal(lsIdOf({ symbol: 'AAPL', isin: 'US' }), null);
});

test('la quotazione appena raccolta aggiorna prezzo, variazione di oggi e variazioni passate', () => {
  const now = Date.parse('2026-12-04T11:00:00Z');
  const v = { price: 100, day: 0, hW: 0.1, hW2: 0.1, hM: 0.2, hM3: 0.3, hY: null };
  const q = { at: now - 1000, value: { price: 110, changePct: 0.1, marketTime: now / 1000 - 60 } };
  const u = overlay(v, q, now - 6e5, now);
  assert.deepEqual([u.price, u.day, u.hY], [110, 0.1, null]);
  assert.ok(Math.abs(u.hW - 0.21) < 1e-9);
  assert.equal(overlay(v, q, now, now), v); // più vecchia dei dati pubblicati
  assert.equal(overlay(v, { ...q, value: { ...q.value, marketTime: now / 1000 - 86400 } }, now - 6e5, now), v); // scambio di ieri
  assert.equal(overlay(v, { ...q, value: { ...q.value, price: 300 } }, now - 6e5, now), v); // base diversa
  assert.equal(overlay(v, null, 0, now), v);
});
