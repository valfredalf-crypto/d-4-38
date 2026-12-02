import test from 'node:test';
import assert from 'node:assert/strict';
import { STOCK_TOP, STOCK_TOP_MIN, STOCK_TOP_MISS, stockTop, stockTopChecks, stockTopFill, stockTopMembers, art } from '../public/js/stock-top.js';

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

test('azioni selezionate: soglia doppia sulla crescita confermata (si entra al 3%, si esce sotto il 2%)', () => {
  assert.deepEqual([STOCK_TOP.growth, STOCK_TOP.growthKeep], [0.03, 0.02]);
  const mid = { ...GOOD, growth: 0.025 }; // tra le due soglie
  // non era in elenco: non entra
  const out = stockTop(mid);
  assert.deepEqual([out.pass, out.held, out.checks.filter((c) => !c.ok).map((c) => c.key)], [false, false, ['growth']]);
  // era in elenco: resta, segnalata come «già in elenco»
  const stay = stockTop(mid, STOCK_TOP, true);
  assert.deepEqual([stay.pass, stay.held, stay.passed], [true, true, 10]);
  assert.match(stay.checks.find((c) => c.key === 'growth').label, /già in elenco/);
  // esattamente alla soglia di uscita resta, appena sotto esce
  assert.equal(stockTop({ ...GOOD, growth: STOCK_TOP.growthKeep }, STOCK_TOP, true).pass, true);
  assert.equal(stockTop({ ...GOOD, growth: STOCK_TOP.growthKeep - 0.001 }, STOCK_TOP, true).pass, false);
  // sopra la soglia d’ingresso non cambia nulla: non è «tenuta»
  assert.deepEqual([stockTop(GOOD, STOCK_TOP, true).pass, stockTop(GOOD, STOCK_TOP, true).held], [true, false]);
  // la soglia di uscita vale solo per la crescita: gli altri criteri restano quelli
  assert.equal(stockTop({ ...mid, ev1: STOCK_TOP.ev1 - 1 }, STOCK_TOP, true).pass, false);
  assert.equal(stockTop({ ...mid, vol1: STOCK_TOP.vol + 0.01 }, STOCK_TOP, true).pass, false);
  // dato mancante e titoli a centesimi: mai, anche se erano in elenco
  assert.equal(stockTop({ ...GOOD, growth: null }, STOCK_TOP, true).pass, false);
  assert.equal(stockTop({ ...mid, penny: true }, STOCK_TOP, true).pass, false);
});

test('azioni selezionate: la memoria dell’elenco cambia solo per esiti veri, non per dati mancanti', () => {
  const it = (symbol, o = {}, kept = false, noPrice = false) => ({ symbol, x: stockTop({ ...GOOD, ...o }, STOCK_TOP, kept), noPrice });
  const prev = new Set(['A', 'B', 'C', 'D', 'E', 'F']);
  const next = stockTopMembers(prev, [
    it('A', {}, true), // supera tutto: resta
    it('B', { growth: 0.025 }, true), // tra le soglie: resta
    it('C', { growth: 0.01 }, true), // sotto la soglia di uscita: esce
    it('D', { growth: null }, true), // crescita non disponibile ora: resta in memoria
    it('E', { penny: true }, true, true), // prezzo non ancora caricato: resta in memoria
    it('N', {}), // nuova, supera tutto: entra
    it('M', { growth: 0.025 }), // nuova, tra le soglie: non entra
  ]);
  assert.deepEqual([...next].sort(), ['A', 'B', 'D', 'E', 'F', 'N']); // F non valutata ora: resta
  // titolo a centesimi con il prezzo noto, o un altro criterio fallito con il suo valore: esce
  assert.equal(stockTopMembers(new Set(['P']), [it('P', { penny: true }, true)]).has('P'), false);
  assert.equal(stockTopMembers(new Set(['V']), [it('V', { vol1: 0.4 }, true)]).has('V'), false);
  // al giro dopo, chi era tra le soglie resta finché non scende sotto quella di uscita
  const again = stockTopMembers(next, [it('B', { growth: 0.021 }, next.has('B')), it('N', { growth: 0.019 }, next.has('N'))]);
  assert.deepEqual([again.has('B'), again.has('N')], [true, false]);
  // senza memoria (primo avvio): vale la sola soglia d’ingresso
  assert.deepEqual([...stockTopMembers(null, [it('A'), it('M', { growth: 0.025 })])], ['A']);
  assert.equal(stockTopMembers(undefined, null).size, 0);
});
