// Netto più probabile COMPRANDO ADESSO (regola dell'utente, 5/12/2026): si calcola sul prezzo di acquisto, cioè il prezzo di
// LS Exchange (la borsa di Trade Republic) verificato dal PC, sul rialzo atteso dalla previsione e sulla volatilità.
// La previsione nasce su un prezzo (`base`) e porta a un prezzo più probabile in euro a fine periodo: chi compra a un prezzo
// diverso ha un margine diverso. Se oggi il prezzo è già salito, quella parte del rialzo atteso è già avvenuta (confermata) e
// non resta da guadagnare; se è più basso, il margine è più largo. Funzioni pure.
import { normCdf, Z_P10 } from './projection.js';

const fin = (x) => typeof x === 'number' && Number.isFinite(x);

/** Oltre questi limiti tra prezzo di acquisto e prezzo della previsione i due prezzi non sono confrontabili (altra quotazione, frazionamento, dato sbagliato): nessun calcolo. */
export const BUY_RATIO = [0.7, 1.5];

/**
 * @param dist  distribuzione del periodo secondo la previsione, riferita al prezzo `base`:
 *              { lnMean: media del logaritmo di (1 + rendimento lordo), sigma: volatilità del periodo (σ annua × √anni),
 *                tax: aliquota sulla plusvalenza, costs: costi degli ordini in frazione del capitale }
 * @param base  prezzo su cui è stata calcolata la previsione
 * @param buy   prezzo di acquisto (LS Exchange, verificato)
 * @returns null se manca un dato o i prezzi non sono confrontabili; altrimenti, in frazione del capitale investito:
 *   moved   quanto il prezzo di acquisto dista dal prezzo della previsione (0,03 = già salito del 3%: rialzo già avvenuto)
 *   gross   rialzo lordo più probabile dal prezzo di acquisto a fine periodo (mediano: la volatilità lo abbassa)
 *   median  netto più probabile, dopo imposta e costi (metà dei casi meglio, metà peggio)
 *   p       probabilità di chiudere in guadagno dopo i costi
 *   p10     netto nel caso sfavorevole: in 1 caso su 10 va peggio di così
 *   low, high  netto con il prezzo una volatilità sotto e una sopra il più probabile (circa 2 casi su 3 stanno in mezzo)
 */
export function buyNet(dist, base, buy) {
  if (!dist || !fin(dist.lnMean) || !(dist.sigma > 0) || !(base > 0) || !(buy > 0)) return null;
  const ratio = buy / base;
  if (!(ratio > BUY_RATIO[0] && ratio < BUY_RATIO[1])) return null;
  const tax = fin(dist.tax) ? dist.tax : 0.26;
  const costs = fin(dist.costs) && dist.costs > 0 ? dist.costs : 0;
  const a = dist.lnMean - Math.log(ratio); // stesso prezzo più probabile in euro, visto dal prezzo di acquisto
  const net = (z) => {
    const g = Math.exp(a + z * dist.sigma) - 1;
    return Math.max(-1, g - (g > 0 ? g * tax : 0) - costs); // non si perde più del capitale investito
  };
  return { moved: ratio - 1, gross: Math.exp(a) - 1, median: net(0), p: normCdf((a - Math.log(1 + costs)) / dist.sigma), p10: net(Z_P10), low: net(-1), high: net(1) };
}
