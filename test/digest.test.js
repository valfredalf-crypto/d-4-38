import test from 'node:test';
import assert from 'node:assert/strict';
import { DIGEST_N, DIGEST_MS, DIGEST_SECTIONS, rankDigest, digestAlerts } from '../public/js/digest.js';

const it = (symbol, gain, buy = true, extra = {}) => ({ symbol, isin: 'XX' + symbol, name: 'Nome ' + symbol, gain, p: 0.7, buy, ...extra });

test('riepilogo: 5 migliori (solo con controlli superati e guadagno positivo) e 5 peggiori', () => {
  assert.equal(DIGEST_N, 5);
  assert.equal(DIGEST_MS, 15 * 60e3);
  assert.deepEqual(DIGEST_SECTIONS.map((s) => s.key), ['stock', 'etf', 'etfShort', 'lev']);
  const items = [it('A', 0.5), it('B', 0.4), it('C', 0.3), it('D', 0.2), it('E', 0.1), it('F', 0.05), it('G', 0.9, false), it('H', -0.2, false), it('I', -0.5, false), it('J', null), it('K', -0.1, true)];
  const { best, worst } = rankDigest(items);
  assert.deepEqual(best.map((x) => x.symbol), ['A', 'B', 'C', 'D', 'E']);
  assert.deepEqual(worst.map((x) => x.symbol), ['I', 'H', 'K', 'F', 'G']);
});

test('riepilogo: nessun doppione tra migliori e peggiori, elenchi corti ammessi', () => {
  const { best, worst } = rankDigest([it('A', 0.3), it('B', 0.2)]);
  assert.deepEqual(best.map((x) => x.symbol), ['A', 'B']);
  assert.deepEqual(worst, []);
  assert.deepEqual(rankDigest(null), { best: [], worst: [] });
  assert.deepEqual(rankDigest([it('A', -0.1, true)]).best, []);
});

test('riepilogo: una notifica per sezione, chiave per fascia di 15 minuti', () => {
  const now = new Date(2026, 10, 30, 10, 7).getTime();
  const sec = [{ key: 'stock', label: 'Azioni', gainLabel: 'a 5 anni', best: [it('A', 0.34)], worst: [it('Z', -0.2, false)] }];
  const [a] = digestAlerts(sec, now);
  assert.equal(a.level, 'digest');
  assert.ok(a.title.includes('Azioni: 5 migliori e 5 peggiori'));
  assert.ok(a.text.includes('+34,0%') && a.text.includes('−20,0%') && a.text.includes('non raccomandazioni'));
  assert.equal(digestAlerts(sec, now + 60e3)[0].key, a.key); // stessa fascia
  assert.notEqual(digestAlerts(sec, now + DIGEST_MS)[0].key, a.key); // fascia successiva
  assert.deepEqual(digestAlerts(null), []);
});
