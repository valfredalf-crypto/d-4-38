// Sezione «ETF selezionati» (chiesta dall'utente il 2/12/2026): gli ETF che superano insieme tutti i criteri seguenti.
// Funzioni pure: i valori arrivano già calcolati dall'app. Sono stime del modello, non raccomandazioni di investimento.
//
// Valori in ingresso (null = dato mancante, il criterio non è superato):
//   ev3, ev5, ev7  guadagno netto efficiente a 3, 5 e 7 anni ÷ volatilità annua × 100 (numero puro: 0,30 ÷ 0,15 × 100 = 200).
//                  Sostituisce il rendimento netto corretto per il rischio, su richiesta dell'utente del 2/12/2026.
//   eff            guadagno netto efficiente a 5 anni (frazione del capitale), con la prudenza adattata alla volatilità dello
//                  strumento: lo stesso della colonna «Guadagno netto efficiente» (scelta dell'utente del 2/12/2026)
//   growth         crescita confermata (frazione): tendenza passata unita alla previsione del prezzo a 6 mesi
//   below          quota delle sedute dell'ultimo anno chiuse sotto la linea di base (il prezzo di un anno fa), tra 0 e 1
//   leveraged      prodotto a leva o short
// Il potenziale secondo gli analisti NON è tra i criteri (tolto su richiesta dell'utente il 2/12/2026).

/**
 * Soglie: «alto» per ciascun criterio. Scelte sui dati del 2/12/2026 (2.562 ETF senza leva): ciascuna delle prime cinque è
 * superata da circa un terzo degli ETF (rapporto efficiente ÷ volatilità: mediane 92 / 167 / 250 a 3, 5 e 7 anni;
 * netto efficiente a 5 anni: mediana 20%); below: al massimo il 5% delle sedute (circa 13 in un anno) sotto la linea di base,
 * superata da circa un ETF su sei.
 */
export const ETF_TOP = { ev3: 105, ev5: 190, ev7: 290, eff: 0.26, growth: 0.03, below: 0.05 };
/** La sezione non resta con meno di ETF_TOP_MIN strumenti: i posti liberi vanno a chi manca al massimo ETF_TOP_MISS criteri. */
export const ETF_TOP_MIN = 5;
export const ETF_TOP_MISS = 2;

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const ge = (x, t) => fin(x) && x >= t;
const pct1 = (x) => (fin(x) ? `${x >= 0 ? '+' : '−'}${(Math.abs(x) * 100).toFixed(1).replace('.', ',')}%` : null);
const pc0 = (x) => `${Math.round(x * 100)}%`;
const num0 = (x) => (fin(x) ? `${x < 0 ? '−' : ''}${Math.round(Math.abs(x))}` : null);
/** Percentuale con l'articolo giusto: «il 15%», «l’8%», «l’11%». */
export const art = (x) => {
  const n = Math.round(x * 100);
  return `${n === 0 ? 'lo ' : n === 1 || n === 8 || n === 11 || (n >= 80 && n < 90) ? 'l’' : 'il '}${n}%`;
};

/** Criteri della sezione: [{ key, tag, label, ok, val }]. Un dato mancante non supera il criterio. */
export function etfTopChecks(v, t = ETF_TOP) {
  const ev = (key, years, thr) => ({ key, tag: `efficiente/volatilità ${years} anni`, label: `Guadagno netto efficiente a ${years} anni ÷ volatilità × 100 di almeno ${thr}`, ok: ge(v[key], thr), val: num0(v[key]) });
  return [
    ev('ev3', 3, t.ev3),
    ev('ev5', 5, t.ev5),
    ev('ev7', 7, t.ev7),
    { key: 'eff', tag: 'netto efficiente', label: `Guadagno netto efficiente a 5 anni (prudenza adattata alla volatilità) di almeno ${art(t.eff)}`, ok: ge(v.eff, t.eff), val: pct1(v.eff) },
    { key: 'growth', tag: 'crescita confermata', label: `Crescita confermata di almeno ${art(t.growth)}`, ok: ge(v.growth, t.growth), val: pct1(v.growth) },
    { key: 'below', tag: 'linea di base', label: `Nell’ultimo anno sotto la linea di base (prezzo di un anno fa) al massimo per ${art(t.below)} delle sedute`, ok: fin(v.below) && v.below <= t.below, val: fin(v.below) ? pc0(v.below) : null },
  ];
}

/**
 * pass: ETF senza leva che supera tutti i criteri. passed/total e l'elenco servono a mostrare che cosa manca agli altri.
 * Punteggio per la classifica: prima chi supera più criteri, a parità il rapporto guadagno efficiente ÷ volatilità a 5 anni.
 */
export function etfTop(v, t = ETF_TOP) {
  if (!v) return null;
  const checks = etfTopChecks(v, t);
  const passed = checks.filter((c) => c.ok).length;
  const tie = fin(v.ev5) ? Math.max(0, Math.min(0.999, v.ev5 / 1000)) : 0;
  return { pass: !v.leveraged && passed === checks.length, passed, total: checks.length, score: passed + tie, leveraged: !!v.leveraged, checks };
}

/**
 * Completamento: se gli ETF che superano tutti i criteri sono meno di `n`, i posti liberi vanno a quelli (senza leva) che ne
 * mancano al massimo ETF_TOP_MISS, in ordine di punteggio. items: [{ symbol, x }] con x = esito di etfTop.
 * Restituisce l'insieme dei simboli aggiunti.
 */
export function etfTopFill(items, n = ETF_TOP_MIN) {
  let full = 0;
  const cand = [];
  for (const it of items || []) {
    const x = it?.x;
    if (!x || x.leveraged) continue;
    if (x.pass) full++;
    else if (x.total - x.passed <= ETF_TOP_MISS) cand.push(it);
  }
  if (full >= n) return new Set();
  cand.sort((a, b) => b.x.score - a.x.score || (a.symbol < b.symbol ? -1 : 1));
  return new Set(cand.slice(0, n - full).map((it) => it.symbol));
}
