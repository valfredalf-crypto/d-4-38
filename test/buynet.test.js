import test from 'node:test';
import assert from 'node:assert/strict';
import { buyNet, BUY_RATIO } from '../public/js/buynet.js';
import { projectShort } from '../public/js/projection.js';
import { probNetAtLeast } from '../public/js/riskgain.js';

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

// Periodi delle colonne «Più probabile», da 1 giorno a 5 anni
const DAYS = [1, 7, 14, 30, 60, 90, 365, 1095, 1825];

test('prezzo di acquisto più basso del prezzo della previsione: nessun guadagno in più, vale la previsione dal prezzo di acquisto', () => {
  for (const days of DAYS) {
    const { h, dist } = forecast(0.12, 0.3, days / 365);
    const same = buyNet(dist, 101.88, 101.88);
    const x = buyNet(dist, 101.88, 101.18); // dati pubblicati +1,88%, LS Exchange +1,18% (caso scritto in lib/sentinella.js)
    near(x.moved, 101.18 / 101.88 - 1); // la distanza resta dichiarata, ma non diventa guadagno
    near(x.gross, h.medianGross);
    near(x.median, h.medianNet / CAP);
    near(x.p, same.p);
    near(x.p10, h.p10Net / CAP);
    near(x.low, h.low / CAP);
    near(x.high, h.high / CAP);
    near(x.expLoss, same.expLoss);
    near(x.real, same.real);
    if (x.gross > 0) near(x.median, x.gross * (1 - 0.26) - dist.costs); // imposta sul guadagno, costi degli ordini
  }
});

test('prezzo di acquisto più basso: mai più netto, più probabilità o meno perdite attese di chi compra al prezzo della previsione (da 1 giorno a 5 anni)', () => {
  for (const [net, vol] of [[0.12, 0.3], [0.4, 0.3], [-0.1, 0.3], [0.05, 0.12], [0.25, 0.6]]) {
    for (const days of DAYS) {
      const { dist } = forecast(net, vol, days / 365);
      const at = buyNet(dist, 100, 100);
      for (const ratio of [0.9931, 0.99, 0.98, 0.96, 0.9, 0.75, 0.71]) {
        const x = buyNet(dist, 100, 100 * ratio);
        const where = `previsione ${net}, volatilità ${vol}, ${days} giorni, acquisto a ${ratio} del prezzo della previsione`;
        for (const k of ['median', 'real', 'p', 'p10', 'gross', 'low', 'high']) assert.ok(x[k] <= at[k] + 1e-12, `${k} aumentato (${x[k]} > ${at[k]}): ${where}`);
        assert.ok(x.expLoss >= at.expLoss - 1e-12, `perdite attese diminuite (${x.expLoss} < ${at.expLoss}): ${where}`);
      }
    }
  }
});

test('a 1 giorno la distanza tra due prezzi non diventa un guadagno quasi certo', () => {
  const { h, dist } = forecast(0.12, 0.3, 1 / 365);
  for (const [base, buy] of [[51, 50], [52, 50], [10.5, 10], [100, 75], [100, 71]]) {
    const x = buyNet(dist, base, buy);
    near(x.median, h.medianNet / CAP); // −1 € su 10.000 €, non +147 € … +3.022 €
    assert.ok(x.p < 0.51 && x.p10 < 0, `${base} → ${buy}: P ${x.p}, 1 su 10 ${x.p10}`);
  }
  // volatilità bassa (ETF): con il prezzo di LS più basso dell'1,5% la probabilità di guadagno non sale
  const etf = forecast(0.12, 0.12, 1 / 365);
  near(buyNet(etf.dist, 100, 98.5).p, buyNet(etf.dist, 100, 100).p);
});

test('una previsione negativa non diventa positiva per la distanza tra due prezzi', () => {
  for (const days of [1, 7]) {
    const x = buyNet(forecast(-0.1, 0.3, days / 365).dist, 101.88, 101.18);
    assert.ok(x.median < 0 && x.p < 0.5 && x.gross < 0);
  }
});

