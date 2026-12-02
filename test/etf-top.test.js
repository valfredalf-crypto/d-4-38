import test from 'node:test';
import assert from 'node:assert/strict';
import { ETF_TOP, ETF_TOP_MIN, ETF_TOP_MISS, etfTop, etfTopChecks, etfTopFill, growthWeighted } from '../public/js/etf-top.js';
import { belowBaseline, baselineFields } from '../public/js/range.js';
import { performanceFrom } from '../lib/market.js';

const DAY = 86400;
const NOW = Date.UTC(2026, 11, 2, 12) / 1000;
// chiusure giornaliere degli ultimi 500 giorni, dal più vecchio; f(k) con k = giorni fa
const series = (f) => {
  const ts = [];
  const cl = [];
  for (let k = 500; k >= 1; k--) {
    ts.push(NOW - k * DAY);
    cl.push(f(k));
  }
  return { ts, cl };
};

test('linea di base: quota delle sedute dell’ultimo anno sotto il prezzo di un anno fa', () => {
  // sempre sopra: sale ogni giorno
  const up = series((k) => 100 + (500 - k) * 0.1);
  const a = belowBaseline(up.ts, up.cl, 151, NOW * 1000);
  assert.equal(a.share, 0);
  assert.ok(Math.abs(a.base - (100 + (500 - 365) * 0.1)) < 1e-9); // chiusura di 365 giorni fa
  // scende sotto la linea per 30 giorni su 365, poi risale
  const dip = series((k) => (k > 365 ? 100 : k <= 300 && k > 270 ? 95 : 110));
  const b = belowBaseline(dip.ts, dip.cl, 112, NOW * 1000);
  assert.ok(Math.abs(b.share - 30 / 365) < 0.002, String(b.share));
  assert.deepEqual(baselineFields(dip.ts, dip.cl, 112, NOW * 1000), { ub: Math.round(b.share * 1000) / 1000 });
  // sempre sotto
  const down = series((k) => 100 - (500 - k) * 0.1);
  assert.equal(belowBaseline(down.ts, down.cl, 50, NOW * 1000).share, 1);
  // il prezzo attuale conta come ultima seduta
  const flat = series(() => 100);
  assert.ok(belowBaseline(flat.ts, flat.cl, 99, NOW * 1000).share > 0);
  assert.equal(belowBaseline(flat.ts, flat.cl, 100, NOW * 1000).share, 0);
  // storico più corto di un anno: nessuna linea di base
  const short = { ts: up.ts.slice(-200), cl: up.cl.slice(-200) };
  assert.equal(belowBaseline(short.ts, short.cl, 150, NOW * 1000), null);
  assert.deepEqual(baselineFields(short.ts, short.cl, 150, NOW * 1000), {});
  // pubblicato con le altre variazioni
  assert.equal(performanceFrom({ timestamps: up.ts, closesEur: up.cl }, 151, NOW * 1000).ub, 0);
});

// ETF che supera tutti i criteri
const GOOD = { rw3: ETF_TOP.rw3 + 0.02, rw5: ETF_TOP.rw5 + 0.03, rw7: ETF_TOP.rw7 + 0.04, eff: 0.3, growth: 0.04, below: 0.02, leveraged: false };

