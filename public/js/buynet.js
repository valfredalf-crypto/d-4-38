// Netto più probabile e perdite attese COMPRANDO ADESSO (regole dell'utente, 5/12/2026): si calcolano sul prezzo di acquisto, cioè
// il prezzo di LS Exchange (la borsa di Trade Republic) verificato dal PC, sul rialzo atteso dalla previsione e sulla volatilità,
// e si ricalcolano a ogni nuova lettura del prezzo. La previsione nasce su un prezzo (`base`) e porta a un prezzo più probabile
// in euro a fine periodo: chi compra a un prezzo diverso ha un margine diverso. Se oggi il prezzo è già salito, quella parte del
// rialzo atteso è già avvenuta (confermata) e non resta da guadagnare; se è più basso, il margine è più largo. Funzioni pure.
import { normCdf, Z_P10 } from './projection.js';

const fin = (x) => typeof x === 'number' && Number.isFinite(x);

/** Oltre questi limiti tra prezzo di acquisto e prezzo della previsione i due prezzi non sono confrontabili (altra quotazione, frazionamento, dato sbagliato): nessun calcolo. */
export const BUY_RATIO = [0.7, 1.5];

/** Netto (frazione del capitale) con un rendimento lordo `g`: imposta solo sul guadagno, costi degli ordini, mai sotto −100%. */
const netOf = (g, tax, costs) => Math.max(-1, g - (g > 0 ? g * tax : 0) - costs);

/**
 * Perdite attese, in frazione del capitale: media delle perdite nette su tutti i casi (quelli in guadagno contano zero), cioè
 * probabilità di perdere × quanto si perde. È la stessa grandezza delle «perdite attese» del «Guadagno netto reale».
 * Il rendimento lordo del periodo è lognormale: ln(1 + rendimento) ha media `lnMean` e scarto `sigma`. Formula chiusa.
 */
export function expectedLoss(lnMean, sigma, tax = 0.26, costs = 0) {
  if (!fin(lnMean) || !fin(sigma) || sigma < 0) return null;
  const c = fin(costs) && costs > 0 ? costs : 0;
  const t = fin(tax) ? Math.min(Math.max(tax, 0), 0.99) : 0.26;
  if (!(sigma > 0)) return Math.max(0, -netOf(Math.exp(lnMean) - 1, t, c)); // senza volatilità c'è un solo esito
  const F = (k) => normCdf((k - lnMean) / sigma); // probabilità che ln(1 + rendimento) sia sotto k
  const M = (k) => Math.exp(lnMean + (sigma * sigma) / 2) * normCdf((k - lnMean - sigma * sigma) / sigma); // media di (1 + rendimento) in quei casi
  let loss = (1 + c) * F(0) - M(0); // prezzo finale sotto il prezzo di acquisto: si perde la discesa più i costi
  if (c > 0) {
    const k = Math.log(1 + c / (1 - t)); // guadagno lordo che, tolta l'imposta, non copre ancora i costi
    loss += (c + 1 - t) * (F(k) - F(0)) - (1 - t) * (M(k) - M(0));
    const z = Math.log(c); // non si perde più del capitale investito
    loss -= c * F(z) - M(z);
  }
  return Math.max(0, loss);
}

/**
 * Previsione di un periodo vista dal prezzo di acquisto.
 * @param dist  distribuzione del periodo secondo la previsione, riferita al prezzo `base`:
 *              { lnMean: media del logaritmo di (1 + rendimento lordo), sigma: volatilità del periodo (σ annua × √anni),
 *                tax: aliquota sulla plusvalenza, costs: costi degli ordini in frazione del capitale }
 * @param base  prezzo su cui è stata calcolata la previsione
 * @param buy   prezzo di acquisto (LS Exchange, verificato)
 * @returns null se manca un dato o i prezzi non sono confrontabili; altrimenti, in frazione del capitale investito:
 *   moved    quanto il prezzo di acquisto dista dal prezzo della previsione (0,03 = già salito del 3%: rialzo già avvenuto)
 *   gross    rialzo lordo più probabile dal prezzo di acquisto a fine periodo (mediano: la volatilità lo abbassa)
 *   median   netto più probabile, dopo imposta e costi (metà dei casi meglio, metà peggio)
 *   expLoss  perdite attese (probabilità di perdere × quanto si perde)
 *   real     netto più probabile tolte le perdite attese (median − expLoss)
 *   p        probabilità di chiudere in guadagno dopo i costi
 *   p10      netto nel caso sfavorevole: in 1 caso su 10 va peggio di così
 *   low, high  netto con il prezzo una volatilità sotto e una sopra il più probabile (circa 2 casi su 3 stanno in mezzo)
 */
