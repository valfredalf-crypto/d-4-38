// Sezione «Azioni selezionate» (chiesta dall'utente il 2/12/2026): le azioni con il rapporto guadagno netto efficiente ÷ volatilità
// più alto a 1, 2, 3 e 5 anni, insieme a crescita confermata e guadagno netto efficiente a 3 e 5 anni elevati e a una volatilità
// bassa o moderata nei periodi considerati. Funzioni pure: i valori arrivano già calcolati dall'app.
// Sono stime del modello, non raccomandazioni di investimento.
//
// Valori in ingresso (null = dato mancante, il criterio non è superato):
//   ev1, ev2, ev3, ev5  guadagno netto efficiente a 1, 2, 3 e 5 anni ÷ volatilità annua × 100 (numero puro: 0,20 ÷ 0,25 × 100 = 80).
//                       Sostituisce il rendimento netto corretto per il rischio, su richiesta dell'utente del 2/12/2026.
//   growth              crescita confermata (frazione): tendenza passata unita alla previsione del prezzo a 6 mesi
//   eff3, eff5          guadagno netto efficiente a 3 e 5 anni (frazione del capitale)
//   vol1, vol3          volatilità annua realizzata nell'ultimo anno e negli ultimi 3 anni (frazione)
//   volM                volatilità annua usata dal modello per le previsioni (frazione)
//   penny               titolo a centesimi (prezzo sotto 0,50 €): mai in elenco

/**
 * Soglie, scelte sui dati del 2/12/2026 (9.648 azioni con previsione):
 * - guadagno efficiente ÷ volatilità: i valori più alti a ogni orizzonte, cioè circa il decimo migliore tra le 3.279 azioni a
 *   volatilità contenuta (mediane 1 / 7 / 14 / 30 a 1, 2, 3 e 5 anni; 90° percentile 16 / 36 / 58 / 107);
 * - crescita confermata e guadagno netto efficiente: elevati, cioè nel quarto migliore (3%; 8% a 3 anni; 15% a 5 anni);
 * - volatilità bassa o moderata: al massimo il 30% l'anno, su tutte e tre le misure (circa 2.000 azioni su 9.648).
 * Soglia doppia sulla crescita confermata (approvata dall'utente il 2/12/2026): si entra con almeno `growth`; chi è già in
 * elenco esce solo sotto `growthKeep`. La crescita confermata dipende dalla previsione del prezzo a 6 mesi, che si muove a
 * ogni aggiornamento: con una soglia sola 132 azioni su 153 a un criterio dalla selezione entravano e uscivano di continuo
 * (57, 69 e 45 azioni in un'ora e mezza).
 */
export const STOCK_TOP = { ev1: 15, ev2: 35, ev3: 55, ev5: 105, growth: 0.03, growthKeep: 0.02, eff3: 0.08, eff5: 0.15, vol: 0.3 };
/** La sezione non resta con meno di STOCK_TOP_MIN azioni: i posti liberi vanno a chi manca al massimo STOCK_TOP_MISS criteri. */
export const STOCK_TOP_MIN = 5;
export const STOCK_TOP_MISS = 2;

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const ge = (x, t) => fin(x) && x >= t;
const le = (x, t) => fin(x) && x <= t;
const pct1 = (x) => (fin(x) ? `${x >= 0 ? '+' : '−'}${(Math.abs(x) * 100).toFixed(1).replace('.', ',')}%` : null);
const vol0 = (x) => (fin(x) ? `${Math.round(x * 100)}%` : null);
const num0 = (x) => (fin(x) ? `${x < 0 ? '−' : ''}${Math.round(Math.abs(x))}` : null);
/** Percentuale con l'articolo giusto: «il 15%», «l’8%», «l’1,5%», «lo 0,5%»; un decimale solo se serve. */
export const art = (x) => {
  const n = Math.round(x * 1000) / 10;
  const whole = Math.floor(n);
  const s = String(n).replace('.', ',');
  const a = whole === 0 ? 'lo ' : whole === 1 || whole === 8 || whole === 11 || (whole >= 80 && whole < 90) ? 'l’' : 'il ';
  return `${a}${s}%`;
};

/**
 * Criteri della sezione: [{ key, tag, label, ok, val }]. Un dato mancante non supera il criterio.
 * kept = l'azione era già in elenco all'aggiornamento precedente: per la crescita confermata vale la soglia di uscita.
 */
