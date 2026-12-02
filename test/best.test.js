import test from 'node:test';
import assert from 'node:assert/strict';
import { VM_SECTIONS, VM_BEST, vmBest, bestChecks, vmBuy } from '../public/js/vademecum.js';
import { DIGEST_SECTIONS, rankTop } from '../public/js/digest.js';

// Azione che supera tutti i controlli, del breve e del lungo periodo (senza crescita forte del prezzo: qui non serve)
const BEST = { type: 'stock', leveraged: false, penny: false, hW: 0.01, hW2: 0.01, hM: 0.02, hM3: 0.04, hY: 0.1, trend: 0.001, d7: 0.004, d30: 0.02, d90: 0.09, p30: 0.6, p90: 0.66, low90: -0.08, pm6Now: 0.08, pGain: 0.62, y1: 0.07, y3: 0.2, y5: 0.35, eff: 0.3, riskAdj: 0.1, asym: 0.7, growth: 0.12, analysts: 12, anWarn: false, mcap: 5e9, price: 40 };

test('azioni migliori: sezione del vademecum per le azioni, con i primi 5 nel riepilogo', () => {
  assert.deepEqual(VM_SECTIONS.vmBest, { type: 'stock', side: 'best', label: 'Azioni migliori: breve e lungo termine' });
  const d = DIGEST_SECTIONS.find((s) => s.key === 'vmBest');
  assert.deepEqual([d.side, d.gainLabel], ['buy', 'a 5 anni']);
  assert.equal(VM_BEST.pct, 0.7);
  assert.equal(vmBest({ ...BEST, type: 'etf' }), null);
  assert.equal(vmBest(null), null);
});

test('azioni migliori: controlli del breve e del lungo periodo insieme, senza doppioni', () => {
  const keys = bestChecks(BEST).map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of ['d7', 'd30', 'd90', 'p90', 'low90', 'dir', 'y1', 'y3', 'y5', 'eff', 'radj', 'asym', 'growth', 'an', 'mcap', 'price']) assert.ok(keys.includes(k), k);
  const full = vmBest(BEST);
  assert.deepEqual([full.include, full.passed, full.total, full.pct], [true, keys.length, keys.length, 1]);
  assert.ok(full.checks.every((c) => c.ok && c.label && c.tag));
  // non serve la crescita forte del prezzo chiesta in «Azioni da comprare»
  assert.equal(vmBuy(BEST).include, false);
});

test('azioni migliori: entra solo chi guadagna sia a breve sia a lungo, con aderenza alta', () => {
  const inc = (o) => vmBest({ ...BEST, ...o }).include;
  // breve periodo
  assert.equal(inc({ d30: -0.01 }), false);
  assert.equal(inc({ d90: 0 }), false);
  assert.equal(inc({ p90: 0.5 }), false);
  assert.equal(inc({ d90: 0.02, d7: -0.001 }), true); // positivo a 90 giorni anche sotto il 5%: resta, con aderenza più bassa
  // lungo periodo: netto alto a 1, 3 e 5 anni
  assert.equal(inc({ y1: -0.01 }), false);
  assert.equal(inc({ y3: 0.09 }), false); // serve oltre il 10% a 3 anni
  assert.equal(inc({ y5: 0.2 }), false); // serve oltre il 20% a 5 anni
  assert.equal(inc({ pm6Now: -0.02 }), false);
  assert.equal(inc({ pGain: 0.5 }), false);
  // niente leva né titoli a centesimi
  assert.equal(inc({ leveraged: true }), false);
  assert.equal(inc({ penny: true }), false);
  // aderenza sotto il 70%: fuori anche se i guadagni sono positivi
  const weak = vmBest({ ...BEST, d7: -0.01, d90: 0.03, p30: 0.5, low90: -0.3, eff: -0.1, riskAdj: -0.2, asym: 2, growth: -0.05, analysts: 1, mcap: 2e8 });
  assert.ok(weak.pct < VM_BEST.pct);
  assert.equal(weak.include, false);
});

test('azioni migliori: ordinate per aderenza, a parità per guadagno netto efficiente; nei primi 5 prima l’aderenza alta', () => {
  const a = vmBest(BEST);
  const b = vmBest({ ...BEST, analysts: 1 });
  const c = vmBest({ ...BEST, eff: 0.5 });
  assert.ok(a.score > b.score && c.score > a.score);
  const row = (symbol, x, gain) => ({ symbol, name: symbol, gain, pct: x.pct, score: x.score, include: x.include });
  assert.deepEqual(rankTop([row('B', b, 0.9), row('A', a, 0.3), row('C', c, 0.4)], 'buy').map((x) => x.symbol), ['B', 'C', 'A']); // tutte sopra l'85%: decide il guadagno
});
