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
 * a centesimi). Punteggio = percentuale di controlli superati; a parità decide il guadagno netto efficiente.
 */
export function vmBuy(v) {
  if (!v || (v.type !== 'stock' && v.type !== 'etf')) return null;
  const checks = buyChecks(v).map((c) => ({ ...c, tag: BUY_TAGS[c.key] }));
  const passed = checks.filter((c) => c.ok).length;
  const base = !v.leveraged && !v.penny && gt(v.pm6Now, 0) && ge(v.pGain, VM.pGain) && gt(v.y1, 0) && gt(v.y3, 0) && gt(v.y5, 0);
  const tie = fin(v.eff) ? Math.max(0, Math.min(0.999, v.eff)) : 0;
  return { side: 'buy', include: base, passed, total: checks.length, pct: passed / checks.length, score: (passed / checks.length) * 100 + tie, checks };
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
