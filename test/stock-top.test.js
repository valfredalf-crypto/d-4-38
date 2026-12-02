import test from 'node:test';
import assert from 'node:assert/strict';
import { STOCK_TOP, STOCK_TOP_MIN, STOCK_TOP_MISS, stockTop, stockTopChecks, stockTopFill, art } from '../public/js/stock-top.js';

// Azione che supera tutti i criteri
const GOOD = { ev1: 25, ev2: 50, ev3: 80, ev5: 150, growth: 0.06, eff3: 0.16, eff5: 0.29, vol1: 0.23, vol3: 0.21, volM: 0.17, penny: false };

test('azioni selezionate: dieci criteri, tutti da superare insieme', () => {
  const full = stockTop(GOOD);
  assert.deepEqual([full.pass, full.passed, full.total], [true, 10, 10]);
  assert.deepEqual(stockTopChecks(GOOD).map((c) => c.key), ['ev1', 'ev2', 'ev3', 'ev5', 'growth', 'eff3', 'eff5', 'vol1', 'vol3', 'volM']);
  assert.ok(full.checks.every((c) => c.ok && c.label && c.tag && c.val));
  const fail = (o, key) => {
    const x = stockTop({ ...GOOD, ...o });
    assert.equal(x.pass, false, key);
    assert.deepEqual(x.checks.filter((c) => !c.ok).map((c) => c.key), [key]);
  };
  // guadagno efficiente ÷ volatilità: deve essere alto a ogni orizzonte, non solo a 5 anni
  fail({ ev1: STOCK_TOP.ev1 - 1 }, 'ev1');
  fail({ ev2: -5 }, 'ev2');
  fail({ ev3: STOCK_TOP.ev3 - 1 }, 'ev3');
  fail({ ev5: STOCK_TOP.ev5 - 1 }, 'ev5');
  fail({ growth: 0.01 }, 'growth');
  fail({ eff3: STOCK_TOP.eff3 - 0.001 }, 'eff3');
  fail({ eff5: STOCK_TOP.eff5 - 0.001 }, 'eff5');
  // volatilità: bassa o moderata su tutti i periodi
  fail({ vol1: STOCK_TOP.vol + 0.01 }, 'vol1');
  fail({ vol3: 0.45 }, 'vol3');
  fail({ volM: 0.31 }, 'volM');
  // esattamente alla soglia: passa
  assert.equal(stockTop({ ...GOOD, ev1: STOCK_TOP.ev1, ev2: STOCK_TOP.ev2, ev3: STOCK_TOP.ev3, ev5: STOCK_TOP.ev5, growth: STOCK_TOP.growth, eff3: STOCK_TOP.eff3, eff5: STOCK_TOP.eff5, vol1: STOCK_TOP.vol, vol3: STOCK_TOP.vol, volM: STOCK_TOP.vol }).pass, true);
  assert.equal(stockTop(null), null);
});

test('azioni selezionate: un dato mancante non supera il criterio (nessun vantaggio a chi ha poco storico)', () => {
  // meno di 3 anni di storico: la volatilità a 3 anni non c'è, e null non vale come «zero»
  const young = stockTop({ ...GOOD, vol3: null });
  assert.equal(young.pass, false);
  assert.deepEqual(young.checks.filter((c) => !c.ok).map((c) => c.key), ['vol3']);
  assert.equal(stockTop({ ...GOOD, vol3: undefined }).pass, false);
  assert.equal(stockTop({ ...GOOD, ev2: null }).pass, false);
  assert.equal(stockTop({ ...GOOD, growth: NaN }).pass, false);
  // titoli a centesimi: mai, anche con tutti i criteri superati
  assert.equal(stockTop({ ...GOOD, penny: true }).pass, false);
});

test('azioni selezionate: prima chi supera più criteri, a parità il rapporto efficiente ÷ volatilità a 5 anni', () => {
  const a = stockTop(GOOD);
  const b = stockTop({ ...GOOD, ev5: 300 });
  const c = stockTop({ ...GOOD, growth: 0, ev5: 900 });
  assert.ok(b.score > a.score && a.score > c.score);
});

test('azioni selezionate: con meno di 5 che superano tutto, l’elenco si completa con chi manca al massimo due criteri', () => {
  assert.deepEqual([STOCK_TOP_MIN, STOCK_TOP_MISS], [5, 2]);
  const it = (symbol, o = {}) => ({ symbol, x: stockTop({ ...GOOD, ...o }) });
  const full = [it('A'), it('B'), it('C')];
  const near1 = it('N1', { growth: 0 });
  const near1b = it('N1b', { growth: 0, ev5: 400 });
  const near2 = it('N2', { growth: 0, vol3: null });
  const far = it('F', { growth: 0, vol3: null, eff3: 0 });
  const penny = it('P', { growth: 0, penny: true });
  assert.deepEqual([...stockTopFill([...full, near2, near1, far, penny, near1b])].sort(), ['N1', 'N1b']);
  assert.deepEqual([...stockTopFill([it('A'), near2, far])], ['N2']);
  assert.equal(stockTopFill([...full, it('D'), it('E'), near1]).size, 0);
  assert.equal(stockTopFill(null).size, 0);
});

test('testi: percentuali con l’articolo giusto', () => {
  assert.deepEqual([0.005, 0.015, 0.025, 0.065, 0.03, 0.08, 0.15, 0.3, 0.11].map(art), ['lo 0,5%', 'l’1,5%', 'il 2,5%', 'il 6,5%', 'il 3%', 'l’8%', 'il 15%', 'il 30%', 'l’11%']);
});
