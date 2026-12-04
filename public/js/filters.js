// Filtri sugli indicatori (min/max). I valori percentuali si inseriscono in punti percentuali
// (es. 40 = 40%); la perdita massima si indica come numero positivo (40 = perdita fino al 40%).
// Filtri sul «netto più probabile» in euro (sul capitale impostato): periodi e soglie dei pulsanti rapidi.
// «Maggiore di» è stretto: con soglia 0 uno strumento a 0 € esatti non passa.
export const NP_FILTER_PERIODS = [[7, '7 giorni'], [30, '1 mese'], [90, '3 mesi'], [365, '1 anno'], [1095, '3 anni'], [1825, '5 anni']];
export const NP_FILTER_LEVELS = [0, 1000, 2000, 3000];
export const npFilterKey = (days) => 'npEur' + days;
export const SIM_KEY = 'simMed';
// Stessi scenari letti a 1 e 3 anni: [giorni, anni, nome]
export const SIM_MID = [[365, 1, '1 anno'], [1095, 3, '3 anni']];
export const simMidKey = (days) => SIM_KEY + days;
// Mediano degli scenari tolte le perdite attese (media delle perdite su tutti gli scenari), a 1, 3 e 5 anni
export const SIM_ADJ = [[365, '1 anno'], [1095, '3 anni'], [1825, '5 anni']];
export const simAdjKey = (days) => 'simAdj' + days;
export const SIM_ADJ_KEYS = SIM_ADJ.map(([d]) => simAdjKey(d));
export const SIM_P_KEY = 'simP';
export const SIM_P_LEVELS = [70, 80, 90];
// Probabilità di guadagno a 1 e 3 anni: dal modello delle previsioni (la «P» mostrata sotto il netto più probabile)
export const P_GAIN_PERIODS = [[365, '1 anno'], [1095, '3 anni']];
export const pGainKey = (days) => 'pG' + days;
// Guadagno netto raggiunto o superato nel 90% degli scenari (in euro sul capitale impostato): 1 e 3 anni dal modello
// delle previsioni, 5 anni dai 2.000 scenari simulati. In 1 caso su 10 va peggio di così.
export const p90Key = (days) => 'p90e' + days;
export const SIM_P90_KEY = 'simP90';
export const P90_KEYS = [...P_GAIN_PERIODS.map(([d]) => p90Key(d)), SIM_P90_KEY];
export const P90_LEVELS = [-2000, -1000, 0, 1000];
// Sezione «Analisti e dividendi»: soglie dei pulsanti rapidi (punti percentuali; numero di analisti)
export const AN_KEYS = ['anUp', 'divY'];
// Prezzo attuale, prezzo più probabile al periodo scelto e differenza tra i due
export const PX_KEYS = ['price', 'pxMed', 'pxDiff'];
export const PX_DIFF_LEVELS = [0, 2, 5, 10]; // pulsanti rapidi: differenza di almeno x%
// Prezzo medio e minimo a 52 settimane e a 90 giorni: [chiave del prezzo, chiave della distanza del prezzo attuale, nome]
export const RANGE_COLS = [['avg52', 'dA52', 'Prezzo medio 52 settimane'], ['min52', 'dL52', 'Prezzo minimo 52 settimane'], ['avg90', 'dA90', 'Prezzo medio 90 giorni'], ['min90', 'dL90', 'Prezzo minimo 90 giorni']];
// Differenze in percentuale sul minimo, mostrate come colonne: [chiave, nome, nome breve]
export const SPREAD_COLS = [['pm6Now', 'Prezzo più probabile 6 mesi − prezzo attuale', 'Più prob. 6m−attuale'], ['sA52', 'Prezzo medio − minimo 52 settimane', 'Medio−min 52s'], ['sA90', 'Prezzo medio − minimo 90 giorni', 'Medio−min 90g'], ['pm6L52', 'Prezzo più probabile 6 mesi − minimo 52 settimane', 'Più prob. 6m−min 52s']];
export const PM6_DAYS = 180; // «6 mesi» del prezzo più probabile
export const PM6_LEVELS = [10, 20, 30, 50]; // pulsanti rapidi: almeno x% sopra il minimo a 52 settimane
export const PM6_NOW_LEVELS = [0, 2, 5, 10]; // pulsanti rapidi: prezzo più probabile a 6 mesi almeno x% sopra il prezzo attuale
export const PM6_NOW_BELOW = [-10, -5, 0]; // pulsanti rapidi: prezzo più probabile a 6 mesi SOTTO il prezzo attuale (differenza minore di x%)
export const RANGE_KEYS = [...RANGE_COLS.flatMap(([k, d]) => [k, d]), ...SPREAD_COLS.map(([k]) => k)];
// Rischio: guadagno bilanciato crescita/rischio e guadagno corretto per il rischio a 1 e 3 anni (modello delle previsioni)
// e a 5 anni (scenari simulati), perdita nello stress test (mercato −30% × beta) e guadagno netto efficiente
export const RG_PERIODS = [[365, '1 anno'], [1095, '3 anni'], [1825, '5 anni']];
// Guadagno bilanciato crescita/rischio: a 1, 2, 3 e 5 anni (netto più probabile − 2,25 × perdite attese dalla volatilità e crescita)
export const BAL_PERIODS = [[180, 0.5, '6 mesi'], [365, 1, '1 anno'], [730, 2, '2 anni'], [1095, 3, '3 anni'], [1825, 5, '5 anni']];
export const balKey = (days) => 'bal' + days;
export const radjKey = (days) => 'radj' + days;
// Asimmetria del rischio: perdita finale nel 5% peggiore ÷ guadagno tipico (mediano); sotto 1 il guadagno tipico supera la perdita sfavorevole
export const asymKey = (days) => 'asym' + days;
export const RISK_KEYS = ['stress', 'effNet', ...BAL_PERIODS.map(([d]) => balKey(d)), ...RG_PERIODS.map(([d]) => radjKey(d)), ...RG_PERIODS.map(([d]) => asymKey(d))];
// Sezione «Qualità»: punteggio (0–100), crescita degli utili attesa e rendimento atteso del periodo a 1, 3 e 5 anni
export const erKey = (days) => 'er' + days;
export const QUALITY_KEYS = ['qScore', 'qGrowth', ...RG_PERIODS.map(([d]) => erKey(d))];
// Differenziale delle probabilità (come nella scheda): a 1 e 3 anni «almeno +25%» − «in perdita», a 5 anni «almeno +50%» − «in perdita»
export const pdKey = (days) => 'pd' + days;
export const PD_KEYS = RG_PERIODS.map(([d]) => pdKey(d));
// Filtri con minimo e massimo in cima al pannello: probabilità di perdita e di guadagno netto oltre il 50% (5 anni, scenari simulati)
export const PROB_FILTERS = [['probLoss', 'Perdita'], ['prob50', 'Guadagno > 50%']];
export const AN_UP_LEVELS = [10, 25, 50];
export const AN_N_LEVELS = [3, 5, 10];
export const DIV_LEVELS = [2, 4, 6];

