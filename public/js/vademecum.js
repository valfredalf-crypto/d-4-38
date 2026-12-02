// Sezioni «da comprare» e «da vendere» per azioni ed ETF: ogni strumento è confrontato con i controlli del vademecum
// (direzione, tenuta nel tempo, rischio, qualità) e ordinato per aderenza. Funzioni pure: i valori arrivano già calcolati
// dall'app (stesse previsioni delle altre sezioni). Sono stime del modello, non raccomandazioni di investimento.
//
// Valori in ingresso (frazioni: 0.05 = 5%; null = dato mancante, il controllo non è superato):
//   type 'stock' | 'etf', leveraged, penny
//   pm6Now  (prezzo più probabile a 6 mesi − prezzo attuale) ÷ prezzo attuale
//   pGain   probabilità di guadagno a 1 anno;  y1, y3, y5  netto più probabile a 1, 3 e 5 anni in frazione del capitale
//   eff     guadagno netto efficiente a 5 anni;  riskAdj  guadagno corretto per il rischio a 5 anni;  asym  asimmetria a 5 anni
//   growth  crescita degli utili attesa;  analysts  numero di analisti;  anWarn  prezzo obiettivo poco attendibile
//   mcap    capitalizzazione in euro;  price  prezzo in euro
//   acc     ETF ad accumulazione;  aum  patrimonio in euro;  ter;  top10  peso dei primi 10 titoli;  holdings  stima dalla composizione
//   global  indice globale puro (soglie più severe);  sellMedian, sellP  netto più probabile e probabilità di guadagno all'orizzonte degli avvisi

export const VM_SECTIONS = {
  vmBuyStock: { type: 'stock', side: 'buy', label: 'Azioni da comprare' },
  vmSellStock: { type: 'stock', side: 'sell', label: 'Azioni da vendere' },
  vmBuyEtf: { type: 'etf', side: 'buy', label: 'ETF da comprare' },
  vmSellEtf: { type: 'etf', side: 'sell', label: 'ETF da vendere' },
  vmBuyShort: { type: 'short', side: 'short', label: 'Breve orizzonte: azioni ed ETF a leva da comprare' },
  vmBest: { type: 'stock', side: 'best', label: 'Azioni migliori: breve e lungo termine' },
};
// Soglie del vademecum
export const VM = { pGain: 0.55, y3: 0.1, y5: 0.2, pm6Good: 0.05, analysts: 3, mcap: 1e9, price: 0.5, aum: 5e8, aumGlobal: 1e9, aumTiny: 1e8, ter: 0.003, terGlobal: 0.0025, top10: 0.35, sellP: 0.5, sell6a: -0.05, sell6b: -0.1 };

// Nomi brevi dei controlli, mostrati sotto il punteggio (sul telefono non c'è la descrizione al passaggio del mouse)
const BUY_TAGS = { dir: 'direzione', dir5: '+5% a 6 mesi', p: 'probabilità', y1: '1 anno', y3: '3 anni', y5: '5 anni', eff: 'efficiente', radj: 'corr. rischio', asym: 'asimmetria', growth: 'utili', an: 'analisti', mcap: 'capitalizzazione', price: 'prezzo', acc: 'accumulazione', aum: 'patrimonio', ter: 'TER', top10: 'primi 10', hold: 'composizione' };
const SELL_TAGS = { app: 'segnale app', dir5: '6 mesi < −5%', dir10: '6 mesi < −10%', y1: '1 anno', y3: '3 anni', y5: '5 anni', eff: 'efficiente', radj: 'corr. rischio', growth: 'utili', aum: 'patrimonio' };
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const gt = (x, t) => fin(x) && x > t;
const ge = (x, t) => fin(x) && x >= t;
const lt = (x, t) => fin(x) && x < t;
const le = (x, t) => fin(x) && x <= t;
// Valore effettivo mostrato accanto al controllo (formato italiano: virgola decimale)
const dec = (x, n) => x.toFixed(n).replace('.', ',');
const pct1 = (x) => fin(x) ? `${x >= 0 ? '+' : '−'}${dec(Math.abs(x) * 100, 1)}%` : null;
const meur = (x) => fin(x) ? (x >= 1e9 ? `${dec(x / 1e9, 1)} mld €` : `${Math.round(x / 1e6)} mln €`) : null;

