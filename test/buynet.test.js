import test from 'node:test';
import assert from 'node:assert/strict';
import { buyNet, BUY_RATIO } from '../public/js/buynet.js';
import { projectShort } from '../public/js/projection.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const CAP = 10000;
// previsione a 30 giorni: +12% l'anno, volatilità annua 30%, 1 € per ordine
const forecast = (net = 0.12, vol = 0.3, years = 30 / 365) => {
  const h = projectShort({ cagr: net, ter: 0, tax: 0.26, net }, CAP, years, { vol, orderCost: 1, positions: 1 });
  return { h, dist: { lnMean: h.lnMean, sigma: h.sigma, tax: 0.26, costs: h.costs / CAP } };
};

test('comprando al prezzo della previsione il netto più probabile è quello della previsione', () => {
  const { h, dist } = forecast();
  const x = buyNet(dist, 20, 20);
  near(x.moved, 0);
  near(x.gross, h.medianGross);
  near(x.median, h.medianNet / CAP);
  near(x.p, h.pProfit);
  near(x.p10, h.p10Net / CAP);
  near(x.low, h.low / CAP);
  near(x.high, h.high / CAP);
});

test('prezzo di acquisto più alto: il rialzo già avvenuto esce dal guadagno, il prezzo più probabile in euro resta lo stesso', () => {
  const { h, dist } = forecast();
  const base = 20;
  const buy = 20.6; // già salito del 3%
  const x = buyNet(dist, base, buy);
  near(x.moved, 0.03);
  near(buy * (1 + x.gross), base * (1 + h.medianGross)); // stesso prezzo più probabile a fine periodo
  assert.ok(x.gross < 0 && x.median < 0, 'il rialzo atteso a 30 giorni (circa +0,6%) è più piccolo del +3% già avvenuto');
  near(x.median, x.gross - dist.costs); // in perdita: nessuna imposta, restano i costi
  assert.ok(x.p < 0.5 && x.p < h.pProfit);
  assert.ok(x.p10 < h.p10Net / CAP);
});

test('prezzo di acquisto più basso: margine più largo, imposta sul guadagno', () => {
  const { h, dist } = forecast();
  const x = buyNet(dist, 20, 19.6);
  assert.ok(x.gross > h.medianGross && x.p > h.pProfit);
  near(x.median, x.gross * (1 - 0.26) - dist.costs);
});

test('più volatilità: netto più probabile più basso, caso sfavorevole peggiore, stesso prezzo di acquisto', () => {
  const calm = buyNet(forecast(0.12, 0.2).dist, 50, 50.5);
  const wild = buyNet(forecast(0.12, 0.6).dist, 50, 50.5);
  assert.ok(wild.median < calm.median, 'il freno da volatilità abbassa l’esito mediano');
  assert.ok(wild.p10 < calm.p10 && wild.low < calm.low && wild.high > calm.high);
});

test('ordine degli esiti e limiti: caso sfavorevole ≤ −1σ ≤ più probabile ≤ +1σ, mai sotto −100%', () => {
  const x = buyNet(forecast(0.5, 1.5, 3).dist, 10, 13);
  assert.ok(x.p10 <= x.low && x.low <= x.median && x.median <= x.high);
  assert.ok(x.p10 >= -1 && x.p >= 0 && x.p <= 1);
});

test('nessun calcolo senza dati o con prezzi non confrontabili', () => {
  const { dist } = forecast();
  assert.equal(buyNet(null, 20, 20), null);
  assert.equal(buyNet({ ...dist, lnMean: NaN }, 20, 20), null);
  assert.equal(buyNet({ ...dist, sigma: 0 }, 20, 20), null); // senza volatilità non c'è una distribuzione
  assert.equal(buyNet(dist, 0, 20), null);
  assert.equal(buyNet(dist, 20, null), null);
  assert.equal(buyNet(dist, 20, 20 * BUY_RATIO[1]), null); // altra quotazione o frazionamento
  assert.equal(buyNet(dist, 20, 20 * BUY_RATIO[0]), null);
  assert.ok(buyNet(dist, 20, 20 * 1.49));
});

test('senza aliquota e costi dichiarati: imposta al 26%, nessun costo', () => {
  const { dist } = forecast(0.6, 0.3, 1);
  const x = buyNet({ lnMean: dist.lnMean, sigma: dist.sigma }, 20, 20);
  near(x.median, x.gross * 0.74);
});