// Indicatori aggiunti il 2/12/2026, con i pulsanti rapidi del pannello dei filtri: [chiave, nome, soglie, percentuale?]
// Crescita confermata e Momentum: «maggiore di» (soglie in punti percentuali); rapporti probabilità ÷ volatilità: «almeno».
export const NEW_IND = [
  ['cg365', 'CAGR netto atteso a 1 anno', [0, 2, 5], true],
  ['cg1095', 'CAGR netto atteso a 3 anni', [0, 5, 10, 15], true],
  ['proj', 'CAGR netto atteso a 5 anni', [0, 10, 20, 30], true],
  ['cg2555', 'CAGR netto atteso a 7 anni', [0, 15, 30, 45], true],
  ['ev365', 'Guadagno efficiente ÷ volatilità × 100 a 1 anno', [0, 20, 40], false],
  ['ev730', 'Guadagno efficiente ÷ volatilità × 100 a 2 anni', [0, 40, 80], false],
  ['ev1095', 'Guadagno efficiente ÷ volatilità × 100 a 3 anni', [0, 60, 120], false],
  ['ev1825', 'Guadagno efficiente ÷ volatilità × 100 a 5 anni', [0, 100, 200], false],
  ['rc365', '(Corretto per il rischio + atteso % + CAGR netto) ÷ (corretto + CAGR netto) × 100 a 1 anno', [102, 105, 110, 120], false],
  ['rc730', '(Corretto per il rischio + atteso % + CAGR netto) ÷ (corretto + CAGR netto) × 100 a 2 anni', [102, 105, 110, 120], false],
  ['rc1095', '(Corretto per il rischio + atteso % + CAGR netto) ÷ (corretto + CAGR netto) × 100 a 3 anni', [102, 105, 110, 120], false],
  ['rc1825', '(Corretto per il rischio + atteso % + CAGR netto) ÷ (corretto + CAGR netto) × 100 a 5 anni', [102, 105, 110, 120], false],
  ['rn365', 'Rendimento netto atteso − volatilità a 1 anno (solo azioni)', [-2000, 0, 500, 2000], false],
  ['rn730', 'Rendimento netto atteso − volatilità a 2 anni (solo azioni)', [-2000, 0, 1000, 5000], false],
  ['rn1095', 'Rendimento netto atteso − volatilità a 3 anni (solo azioni)', [-2000, 0, 1500, 8000], false],
  ['rn1825', 'Rendimento netto atteso − volatilità a 5 anni (solo azioni)', [-2000, 0, 2000, 15000], false],
  ['ra365', '(Corretto per il rischio + rendimento atteso %) ÷ capitale × 100, ridotto del max drawdown storico, a 1 anno', [0, 2, 5], true],
  ['ra730', '(Corretto per il rischio + rendimento atteso %) ÷ capitale × 100, ridotto del max drawdown storico, a 2 anni', [0, 2, 5], true],
  ['ra1095', '(Corretto per il rischio + rendimento atteso %) ÷ capitale × 100, ridotto del max drawdown storico, a 3 anni', [0, 2, 5], true],
  ['ra1825', '(Corretto per il rischio + rendimento atteso %) ÷ capitale × 100, ridotto del max drawdown storico, a 5 anni', [0, 2, 5], true],
  ['projOpt365', 'Rendimento netto corretto per il rischio a 1 anno', [0, 2, 5], true],
  ['projOpt730', 'Rendimento netto corretto per il rischio a 2 anni', [0, 5, 10], true],
  ['projOpt1095', 'Rendimento netto corretto per il rischio a 3 anni', [0, 5, 10, 15], true],
  ['projOpt', 'Rendimento netto corretto per il rischio a 5 anni', [0, 10, 20, 30], true],
  ['rw1095', 'Rendimento per il rischio ponderato per la crescita a 3 anni', [0, 5, 10, 15], true],
  ['rw1825', 'Rendimento per il rischio ponderato per la crescita a 5 anni', [0, 10, 20, 30], true],
  ['rw2555', 'Rendimento per il rischio ponderato per la crescita a 7 anni', [0, 15, 30, 45], true],
  ['gConf', 'Crescita confermata', [0, 2, 5, 8], true],
  ['meanRev', 'Momentum 6m/1y', [0, 2, 5, 10], true],
  ['pv365x25', 'P(netto ≥ +25%) a 1 anno ÷ volatilità', [0.5, 1, 1.5], false],
  ['pv1095x25', 'P(netto ≥ +25%) a 3 anni ÷ volatilità', [1, 1.5, 2], false],
  ['pv1095x50', 'P(netto ≥ +50%) a 3 anni ÷ volatilità', [0.5, 1, 1.5], false],
  ['bol365', 'Guadagno bilanciato ÷ perdita max a 1 anno', [0, 0.25, 0.5, 1], false],
  ['bol730', 'Guadagno bilanciato ÷ perdita max a 2 anni', [0, 0.25, 0.5, 1], false],
  ['bol1095', 'Guadagno bilanciato ÷ perdita max a 3 anni', [0, 0.5, 1, 1.5], false],
  ['balancedOverLoss', 'Guadagno bilanciato ÷ perdita max a 5 anni', [0, 0.5, 1, 1.5], false],
  // più basso è meglio: pulsanti «minore di» (quinto elemento)
  ['ddg365', 'Drawdown mediano ÷ guadagno mediano a 1 anno', [2, 5, 10], false, true],
  ['ddg1095', 'Drawdown mediano ÷ guadagno mediano a 3 anni', [1, 2, 3], false, true],
  ['ratioMedian', 'Drawdown mediano ÷ guadagno mediano a 5 anni', [0.5, 1, 2], false, true],
];