// Azioni da comprare: solo quelle fortemente in crescita adesso (regola chiesta dall'utente l'1/12/2026).
//   hW, hW2, hM, hM3, hY  variazione del prezzo in EUR a 1 settimana, 14 giorni, 1 mese, 3 mesi e 1 anno;  trend  crescita degli ultimi 30 giorni
//   (media tra pendenza e incrementi ponderati, rendimento per seduta: trend.js)
export const VM_GROW = { m: 0.1, m3: 0.25, y: 0 };
/** Fortemente in crescita: in rialzo a 1 settimana e 14 giorni, almeno +10% a 1 mese e +25% a 3 mesi, in rialzo a 1 anno, tendenza a 30 giorni positiva. */
export function strongGrowth(v) {
  return !!v && gt(v.hW, 0) && gt(v.hW2, 0) && ge(v.hM, VM_GROW.m) && ge(v.hM3, VM_GROW.m3) && gt(v.hY, VM_GROW.y) && gt(v.trend, 0);
}
export const VM_FILL = 5; // «Azioni da comprare» non resta con meno di 5 azioni, se ce ne sono in crescita moderata
/** Crescita moderata: prezzo in rialzo a 1 settimana, 1 mese, 3 mesi e 1 anno, senza le soglie della crescita forte. */
export function moderateGrowth(v) {
  return !!v && gt(v.hW, 0) && gt(v.hM, 0) && gt(v.hM3, 0) && gt(v.hY, 0);
}

/** Controlli per l'acquisto: [{ key, label, ok, val }]. Un dato mancante non supera il controllo. */
export function buyChecks(v) {
  const common = [
    { key: 'dir', label: 'Prezzo più probabile a 6 mesi sopra il prezzo attuale', ok: gt(v.pm6Now, 0), val: pct1(v.pm6Now) },
    { key: 'dir5', label: 'Prezzo più probabile a 6 mesi almeno il 5% sopra il prezzo attuale', ok: ge(v.pm6Now, VM.pm6Good), val: pct1(v.pm6Now) },
    { key: 'p', label: 'Probabilità di guadagno a 1 anno di almeno il 55%', ok: ge(v.pGain, VM.pGain), val: fin(v.pGain) ? `${Math.round(v.pGain * 100)}%` : null },
    { key: 'y1', label: 'Netto più probabile a 1 anno positivo', ok: gt(v.y1, 0), val: pct1(v.y1) },
    { key: 'y3', label: 'Netto più probabile a 3 anni oltre il 10% del capitale', ok: gt(v.y3, VM.y3), val: pct1(v.y3) },
    { key: 'y5', label: 'Netto più probabile a 5 anni oltre il 20% del capitale', ok: gt(v.y5, VM.y5), val: pct1(v.y5) },
    { key: 'eff', label: 'Guadagno netto efficiente a 5 anni positivo', ok: gt(v.eff, 0), val: pct1(v.eff) },
    { key: 'radj', label: 'Guadagno corretto per il rischio a 5 anni positivo', ok: gt(v.riskAdj, 0), val: pct1(v.riskAdj) },
    { key: 'asym', label: 'Asimmetria del rischio a 5 anni sotto 1', ok: fin(v.asym) && v.asym >= 0 && v.asym < 1, val: fin(v.asym) ? dec(v.asym, 2) : null },
  ];
  if (v.type === 'stock') {
    return [
      ...common,
      { key: 'growth', label: 'Crescita degli utili attesa positiva', ok: gt(v.growth, 0), val: pct1(v.growth) },
      { key: 'an', label: 'Almeno 3 analisti, prezzo obiettivo attendibile', ok: ge(v.analysts, VM.analysts) && !v.anWarn, val: fin(v.analysts) ? String(Math.round(v.analysts)) : null },
      { key: 'mcap', label: 'Capitalizzazione di almeno 1 miliardo di euro', ok: ge(v.mcap, VM.mcap), val: meur(v.mcap) },
      { key: 'price', label: 'Prezzo di almeno 0,50 €', ok: ge(v.price, VM.price) && !v.penny, val: fin(v.price) ? `${dec(v.price, 2)} €` : null },
    ];
  }
  return [
    ...common,
    { key: 'acc', label: 'Accumulazione', ok: v.acc === true, val: null },
    { key: 'aum', label: v.global ? 'Patrimonio di almeno 1 miliardo (indice globale)' : 'Patrimonio di almeno 500 milioni', ok: ge(v.aum, v.global ? VM.aumGlobal : VM.aum), val: meur(v.aum) },
    { key: 'ter', label: v.global ? 'TER fino a 0,25% (indice globale)' : 'TER fino a 0,30%', ok: le(v.ter, v.global ? VM.terGlobal : VM.ter), val: fin(v.ter) ? `${dec(v.ter * 100, 2)}%` : null },
    { key: 'top10', label: 'Primi 10 titoli entro il 35% del fondo', ok: le(v.top10, VM.top10), val: fin(v.top10) ? `${Math.round(v.top10 * 100)}%` : null },
    { key: 'hold', label: 'Stima costruita dalla composizione del fondo', ok: v.holdings === true, val: null },
  ];
}

