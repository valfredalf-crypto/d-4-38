// Sezioni «in crescita live»: regole che valgono per le righe «comprando adesso» (ordine, prezzi, testi).
// Le funzioni pure stanno in public/js/buynet.js; app.js non si può eseguire in node, quindi dove serve si controlla
// sul testo del sorgente che la tabella usi davvero quelle funzioni.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buyNet, buyReal, shownCompare, shownRanks, buyPrices, priceNote, buyDist, expectedLoss, marketClosed, buyWhen, liveWords, riseNote, costNote } from '../public/js/buynet.js';
import { netReturn, DEFAULT_OPTIONS } from '../public/js/montecarlo.js';
import { projectShort, momentumTilt, autoRho, trendState } from '../public/js/projection.js';
import { probNetAtLeast, netQuantile, riskGain } from '../public/js/riskgain.js';

const APP = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
/** Corpo di una funzione di app.js (dalla riga `function nome(` alla prossima riga che comincia con `function ` o `const `). */
const fnBody = (name) => {
  const start = APP.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `funzione ${name} non trovata in app.js`);
  const rest = APP.slice(start + 1);
  const end = rest.search(/\r?\n(?:function |const |let |\/\/ )/);
  return end > 0 ? rest.slice(0, end) : rest;
};
const CAP = 10000;
const forecast = (net = 0.12, vol = 0.3, days = 30) => {
  const h = projectShort({ cagr: net, ter: 0, tax: 0.26, net }, CAP, days / 365, { vol, orderCost: 1, positions: 1 });
  return { lnMean: h.lnMean, sigma: h.sigma, tax: 0.26, costs: h.costs / CAP, vol };
};

// ---- D4: ordine e posizione per il valore mostrato ----

test('sezioni live: l’ordine per «Più probabile» segue il valore mostrato (dal prezzo di acquisto), non la previsione al suo prezzo', () => {
  // A ha la previsione più alta, ma il suo prezzo di acquisto è già salito del 4%: comprando adesso rende meno di B
  const dA = forecast(0.6, 0.3, 30);
  const dB = forecast(0.3, 0.3, 30);
  const rows = [
    { name: 'a', id: 'A', atBase: buyNet(dA, 100, 100).real, shown: buyNet(dA, 100, 104).real },
    { name: 'b', id: 'B', atBase: buyNet(dB, 100, 100).real, shown: buyNet(dB, 100, 100).real },
    { name: 'c', id: 'C', atBase: 0.5, shown: null }, // non calcolabile comprando adesso: in fondo, senza posizione
    { name: 'd', id: 'D', atBase: 0.4, shown: NaN },
  ];
  assert.ok(rows[0].atBase > rows[1].atBase, 'al prezzo della previsione A sta davanti a B');
  assert.ok(rows[0].shown < rows[1].shown, 'comprando adesso B sta davanti ad A');
  const desc = [...rows].sort(shownCompare((r) => r.shown, -1)).map((r) => r.id);
  assert.deepEqual(desc, ['B', 'A', 'C', 'D']);
  const asc = [...rows].sort(shownCompare((r) => r.shown, 1)).map((r) => r.id);
  assert.deepEqual(asc, ['A', 'B', 'C', 'D'], 'i valori mancanti restano in fondo anche in ordine crescente');
  const ranks = shownRanks(rows, (r) => r.shown, (r) => r.id);
  assert.equal(ranks.get('B'), 1);
  assert.equal(ranks.get('A'), 2);
  assert.equal(ranks.has('C'), false);
  assert.equal(ranks.has('D'), false);
});

test('sezioni live: a parità di valore mostrato l’ordine è per nome (stabile tra un ridisegno e l’altro)', () => {
  const rows = [{ name: 'zeta', id: 'Z', shown: 0.01 }, { name: 'alfa', id: 'A', shown: 0.01 }];
  assert.deepEqual([...rows].sort(shownCompare((r) => r.shown, -1)).map((r) => r.id), ['A', 'Z']);
  assert.deepEqual([...shownRanks(rows, (r) => r.shown, (r) => r.id)], [['A', 1], ['Z', 2]]);
});

test('app.js: nelle sezioni live ordinamento e posizione delle colonne «Più probabile» usano il valore mostrato, non la classifica generale', () => {
  const sort = fnBody('sortRowsBase');
  const live = sort.indexOf('if (liveMode()) return rows.sort(shownCompare(');
  const stable = sort.indexOf('stablePositions(');
  assert.ok(live >= 0, 'sortRowsBase: ramo delle sezioni live con shownCompare');
  assert.ok(stable > live, 'sortRowsBase: la classifica generale viene dopo il ramo delle sezioni live');
  const rank = fnBody('rankMap');
  const liveR = rank.indexOf('if (liveMode())');
  assert.ok(liveR >= 0 && rank.indexOf('shownRanks(') > liveR, 'rankMap: ramo delle sezioni live con shownRanks');
  assert.ok(rank.indexOf('stablePositions(') > liveR, 'rankMap: la classifica generale viene dopo il ramo delle sezioni live');
});