export function stockTopChecks(v, t = STOCK_TOP, kept = false) {
  const gMin = kept && fin(t.growthKeep) ? t.growthKeep : t.growth;
  const span = (years) => (years === 1 ? '1 anno' : `${years} anni`);
  const ev = (key, years, thr) => ({ key, tag: `efficiente/volatilità ${span(years)}`, label: `Guadagno netto efficiente a ${span(years)} ÷ volatilità × 100 di almeno ${thr}`, ok: ge(v[key], thr), val: num0(v[key]) });
  const vol = (key, what) => ({ key, tag: `volatilità ${what}`, label: `Volatilità ${what} al massimo del ${Math.round(t.vol * 100)}% l’anno`, ok: le(v[key], t.vol), val: vol0(v[key]) });
  return [
    ev('ev1', 1, t.ev1),
    ev('ev2', 2, t.ev2),
    ev('ev3', 3, t.ev3),
    ev('ev5', 5, t.ev5),
    { key: 'growth', tag: 'crescita confermata', label: gMin === t.growth ? `Crescita confermata di almeno ${art(t.growth)}` : `Crescita confermata di almeno ${art(gMin)} (già in elenco: per entrare serve ${art(t.growth)}, si esce sotto ${art(gMin)})`, ok: ge(v.growth, gMin), val: pct1(v.growth) },
    { key: 'eff3', tag: 'efficiente 3 anni', label: `Guadagno netto efficiente a 3 anni di almeno ${art(t.eff3)}`, ok: ge(v.eff3, t.eff3), val: pct1(v.eff3) },
    { key: 'eff5', tag: 'efficiente 5 anni', label: `Guadagno netto efficiente a 5 anni di almeno ${art(t.eff5)}`, ok: ge(v.eff5, t.eff5), val: pct1(v.eff5) },
    vol('vol1', 'dell’ultimo anno'),
    vol('vol3', 'degli ultimi 3 anni'),
    vol('volM', 'usata nelle previsioni'),
  ];
}

/**
 * pass: azione (non a centesimi) che supera tutti i criteri. Punteggio per la classifica: prima chi supera più criteri, a
 * parità il rapporto guadagno efficiente ÷ volatilità a 5 anni.
 * kept: era già in elenco (soglia di uscita sulla crescita). held = resta in elenco solo grazie alla soglia di uscita.
 */
export function stockTop(v, t = STOCK_TOP, kept = false) {
  if (!v) return null;
  const checks = stockTopChecks(v, t, kept);
  const passed = checks.filter((c) => c.ok).length;
  const tie = fin(v.ev5) ? Math.max(0, Math.min(0.999, v.ev5 / 1000)) : 0;
  const pass = !v.penny && passed === checks.length;
  return { pass, held: pass && !ge(v.growth, t.growth), passed, total: checks.length, score: passed + tie, excluded: !!v.penny, checks };
}

/**
 * Memoria dell'elenco tra un aggiornamento e l'altro (serve alla soglia doppia). prev = simboli in elenco finora;
 * items = [{ symbol, x, noPrice }] con x = esito di stockTop calcolato con kept = prev.has(symbol).
 * Resta o entra chi supera tutti i criteri. Esce solo chi fallisce davvero: almeno un criterio non superato con il suo
 * valore disponibile, oppure titolo a centesimi con il prezzo noto. Se il fallimento dipende solo da dati che mancano in
 * questo momento (quotazioni o previsioni non ancora caricate) l'azione resta in memoria: un caricamento a metà non
 * cancella l'elenco. Chi non è tra gli items (non valutato ora) resta in memoria.
 */
export function stockTopMembers(prev, items) {
  const before = prev instanceof Set ? prev : new Set(prev || []);
  const next = new Set();
  const seen = new Set();
  for (const it of items || []) {
    const x = it?.x;
    if (!it || !x) continue;
    seen.add(it.symbol);
    if (x.pass) next.add(it.symbol);
    else if (before.has(it.symbol)) {
      const real = !it.noPrice && (x.excluded || x.checks.some((c) => !c.ok && c.val != null));
      if (!real) next.add(it.symbol);
    }
  }
  for (const s of before) if (!seen.has(s)) next.add(s);
  return next;
}

/**
 * Completamento: se le azioni che superano tutti i criteri sono meno di `n`, i posti liberi vanno a quelle che ne mancano al
 * massimo STOCK_TOP_MISS, in ordine di punteggio. items: [{ symbol, x }] con x = esito di stockTop. Restituisce i simboli aggiunti.
 */
export function stockTopFill(items, n = STOCK_TOP_MIN) {
  let full = 0;
  const cand = [];
  for (const it of items || []) {
    const x = it?.x;
    if (!x || x.excluded) continue;
    if (x.pass) full++;
    else if (x.total - x.passed <= STOCK_TOP_MISS) cand.push(it);
  }
  if (full >= n) return new Set();
  cand.sort((a, b) => b.x.score - a.x.score || (a.symbol < b.symbol ? -1 : 1));
  return new Set(cand.slice(0, n - full).map((it) => it.symbol));
}