/**
 * Acquisto: entra chi supera i controlli di base (direzione, probabilità, netto positivo a 1, 3 e 5 anni; niente leva né titoli
 * a centesimi); per le azioni anche prezzo fortemente in crescita adesso (strongGrowth). Punteggio = percentuale di controlli superati; a parità decide il guadagno netto efficiente.
 */
export function vmBuy(v) {
  if (!v || (v.type !== 'stock' && v.type !== 'etf')) return null;
  const checks = buyChecks(v).map((c) => ({ ...c, tag: BUY_TAGS[c.key] }));
  const passed = checks.filter((c) => c.ok).length;
  const grow = v.type !== 'stock' || strongGrowth(v); // azioni: prima quelle fortemente in crescita adesso
  const rest = !v.leveraged && !v.penny && gt(v.pm6Now, 0) && ge(v.pGain, VM.pGain) && gt(v.y1, 0) && gt(v.y3, 0) && gt(v.y5, 0);
  const base = grow && rest;
  // fill: azione in crescita moderata che supera gli altri controlli di base; entra solo per completare l'elenco (vmFill)
  const fill = v.type === 'stock' && !base && rest && moderateGrowth(v);
  const tie = fin(v.eff) ? Math.max(0, Math.min(0.999, v.eff)) : 0;
  return { side: 'buy', include: base, fill, passed, total: checks.length, pct: passed / checks.length, score: (passed / checks.length) * 100 + tie, checks };
}

/**
 * Completamento di «Azioni da comprare» (regola chiesta dall'utente il 2/12/2026): se le azioni in crescita forte sono meno di
 * `n`, i posti liberi vanno alle migliori per aderenza (a parità, guadagno netto efficiente) tra quelle in crescita moderata.
 * items: [{ symbol, buy }] con buy = esito di vmBuy. Restituisce l'insieme dei simboli aggiunti.
 */
export function vmFill(items, n = VM_FILL) {
  let strong = 0;
  const cand = [];
  for (const x of items || []) {
    if (x?.buy?.include) strong++;
    else if (x?.buy?.fill) cand.push(x);
  }
  if (strong >= n) return new Set();
  cand.sort((a, b) => b.buy.score - a.buy.score || (a.symbol < b.symbol ? -1 : 1));
  return new Set(cand.slice(0, n - strong).map((x) => x.symbol));
}

/** Segnali di vendita: [{ key, label, on, weight, val }]. Il segnale dell’app (netto ≤ 0 con probabilità < 50%) pesa 3, gli altri 1. */
export function sellSignals(v) {
  const out = [
    { key: 'app', label: "Netto più probabile zero o negativo con probabilità di guadagno sotto il 50% (segnale di vendita dell’app)", on: le(v.sellMedian, 0) && lt(v.sellP, VM.sellP), weight: 3, val: null },
    { key: 'dir5', label: 'Prezzo più probabile a 6 mesi oltre il 5% sotto il prezzo attuale', on: lt(v.pm6Now, VM.sell6a), weight: 1, val: pct1(v.pm6Now) },
    { key: 'dir10', label: 'Prezzo più probabile a 6 mesi oltre il 10% sotto il prezzo attuale', on: lt(v.pm6Now, VM.sell6b), weight: 1, val: pct1(v.pm6Now) },
    { key: 'y1', label: 'Netto più probabile a 1 anno zero o negativo', on: le(v.y1, 0), weight: 1, val: pct1(v.y1) },
    { key: 'y3', label: 'Netto più probabile a 3 anni zero o negativo', on: le(v.y3, 0), weight: 1, val: pct1(v.y3) },
    { key: 'y5', label: 'Netto più probabile a 5 anni zero o negativo', on: le(v.y5, 0), weight: 1, val: pct1(v.y5) },
    { key: 'eff', label: 'Guadagno netto efficiente a 5 anni zero o negativo', on: le(v.eff, 0), weight: 1, val: pct1(v.eff) },
    { key: 'radj', label: 'Guadagno corretto per il rischio a 5 anni negativo', on: lt(v.riskAdj, 0), weight: 1, val: pct1(v.riskAdj) },
  ];
  if (v.type === 'stock') out.push({ key: 'growth', label: 'Crescita degli utili attesa negativa', on: lt(v.growth, 0), weight: 1, val: pct1(v.growth) });
  else out.push({ key: 'aum', label: 'Patrimonio del fondo sotto 100 milioni (rischio di chiusura)', on: lt(v.aum, VM.aumTiny), weight: 1, val: meur(v.aum) });
  return out;
}