test('testo della cella: un prezzo di acquisto più basso è dichiarato e si dice che non è contato come guadagno', async () => {
  const { gapNote } = await import('../public/js/buynet.js');
  const { dist } = forecast(0.12, 0.3, 30 / 365);
  const low = gapNote(buyNet(dist, 101.88, 101.18).moved, '101,88 €');
  assert.match(low, /^la previsione è calcolata a 101,88 €: il prezzo di acquisto è più basso \(0,7% in meno\)/);
  assert.match(low, /non è contata come guadagno/);
  assert.doesNotMatch(low, /già avvenut/);
  const high = gapNote(buyNet(dist, 100, 103).moved, '100,00 €');
  assert.match(high, /il prezzo di acquisto è più alto \(3,0% in più\), questa parte del rialzo è già avvenuta ed è tolta dal guadagno/);
  assert.equal(gapNote(0.0004, '100,00 €'), ''); // prezzi uguali: nessuna frase
  assert.equal(gapNote(null, '100,00 €'), '');
});

test('al crescere del prezzo di acquisto il netto non sale mai; sotto il prezzo della previsione resta fermo', () => {
  for (const days of DAYS) {
    const { dist } = forecast(0.12, 0.3, days / 365);
    let prev = null;
    for (let ratio = 0.72; ratio < 1.49; ratio += 0.01) {
      const x = buyNet(dist, 100, 100 * ratio);
      if (prev) for (const k of ['median', 'real', 'p', 'p10']) assert.ok(x[k] <= prev[k] + 1e-12, `${k} sale da ${prev[k]} a ${x[k]} a ${days} giorni, rapporto ${ratio}`);
      prev = x;
    }
  }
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

// ---- perdite attese e «Guadagno netto reale» dal prezzo di acquisto
const { expectedLoss, buyReal } = await import('../public/js/buynet.js');
const { normCdf } = await import('../public/js/projection.js');
// perdite attese per integrazione numerica della stessa distribuzione (controllo indipendente dalla formula chiusa)
function lossByIntegration(a, s, tax, costs, n = 200000) {
  let sum = 0;
  const lo = -10, hi = 10, dz = (hi - lo) / n;
  for (let k = 0; k < n; k++) {
    const z = lo + (k + 0.5) * dz;
    const g = Math.exp(a + z * s) - 1;
    const net = Math.max(-1, g - (g > 0 ? g * tax : 0) - costs);
    sum += Math.max(-net, 0) * Math.exp((-z * z) / 2) * dz;
  }
  return sum / Math.sqrt(2 * Math.PI);
}

test('perdite attese: la formula chiusa coincide con l’integrazione numerica', () => {
  for (const [a, s, tax, costs] of [[0.02, 0.08, 0.26, 0.0002], [0.2, 0.33, 0.26, 0.0002], [-0.05, 0.25, 0.26, 0.002], [0.5, 1.2, 0.125, 0.0002], [0.01, 0.05, 0.26, 0], [-1.5, 2.5, 0.26, 0.02]]) {
    near(expectedLoss(a, s, tax, costs), lossByIntegration(a, s, tax, costs), 2e-6);
  }
});

test('perdite attese: zero volatilità = un solo esito; più volatilità o prezzo più alto = perdite attese più alte', () => {
  near(expectedLoss(Math.log(1.1), 0, 0.26, 0.0002), 0);
  near(expectedLoss(Math.log(0.9), 0, 0.26, 0.0002), 0.1002);
  assert.ok(expectedLoss(0.03, 0.3) > expectedLoss(0.03, 0.1));
  assert.ok(expectedLoss(0.03 - Math.log(1.05), 0.2) > expectedLoss(0.03, 0.2));
  assert.equal(expectedLoss(NaN, 0.2), null);
  assert.equal(expectedLoss(0.1, -1), null);
});

test('comprando adesso: netto più probabile tolte le perdite attese', () => {
  const { dist } = forecast(0.12, 0.3, 1);
  const x = buyNet(dist, 20, 20.4);
  near(x.expLoss, lossByIntegration(dist.lnMean - Math.log(1.02), dist.sigma, 0.26, dist.costs), 2e-6);
  near(x.real, x.median - x.expLoss);
  assert.ok(x.real < x.median && x.expLoss > 0);
  // a 30 giorni le perdite attese pesano più del rialzo atteso: il valore è negativo anche con previsione positiva
  const short = buyNet(forecast(0.12, 0.3).dist, 20, 20);
  assert.ok(short.median > 0 && short.real < 0);
});

test('guadagno netto reale dal prezzo di acquisto: allo stesso prezzo restano i numeri pubblicati', () => {
  const pub = { median: 0.3, expLoss: 0.06, probLoss: 0.28, sigma: 0.5, tax: 0.26, costs: 0.0002 };
  assert.deepEqual(buyReal(pub, 50, 50), { moved: 0, median: 0.3, expLoss: 0.06, probLoss: 0.28, value: 0.24 });
  assert.deepEqual(buyReal({ median: 0.3, expLoss: 0.06 }, 50, 50), { moved: 0, median: 0.3, expLoss: 0.06, probLoss: null, value: 0.24 }); // senza volatilità: solo a prezzo uguale
  assert.equal(buyReal({ median: 0.3, expLoss: 0.06 }, 50, 51), null);
});

test('guadagno netto reale dal prezzo di acquisto: prezzo più alto = scenario centrale più basso, più perdite attese, più probabilità di perdita', () => {
  const pub = { median: 0.3, expLoss: 0.06, probLoss: 0.28, sigma: 0.5, tax: 0.26, costs: 0.0002 };
  const up = buyReal(pub, 50, 52); // comprato il 4% sopra il prezzo della previsione
  near(up.moved, 0.04);
  const gross0 = (0.3 + 0.0002) / 0.74;
  near(up.median, ((1 + gross0) / 1.04 - 1) * 0.74 - 0.0002); // stesso prezzo finale in euro
  assert.ok(up.median < 0.3 && up.expLoss > 0.06 && up.probLoss > 0.28 && up.value < 0.24);
});

test('guadagno netto reale dal prezzo di acquisto: prezzo più basso = i numeri pubblicati, mai migliorati', () => {
  const pub = { median: 0.3, expLoss: 0.06, probLoss: 0.28, sigma: 0.5, tax: 0.26, costs: 0.0002 };
  const down = buyReal(pub, 50, 48); // LS Exchange il 4% sotto il prezzo della previsione
  assert.deepEqual(down, { moved: 48 / 50 - 1, median: 0.3, expLoss: 0.06, probLoss: 0.28, value: 0.24 });
  // anche senza volatilità: non c'è nulla da spostare, restano i numeri pubblicati
  assert.deepEqual(buyReal({ median: 0.3, expLoss: 0.06 }, 50, 48), { moved: 48 / 50 - 1, median: 0.3, expLoss: 0.06, probLoss: null, value: 0.24 });
  // scenario centrale in perdita: nemmeno la perdita si riduce
  const loss = buyReal({ median: -0.1, expLoss: 0.15, probLoss: 0.62, sigma: 0.4 }, 10, 9.5);
  assert.deepEqual([loss.median, loss.expLoss, loss.probLoss, loss.value], [-0.1, 0.15, 0.62, -0.25]);
});

test('guadagno netto reale: prezzo di acquisto più basso mai meglio del prezzo della previsione (da 1 giorno a 5 anni)', () => {
  const tax = 0.26;
  for (const [net, vol] of [[0.12, 0.3], [-0.1, 0.3], [0.25, 0.6], [0.05, 0.12]]) {
    for (const days of DAYS) {
      const { dist } = forecast(net, vol, days / 365);
      // numeri «pubblicati» di una distribuzione lognormale con la stessa previsione: scenario centrale, perdite attese, probabilità di perdita
      const at = buyNet(dist, 100, 100);
      const k = Math.log(1 + dist.costs / (1 - tax));
      const pub = { median: at.median, expLoss: at.expLoss, probLoss: normCdf((k - dist.lnMean) / dist.sigma), sigma: dist.sigma, tax, costs: dist.costs };
      const same = buyReal(pub, 100, 100);
      for (const ratio of [0.9931, 0.98, 0.9, 0.75, 0.71]) {
        const x = buyReal(pub, 100, 100 * ratio);
        const where = `previsione ${net}, volatilità ${vol}, ${days} giorni, acquisto a ${ratio} del prezzo della previsione`;
        near(x.moved, ratio - 1);
        assert.ok(x.median <= same.median && x.value <= same.value, `scenario centrale o valore aumentati: ${where}`);
        assert.ok(x.expLoss >= same.expLoss && x.probLoss >= same.probLoss, `perdite attese o probabilità di perdita diminuite: ${where}`);
      }
      // prezzo più alto: sempre peggio o uguale
      const up = buyReal(pub, 100, 103);
      assert.ok(up.median < same.median && up.value < same.value && up.expLoss >= same.expLoss && up.probLoss >= same.probLoss);
    }
  }
});

test('guadagno netto reale dal prezzo di acquisto: esatto quando gli scenari sono lognormali', () => {
  const tax = 0.26, costs = 0.0002, s = 0.45, a0 = 0.25;
  const net = (a) => { const g = Math.exp(a) - 1; return g - (g > 0 ? g * tax : 0) - costs; };
  const k = Math.log(1 + costs / (1 - tax));
  const at = (a) => ({ median: net(a), expLoss: expectedLoss(a, s, tax, costs), probLoss: normCdf((k - a) / s) });
  const x = buyReal({ ...at(a0), sigma: s, tax, costs }, 100, 106);
  const want = at(a0 - Math.log(1.06));
  near(x.median, want.median);
  near(x.expLoss, want.expLoss);
  near(x.probLoss, want.probLoss);
  near(x.value, want.median - want.expLoss);
});

test('guadagno netto reale dal prezzo di acquisto: scenario centrale in perdita, limiti e dati mancanti', () => {
  const x = buyReal({ median: -0.1, expLoss: 0.15, probLoss: 0.62, sigma: 0.4 }, 10, 10.5);
  near(x.median, (1 - 0.1) / 1.05 - 1); // in perdita: nessuna imposta
  assert.ok(x.expLoss > 0.15 && x.probLoss > 0.62 && x.probLoss <= 1 && x.expLoss <= 1);
  assert.equal(buyReal({ median: NaN, expLoss: 0.1, sigma: 0.3 }, 10, 10.5), null);
  assert.equal(buyReal({ median: 0.2, expLoss: 0.1, sigma: 0.3 }, 10, 16), null); // prezzi non confrontabili
  assert.equal(buyReal({ median: 0.2, expLoss: 0.1, sigma: 0.3 }, 0, 10), null);
  assert.equal(buyReal({ median: -1, expLoss: 0.9, sigma: 0.3 }, 10, 10.5), null); // capitale azzerato nello scenario centrale
});

// ---------- probabilità di guadagno (C4): è la probabilità che il netto mostrato nella stessa cella sia positivo
// Conteggio diretto, senza formule chiuse: quota degli esiti (pesati con la densità normale) in cui il netto della cella,
// cioè guadagno lordo − imposta sulla plusvalenza − costi dei due ordini, è sopra zero.
const shareNetPositive = (lnMean, sigma, tax, costs) => {
  const dz = 0.0005;
  let p = 0;
  for (let z = -8; z <= 8; z += dz) {
    const g = Math.exp(lnMean + z * sigma) - 1;
    if (g - (g > 0 ? g * tax : 0) - costs > 0) p += Math.exp((-z * z) / 2) * dz;
  }
  return p / Math.sqrt(2 * Math.PI);
};
const fcCap = (net, vol, days, cap) => {
  const h = projectShort({ cagr: net, ter: 0, tax: 0.26, net }, cap, days / 365, { vol, orderCost: 1, positions: 1 });
  return { h, dist: { lnMean: h.lnMean, sigma: h.sigma, tax: 0.26, costs: h.costs / cap } };
};
// [capitale, giorni, volatilità, previsione annua, prezzo di acquisto ÷ prezzo della previsione, spread]
const P_CASES = [
  [500, 1, 0.2, 0.12, 1, 0],
  [200, 7, 0.2, 0.12, 1, 0],
  [1000, 1, 0.3, 0.12, 1, 0],
  [1000, 7, 0.1, 0.12, 1, 0],
  [10000, 1, 0.3, 0.12, 1, 0],
  [10000, 30, 0.3, 0.12, 1.03, 0],
  [200, 1, 0.1, 0.05, 0.9885, 0],
  [500, 7, 0.1, 0.05, 0.9955, 0],
  [10000, 7, 0.25, 0.4, 1, 0.002],
  [10000, 365, 0.3, 0.12, 1, 0],
];

test('probabilità di guadagno: è la quota degli esiti in cui il netto della stessa cella (dopo imposta e costi) è positivo', () => {
  for (const [cap, days, vol, net, ratio, spread] of P_CASES) {
    const { dist } = fcCap(net, vol, days, cap);
    const x = buyNet(dist, 100, 100 * ratio, spread);
    const lnMean = dist.lnMean - Math.max(0, Math.log(ratio)) + Math.log(1 - spread);
    const why = `capitale ${cap}, ${days} gg, volatilità ${vol}, rapporto ${ratio}, spread ${spread}`;
    near(x.p, shareNetPositive(lnMean, dist.sigma, dist.tax, dist.costs), 5e-4);
    near(x.p, probNetAtLeast({ ...dist, lnMean }, 0), 1e-12); // la stessa soglia degli altri indicatori (riskgain.js)
    // il più probabile è l'esito mediano: se è in perdita la probabilità di guadagno non può superare il 50%, e viceversa
    if (x.median < 0) assert.ok(x.p < 0.5, `${why}: netto più probabile ${x.median} in perdita ma P ${x.p}`);
    if (x.median > 0) assert.ok(x.p > 0.5, `${why}: netto più probabile ${x.median} in guadagno ma P ${x.p}`);
  }
});

test('probabilità di guadagno della previsione (projectShort): stesso netto, stessa soglia, uguale a quella della cella a prezzo invariato', () => {
  for (const [cap, days, vol, net] of P_CASES) {
    const { h, dist } = fcCap(net, vol, days, cap);
    const why = `capitale ${cap}, ${days} gg, volatilità ${vol}`;
    near(h.pProfit, shareNetPositive(h.lnMean, h.sigma, 0.26, h.costs / cap), 5e-4);
    near(buyNet(dist, 100, 100).p, h.pProfit, 1e-12);
    if (h.medianNet < 0) assert.ok(h.pProfit < 0.5, `${why}: netto mediano ${h.medianNet} in perdita ma probabilità di guadagno ${h.pProfit}`);
    if (h.medianNet > 0) assert.ok(h.pProfit > 0.5, `${why}: netto mediano ${h.medianNet} in guadagno ma probabilità di guadagno ${h.pProfit}`);
  }
  // capitale 1.000 €, 7 giorni, volatilità 10%: il lordo mediano (+0,21%) copre i costi (0,20%) ma non l'imposta
  const { h } = fcCap(0.12, 0.1, 7, 1000);
  assert.ok(h.medianNet < 0 && h.pProfit < 0.5);
});