test('ETF selezionati: entra solo chi supera insieme tutti i criteri', () => {
  const full = etfTop(GOOD);
  assert.deepEqual([full.pass, full.passed, full.total], [true, 6, 6]);
  // il potenziale secondo gli analisti non è tra i criteri (tolto dall'utente)
  assert.deepEqual(etfTopChecks(GOOD).map((c) => c.key), ['rw3', 'rw5', 'rw7', 'eff', 'growth', 'below']);
  assert.equal(etfTop({ ...GOOD, analysts: -0.5, anWarn: true }).pass, true);
  const fail = (o, key) => {
    const x = etfTop({ ...GOOD, ...o });
    assert.equal(x.pass, false, key);
    assert.deepEqual(x.checks.filter((c) => !c.ok).map((c) => c.key), [key]);
  };
  fail({ rw3: ETF_TOP.rw3 - 0.001 }, 'rw3');
  fail({ rw5: ETF_TOP.rw5 - 0.001 }, 'rw5');
  fail({ rw7: null }, 'rw7'); // dato mancante: criterio non superato
  fail({ eff: -0.02 }, 'eff');
  fail({ growth: 0 }, 'growth');
  fail({ below: ETF_TOP.below + 0.01 }, 'below'); // troppo tempo sotto la linea di base
  fail({ below: null }, 'below');
  // esattamente alla soglia: passa
  assert.equal(etfTop({ ...GOOD, rw3: ETF_TOP.rw3, rw5: ETF_TOP.rw5, rw7: ETF_TOP.rw7, eff: ETF_TOP.eff, growth: ETF_TOP.growth, below: ETF_TOP.below }).pass, true);
  // prodotti a leva: mai, anche con tutti i criteri superati
  assert.equal(etfTop({ ...GOOD, leveraged: true }).pass, false);
  assert.equal(etfTop(null), null);
});

test('ETF selezionati: prima chi supera più criteri, a parità il rendimento per il rischio ponderato per la crescita a 5 anni', () => {
  const a = etfTop(GOOD);
  const b = etfTop({ ...GOOD, rw5: GOOD.rw5 + 0.1 });
  const c = etfTop({ ...GOOD, growth: 0, rw5: 3 }); // un criterio in meno: dietro anche con il 5 anni più alto
  assert.ok(b.score > a.score && a.score > c.score);
});

test('ETF selezionati: con meno di 5 che superano tutto, l’elenco si completa con chi manca al massimo due criteri', () => {
  assert.deepEqual([ETF_TOP_MIN, ETF_TOP_MISS], [5, 2]);
  const it = (symbol, o = {}) => ({ symbol, x: etfTop({ ...GOOD, ...o }) });
  const full = [it('A'), it('B'), it('C')];
  const near1 = it('N1', { growth: 0 }); // manca 1 criterio
  const near1b = it('N1b', { growth: 0, rw5: GOOD.rw5 + 0.2 }); // manca 1 criterio, 5 anni più alto
  const near2 = it('N2', { growth: 0, eff: 0.01 }); // mancano 2 criteri
  const far = it('F', { growth: 0, eff: 0.01, below: 0.4 }); // mancano 3 criteri: mai
  const lev = it('L', { growth: 0, leveraged: true }); // a leva: mai
  assert.deepEqual([...etfTopFill([...full, near2, near1, far, lev, near1b])].sort(), ['N1', 'N1b']);
  assert.deepEqual([...etfTopFill([it('A'), near2, far])], ['N2']); // 1 solo pieno: entra anche chi ne manca due
  assert.equal(etfTopFill([...full, it('D'), it('E'), near1]).size, 0); // già 5 che superano tutto: nessuna aggiunta
  assert.equal(etfTopFill(null).size, 0);
});

test('rendimento per il rischio ponderato per la crescita attesa: la crescita lo aumenta o lo riduce in proporzione', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} ≠ ${b}`);
  near(growthWeighted(0.35, 0.06), 0.371); // +35% × (1 + 6%)
  near(growthWeighted(0.35, -0.06), 0.329);
  near(growthWeighted(0.35, 0), 0.35);
  // rendimento negativo: una crescita positiva lo migliora, una negativa lo peggiora (mai il contrario)
  near(growthWeighted(-0.1, 0.2), -0.08);
  near(growthWeighted(-0.1, -0.2), -0.12);
  // sempre crescente nella crescita e nel rendimento
  assert.ok(growthWeighted(0.2, 0.05) > growthWeighted(0.2, 0.01) && growthWeighted(0.25, 0.05) > growthWeighted(0.2, 0.05));
  // crescita limitata a ±100%: il segno del rendimento non si ribalta
  near(growthWeighted(0.2, -3), 0);
  near(growthWeighted(0.2, 5), 0.4);
  // un dato mancante non vale zero: nessun valore
  for (const [a, b] of [[null, 0.05], [0.2, null], [undefined, 0.05], [0.2, NaN], [Infinity, 0.05]]) assert.equal(growthWeighted(a, b), null);
});