export const INDICATORS = [
  // prezzo attuale, prezzo più probabile al periodo scelto nella barra (1 gg … 5 anni) e differenza tra i due
  { key: 'price', label: 'Prezzo attuale (€)', pct: false },
  { key: 'pxMed', label: 'Prezzo più probabile al periodo scelto (€)', pct: false },
  { key: 'pxDiff', label: 'Differenza: prezzo più probabile rispetto al prezzo attuale (%)', pct: true },
  // primo indicatore per ETF con il max drawdown storico sottratto: subito dopo i prezzi, con minimo e massimo
  { key: 'ra365', label: '(Corretto per il rischio + rendimento atteso %) ÷ capitale × 100, ridotto del max drawdown storico, a 1 anno (solo ETF)', pct: true },
  { key: 'ra730', label: '(Corretto per il rischio + rendimento atteso %) ÷ capitale × 100, ridotto del max drawdown storico, a 2 anni (solo ETF)', pct: true },
  { key: 'ra1095', label: '(Corretto per il rischio + rendimento atteso %) ÷ capitale × 100, ridotto del max drawdown storico, a 3 anni (solo ETF)', pct: true },
  { key: 'ra1825', label: '(Corretto per il rischio + rendimento atteso %) ÷ capitale × 100, ridotto del max drawdown storico, a 5 anni (solo ETF)', pct: true },
  // tendenza e prospettive, probabilità di un guadagno netto alto rapportata alla volatilità realizzata
  { key: 'gConf', label: 'Crescita confermata: tendenza passata unita alla previsione del prezzo a 6 mesi', pct: true, strict: true },
  { key: 'meanRev', label: 'Momentum 6m/1y: (prezzo medio 6 mesi − prezzo medio 1 anno) ÷ prezzo attuale', pct: true, strict: true },
  { key: 'pv365x25', label: 'Probabilità di netto ≥ +25% a 1 anno ÷ volatilità dell’ultimo anno (rapporto)', pct: false },
  { key: 'pv1095x25', label: 'Probabilità di netto ≥ +25% a 3 anni ÷ volatilità degli ultimi 3 anni (rapporto)', pct: false },
  { key: 'pv1095x50', label: 'Probabilità di netto ≥ +50% a 3 anni ÷ volatilità degli ultimi 3 anni (rapporto)', pct: false },
  { key: 'pm6', label: 'Prezzo più probabile a 6 mesi (€)', pct: false },
  { key: 'pm6Now', label: '(Prezzo più probabile a 6 mesi − prezzo attuale) ÷ prezzo attuale (%)', pct: true },
  { key: 'maxGrowth', label: 'Max Growth Score (rendimento annuo del punteggio, %)', pct: true },
  // rischio: gli stessi indicatori della scheda dello strumento
  { key: 'stress', label: 'Perdita in stress test: mercato −30% più rischio proprio dello strumento (numero positivo: 25 = perdita fino al 25%)', pct: true },
  { key: 'plausible', label: 'Guadagno netto efficiente 5a (prudenza scelta)', pct: true },
  { key: balKey(180), label: 'Guadagno bilanciato crescita/rischio a 6 mesi', pct: true },
  { key: balKey(365), label: 'Guadagno bilanciato crescita/rischio a 1 anno', pct: true },
  { key: balKey(730), label: 'Guadagno bilanciato crescita/rischio a 2 anni', pct: true },
  { key: balKey(1095), label: 'Guadagno bilanciato crescita/rischio a 3 anni', pct: true },
  { key: balKey(1825), label: 'Guadagno bilanciato crescita/rischio a 5 anni', pct: true },
  { key: radjKey(365), label: 'Guadagno corretto per il rischio a 1 anno', pct: true },
  { key: radjKey(1095), label: 'Guadagno corretto per il rischio a 3 anni', pct: true },
  { key: 'riskAdj', label: 'Guadagno corretto per il rischio 5a', pct: true },
  { key: asymKey(365), label: 'Asimmetria del rischio a 1 anno: perdita nel 5% peggiore ÷ guadagno tipico (più basso = meglio)', pct: false },
  { key: asymKey(1095), label: 'Asimmetria del rischio a 3 anni: perdita nel 5% peggiore ÷ guadagno tipico (più basso = meglio)', pct: false },
  { key: 'ratioFinal', label: 'Asimmetria del rischio a 5 anni (rapporto perdita finale/guadagno)', pct: false },
  { key: 'qScore', label: 'Punteggio qualità (0–100): crescita, asimmetria del rischio e rendimento atteso a 1, 3 e 5 anni', pct: false },
  { key: erKey(365), label: 'Rendimento atteso a 1 anno (lordo, totale del periodo)', pct: true },
  { key: erKey(1095), label: 'Rendimento atteso a 3 anni (lordo, totale del periodo)', pct: true },
  { key: erKey(1825), label: 'Rendimento atteso a 5 anni dal modello delle previsioni (lordo, totale del periodo)', pct: true },
  { key: pdKey(365), label: 'Differenziale probabilità a 1 anno: almeno +25% − in perdita (punti percentuali)', pct: true },
  { key: pdKey(1095), label: 'Differenziale probabilità a 3 anni: almeno +25% − in perdita (punti percentuali)', pct: true },
  { key: pdKey(1825), label: 'Differenziale probabilità a 5 anni: almeno +50% − in perdita (punti percentuali)', pct: true },
  { key: 'probLoss', label: 'Probabilità di perdita (5 anni)', pct: true },
  { key: 'prob50', label: 'Probabilità di guadagno netto maggiore del 50% (5 anni)', pct: true },
  // prezzo medio e minimo a 52 settimane e a 90 giorni (in euro) e distanza del prezzo attuale da ciascuno (in %)
  { key: 'pm6L52', label: '(Prezzo più probabile a 6 mesi − minimo 52 settimane) ÷ minimo 52 settimane (%)', pct: true },
  { key: 'sA52', label: '(Prezzo medio − minimo) ÷ minimo, 52 settimane (%)', pct: true },
  { key: 'sA90', label: '(Prezzo medio − minimo) ÷ minimo, 90 giorni (%)', pct: true },
  ...RANGE_COLS.flatMap(([k, d, l]) => [{ key: k, label: `${l} (€)`, pct: false }, { key: d, label: `Prezzo attuale rispetto al ${l.replace('Prezzo ', '')} (%)`, pct: true }]),
  ...NP_FILTER_PERIODS.map(([d, l]) => ({ key: npFilterKey(d), label: `Netto più probabile a ${l} (€)`, pct: false, eur: true, strict: true })),
  // Esito mediano dei 2.000 scenari simulati (non la media: pochi scenari estremi la gonfiano), in euro sul capitale impostato
  ...SIM_MID.map(([d, , l]) => ({ key: simMidKey(d), label: `Guadagno netto mediano su 2.000 scenari, ${l} (€)`, pct: false, eur: true, strict: true })),
  { key: SIM_KEY, label: 'Guadagno netto mediano su 2.000 scenari, 5 anni (€)', pct: false, eur: true, strict: true },
  ...SIM_ADJ.map(([d, l]) => ({ key: simAdjKey(d), label: `Netto mediano 2.000 scenari tolte le perdite, ${l} (€)`, pct: false, eur: true, strict: true })),
  ...P_GAIN_PERIODS.map(([d, l]) => ({ key: p90Key(d), label: `Guadagno netto nel 90% degli scenari a ${l} (€)`, pct: false, eur: true, strict: true })),
  { key: SIM_P90_KEY, label: 'Guadagno netto nel 90% degli scenari a 5 anni (€, 2.000 scenari)', pct: false, eur: true, strict: true },
  ...P_GAIN_PERIODS.map(([d, l]) => ({ key: pGainKey(d), label: `Probabilità di guadagno a ${l}`, pct: true })),
  { key: SIM_P_KEY, label: 'Probabilità di guadagno a 5 anni (2.000 scenari)', pct: true },
  { key: 'anUp', label: 'Potenziale secondo gli analisti (prezzo obiettivo a 12 mesi)', pct: true },
  { key: 'anN', label: 'Numero di analisti (solo azioni)', pct: false },
  { key: 'divY', label: 'Rendimento da dividendi (annuo, lordo)', pct: true },
  { key: 'cg365', label: 'CAGR netto atteso a 1 anno: netto × (1 − MDD storico)', pct: true },
  { key: 'cg1095', label: 'CAGR netto atteso a 3 anni: netto × (1 − MDD storico)', pct: true },
  { key: 'proj', label: 'CAGR netto atteso 5a: netto 019 × (1 − MDD storico)', pct: true },
  { key: 'cg2555', label: 'CAGR netto atteso a 7 anni: netto × (1 − MDD storico)', pct: true },
  { key: 'proj019', label: 'Guadagno finale 5a (CAGR − TER, montante composto, imposta)', pct: true },
  { key: 'ev365', label: 'Guadagno netto efficiente ÷ volatilità × 100 a 1 anno', pct: false },
  { key: 'ev730', label: 'Guadagno netto efficiente ÷ volatilità × 100 a 2 anni', pct: false },
  { key: 'ev1095', label: 'Guadagno netto efficiente ÷ volatilità × 100 a 3 anni', pct: false },
  { key: 'ev1825', label: 'Guadagno netto efficiente ÷ volatilità × 100 a 5 anni', pct: false },
  { key: 'ev2555', label: 'Guadagno netto efficiente ÷ volatilità × 100 a 7 anni', pct: false },
  { key: 'rc365', label: '(Corretto per il rischio + atteso % + CAGR netto) ÷ (corretto + CAGR netto) × 100 a 1 anno (solo ETF)', pct: false },
  { key: 'rc730', label: '(Corretto per il rischio + atteso % + CAGR netto) ÷ (corretto + CAGR netto) × 100 a 2 anni (solo ETF)', pct: false },
  { key: 'rc1095', label: '(Corretto per il rischio + atteso % + CAGR netto) ÷ (corretto + CAGR netto) × 100 a 3 anni (solo ETF)', pct: false },
  { key: 'rc1825', label: '(Corretto per il rischio + atteso % + CAGR netto) ÷ (corretto + CAGR netto) × 100 a 5 anni (solo ETF)', pct: false },
  { key: 'rn365', label: 'Rendimento netto atteso − volatilità a 1 anno (solo azioni) in euro', pct: false },
  { key: 'rn730', label: 'Rendimento netto atteso − volatilità a 2 anni (solo azioni) in euro', pct: false },
  { key: 'rn1095', label: 'Rendimento netto atteso − volatilità a 3 anni (solo azioni) in euro', pct: false },
  { key: 'rn1825', label: 'Rendimento netto atteso − volatilità a 5 anni (solo azioni) in euro', pct: false },
  { key: 'projOpt365', label: 'Rendimento netto corretto per il rischio a 1 anno', pct: true, strict: true },
  { key: 'projOpt730', label: 'Rendimento netto corretto per il rischio a 2 anni', pct: true, strict: true },
  { key: 'projOpt1095', label: 'Rendimento netto corretto per il rischio a 3 anni', pct: true, strict: true },
  { key: 'projOpt', label: 'Rendimento netto corretto per il rischio a 5 anni (classifica principale)', pct: true, strict: true },
  { key: 'projOpt2555', label: 'Rendimento netto corretto per il rischio a 7 anni', pct: true, strict: true },
  { key: 'rw1095', label: 'Rendimento per il rischio ponderato per la crescita attesa a 3 anni', pct: true, strict: true },
  { key: 'rw1825', label: 'Rendimento per il rischio ponderato per la crescita attesa a 5 anni', pct: true, strict: true },
  { key: 'rw2555', label: 'Rendimento per il rischio ponderato per la crescita attesa a 7 anni', pct: true, strict: true },
  { key: 'vol1y', label: 'Volatilità annua realizzata nell’ultimo anno (più bassa = meno rischio)', pct: true },
  { key: 'vol3y', label: 'Volatilità annua realizzata negli ultimi 3 anni (più bassa = meno rischio)', pct: true },
  { key: 'volM', label: 'Volatilità annua usata dal modello per le previsioni (più bassa = meno rischio)', pct: true },
  { key: 'ub', label: 'Ultimo anno: quota delle sedute sotto la linea di base, il prezzo di un anno fa (più basso = meglio)', pct: true },
  { key: 'cagr', label: 'CAGR atteso annuo (modulo 1)', pct: true },
  { key: 'histMdd', label: 'MDD storico (modulo 4)', pct: true },
  { key: 'overall', label: 'Netto Reale 5A (NR5)', pct: true },
  { key: 'es5', label: 'Perdita media nel 5% peggiore degli scenari', pct: true },
  { key: 'sharpe', label: 'Indice di Sharpe', pct: false },
  { key: 'sortino', label: 'Indice di Sortino', pct: false },
  { key: 'growthEvidence', label: 'Crescita confermata dalle evidenze (0–100%)', pct: true },
  { key: 'ratio', label: 'Rapporto perdita/guadagno', pct: false },
  { key: 'bol365', label: 'Rapporto guadagno bilanciato / perdita max a 1 anno', pct: false },
  { key: 'bol730', label: 'Rapporto guadagno bilanciato / perdita max a 2 anni', pct: false },
  { key: 'bol1095', label: 'Rapporto guadagno bilanciato / perdita max a 3 anni', pct: false },
  { key: 'balancedOverLoss', label: 'Rapporto guadagno bilanciato / perdita max a 5 anni', pct: false },
  { key: 'meanOverLoss', label: 'Rapporto guadagno medio / perdita max', pct: false },
  { key: 'net019OverLoss', label: 'Rapporto Netto 019 / perdita max 5a', pct: false },
  { key: 'finalLoss', label: 'Perdita finale 5a (caso sfavorevole)', pct: true },
  { key: 'ddg365', label: 'Rapporto drawdown mediano/guadagno mediano a 1 anno (più basso = meglio)', pct: false },
  { key: 'ddg1095', label: 'Rapporto drawdown mediano/guadagno mediano a 3 anni (più basso = meglio)', pct: false },
  { key: 'ratioMedian', label: 'Rapporto drawdown mediano/guadagno mediano a 5 anni (più basso = meglio)', pct: false },
  { key: 'netGain', label: 'Guadagno mediano 5a', pct: true },
  { key: 'netMean', label: 'Guadagno medio 5a', pct: true },
  { key: 'maxLoss', label: 'Perdita massima 5a', pct: true },
  { key: 'mddMedian', label: 'Drawdown mediano 5a', pct: true },
  { key: 'netP25', label: 'Guadagno probabile 5a (75% degli scenari)', pct: true },
  { key: 'prob10', label: 'Probabilità netto ≥ +10%', pct: true },
  { key: 'prob25', label: 'Probabilità netto ≥ +25%', pct: true },
  { key: 'expected', label: 'Rendimento atteso (annuo, lordo)', pct: true },
  { key: 'expected5', label: 'Rendimento atteso a 5 anni (lordo)', pct: true },
  { key: 'growthExp', label: 'Crescita utili attesa (annua)', pct: true },
  { key: 'growth', label: 'Crescita prossimo anno (selezione 🚀)', pct: true },
  { key: 'perfW', label: 'Rend. netto ultima settimana', pct: true },
  { key: 'perfM', label: 'Rend. netto ultimo mese', pct: true },
  { key: 'perfYtd', label: 'Rend. netto da inizio anno (YTD)', pct: true },
  { key: 'change', label: 'Var. oggi', pct: true },
  { key: 'varM', label: 'Var. 1 mese', pct: true },
  { key: 'varM3', label: 'Var. 3 mesi', pct: true },
  { key: 'varY', label: 'Var. 1 anno', pct: true },
  { key: 'aum', label: 'Patrimonio del fondo (milioni di €, solo ETF)', pct: false },
  { key: 'ter', label: 'TER annuo (solo ETF)', pct: true },
];

