// Sezioni «Azioni verificate» ed «ETF verificati» (3/12/2026): la classifica calcolata solo sui numeri della simulazione che il
// backtest misura (guadagno bilanciato a 1, 3 e 5 anni), e solo per gli strumenti con dati controllati. Nata dalla verifica
// chiesta dall'utente dopo l'errore della volatilità implicita: prima di indicare «i migliori» i dati devono reggere a controlli
// espliciti, e chi non li supera resta fuori con il motivo scritto. Funzioni pure: i valori arrivano dai risultati pubblicati.
// Sono stime del modello con ampio margine di errore, non raccomandazioni di investimento.
//
// Valori in ingresso (frazioni; null = dato mancante, il controllo non è superato):
//   years        anni di storico reale dello strumento (5 = almeno cinque)
//   trend        Momentum 6m/1y: prezzo medio degli ultimi 6 mesi rispetto alla media dell'ultimo anno
//   vol          volatilità annua del modello
//   vol1, vol3   volatilità annua realizzata nell'ultimo anno e negli ultimi 3 anni
//   mdd          perdita massima dal picco nello storico
//   b1, b3, b5   guadagno bilanciato della simulazione a 1, 3 e 5 anni: guadagno atteso credibile − 2,25 × perdita attesa
//   m1, m3, m5   guadagno più probabile (mediana degli scenari) a 1, 3 e 5 anni
//   leveraged    prodotto a leva o short; penny: azione sotto 0,50 €

/**
 * Soglie dei controlli.
 * - years: sotto i 5 anni di dati reali le previsioni poggiano su uno storico ricostruito e il backtest le misura peggio;
 * - trend: tendenza passata di almeno il 3% (la stessa soglia delle altre sezioni);
 * - volRatio: volatilità del modello tra il 75% e il 150% di quella realizzata (mediana normale 105%; l'errore del
 *   2/12/2026 la portava attorno al 70%);
 * - volSpan: volatilità realizzata a 3 anni tra il 55% e il 180% di quella a 1 anno: fuori da lì lo storico ha quasi
 *   sempre un salto anomalo (frazionamento non corretto dalla fonte, prezzo sbagliato);
 * - mddVol: perdita massima storica non oltre 3,5 volte la volatilità annua: una caduta dell'80% con volatilità del 19%
 *   non è credibile, è un dato sporco.
 */
export const VALID = { years: 5, trend: 0.03, volRatio: [0.75, 1.5], volSpan: [0.55, 1.8], mddVol: 3.5 };

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const pct1 = (x) => (fin(x) ? `${x >= 0 ? '+' : '−'}${(Math.abs(x) * 100).toFixed(1).replace('.', ',')}%` : null);
const pc0 = (x) => (fin(x) ? `${Math.round(x * 100)}%` : null);
const between = (x, [lo, hi]) => fin(x) && x >= lo && x <= hi;

/** Controlli: [{ key, tag, label, ok, val }]. Un dato mancante non supera il controllo. */
export function validChecks(v, t = VALID) {
  const real = fin(v.vol3) ? v.vol3 : v.vol1;
  const ratio = fin(v.vol) && fin(real) && real > 0 ? v.vol / real : null;
  const span = fin(v.vol1) && fin(v.vol3) && v.vol1 > 0 ? v.vol3 / v.vol1 : null;
  const mv = fin(v.mdd) && fin(v.vol) && v.vol > 0 ? v.mdd / v.vol : null;
  return [
    { key: 'sim', tag: 'simulazione', label: 'Simulazione completa a 1, 3 e 5 anni', ok: [v.b1, v.b3, v.b5, v.m1, v.m3, v.m5].every(fin), val: null },
    { key: 'years', tag: 'storico corto', label: `Almeno ${t.years} anni di storico reale`, ok: fin(v.years) && v.years >= t.years, val: fin(v.years) ? `${v.years} anni` : null },
    { key: 'trend', tag: 'tendenza', label: `Tendenza passata (Momentum 6m/1y) di almeno il ${Math.round(t.trend * 100)}%`, ok: fin(v.trend) && v.trend >= t.trend, val: pct1(v.trend) },
    { key: 'volRatio', tag: 'volatilità non coerente', label: `Volatilità del modello tra il ${Math.round(t.volRatio[0] * 100)}% e il ${Math.round(t.volRatio[1] * 100)}% di quella realizzata`, ok: between(ratio, t.volRatio), val: pc0(ratio) },
    { key: 'volSpan', tag: 'storico sospetto', label: `Volatilità realizzata a 3 anni tra il ${Math.round(t.volSpan[0] * 100)}% e il ${Math.round(t.volSpan[1] * 100)}% di quella a 1 anno`, ok: between(span, t.volSpan), val: pc0(span) },
    { key: 'mddVol', tag: 'perdita storica anomala', label: `Perdita massima storica non oltre ${String(t.mddVol).replace('.', ',')} volte la volatilità`, ok: fin(mv) && mv <= t.mddVol, val: fin(mv) ? `${mv.toFixed(1).replace('.', ',')} volte` : null },
  ];
}

/**
 * Esito: pass = tutti i controlli superati e strumento ammesso (né a leva né a centesimi).
 * score = ordine della classifica: somma a 1, 3 e 5 anni del guadagno bilanciato (by 'balanced') oppure del guadagno più
 * probabile, cioè la mediana degli scenari (by 'median'); null se i dati non sono completi.
 * Quale usare lo dice il confronto sul passato (lib/horizons-backtest.js, 3/12/2026, e taratura a 5 anni): per le azioni i
 * due indicatori ordinano allo stesso modo (correlazione con il reale 0,14–0,20) e il bilanciato in più pesa il rischio; per
 * gli ETF il più probabile ordina meglio (0,43 a 1 anno, 0,59 a 3, 0,49 a 5) del bilanciato (−0,28, 0,38, 0,43), che a
 * 1 anno ha ordinato al contrario. Vedi SCORE_BY.
 */
export const SCORE_BY = { stock: 'balanced', etf: 'median' };
export function validated(v, t = VALID, by = 'balanced') {
  if (!v) return null;
  const checks = validChecks(v, t);
  const excluded = !!v.leveraged || !!v.penny;
  const xs = by === 'median' ? [v.m1, v.m3, v.m5] : [v.b1, v.b3, v.b5];
  const score = xs.every(fin) ? xs[0] + xs[1] + xs[2] : null;
  return { pass: !excluded && checks.every((c) => c.ok), score, excluded, checks, failed: checks.filter((c) => !c.ok) };
}