/**
 * Vendita: entra chi ha il segnale dell'app oppure una previsione a 6 mesi oltre il 5% sotto il prezzo. Senza previsione
 * (titoli a centesimi, dati mancanti) lo strumento resta fuori: non si può giudicare. Punteggio = peso dei segnali accesi.
 */
export function vmSell(v) {
  if (!v || (v.type !== 'stock' && v.type !== 'etf')) return null;
  const signals = sellSignals(v);
  const total = signals.reduce((a, s) => a + s.weight, 0);
  const got = signals.reduce((a, s) => a + (s.on ? s.weight : 0), 0);
  const known = !v.penny && !v.leveraged && fin(v.pm6Now) && fin(v.y1);
  const include = known && (signals[0].on || lt(v.pm6Now, VM.sell6a));
  const tie = fin(v.pm6Now) ? Math.max(0, Math.min(0.999, -v.pm6Now)) : 0; // a parità, prima chi ha la previsione peggiore
  return { side: 'sell', include, passed: signals.filter((s) => s.on).length, total: signals.length, pct: got / total, score: (got / total) * 100 + tie, checks: signals.map((s) => ({ key: s.key, label: s.label, ok: s.on, tag: SELL_TAGS[s.key], val: s.val })) };
}

// ---- Breve orizzonte (7–90 giorni, fino a 6 mesi): azioni ed ETF a leva con il rialzo atteso più alto.
// Stessi principi del vademecum (direzione, credibilità, rischio, qualità) letti sul breve periodo. In più rispetto ai valori
// sopra:  d7, d30, d90  netto più probabile a 7, 30 e 90 giorni in frazione del capitale;  p30, p90  probabilità di guadagno;
// low90  netto a 90 giorni nel caso sfavorevole (1 caso su 10 va peggio), in frazione del capitale.
export const VM_SHORT = { d90: 0.05, d90Top: 0.08, p: 0.55, low90: -0.15, aumLev: 1e8 };
const SHORT_TAGS = { d7: '7 giorni', d30: '30 giorni', d90: '90 giorni +5%', d90top: '90 giorni +8%', p30: 'probabilità 30 gg', p90: 'probabilità 90 gg', dir: 'direzione 6 mesi', dir5: '+5% a 6 mesi', y1: '1 anno', low90: 'caso sfavorevole', an: 'analisti', mcap: 'capitalizzazione', price: 'prezzo', aum: 'patrimonio' };

/** Controlli per il breve orizzonte: [{ key, label, ok, val }]. Un dato mancante non supera il controllo. */
export function shortChecks(v) {
  const pc = (x) => (fin(x) ? `${Math.round(x * 100)}%` : null);
  const common = [
    { key: 'd7', label: 'Netto più probabile a 7 giorni positivo', ok: gt(v.d7, 0), val: pct1(v.d7) },
    { key: 'd30', label: 'Netto più probabile a 30 giorni positivo', ok: gt(v.d30, 0), val: pct1(v.d30) },
    { key: 'd90', label: 'Netto più probabile a 90 giorni di almeno il 5%', ok: ge(v.d90, VM_SHORT.d90), val: pct1(v.d90) },
    { key: 'd90top', label: 'Netto più probabile a 90 giorni di almeno l’8%', ok: ge(v.d90, VM_SHORT.d90Top), val: pct1(v.d90) },
    { key: 'p30', label: 'Probabilità di guadagno a 30 giorni di almeno il 55%', ok: ge(v.p30, VM_SHORT.p), val: pc(v.p30) },
    { key: 'p90', label: 'Probabilità di guadagno a 90 giorni di almeno il 55%', ok: ge(v.p90, VM_SHORT.p), val: pc(v.p90) },
    { key: 'dir', label: 'Prezzo più probabile a 6 mesi sopra il prezzo attuale', ok: gt(v.pm6Now, 0), val: pct1(v.pm6Now) },
    { key: 'dir5', label: 'Prezzo più probabile a 6 mesi almeno il 5% sopra il prezzo attuale', ok: ge(v.pm6Now, VM.pm6Good), val: pct1(v.pm6Now) },
    { key: 'y1', label: 'Netto più probabile a 1 anno positivo (il rialzo non è solo di breve)', ok: gt(v.y1, 0), val: pct1(v.y1) },
    { key: 'low90', label: 'Nel caso sfavorevole a 90 giorni la perdita resta entro il 15%', ok: ge(v.low90, VM_SHORT.low90), val: pct1(v.low90) },
  ];
  if (v.type === 'stock') {
    return [
      ...common,
      { key: 'an', label: 'Almeno 3 analisti, prezzo obiettivo attendibile', ok: ge(v.analysts, VM.analysts) && !v.anWarn, val: fin(v.analysts) ? String(Math.round(v.analysts)) : null },
      { key: 'mcap', label: 'Capitalizzazione di almeno 1 miliardo di euro', ok: ge(v.mcap, VM.mcap), val: meur(v.mcap) },
      { key: 'price', label: 'Prezzo di almeno 0,50 €', ok: ge(v.price, VM.price) && !v.penny, val: fin(v.price) ? `${dec(v.price, 2)} €` : null },
    ];
  }
  return [...common, { key: 'aum', label: 'Patrimonio del fondo di almeno 100 milioni', ok: ge(v.aum, VM_SHORT.aumLev), val: meur(v.aum) }];
}