export const PRESETS = [
  { label: 'CAGR netto atteso > 20%', filters: { proj: { min: 20 } } },
  { label: 'CAGR atteso > 8%', filters: { cagr: { min: 8 } } },
  { label: 'NR5 > 20%', filters: { overall: { min: 20 } } },
  { label: 'Sortino > 1', filters: { sortino: { min: 1 } } },
  { label: 'Rapporto < 1', filters: { ratio: { max: 1 } } },
  { label: 'Rapporto < 2', filters: { ratio: { max: 2 } } },
  { label: 'Guadagno bilanciato > 15%', filters: { [balKey(1825)]: { min: 15 } } },
  { label: 'Guad. bilanciato / perdita max > 0,5', filters: { balancedOverLoss: { min: 0.5 } } },
  { label: 'Guad. medio / perdita max > 0,7', filters: { meanOverLoss: { min: 0.7 } } },
  { label: 'Netto 019 / perdita max > 0,5', filters: { net019OverLoss: { min: 0.5 } } },
  { label: 'Guadagno corretto rischio > 10%', filters: { riskAdj: { min: 10 } } },
  { label: 'Rapporto perdita finale < 1', filters: { ratioFinal: { max: 1 } } },
  { label: 'Rapporto DD mediano < 1', filters: { ratioMedian: { max: 1 } } },
  { label: 'Guadagno mediano > 0', filters: { netGain: { min: 0 } } },
  { label: 'Perdita max < 50%', filters: { maxLoss: { max: 50 } } },
  { label: 'P(perdita) < 25%', filters: { probLoss: { max: 25 } } },
  { label: 'Guadagno probabile > 0', filters: { netP25: { min: 0 } } },
  { label: 'TER ≤ 0,30%', filters: { ter: { max: 0.3 } } },
  { label: 'Patrimonio ≥ 500 mln €', filters: { aum: { min: 500 } } },
  { label: 'Patrimonio ≥ 1 mld € e TER ≤ 0,25%', filters: { aum: { min: 1000 }, ter: { max: 0.25 } } },
  { label: 'P(≥ +25%) > 60%', filters: { prob25: { min: 60 } } },
  { label: 'P(≥ +50%) > 30%', filters: { prob50: { min: 30 } } },
];

export function parseNum(v) {
  if (v == null) return null;
  const s = String(v).trim().replace('%', '').replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Elenco dei filtri effettivamente impostati: [{ key, min, max }] (min/max già nell'unità dei dati; strict = minimo escluso; strictMax = massimo escluso, filtro «minore di»). */
export function activeFilters(filters = {}) {
  const out = [];
  for (const ind of INDICATORS) {
    const f = filters[ind.key];
    if (!f) continue;
    const scale = ind.pct ? 100 : 1;
    const min = parseNum(f.min);
    const max = parseNum(f.max);
    if (min == null && max == null) continue;
    out.push({ key: ind.key, min: min == null ? null : min / scale, max: max == null ? null : max / scale, ...(ind.strict ? { strict: true } : {}), ...(f.lt && max != null ? { strictMax: true } : {}) });
  }
  return out;
}

/** true se la riga rispetta tutti i filtri; un indicatore mancante non passa il filtro. */
export function passes(row, active) {
  for (const { key, min, max, strict, strictMax } of active) {
    const v = row[key];
    if (v == null || Number.isNaN(v)) return false;
    if (min != null && !(strict ? v > min : v >= min)) return false;
    if (max != null && !(strictMax ? v < max : v <= max)) return false;
  }
  return true;
}