// ---- D2: i prezzi della riga sono riferiti al prezzo di acquisto ----

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
/** Numero scritto in una frase («−1,5%», «+2,4%», «102,42 €») riportato a numero. */
const num = (s) => Number(String(s).replace(/[.]/g, '').replace(',', '.').replace('−', '-').replace(/[^0-9.+-]/g, ''));
/** Moltiplicatori del periodo come in app.js: lordo (dividendi compresi) e solo prezzo (tolti i dividendi distribuiti). */
const factors = (net, vol, days, dy = 0) => {
  const d = forecast(net, vol, days);
  const grossF = Math.exp(d.lnMean);
  return { d, grossF, pxF: grossF * (1 - dy) ** (days / 365) };
};

test('sezioni live: prezzo di adesso, prezzo più probabile e differenza partono dal prezzo di acquisto, non dal prezzo della previsione', () => {
  const { d, grossF, pxF } = factors(0.4, 0.3, 30);
  const x = buyPrices(100, 104, pxF, grossF);
  assert.equal(x.now, 104, 'il prezzo di adesso è il prezzo di acquisto');
  near(x.target, 100 * pxF);
  assert.ok(pxF - 1 > 0.02 && x.diff < 0, 'sul prezzo della previsione sarebbe +2,4%: dal prezzo di acquisto è negativa');
  near(x.diff, x.target / 104 - 1);
  near(x.diff, buyNet(d, 100, 104).gross); // senza dividendi: lo stesso rialzo della cella «Più probabile»
  near(x.divs, 0);
  near(buyPrices(100, 100, pxF, grossF).diff, pxF - 1);
  assert.equal(buyPrices(100, 160, pxF, grossF), null, 'prezzi non confrontabili: nessun numero');
  assert.equal(buyPrices(100, 104, null, grossF), null);
  assert.equal(buyPrices(null, 104, pxF, grossF), null);
});

test('sezioni live: con un prezzo di acquisto più basso la differenza non supera mai quella della previsione (da 1 giorno a 5 anni)', () => {
  for (const days of [1, 7, 14, 30, 60, 90, 365, 1095, 1825]) {
    const { d, grossF, pxF } = factors(0.12, 0.3, days);
    const same = buyPrices(100, 100, pxF, grossF);
    for (const ratio of [0.72, 0.9, 0.9931, 0.999]) {
      const x = buyPrices(100, 100 * ratio, pxF, grossF);
      near(x.target, 100 * ratio * pxF); // stesso rialzo dal prezzo di acquisto: il prezzo più probabile scende con lui
      assert.ok(x.diff <= same.diff + 1e-12, `${days} gg, rapporto ${ratio}: ${x.diff} > ${same.diff}`);
      near(x.gross, buyNet(d, 100, 100 * ratio).gross);
    }
    for (const ratio of [1.001, 1.03, 1.2]) {
      const x = buyPrices(100, 100 * ratio, pxF, grossF);
      near(x.target, same.target); // prezzo di acquisto più alto: stesso prezzo finale in euro
      assert.ok(x.diff < same.diff);
      near(x.gross, buyNet(d, 100, 100 * ratio).gross);
    }
  }
});

test('sezioni live: con i dividendi distribuiti la variazione del prezzo e la parte dei dividendi sono due numeri distinti, e tornano', () => {
  const { d, grossF, pxF } = factors(0.08, 0.25, 1095, 0.05);
  const x = buyPrices(50, 50, pxF, grossF);
  assert.ok(x.target < 50 && x.diff < 0, 'tolti i dividendi il prezzo più probabile sta sotto il prezzo di acquisto');
  assert.ok(x.gross > 0.14 && x.divs > 0.15);
  near(x.diff + x.divs, x.gross);
  near(x.gross, buyNet(d, 50, 50).gross);
  const text = priceNote(x);
  // la percentuale scritta accanto al prezzo più probabile è quella del solo prezzo
  const m = text.match(/prezzo più probabile ([0-9.,]+) €: ([+−-]?[0-9.,]+)% dal prezzo di acquisto/);
  assert.ok(m, text);
  near(num(m[1]) / 50 - 1, num(m[2]) / 100, 0.0011);
  assert.ok(num(m[2]) < 0);
  assert.match(text, /senza i dividendi distribuiti nel periodo/);
  assert.match(text, /con i dividendi \+14,[0-9]%/);
  // senza dividendi una sola percentuale, quella del prezzo
  const n = factors(0.08, 0.25, 1095);
  const t0 = priceNote(buyPrices(50, 50, n.pxF, n.grossF));
  assert.doesNotMatch(t0, /dividendi/);
  const m0 = t0.match(/prezzo più probabile ([0-9.,]+) €: ([+−-]?[0-9.,]+)% dal prezzo di acquisto/);
  near(num(m0[1]) / 50 - 1, num(m0[2]) / 100, 0.0011);
});

