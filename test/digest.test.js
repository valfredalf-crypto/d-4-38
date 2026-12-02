import test from 'node:test';
import assert from 'node:assert/strict';
import { DIGEST_N, DIGEST_MS, DIGEST_SECTIONS, rankTop, digestAlerts } from '../public/js/digest.js';

const it = (symbol, gain, include = true, score = 90) => ({ symbol, isin: 'XX' + symbol, name: 'Nome ' + symbol, gain, p: 0.7, score, include });

test('riepilogo: cinque sezioni, primi 5 ciascuna', () => {
  assert.equal(DIGEST_N, 5);
  assert.equal(DIGEST_MS, 15 * 60e3);
  assert.deepEqual(DIGEST_SECTIONS.map((s) => s.key), ['vmBuyStock', 'vmBuyEtf', 'vmSellStock', 'vmSellEtf', 'vmBuyShort', 'vmSellShort', 'vmBest', 'solidStock', 'solidEtf', 'solidSell']);
});

test('riepilogo di «Solidi e in crescita»: azioni, ETF e da vendere, mostrati nella sezione', () => {
  const solid = DIGEST_SECTIONS.filter((s) => s.key.startsWith('solid'));
  assert.deepEqual(solid.map((s) => [s.side, s.showIn]), [['buy', 'solid'], ['buy', 'solid'], ['sell', 'solid']]);
  const now = new Date(2026, 11, 2, 9, 31).getTime();
  // da comprare: netto più probabile a 5 anni più alto; da vendere: calo previsto più forte (punteggio = −netto a 30 giorni)
  const buy = rankTop([it('A', 0.31), it('B', 0.62), it('C', 0.44)], 'buy');
  const sell = rankTop([it('X', -0.01, true, 0.01), it('Y', -0.04, true, 0.04)], 'sell');
  const out = digestAlerts([{ ...solid[0], top: buy }, { ...solid[2], top: sell }], now);
  assert.ok(out[0].title.startsWith('Solidi e in crescita: azioni da comprare: primi 5') && out[0].text.includes('1. Nome B +62,0%') && out[0].text.includes('a 5 anni'));
  assert.ok(out[1].text.includes('1. Nome Y −4,0%') && out[1].text.includes('a 30 giorni'));
  assert.deepEqual(out.map((a) => [a.icon, a.showIn]), [['🟢', 'solid'], ['🔴', 'solid']]);
});

test('acquisto: solo chi supera i controlli e ha guadagno positivo, dal più alto', () => {
  const items = [it('A', 0.5), it('B', 0.4), it('C', 0.3), it('D', 0.2), it('E', 0.1), it('F', 0.05), it('G', 0.9, false), it('H', -0.2), it('J', null)];
  assert.deepEqual(rankTop(items, 'buy').map((x) => x.symbol), ['A', 'B', 'C', 'D', 'E']);
  assert.deepEqual(rankTop([it('A', 0.3), it('B', 0.3, true, 95)], 'buy').map((x) => x.symbol), ['B', 'A']); // parità: aderenza
  // aderenza di almeno l'85% davanti, anche con guadagno più basso
  assert.deepEqual(rankTop([{ ...it('A', 0.9), pct: 0.7 }, { ...it('B', 0.2), pct: 0.9 }, { ...it('C', 0.3), pct: 0.85 }], 'buy').map((x) => x.symbol), ['C', 'B', 'A']);
  assert.deepEqual(rankTop(null), []);
});

test('vendita: segnali più forti per primi, a parità previsione peggiore', () => {
  const items = [it('A', -0.1, true, 120), it('B', -0.4, true, 100), it('C', -0.2, true, 100), it('D', -0.9, false, 200)];
  assert.deepEqual(rankTop(items, 'sell').map((x) => x.symbol), ['A', 'B', 'C']);
});

test('riepilogo: una notifica per sezione, chiave per fascia di 15 minuti', () => {
  const now = new Date(2026, 11, 1, 10, 7).getTime();
  const sec = [{ key: 'vmBuyStock', label: 'Azioni da comprare', side: 'buy', gainLabel: 'a 5 anni', top: [it('A', 0.34)] }, { key: 'vmSellEtf', label: 'ETF da vendere', side: 'sell', gainLabel: 'a 5 anni', top: [] }];
  const [a, b] = digestAlerts(sec, now);
  assert.equal(a.level, 'digest');
  assert.ok(a.title.includes('Azioni da comprare: primi 5') && a.text.includes('1. Nome A +34,0%') && a.text.includes('non raccomandazioni'));
  assert.equal(a.icon, '🟢');
  assert.equal(a.showIn, 'vmBuyStock');
  assert.equal(digestAlerts([{ key: 'vmSellShort', label: 'x', side: 'sell', gainLabel: 'a 90 giorni', showIn: 'vmBuyShort', top: [] }], now)[0].showIn, 'vmBuyShort');
  assert.equal(b.icon, '🔴');
  assert.ok(b.text.includes('nessuno strumento supera ora i controlli'));
  assert.equal(digestAlerts(sec, now + 60e3)[0].key, a.key);
  assert.notEqual(digestAlerts(sec, now + DIGEST_MS)[0].key, a.key);
  assert.deepEqual(digestAlerts(null), []);
});

test('acquisto: chi completa l’elenco (crescita moderata) viene dopo chi supera i controlli di ingresso', () => {
  const list = [{ ...it('M', 0.9), pct: 1, later: true }, { ...it('A', 0.1), pct: 0.62 }, { ...it('B', 0.2), pct: 0.62 }];
  assert.deepEqual(rankTop(list, 'buy').map((x) => x.symbol), ['B', 'A', 'M']);
});