/**
 * Breve orizzonte: entrano le azioni e gli ETF a leva con il rialzo atteso più alto (netto più probabile a 90 giorni di almeno
 * il 5%, positivo a 30 giorni, probabilità di guadagno a 90 giorni di almeno il 55%); niente titoli a centesimi.
 * Punteggio = percentuale di controlli superati; a parità decide il netto più probabile a 90 giorni.
 */
export function vmShort(v) {
  if (!v || !(v.type === 'stock' || (v.type === 'etf' && v.leveraged))) return null;
  const checks = shortChecks(v).map((c) => ({ ...c, tag: SHORT_TAGS[c.key] }));
  const passed = checks.filter((c) => c.ok).length;
  const include = !v.penny && ge(v.d90, VM_SHORT.d90) && gt(v.d30, 0) && ge(v.p90, VM_SHORT.p);
  const tie = fin(v.d90) ? Math.max(0, Math.min(0.999, v.d90)) : 0;
  return { side: 'short', include, passed, total: checks.length, pct: passed / checks.length, score: (passed / checks.length) * 100 + tie, checks };
}

// ---- Azioni migliori a breve e a lungo termine (sezione chiesta dall'utente il 2/12/2026): le azioni che conviene di più
// comprare perché il guadagno netto atteso è positivo sul breve (30 e 90 giorni) e alto sul lungo (1, 3 e 5 anni), con aderenza
// elevata ai controlli del vademecum, del breve e del lungo periodo insieme. Nessuna regola sulla crescita recente del prezzo:
// quella resta nella sezione «Azioni da comprare». Servono gli stessi valori del breve orizzonte (d7, d30, d90, p30, p90, low90).
export const VM_BEST = { pct: 0.7, p: 0.55 }; // aderenza minima; probabilità di guadagno a 90 giorni
const BEST_TAGS = { ...SHORT_TAGS, ...BUY_TAGS };

/** Controlli della sezione: quelli del breve periodo e quelli del lungo, senza doppioni. */
export function bestChecks(v) {
  const long = buyChecks(v);
  const have = new Set(long.map((c) => c.key));
  return [...shortChecks(v).filter((c) => !have.has(c.key)), ...long];
}

/**
 * Entra un’azione (senza leva, non a centesimi) con: netto più probabile positivo a 30 e a 90 giorni e probabilità di guadagno a
 * 90 giorni di almeno il 55%; prezzo più probabile a 6 mesi sopra il prezzo attuale, probabilità di guadagno a 1 anno di almeno
 * il 55%, netto più probabile positivo a 1 anno, oltre il 10% a 3 anni e oltre il 20% a 5 anni; aderenza di almeno il 70%.
 * Punteggio = percentuale di controlli superati; a parità decide il guadagno netto efficiente a 5 anni.
 */
export function vmBest(v) {
  if (!v || v.type !== 'stock') return null;
  const checks = bestChecks(v).map((c) => ({ ...c, tag: BEST_TAGS[c.key] }));
  const passed = checks.filter((c) => c.ok).length;
  const pct = passed / checks.length;
  const shortOk = gt(v.d30, 0) && gt(v.d90, 0) && ge(v.p90, VM_BEST.p);
  const longOk = gt(v.pm6Now, 0) && ge(v.pGain, VM.pGain) && gt(v.y1, 0) && gt(v.y3, VM.y3) && gt(v.y5, VM.y5);
  const include = !v.leveraged && !v.penny && shortOk && longOk && pct >= VM_BEST.pct;
  const tie = fin(v.eff) ? Math.max(0, Math.min(0.999, v.eff)) : 0;
  return { side: 'best', include, passed, total: checks.length, pct, score: pct * 100 + tie, checks };
}