export function buyNet(dist, base, buy) {
  if (!dist || !fin(dist.lnMean) || !(dist.sigma > 0) || !(base > 0) || !(buy > 0)) return null;
  const ratio = buy / base;
  if (!(ratio > BUY_RATIO[0] && ratio < BUY_RATIO[1])) return null;
  const tax = fin(dist.tax) ? dist.tax : 0.26;
  const costs = fin(dist.costs) && dist.costs > 0 ? dist.costs : 0;
  const a = dist.lnMean - Math.log(ratio); // stesso prezzo più probabile in euro, visto dal prezzo di acquisto
  const net = (z) => netOf(Math.exp(a + z * dist.sigma) - 1, tax, costs);
  const median = net(0);
  const expLoss = expectedLoss(a, dist.sigma, tax, costs);
  return { moved: ratio - 1, gross: Math.exp(a) - 1, median, expLoss, real: median - expLoss, p: normCdf((a - Math.log(1 + costs)) / dist.sigma), p10: net(Z_P10), low: net(-1), high: net(1) };
}

/**
 * «Guadagno netto reale» degli scenari simulati (scenario centrale − perdite attese) visto dal prezzo di acquisto.
 * Degli scenari sono pubblicati tre numeri riferiti al prezzo `base`: netto dello scenario centrale (`median`), perdite attese
 * (`expLoss`) e probabilità di perdita (`probLoss`). Lo scenario centrale si sposta sul prezzo di acquisto in modo esatto (stesso
 * prezzo finale in euro). Perdite attese e probabilità di perdita cambiano come cambiano, con lo stesso spostamento, quelle di
 * una distribuzione lognormale con la volatilità dello strumento (`sigma` = σ annua × √anni): le perdite attese in proporzione,
 * la probabilità per differenza. Comprando al prezzo della previsione i tre numeri restano quelli pubblicati.
 * @returns null se manca un dato o i prezzi non sono confrontabili; altrimenti { moved, median, expLoss, probLoss, value }
 */
export function buyReal({ median, expLoss, probLoss = null, sigma = null, tax = 0.26, costs = 0 }, base, buy) {
  if (!fin(median) || !fin(expLoss) || !(base > 0) || !(buy > 0)) return null;
  const ratio = buy / base;
  if (!(ratio > BUY_RATIO[0] && ratio < BUY_RATIO[1])) return null;
  const same = { moved: 0, median, expLoss, probLoss: fin(probLoss) ? probLoss : null, value: median - expLoss };
  if (Math.abs(ratio - 1) < 1e-9) return same;
  const t = fin(tax) ? Math.min(Math.max(tax, 0), 0.99) : 0.26;
  const c = fin(costs) && costs > 0 ? costs : 0;
  const g = median + c > 0 ? (median + c) / (1 - t) : median + c; // rendimento lordo dello scenario centrale
  if (!(1 + g > 0) || !(sigma > 0)) return null; // capitale azzerato nello scenario centrale, o volatilità sconosciuta
  const a0 = Math.log(1 + g);
  const a1 = a0 - Math.log(ratio);
  const l0 = expectedLoss(a0, sigma, t, c);
  const l1 = expectedLoss(a1, sigma, t, c);
  const loss = l0 > 1e-9 ? expLoss * (l1 / l0) : Math.max(0, expLoss + l1 - l0);
  const k = Math.log(1 + c / (1 - t)); // sotto questo guadagno lordo si chiude in perdita
  const prob = fin(probLoss) ? Math.min(1, Math.max(0, probLoss + normCdf((k - a1) / sigma) - normCdf((k - a0) / sigma))) : null;
  const m = netOf(Math.exp(a1) - 1, t, c);
  return { moved: ratio - 1, median: m, expLoss: Math.min(1, loss), probLoss: prob, value: m - Math.min(1, loss) };
}
