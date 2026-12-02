// Sezione «ETF selezionati» (chiesta dall'utente il 2/12/2026): gli ETF che superano insieme tutti i criteri seguenti.
// Funzioni pure: i valori arrivano già calcolati dall'app. Sono stime del modello, non raccomandazioni di investimento.
//
// Valori in ingresso (frazioni: 0.05 = 5%; null = dato mancante, il criterio non è superato):
//   po3, po5, po7  rendimento netto corretto per il rischio a 3, 5 e 7 anni (in frazione del capitale)
//   eff            guadagno netto efficiente a 5 anni con la prudenza massima («scenario molto prudente»)
//   growth         crescita confermata (tendenza passata unita alla previsione del prezzo a 6 mesi)
//   analysts       potenziale secondo gli analisti a 12 mesi (media ponderata dei prezzi obiettivo dei titoli del fondo);
//   anWarn         potenziale non attendibile (fondo fermo al tetto per titolo)
//   below          quota delle sedute dell'ultimo anno chiuse sotto la linea di base (il prezzo di un anno fa)
//   leveraged      prodotto a leva o short

/**
 * Soglie: «alto» per ciascun criterio. Scelte sui dati del 2/12/2026 (2.562 ETF senza leva): ognuna delle prime cinque è
 * superata da circa un terzo degli ETF; il potenziale degli analisti del 20% è poco sotto la mediana di chi ha il dato;
 * below: al massimo il 5% delle sedute (circa 13 in un anno) sotto la linea di base, superata da circa un ETF su sei.
 */
export const ETF_TOP = { po3: 0.08, po5: 0.15, po7: 0.24, eff: 0.12, growth: 0.03, analysts: 0.2, below: 0.05 };
/** La sezione non resta con meno di ETF_TOP_MIN strumenti: i posti liberi vanno a chi manca al massimo ETF_TOP_MISS criteri. */
export const ETF_TOP_MIN = 5;
export const ETF_TOP_MISS = 2;

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const ge = (x, t) => fin(x) && x >= t;
const pct1 = (x) => (fin(x) ? `${x >= 0 ? '+' : '−'}${(Math.abs(x) * 100).toFixed(1).replace('.', ',')}%` : null);
const pc0 = (x) => `${Math.round(x * 100)}%`;
/** Percentuale con l'articolo giusto: «il 15%», «l’8%», «l’11%». */
export const art = (x) => { const n = Math.round(x * 100); return `${n === 8 || n === 11 || (n >= 80 && n < 90) ? 'l’' : 'il '}${n}%`; };

/** Criteri della sezione: [{ key, tag, label, ok, val }]. Un dato mancante non supera il criterio. */
export function etfTopChecks(v, t = ETF_TOP) {
  return [
    { key: 'po3', tag: 'rischio 3 anni', label: `Rendimento netto corretto per il rischio a 3 anni di almeno ${art(t.po3)}`, ok: ge(v.po3, t.po3), val: pct1(v.po3) },
    { key: 'po5', tag: 'rischio 5 anni', label: `Rendimento netto corretto per il rischio a 5 anni di almeno ${art(t.po5)}`, ok: ge(v.po5, t.po5), val: pct1(v.po5) },
    { key: 'po7', tag: 'rischio 7 anni', label: `Rendimento netto corretto per il rischio a 7 anni di almeno ${art(t.po7)}`, ok: ge(v.po7, t.po7), val: pct1(v.po7) },
    { key: 'eff', tag: 'efficiente prudente', label: `Guadagno netto efficiente a 5 anni, scenario molto prudente, di almeno ${art(t.eff)}`, ok: ge(v.eff, t.eff), val: pct1(v.eff) },
    { key: 'growth', tag: 'crescita confermata', label: `Crescita confermata di almeno ${art(t.growth)}`, ok: ge(v.growth, t.growth), val: pct1(v.growth) },
    { key: 'analysts', tag: 'analisti', label: `Potenziale secondo gli analisti di almeno ${art(t.analysts)}, attendibile`, ok: ge(v.analysts, t.analysts) && !v.anWarn, val: pct1(v.analysts) },
    { key: 'below', tag: 'linea di base', label: `Nell’ultimo anno sotto la linea di base (prezzo di un anno fa) al massimo per ${art(t.below)} delle sedute`, ok: fin(v.below) && v.below <= t.below, val: fin(v.below) ? pc0(v.below) : null },
  ];
}

/**
 * pass: ETF senza leva che supera tutti i criteri. passed/total e l'elenco servono a mostrare che cosa manca agli altri.
 * Punteggio per la classifica: prima chi supera più criteri, a parità il rendimento netto corretto per il rischio a 5 anni.
 */
export function etfTop(v, t = ETF_TOP) {
  if (!v) return null;
  const checks = etfTopChecks(v, t);
  const passed = checks.filter((c) => c.ok).length;
  const tie = fin(v.po5) ? Math.max(0, Math.min(0.999, v.po5)) : 0;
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
