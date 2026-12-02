import test from 'node:test';
import assert from 'node:assert/strict';
import { ETF_TOP, ETF_TOP_MIN, ETF_TOP_MISS, etfTop, etfTopChecks, etfTopFill } from '../public/js/etf-top.js';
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
const GOOD = { po3: 0.09, po5: 0.18, po7: 0.27, eff: 0.13, growth: 0.04, analysts: 0.25, anWarn: false, below: 0.02, leveraged: false };

test('ETF selezionati: entra solo chi supera insieme tutti i criteri', () => {
  const full = etfTop(GOOD);
  assert.deepEqual([full.pass, full.passed, full.total], [true, 7, 7]);
  assert.deepEqual(etfTopChecks(GOOD).map((c) => c.key), ['po3', 'po5', 'po7', 'eff', 'growth', 'analysts', 'below']);
  const fail = (o, key) => {
    const x = etfTop({ ...GOOD, ...o });
    assert.equal(x.pass, false, key);
    assert.deepEqual(x.checks.filter((c) => !c.ok).map((c) => c.key), [key]);
  };
  fail({ po3: ETF_TOP.po3 - 0.001 }, 'po3');
  fail({ po5: ETF_TOP.po5 - 0.001 }, 'po5');
  fail({ po7: null }, 'po7'); // dato mancante: criterio non superato
  fail({ eff: -0.02 }, 'eff');
  fail({ growth: 0 }, 'growth');
  fail({ analysts: 0.3, anWarn: true }, 'analysts'); // potenziale non attendibile
  fail({ below: ETF_TOP.below + 0.01 }, 'below'); // troppo tempo sotto la linea di base
  fail({ below: null }, 'below');
  // esattamente alla soglia: passa
  assert.equal(etfTop({ ...GOOD, po3: ETF_TOP.po3, po5: ETF_TOP.po5, po7: ETF_TOP.po7, eff: ETF_TOP.eff, growth: ETF_TOP.growth, analysts: ETF_TOP.analysts, below: ETF_TOP.below }).pass, true);
  // prodotti a leva: mai, anche con tutti i criteri superati
  assert.equal(etfTop({ ...GOOD, leveraged: true }).pass, false);
  assert.equal(etfTop(null), null);
});

test('ETF selezionati: prima chi supera più criteri, a parità il rendimento corretto per il rischio a 5 anni', () => {
  const a = etfTop(GOOD);
  const b = etfTop({ ...GOOD, po5: 0.3 });
  const c = etfTop({ ...GOOD, growth: 0, po5: 0.9 }); // un criterio in meno: dietro anche con il 5 anni più alto
  assert.ok(b.score > a.score && a.score > c.score);
});

test('ETF selezionati: con meno di 5 che superano tutto, l’elenco si completa con chi manca al massimo due criteri', () => {
  assert.deepEqual([ETF_TOP_MIN, ETF_TOP_MISS], [5, 2]);
  const it = (symbol, o = {}) => ({ symbol, x: etfTop({ ...GOOD, ...o }) });
  const full = [it('A'), it('B'), it('C')];
  const near1 = it('N1', { growth: 0 }); // manca 1 criterio
  const near1b = it('N1b', { growth: 0, po5: 0.4 }); // manca 1 criterio, 5 anni più alto
  const near2 = it('N2', { growth: 0, analysts: 0.05 }); // mancano 2 criteri
  const far = it('F', { growth: 0, analysts: 0.05, below: 0.4 }); // mancano 3 criteri: mai
  const lev = it('L', { growth: 0, leveraged: true }); // a leva: mai
  assert.deepEqual([...etfTopFill([...full, near2, near1, far, lev, near1b])].sort(), ['N1', 'N1b']);
  assert.deepEqual([...etfTopFill([it('A'), near2, far])], ['N2']); // 1 solo pieno: entra anche chi ne manca due
  assert.equal(etfTopFill([...full, it('D'), it('E'), near1]).size, 0); // già 5 che superano tutto: nessuna aggiunta
  assert.equal(etfTopFill(null).size, 0);
});