test('app.js: nelle sezioni live prezzo attuale, prezzo più probabile e differenze usano il prezzo di acquisto', () => {
  const calc = fnBody('rowValuesCalc');
  assert.match(calc, /price: lvRow \? \(lvRow\.price > 0 \? lvRow\.price : null\) : q\?\.priceEur \?\? null/);
  for (const k of ['pxDiff', 'pxMed', 'pm6', 'pm6Now', 'pm6L52']) {
    const line = calc.split(/\r?\n/).find((s) => s.includes(`defineProperty(v, '${k}',`));
    assert.ok(line && /get: \(\) => \{ if \(lvRow\) (return|\{ const t =) lvPx\(/.test(line), `${k}: nelle sezioni live dal prezzo di acquisto`);
  }
  assert.match(fnBody('npBuy'), /buyPrices\(base, v\.price, /);
  assert.match(fnBody('npCell'), /priceNote\(b\)/);
});

// ---- D3: gli indicatori «gli stessi del netto più probabile» usano la distribuzione vista dal prezzo di acquisto ----

test('sezioni live: probabilità di perdita, guadagno tipico e caso sfavorevole vengono dalla stessa distribuzione della cella «comprando adesso»', () => {
  const dist = forecast(0.08, 0.25, 365); // +8% l'anno, volatilità 25%, 1 anno
  dist.rg = { median: 123 }; // valore già calcolato sulla distribuzione della previsione: non deve passare a quella spostata
  const cell = buyNet(dist, 100, 105); // previsione calcolata a 100 €, prezzo di acquisto 105 €
  const d = buyDist(dist, 100, 105);
  assert.equal(d.rg, undefined);
  near(netQuantile(d, 0.5), cell.median); // guadagno tipico e mediana della scheda = netto più probabile della cella
  near(riskGain(d).median, cell.median);
  near(netQuantile(d, 0.1), cell.p10, 1e-6);
  near(expectedLoss(d.lnMean, d.sigma, d.tax, d.costs), cell.expLoss);
  // la distribuzione della previsione è più favorevole: guadagno tipico positivo e perdita meno probabile
  const lossAtBase = 1 - probNetAtLeast(dist, 0);
  const lossAtBuy = 1 - probNetAtLeast(d, 0);
  assert.ok(cell.median < 0 && netQuantile(dist, 0.5) > 0.03);
  assert.equal(Math.round(lossAtBase * 100), 43);
  assert.equal(Math.round(lossAtBuy * 100), 51);
  assert.ok(riskGain(d).riskAdj < riskGain({ lnMean: dist.lnMean, sigma: dist.sigma, tax: dist.tax, costs: dist.costs }).riskAdj);
  assert.equal(buyDist(dist, 100, 150), null, 'prezzi non confrontabili: nessuna distribuzione');
  assert.equal(buyDist(dist, 100, 70), null);
  assert.equal(buyDist({ ...dist, sigma: 0 }, 100, 105), null);
  assert.equal(buyDist(null, 100, 105), null);
});

test('sezioni live: la distribuzione vista dal prezzo di acquisto non è mai più favorevole di quella della previsione (da 1 giorno a 5 anni)', () => {
  for (const days of [1, 7, 14, 30, 60, 90, 365, 1095, 1825]) {
    const dist = forecast(0.12, 0.3, days);
    for (const ratio of [0.72, 0.9931, 1, 1.03, 1.3]) {
      const d = buyDist(dist, 100, 100 * ratio);
      const cell = buyNet(dist, 100, 100 * ratio);
      assert.ok(d.lnMean <= dist.lnMean + 1e-15, `${days} gg, rapporto ${ratio}`);
      if (ratio <= 1) near(d.lnMean, dist.lnMean); // prezzo più basso: la previsione così com'è, nessun guadagno in più
      near(netQuantile(d, 0.5), cell.median);
      assert.ok(probNetAtLeast(d, 0.25) <= probNetAtLeast(dist, 0.25) + 1e-12);
      assert.ok(1 - probNetAtLeast(d, 0) >= 1 - probNetAtLeast(dist, 0) - 1e-12);
    }
  }
});

test('app.js: nelle sezioni live gli indicatori della riga e della scheda ricevono la voce del quadro (prezzo di acquisto)', () => {
  assert.match(fnBody('distCached'), /function distCached\(inst, d, v = null\)/);
  assert.match(fnBody('distCached'), /buyDist\(dist, forecastBase\(v\.symbol\), v\.price/);
  assert.match(fnBody('rgCached'), /distCached\(inst, d, v\)/);
  assert.match(fnBody('probDiff'), /distCached\(inst, d, v\)/);
  assert.match(fnBody('evOf'), /rgCached\(inst, days, lv\)/);
  assert.match(fnBody('pvOf'), /distCached\(inst, days, lv\)/);
  assert.match(fnBody('probCardShort'), /distCached\(inst, days, v\)/);
  const calc = fnBody('rowValuesCalc');
  for (const s of ['evOf(i, d, lvRow).ratio', 'pvOf(i, col, lvRow).ratio', 'distCached(i, 365, lvRow)', 'asymQuick(distCached(i, d, lvRow))', 'probDiff(i, d, sim, lvRow)']) assert.ok(calc.includes(s), s);
  assert.equal(calc.split('rgCached(i, d, lvRow)').length - 1, 2, 'guadagno bilanciato e guadagno corretto per il rischio');
  // nessun indicatore della riga resta sulla distribuzione della previsione
  assert.doesNotMatch(calc, /(distCached|rgCached)\(i, (d|365)\)/);
  assert.doesNotMatch(calc, /probDiff\(i, d, sim\)/);
  const detail = fnBody('renderDetail');
  assert.ok(detail.includes("probCardShort(inst, 365, '1 anno', lv)") && detail.includes("probCardShort(inst, 1095, '3 anni', lv)"));
  assert.ok(detail.includes('rgCached(inst, d, lv)') && detail.includes('distCached(inst, 365, lv)'));
});

// ---- D5: a borsa chiusa i testi non dicono «comprando adesso» ----

const FRI_OPEN = Date.parse('2026-12-04T14:02:00Z'); // venerdì, seduta in corso
const SAT = Date.parse('2026-12-05T09:12:00Z'); // sabato mattina: borsa chiusa

test('borsa aperta o chiusa secondo il calendario dell’app (lunedì–venerdì, 06:00–22:00 UTC)', () => {
  assert.equal(marketClosed(FRI_OPEN), null);
  assert.deepEqual(marketClosed(SAT), { session: 'venerdì 04/12', reopens: 'lunedì 07/12 alle 07:00' });
  assert.deepEqual(marketClosed(Date.parse('2026-12-04T22:30:00Z')), { session: 'venerdì 04/12', reopens: 'lunedì 07/12 alle 07:00' });
  assert.deepEqual(marketClosed(Date.parse('2026-12-03T23:30:00Z')), { session: 'giovedì 03/12', reopens: 'venerdì 04/12 alle 07:00' });
  assert.equal(marketClosed(Date.parse('2026-12-07T06:00:00Z')), null, 'lunedì all’apertura');
  assert.equal(marketClosed(Date.parse('2026-12-04T21:59:00Z')), null, 'venerdì, ultimo minuto di seduta');
  assert.ok(marketClosed(Date.parse('2026-12-04T22:00:00Z')), 'venerdì alla chiusura');
  // con l'ora legale la riapertura è alle 08:00 italiane
  assert.equal(marketClosed(Date.parse('2026-07-04T10:00:00Z')).reopens, 'lunedì 06/07 alle 08:00');
});

test('a borsa aperta il testo dice «comprando adesso» e quando il prezzo è stato verificato', () => {
  assert.equal(buyWhen('104,60 €', FRI_OPEN, FRI_OPEN), 'comprando adesso a 104,60 € (LS Exchange, verificato il 04/12 alle 15:02)');
  assert.equal(buyWhen('104,60 €', null, FRI_OPEN), 'comprando adesso a 104,60 € (LS Exchange)');
  const w = liveWords(FRI_OPEN);
  assert.equal(w.shut, null);
  assert.equal(w.buy, 'comprando adesso');
  assert.equal(w.day, 'di oggi');
  assert.equal(w.warn, '');
});

test('a borsa chiusa il testo non dice «comprando adesso»: dice borsa chiusa, prezzo di chiusura di quale seduta e quando riapre', () => {
  const t = buyWhen('104,60 €', SAT, SAT);
  assert.doesNotMatch(t, /adesso|verificato|oggi/i);
  assert.match(t, /^borsa chiusa: /);
  assert.match(t, /prezzo di chiusura della seduta di venerdì 04\/12, 104,60 €/);
  assert.match(t, /letto dal PC il 05\/12 alle 10:12/);
  assert.match(t, /si può comprare solo dalla riapertura di lunedì 07\/12 alle 07:00, a un prezzo che può essere diverso/);
  const w = liveWords(SAT);
  assert.deepEqual(w.shut, marketClosed(SAT));
  for (const k of ['buy', 'head', 'day', 'warn']) {
    assert.doesNotMatch(w[k], /adesso|oggi/i, k);
    assert.match(w[k], /venerdì 04\/12/, k);
  }
  assert.match(w.head, /BORSA CHIUSA/);
  assert.match(w.head, /riapertura di lunedì 07\/12 alle 07:00/);
  assert.match(w.warn, /^Borsa chiusa: /);
  assert.match(w.warn, /riapertura di lunedì 07\/12 alle 07:00, a un prezzo che può essere diverso/);
});

test('app.js: nelle sezioni live «comprando adesso» è scritto solo dalle funzioni che guardano se la borsa è aperta', () => {
  // fuori dai commenti, app.js non scrive più da solo «comprando adesso»: lo scrivono buyWhen e liveWords (buynet.js)
  const code = APP.split(/\r?\n/).filter((s) => !/^\s*\/\//.test(s)).join('\n');
  assert.doesNotMatch(code, /comprando adesso/i);
  assert.match(fnBody('npCell'), /buyWhen\(eur\(b\.price\), b\.checked\)/);
  assert.match(fnBody('gfCell'), /buyWhen\(eur\(x\.buy\.price\), x\.buy\.checked\)/);
  assert.match(fnBody('lvCells'), /liveWords\(\)/);
  assert.match(fnBody('lvHeads'), /liveWords\(\)/);
  // la nota della sezione, l'unico testo che sul telefono si legge senza toccare, porta l'avviso di borsa chiusa
  assert.match(APP, /\$\{W\.warn \? ` · <b>⚠ \$\{W\.warn\}<\/b>` : ''\}/);
});

// ---- D6: i testi dicono esattamente che cosa fa il calcolo ----

// Esiti di autoShort (app.js) nei suoi rami: stessa forma degli oggetti che restituisce
const autoShortLike = ({ base, vol, mom, years, view = false, rho = null, evidence = true }) => {
  if (view || !mom) return { net: base, window: null, rho: null, view };
  if (Number.isFinite(rho)) { const t = momentumTilt({ net: base, vol, mom, years, rho }); return { net: t.net, window: t.window, rho, view: false }; }
  const full = momentumTilt({ net: base, vol, mom, years, rho: 1 });
  const r = evidence ? autoRho(base, full.net) : 0;
  return { net: r ? full.net : base, window: full.window, rho: r, view: false, auto: true, noEvidence: !evidence, capped: false };
};
const UP = { w1: 0.04, w4: 0.12, w13: 0.3, w26: 0.4 };
const Y30 = 30 / 365;

test('tendenza recente: «confermata» o «non confermata» solo se ha deciso la regola automatica', () => {
  assert.equal(trendState(autoShortLike({ base: 0.12, vol: 0.3, mom: UP, years: Y30 })), 'confirmed');
  assert.equal(trendState(autoShortLike({ base: -0.05, vol: 0.3, mom: UP, years: Y30 })), 'rejected');
  assert.equal(trendState(autoShortLike({ base: 0.12, vol: 0.3, mom: UP, years: Y30, evidence: false })), 'noforecast');
  // peso della tendenza impostato a mano nel Portafoglio: nessun confronto con la previsione, qualunque sia il peso
  assert.equal(autoRho(-0.05, momentumTilt({ net: -0.05, vol: 0.3, mom: UP, years: Y30, rho: 1 }).net), 0);
  for (const rho of [0.25, 1, -0.5, 0]) assert.equal(trendState(autoShortLike({ base: -0.05, vol: 0.3, mom: UP, years: Y30, rho })), 'manual');
  // previsione verificata a breve o nessun dato di tendenza: la conferma non è nemmeno valutata
  assert.equal(trendState(autoShortLike({ base: 0.12, vol: 0.3, mom: UP, years: Y30, view: true })), 'view');
  assert.equal(trendState(autoShortLike({ base: 0.12, vol: 0.3, mom: UP, years: Y30, view: true, rho: 0.25 })), 'view');
  assert.equal(trendState(autoShortLike({ base: 0.12, vol: 0.3, mom: null, years: Y30 })), 'nodata');
  assert.equal(trendState({ net: 0.08, window: null, rho: 1, view: false, auto: true }), 'nodata');
  assert.equal(trendState(null), null);
});

test('testo del rialzo: fino a 90 giorni con la tendenza confermata si scrive il rialzo usato nel periodo e quanto viene dalla tendenza', () => {
  const full = momentumTilt({ net: 0.12, vol: 0.3, mom: UP, years: Y30, rho: 1 });
  const h = projectShort({ cagr: full.net, ter: 0, tax: 0.26, net: full.net }, CAP, Y30, { vol: 0.3, orderCost: 1, positions: 1 });
  near(h.mu, 0.0941, 5e-4);
  const s = riseNote({ days: 30, periodMove: h.mu, rate: 0.12, trend: 'confirmed' });
  assert.match(s, /^rialzo atteso usato nel calcolo: \+9,4% nel periodo/);
  assert.match(s, /la sola previsione \(\+12,0%\/anno\) darebbe \+0,9%/);
  assert.match(s, /il resto viene dalla tendenza recente \(confermata dalla previsione/);
  // con il limite al rendimento annuo previsto lo si dice
  assert.match(riseNote({ days: 90, periodMove: 0.12, rate: 0.12, trend: 'confirmed', capped: true }), /non oltre il rendimento annuo previsto/);
});

test('testo del rialzo: «confermata / non confermata dalla previsione» mai con il peso a mano o quando non è stata valutata', () => {
  const only = 1.12 ** Y30 - 1;
  assert.equal(riseNote({ days: 30, periodMove: only, rate: 0.12, trend: 'rejected' }), 'rialzo atteso usato nel calcolo: +0,9% nel periodo (previsione +12,0%/anno), senza la tendenza recente (non confermata dalla previsione: va nella direzione opposta)');
  const manual = riseNote({ days: 30, periodMove: 0.03, rate: -0.05, trend: 'manual', trendRho: 0.25 });
  assert.doesNotMatch(manual, /confermata/);
  assert.match(manual, /peso della tendenza recente impostato a mano nel Portafoglio \(25%\): non è confrontata con la previsione/);
  assert.match(manual, /la sola previsione \([-−]5,0%\/anno\) darebbe [-−]0,4%/);
  for (const [trend, re] of [['view', /previsione verificata a breve/], ['nodata', /dato della tendenza non disponibile/], ['noforecast', /manca una previsione propria dello strumento/]]) {
    const s = riseNote({ days: 30, periodMove: only, rate: 0.12, trend });
    assert.doesNotMatch(s, /confermata/, trend);
    assert.match(s, /senza la tendenza recente/, trend);
    assert.match(s, re, trend);
  }
});

test('testo del rialzo: oltre 1 anno si scrive il tasso medio usato, non la previsione del primo anno', () => {
  const s3 = riseNote({ days: 1095, periodMove: 1.25 * 1.08 ** 2 - 1, rate: 0.25, rateLong: 0.08, rateYears: 1 });
  assert.match(s3, /^rialzo atteso usato nel calcolo: \+45,8% nel periodo, in media \+13,4%\/anno/);
  assert.match(s3, /la previsione di \+25,0%\/anno vale per il primo anno, poi il rendimento atteso di lungo periodo \(\+8,0%\/anno\)/);
  assert.match(riseNote({ days: 1825, periodMove: 1.25 * 1.08 ** 4 - 1, rate: 0.25, rateLong: 0.08, rateYears: 1 }), /^rialzo atteso usato nel calcolo: \+70,1% nel periodo, in media \+11,2%\/anno/);
  assert.equal(riseNote({ days: 365, periodMove: 0.12, rate: 0.12, rateYears: 1 }), 'rialzo atteso usato nel calcolo: +12,0% nel periodo (previsione +12,0%/anno)');
  // previsione negativa: non è un «rialzo»
  assert.match(riseNote({ days: 30, periodMove: 0.95 ** Y30 - 1, rate: -0.05, trend: 'rejected' }), /^calo atteso usato nel calcolo: [-−]0,4% nel periodo \(previsione [-−]5,0%\/anno\)/);
  // costi annui del fondo: il rialzo usato è già al netto, lo si dice
  assert.match(riseNote({ days: 365, periodMove: 0.118, rate: 0.12, ter: 0.002, rateYears: 1 }), /\(previsione \+12,0%\/anno, meno i costi annui del fondo 0,20%\)/);
  // se il rialzo usato non è quello della sola previsione (media con gli ultimi aggiornamenti), lo si dice
  assert.match(riseNote({ days: 30, periodMove: 0.021, rate: 0.12, trend: 'rejected' }), /la sola previsione \(\+12,0%\/anno\) darebbe \+0,9%: la differenza viene dalla media con gli ultimi aggiornamenti/);
  assert.equal(riseNote({ days: 30, periodMove: null, rate: 0.12 }), 'previsione +12,0%/anno');
});

test('il rialzo di oggi non è tolto: esce solo la distanza tra prezzo di acquisto e prezzo della previsione, e i testi lo dicono', () => {
  // ieri 100, previsione ricalcolata a 103,90, prezzo di acquisto 104,00: è tolto lo 0,1%, non il +4% di oggi
  const dist = forecast(0.12, 0.3, 30);
  const shown = buyNet(dist, 103.9, 104);
  near(shown.moved, 0.1 / 103.9, 1e-12);
  assert.ok(shown.median > 0 && buyNet(dist, 100, 104).median < 0);
  const open = liveWords(FRI_OPEN);
  assert.match(open.rule, /^Il rialzo di oggi NON è tolto dal guadagno/);
  assert.match(open.rule, /Si toglie solo la differenza tra il prezzo di acquisto e il prezzo su cui è calcolata la previsione, quando il prezzo di acquisto è più alto/);
  assert.match(open.rule, /se è più basso non si aggiunge nulla/);
  assert.match(open.rule, /prezzo obiettivo degli analisti.*neanche lì il rialzo di oggi è tolto/);
  assert.match(open.ruleShort, /^il rialzo di oggi non viene tolto/);
  const shut = liveWords(SAT);
  assert.match(shut.rule, /^Il rialzo della seduta di venerdì 04\/12 NON è tolto dal guadagno/);
  assert.doesNotMatch(shut.rule + shut.ruleShort, /oggi|adesso/i);
});

test('app.js: nessun testo delle sezioni live dice che il rialzo di oggi è tolto; lo stato della tendenza viene da trendState', () => {
  assert.doesNotMatch(APP, /Se oggi il prezzo è già salito, quel rialzo è già avvenuto e non è contato/);
  assert.doesNotMatch(APP, /il rialzo già avvenuto oggi non è contato due volte/);
  assert.doesNotMatch(APP, /trend = !!t\.rho/);
  const stats = fnBody('npStats');
  assert.match(stats, /trend = trendState\(t\)/);
  assert.match(stats, /rateLong/);
  const cell = fnBody('npCell');
  assert.match(cell, /riseNote\(\{ days: d, periodMove: x\.periodMove, rate: x\.rate, ter: x\.ter, trend: x\.trend, trendRho: x\.trendRho, capped: x\.trendCapped, rateLong: x\.rateLong, rateYears: x\.rateYears \}\)/);
  assert.doesNotMatch(cell, /confermata dalla previsione/);
  assert.doesNotMatch(cell, /rialzo atteso dalla previsione/);
  // intestazione e nota prendono la regola dal testo provato qui sopra; la tendenza è citata solo sotto 1 anno
  assert.match(APP, /\$\{W\.rule\}/);
  assert.match(APP, /\$\{W\.ruleShort\}/);
  assert.match(APP, /d < 365 \? ', con la tendenza recente solo se la previsione la conferma/);
});

// ---- D7: il prezzo di LS Exchange è un prezzo medio; lo spread impostato è un costo del giro completo ----

test('lo spread impostato è tolto dal netto comprando adesso (il prezzo di LS Exchange è la media tra acquisto e vendita)', () => {
  const dist = forecast(0.12, 0.3, 7);
  const no = buyNet(dist, 100, 100);
  const sp = buyNet(dist, 100, 100, 0.002); // spread 0,2%
  assert.equal(Math.round(no.median * CAP), 8);
  assert.equal(Math.round(sp.median * CAP), -9, 'con lo spread dello 0,2% il più probabile a 7 giorni è una perdita');
  assert.ok(sp.p < 0.5 && sp.p < no.p);
  assert.ok(sp.real < no.real && sp.p10 < no.p10 && sp.expLoss > no.expLoss);
  assert.equal(sp.spread, 0.002);
  near(sp.gross, no.gross); // il rialzo del prezzo non cambia: lo spread è un costo
  // come comprare al prezzo più alto e vendere a quello più basso
  const ask = buyNet({ ...dist, lnMean: dist.lnMean + Math.log(1 - 0.001) }, 100, 100 * 1.001);
  near(ask.median, sp.median, 1e-5);
  // spread 0 (valore predefinito): non cambia nulla
  assert.deepEqual({ ...buyNet(dist, 100, 100, 0) }, { ...no });
  assert.deepEqual({ ...buyNet(dist, 100, 100, null) }, { ...no });
  assert.deepEqual({ ...buyNet(dist, 100, 100, -0.01) }, { ...no }, 'uno spread negativo non è un guadagno');
});

test('lo spread pesa come negli scenari simulati (netReturn), che lo comprendono già: al guadagno netto reale non si toglie una seconda volta', () => {
  const dist = forecast(0.12, 0.3, 365);
  const g = Math.exp(dist.lnMean) - 1;
  const o = { ...DEFAULT_OPTIONS, amount: CAP, orderCost: 1, taxRate: 26 };
  const mc = netReturn(g, { ...o, spreadPct: 0 }) - netReturn(g, { ...o, spreadPct: 0.5 });
  assert.ok(mc > 0.003, 'gli scenari simulati tolgono lo spread impostato');
  near(mc, buyNet(dist, 100, 100).median - buyNet(dist, 100, 100, 0.005).median, 2e-5);
  assert.equal(buyReal.length, 3, 'buyReal non ha un parametro per lo spread');
  assert.match(fnBody('gfOf'), /buyReal\(\{[^}]*\}, base, lv\.price\)/);
});

test('più spread: mai più netto, più probabilità di guadagno o meno perdite attese (da 1 giorno a 5 anni)', () => {
  for (const days of [1, 7, 14, 30, 60, 90, 365, 1095, 1825]) {
    const dist = forecast(0.12, 0.3, days);
    for (const ratio of [0.9931, 1, 1.03]) {
      let prev = buyNet(dist, 100, 100 * ratio, 0);
      for (const s of [0.001, 0.002, 0.005, 0.02]) {
        const x = buyNet(dist, 100, 100 * ratio, s);
        for (const k of ['median', 'real', 'p', 'p10', 'low', 'high']) assert.ok(x[k] <= prev[k] + 1e-12, `${days} gg, rapporto ${ratio}, spread ${s}: ${k}`);
        assert.ok(x.expLoss >= prev.expLoss - 1e-12, `${days} gg, rapporto ${ratio}, spread ${s}: perdite attese`);
        // gli indicatori di rischio usano la stessa distribuzione, spread compreso
        near(netQuantile(buyDist(dist, 100, 100 * ratio, s), 0.5), x.median);
        prev = x;
      }
    }
  }
});

test('testo dei costi: dice che il prezzo è una media e che cosa è tolto e che cosa no', () => {
  const zero = costNote(0);
  assert.match(zero, /dopo l’imposta sulla plusvalenza e le commissioni dei due ordini/);
  assert.match(zero, /il prezzo di LS Exchange è la media tra il prezzo a cui si compra e quello a cui si vende/);
  assert.match(zero, /la differenza tra i due \(spread\) non è tolta/);
  assert.match(zero, /«Spread stimato azioni\/ETF» è 0%/);
  assert.match(zero, /imposta di bollo dello 0,20% l’anno/);
  assert.doesNotMatch(zero, /dopo imposta e costi/);
  const set = costNote(0.002);
  assert.match(set, /le commissioni dei due ordini e lo spread impostato \(0,20%, «Spread stimato azioni\/ETF» nelle impostazioni\)/);
  assert.match(set, /il prezzo di LS Exchange è la media tra il prezzo a cui si compra e quello a cui si vende/);
  assert.match(set, /l’imposta di bollo dello 0,20% l’anno non è tolta/);
  // versione breve per la nota della sezione
  assert.match(costNote(0, true), /spread e imposta di bollo non sono tolti/);
  assert.match(costNote(0.002, true), /spread impostato \(0,20%\).*imposta di bollo non è tolta/);
});

test('app.js: nelle sezioni live lo spread impostato entra nel calcolo e i testi non dicono più solo «dopo imposta e costi»', () => {
  assert.match(APP, /const buySpread = \(\) => Math\.max\(0, Number\(state\.settings\.mc\.spreadPct\) \|\| 0\) \/ 100;/);
  assert.match(fnBody('npBuy'), /buyNet\(x\.dist, base, v\.price, buySpread\(\)\)/);
  assert.match(fnBody('distCached'), /buyDist\(dist, forecastBase\(v\.symbol\), v\.price, buySpread\(\)\)/);
  assert.match(fnBody('npCell'), /\$\{sum\}, \$\{costNote\(b\.spread\)\}/);
  const live = APP.split(/\r?\n/).filter((s) => /W\.head|W\.ruleShort/.test(s));
  assert.equal(live.length, 2, 'intestazione e nota delle sezioni live');
  for (const s of live) {
    assert.doesNotMatch(s.split(' : `Guadagno netto PIÙ PROBABILE')[0], /dopo imposta e costi/);
    assert.match(s, /costNote\(buySpread\(\)/);
  }
});

// ---- D9: segni, cifre e righe impilate nelle celle ----

test('app.js: le celle «Più probabile» e «Guadagno netto reale» scrivono gli importi con format.js e impilano le righe', () => {
  assert.match(APP, /import \{ pct, pctSigned, eur, eur0, eurSigned, signClass, netLines, cls \} from '\.\/format\.js';/);
  const np = fnBody('npCell');
  // nessun formattatore locale: segno e colore dal valore arrotondato, punto delle migliaia (eurSigned, signClass in format.js)
  assert.ok(!/toLocaleString/.test(np), 'npCell non deve scrivere importi con toLocaleString');
  assert.ok(!/eurS\b/.test(np));
  assert.ok(!/cls\(val\)/.test(np), 'il colore della cella segue il valore arrotondato');
  // righe corte una sotto l'altra, uguali nelle sezioni live e nelle altre
  assert.match(np, /const sub = netLines\(\{ real: x\.real \?\? x\.median, p: x\.p, medianEur: x\.medianEur, lossEur: x\.expLoss != null \? x\.expLoss \* cap : null \}\)\.map\(\(t\) => `<span class="eur">\$\{t\}<\/span>`\)\.join\(''\);/);
  assert.equal(np.split('<td class="num ${signClass(val)}" title="${tip}"><b class="big">${eurSigned(val)}</b>${sub}</td>').length - 1, 2);
  const gf = fnBody('gfCell');
  assert.ok(!/toLocaleString/.test(gf), 'gfCell non deve scrivere importi con toLocaleString');
  assert.match(gf, /const e = \(z\) => eurSigned\(z \* amount\);/);
  assert.match(gf, /class="num pv-col \$\{signClass\(x\.value \* amount\)\}"/);
});

// ---- D10: legenda e voci del menu descrivono le sezioni live come sono calcolate ora ----

test('index.html: le voci del menu e la legenda dicono come sono calcolate le sezioni «in crescita live»', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of ['liveStock', 'liveEtf']) {
    const m = html.match(new RegExp(`<option value="${id}">([^<]*)</option>`));
    assert.ok(m, `voce ${id} non trovata`);
    // il punteggio usa il netto più probabile tolte le perdite attese, dal prezzo di LS Exchange: non «netto atteso» (la media)
    assert.ok(!/netto atteso/.test(m[1]), m[1]);
    assert.match(m[1], /netto più probabile \(tolte le perdite attese\) dal prezzo di LS Exchange a 30 giorni, 90 giorni, 1 anno e 3 anni/);
    // testo fisso: non può sapere se la borsa è aperta, quindi non dice «comprando adesso»
    assert.ok(!/comprando adesso/.test(m[1]), m[1]);
  }
  const legend = html.slice(html.indexOf('<details class="np-legend"'), html.indexOf('</details>', html.indexOf('<details class="np-legend"')));
  assert.ok(legend.length > 0);
  const items = [...legend.matchAll(/<li>(.*?)<\/li>/g)].map((x) => x[1]);
  // 1) netto più probabile: nelle sezioni live parte dal prezzo di LS Exchange, con le due regole sulla distanza tra i prezzi
  assert.match(items[0], /Nelle sezioni «in crescita live» è calcolato dal prezzo di LS Exchange letto dal PC/);
  assert.match(items[0], /a borsa chiusa è il prezzo di chiusura/);
  assert.match(items[0], /se il prezzo di LS Exchange è più alto del prezzo su cui è calcolata la previsione, la differenza è tolta dal guadagno; se è più basso, non aggiunge nulla/);
  assert.match(items[0], /Il rialzo della seduta in sé non viene tolto/);
  assert.ok(items[0].includes('lo spread è tolto solo se è impostato in «Spread stimato azioni/ETF»'));
  assert.match(items[0], /media tra il prezzo a cui si compra e quello a cui si vende/);
  assert.match(items[0], /l’imposta di bollo non è tolta/);
  // 2) prezzi della riga: stesso prezzo di partenza della cella
  assert.match(items[1], /Nelle sezioni «in crescita live» il prezzo attuale è quello di LS Exchange letto dal PC/);
  assert.ok(!/comprando adesso/.test(legend), 'testo fisso: non dice «comprando adesso»');
  // nessun testo delle sezioni live dice che il rialzo della seduta è tolto dal prezzo obiettivo degli analisti
  assert.ok(!/già (salito|avvenuto)[^.]*(obiettivo|analisti)/.test(legend));
});
