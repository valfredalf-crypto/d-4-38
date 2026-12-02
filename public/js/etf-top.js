// Sezione «ETF selezionati» (chiesta dall'utente il 2/12/2026): gli ETF che superano insieme tutti i criteri seguenti.
// Funzioni pure: i valori arrivano già calcolati dall'app. Sono stime del modello, non raccomandazioni di investimento.
//
// Valori in ingresso (null = dato mancante, il criterio non è superato):
//   rw3, rw5, rw7  rendimento netto corretto per il rischio a 3, 5 e 7 anni, ponderato per la crescita attesa (growthWeighted):
//                  per gli ETF l'utente ha chiesto questo, e non il rapporto guadagno efficiente ÷ volatilità (2/12/2026)
//   eff            guadagno netto efficiente a 5 anni (frazione del capitale), con la prudenza adattata alla volatilità dello
//                  strumento: lo stesso della colonna «Guadagno netto efficiente» (scelta dell'utente del 2/12/2026)
//   growth         crescita confermata (frazione): tendenza passata unita alla previsione del prezzo a 6 mesi
//   below          quota delle sedute dell'ultimo anno chiuse sotto la linea di base (il prezzo di un anno fa), tra 0 e 1
//   leveraged      prodotto a leva o short
// Il potenziale secondo gli analisti NON è tra i criteri (tolto su richiesta dell'utente il 2/12/2026).

/**
 * Soglie: «alto» per ciascun criterio. Scelte sui dati del 2/12/2026 (2.562 ETF senza leva): ciascuna delle prime cinque è
 * superata da circa un terzo degli ETF (rendimento per il rischio ponderato per la crescita: mediane 6,6% / 12,9% / 20,9% a
 * 3, 5 e 7 anni, terzo migliore da 8,4% / 16,1% / 25,5%; netto efficiente a 5 anni: mediana 20%); below: al massimo il 5%
 * delle sedute (circa 13 in un anno) sotto la linea di base, superata da poco più di un ETF su quattro.
 */
export const ETF_TOP = { rw3: 0.085, rw5: 0.16, rw7: 0.255, eff: 0.26, growth: 0.03, below: 0.05 };
/** La sezione non resta con meno di ETF_TOP_MIN strumenti: i posti liberi vanno a chi manca al massimo ETF_TOP_MISS criteri. */
export const ETF_TOP_MIN = 5;
export const ETF_TOP_MISS = 2;

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const ge = (x, t) => fin(x) && x >= t;
const pct1 = (x) => (fin(x) ? `${x >= 0 ? '+' : '−'}${(Math.abs(x) * 100).toFixed(1).replace('.', ',')}%` : null);
const pc0 = (x) => `${Math.round(x * 100)}%`;

/**
 * Rendimento netto corretto per il rischio ponderato per la crescita attesa: il rendimento per il rischio, aumentato (o
 * ridotto) in proporzione alla crescita confermata. rendimento + |rendimento| × crescita: con rendimento positivo è
 * rendimento × (1 + crescita); il valore assoluto fa sì che una crescita positiva migliori sempre il valore e una negativa
 * lo peggiori sempre, anche quando il rendimento è negativo. Esempio: +35% con crescita +6% dà +37,1%; con crescita −6%, +32,9%.
 * La crescita è limitata a ±100%. null se manca uno dei due dati (nessun vantaggio a chi non ha la previsione).
 */
export function growthWeighted(riskReturn, growth) {
  if (!fin(riskReturn) || !fin(growth)) return null;
  return riskReturn + Math.abs(riskReturn) * Math.max(-1, Math.min(1, growth));
}
/** Percentuale con l'articolo giusto: «il 15%», «l’8%», «l’8,5%», «l’11%»; un decimale solo se serve. */
export const art = (x) => {
  const n = Math.round(x * 1000) / 10;
  const whole = Math.floor(n);
  return `${whole === 0 ? 'lo ' : whole === 1 || whole === 8 || whole === 11 || (whole >= 80 && whole < 90) ? 'l’' : 'il '}${String(n).replace('.', ',')}%`;
};

/** Criteri della sezione: [{ key, tag, label, ok, val }]. Un dato mancante non supera il criterio. */
export function etfTopChecks(v, t = ETF_TOP) {
  const rw = (key, years, thr) => ({ key, tag: `rend. rischio con crescita ${years} anni`, label: `Rendimento netto corretto per il rischio a ${years} anni, ponderato per la crescita attesa, di almeno ${art(thr)}`, ok: ge(v[key], thr), val: pct1(v[key]) });
  return [
    rw('rw3', 3, t.rw3),
    rw('rw5', 5, t.rw5),
    rw('rw7', 7, t.rw7),
    { key: 'eff', tag: 'netto efficiente', label: `Guadagno netto efficiente a 5 anni (prudenza adattata alla volatilità) di almeno ${art(t.eff)}`, ok: ge(v.eff, t.eff), val: pct1(v.eff) },
    { key: 'growth', tag: 'crescita confermata', label: `Crescita confermata di almeno ${art(t.growth)}`, ok: ge(v.growth, t.growth), val: pct1(v.growth) },
    { key: 'below', tag: 'linea di base', label: `Nell’ultimo anno sotto la linea di base (prezzo di un anno fa) al massimo per ${art(t.below)} delle sedute`, ok: fin(v.below) && v.below <= t.below, val: fin(v.below) ? pc0(v.below) : null },
  ];
}

/**
 * pass: ETF senza leva che supera tutti i criteri. passed/total e l'elenco servono a mostrare che cosa manca agli altri.
 * Punteggio per la classifica: prima chi supera più criteri, a parità il rendimento per il rischio ponderato per la crescita
 * a 5 anni.
 */
export function etfTop(v, t = ETF_TOP) {
  if (!v) return null;
  const checks = etfTopChecks(v, t);
  const passed = checks.filter((c) => c.ok).length;
  const tie = fin(v.rw5) ? Math.max(0, Math.min(0.999, v.rw5 / 10)) : 0;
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
