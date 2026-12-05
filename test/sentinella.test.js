import test from 'node:test';
import assert from 'node:assert/strict';
import { lsIdOf, overlay, fastList, hotQueue, FAST_MAX } from '../lib/sentinella.js';

test('strumenti con segnale di acquisto: ETF e azioni alternati, senza doppioni, entro il tetto', () => {
  assert.deepEqual(fastList(['e1', 'e2', 'e3'], ['s1'], 3), ['e1', 's1', 'e2']);
  assert.deepEqual(fastList(['a', 'a'], ['a', 'b']), ['a', 'b']);
  assert.deepEqual(fastList([], []), []);
  const many = (p) => Array.from({ length: 50 }, (_, k) => `${p}${k}`);
  assert.equal(fastList(many('e'), many('s')).length, FAST_MAX);
});

test('ordine di rilettura: prima i rapidi oltre 3 minuti e mezzo, poi gli altri oltre 15, dai letti da più tempo', () => {
  const min = 60e3;
  const age = { a: 5 * min, b: 2 * min, c: 20 * min, d: 10 * min, e: 30 * min, f: 9e12 };
  const every = { fastEvery: 3.5 * min, hotEvery: 15 * min };
  // f mai letto e a del giro prima: subito; b letto 2 minuti fa: aspetta; d non è rapido e ha meno di 15 minuti: aspetta
  assert.deepEqual(hotQueue(['a', 'b', 'f'], ['a', 'c', 'd', 'e', 'b'], (s) => age[s], every), ['f', 'a', 'e', 'c']);
  // senza rapidi (borsa chiusa) resta il comportamento di prima
  assert.deepEqual(hotQueue([], ['a', 'c', 'd', 'e'], (s) => age[s], every), ['e', 'c']);
  // le letture richieste per giro non superano mai rapidi + altri scaduti: nessun simbolo due volte
  const q = hotQueue(['a', 'c'], ['c', 'a', 'e'], (s) => age[s], every);
  assert.equal(new Set(q).size, q.length);
});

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
  const day = new Date(now).toISOString().slice(0, 10);
  const u = overlay(v, q, { liveAt: now - 6e5, day });
  assert.deepEqual([u.price, u.day, u.hY], [110, 0.1, null]);
  assert.ok(Math.abs(u.hW - 0.21) < 1e-9);
  assert.equal(overlay(v, q, { liveAt: now, day }), v); // più vecchia dei dati pubblicati
  assert.equal(overlay(v, q, { liveAt: now, day, force: true }).day, 0.1); // verificata su LS: vale comunque (borsa chiusa)
  assert.equal(overlay(v, q, { liveAt: 0, day: '2026-12-03' }), v); // scambio di un'altra seduta
  assert.equal(overlay(v, { ...q, value: { ...q.value, marketTime: now / 1000 - 86400 } }, { liveAt: now - 6e5, day }), v); // scambio di ieri
  assert.equal(overlay(v, { ...q, value: { ...q.value, price: 300 } }, { liveAt: now - 6e5, day, force: true }), v); // base diversa
  assert.equal(overlay(v, null, { day }), v);
});
