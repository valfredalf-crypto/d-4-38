// Verifica automatica a OGNI aggiornamento dei dati (pubblicazione del sito e ciclo live):
//  1. riproducibilità: gli stessi dati in ingresso devono dare esattamente lo stesso risultato (ricalcolo su un campione);
//  2. validità dei numeri: nessun valore mancante o fuori scala nelle previsioni;
//  3. dati: quotazioni recenti, prezzo coerente con lo storico, confronto con LS Exchange (la borsa di Trade Republic);
//  4. modello: gli intervalli previsti dalla volatilità contengono davvero i rendimenti reali delle ultime settimane;
//  5. stabilità: a parità di storico la volatilità di uno strumento non può cambiare molto da un aggiornamento all'altro;
//  6. coerenza: la volatilità del modello deve restare vicina a quella realizzata nello storico;
//  7. predittività (a ogni pubblicazione del sito): le previsioni di 5 anni fa a confronto con i risultati reali.
// Esito: 'ok' | 'warn' (si pubblica, con avviso nell'app) | 'fail' (NON si pubblica: restano i dati precedenti).
import crypto from 'node:crypto';

const fin = Number.isFinite;
const pc = (x, d = 1) => `${(x * 100).toFixed(d).replace('.', ',')}%`;
const sha = (x) => crypto.createHash('sha1').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex').slice(0, 12);

/** Impronta dei dati in ingresso di uno strumento (storico in EUR + prezzo attuale): stessa impronta → stesso risultato. */
export const fingerprint = (history, priceEur) => sha([history?.timestamps?.length ?? 0, history?.closesEur ?? [], priceEur ?? null]);
export const outputHash = (result) => sha(result ?? null);

/** true se la previsione contiene numeri mancanti o fuori scala. */
export function resultInvalid(r) {
  if (!r || r.error) return false;
  const f = r.forward || {};
  const s = r.sim || {};
  if (!fin(f.expected) || f.expected < -0.995 || f.expected > 10) return true;
  if (!fin(f.vol) || f.vol <= 0 || f.vol > 10) return true;
  if (s.probLoss != null && !(s.probLoss >= 0 && s.probLoss <= 1)) return true;
  if (s.netGain != null && !fin(s.netGain)) return true;
  for (const v of Object.values(r.mom || {})) if (v != null && !(fin(v) && v > -1)) return true;
  return false;
}

/**
 * Copertura degli intervalli al 90%: per ogni storico settimanale, il rendimento reale delle ultime H settimane rientra
 * nell'intervallo ±1,645 σ√T previsto con la volatilità delle 52 settimane precedenti? Atteso ≈ 90%.
 */
export function intervalCoverage(histories, weeks = 4) {
  let n = 0;
  let inside = 0;
  for (const h of histories) {
    const p = h?.closesEur;
    if (!p || p.length < 54 + weeks) continue;
    const end = p.length - 1;
    const t = end - weeks;
    let m = 0;
    const lr = [];
    for (let k = t - 51; k <= t; k++) {
      const x = Math.log(p[k] / p[k - 1]);
      if (!fin(x)) { lr.length = 0; break; }
      lr.push(x);
      m += x;
    }
    if (lr.length < 52) continue;
    m /= lr.length;
    const sw = Math.sqrt(lr.reduce((a, x) => a + (x - m) ** 2, 0) / (lr.length - 1));
    if (!(sw > 0)) continue;
    const sigma = sw * Math.sqrt(52);
    const T = weeks / 52;
    const z = (Math.log(p[end] / p[t]) - (0.07 - (sigma * sigma) / 2) * T) / (sigma * Math.sqrt(T));
    if (!fin(z)) continue;
    n++;
    if (Math.abs(z) <= 1.645) inside++;
  }
  return { n, inside, share: n ? inside / n : null };
}

/** Campione deterministico di k elementi che ruota a ogni ora (tutti gli strumenti vengono controllati nel tempo). */
export function rotatingSample(list, k, now = Date.now()) {
  if (list.length <= k) return list.slice();
  const step = Math.floor(list.length / k);
  const off = Math.floor(now / 3600e3) % step;
  const out = [];
  for (let i = off; i < list.length && out.length < k; i += step) out.push(list[i]);
  return out;
}

/** Oltre questa variazione della volatilità tra due aggiornamenti, a parità di storico, la previsione è «instabile». */
export const STABILITY_TOL = 0.15;
/**
 * Stabilità tra un aggiornamento e l'altro. prev e cur: { simbolo: [volatilità del modello, settimane di storico] }.
 * Si confrontano solo gli strumenti con lo stesso storico (al più una settimana in più): lì la volatilità cambia di pochi
 * punti percentuali, quindi uno scarto oltre STABILITY_TOL è un dato in ingresso sbagliato o un errore di calcolo.
 */
export function stability(prev, cur, tol = STABILITY_TOL) {
  let n = 0;
  const changed = [];
  for (const [sym, c] of Object.entries(cur || {})) {
    const p = prev?.[sym];
    if (!p || !(p[0] > 0) || !(c?.[0] > 0) || !fin(p[1]) || !fin(c[1]) || c[1] - p[1] < 0 || c[1] - p[1] > 1) continue;
    n++;
    if (Math.abs(c[0] / p[0] - 1) > tol) changed.push(sym);
  }
  return { n, changed };
}

/** Limiti del rapporto tra volatilità del modello e volatilità realizzata nello storico (mediana normale: circa 1,05). */
export const VOL_RATIO = [0.6, 3];
/**
 * Coerenza della volatilità. items: [{ symbol, vol (del modello), real (realizzata negli ultimi 3 anni, o 1) }].
 * Gli strumenti quasi senza oscillazioni (monetari: realizzata sotto il 3%) non si giudicano dal rapporto.
 */
export function volCoherence(items, [lo, hi] = VOL_RATIO) {
  let n = 0;
  const low = [];
  const high = [];
  for (const it of items || []) {
    if (!(it?.vol > 0) || !(it.real >= 0.03)) continue;
    n++;
    const r = it.vol / it.real;
    if (r < lo) low.push(it.symbol);
    else if (r > hi) high.push(it.symbol);
  }
  return { n, low, high };
}

const strength = (c) => (c < 0.1 ? 'quasi nulla' : c < 0.25 ? 'debole' : c < 0.45 ? 'moderata' : 'forte');
/**
 * Predittività: riassunto del backtest (previsioni fatte con i soli dati di 5 anni fa, confrontate con i risultati reali).
 * s = backtest.modes.forward.summary. Restituisce un controllo { id, label, level, text } o null se il backtest manca.
 * Avviso se gli intervalli previsti non contengono i risultati reali come dovrebbero o se la classifica prevista non ha
 * alcun legame con quella reale; negli altri casi 'ok', con i numeri così come sono.
 */
export function predictCheck(s) {
  const r = s?.returns;
  if (!s || !(s.n >= 200) || !r || !fin(r.inside90) || !fin(r.medianRankCorr)) return null;
  const top = s.byMedian?.[0];
  const bottom = s.byMedian?.at(-1);
  const level = r.inside90 < 0.8 || r.inside90 > 0.97 || r.medianRankCorr < 0.1 ? 'warn' : 'ok';
  const num = (x) => x.toFixed(2).replace('.', ',');
  const sg = (x) => `${x >= 0 ? '+' : '−'}${pc(Math.abs(x))}`;
  let text = `previsioni fatte con i dati di 5 anni fa a confronto con i risultati reali (${s.n} strumenti): l'intervallo previsto al 90% ha contenuto il ${pc(r.inside90)} dei risultati (atteso 90%); la classifica prevista e quella reale hanno correlazione ${num(r.medianRankCorr)} (0 = nessun legame, 1 = identiche): capacità di ordinare i guadagni ${strength(r.medianRankCorr)}`;
  if (fin(s.risk?.volRankCorr) && fin(s.risk?.mddRankCorr)) text += `; il rischio è previsto meglio (volatilità ${num(s.risk.volRankCorr)}, perdita massima ${num(s.risk.mddRankCorr)})`;
  if (fin(top?.realNetMedian) && fin(bottom?.realNetMedian)) text += `; il quinto degli strumenti con il guadagno previsto più alto ha reso in mediana ${sg(top.realNetMedian)}, quello con il più basso ${sg(bottom.realNetMedian)}`;
  text += '. I guadagni previsti sono stime con ampio margine di errore, non valori certi';
  return { id: 'predict', label: 'Predittività sul passato', level, text };
}

/**
 * Predittività a 1 e 3 anni: riassunto di lib/horizons-backtest.js (report = { stock_1y, stock_3y, etf_1y, etf_3y }).
 * Dice in chiaro, per azioni ed ETF, quanto il «più probabile» e il «guadagno prudente» hanno ordinato i risultati reali.
 * Avviso se il «più probabile» non ha alcun legame con il reale (sotto 0,1) in una delle quattro combinazioni.
 */
export function horizonCheck(report) {
  const keys = ['stock_1y', 'stock_3y', 'etf_1y', 'etf_3y'].filter((k) => report?.[k] && fin(report[k].rankMedian) && fin(report[k].rankBalanced));
  if (keys.length < 2) return null;
  const num = (x) => `${x < 0 ? '−' : ''}${Math.abs(x).toFixed(2).replace('.', ',')}`;
  const sg = (x) => `${x >= 0 ? '+' : '−'}${pc(Math.abs(x))}`;
  const name = { stock_1y: 'azioni a 1 anno', stock_3y: 'azioni a 3 anni', etf_1y: 'ETF a 1 anno', etf_3y: 'ETF a 3 anni' };
  const parts = keys.map((k) => {
    const s = report[k];
    return `${name[k]} (${s.n} previsioni): «più probabile» ${num(s.rankMedian)}, guadagno prudente ${num(s.rankBalanced)}; il quinto migliore per «più probabile» ha reso in mediana ${sg(s.topMedian.real)}, il peggiore ${sg(s.bottomMedian.real)}`;
  });
  const weak = keys.filter((k) => report[k].rankMedian < 0.1);
  const inverse = keys.filter((k) => report[k].rankBalanced < 0);
  let text = `previsioni fatte da più date passate con i soli dati di allora, a confronto con i risultati reali dopo 1 e 3 anni; correlazione tra classifica prevista e reale (0 = nessun legame, 1 = identiche) — ${parts.join(' · ')}`;
  if (inverse.length) text += `. Attenzione: per ${inverse.map((k) => name[k]).join(' e ')} il guadagno prudente ha ordinato al contrario (premia la poca volatilità, che in mercati in salita rende meno): lì conta il «più probabile»`;
  text += '. Senza le stime degli analisti, che non hanno un archivio storico';
  return { id: 'predict13', label: 'Predittività a 1 e 3 anni', level: weak.length ? 'warn' : 'ok', text };
}

/** Aggiunge un controllo a una verifica già riassunta e ne aggiorna l'esito (un avviso non blocca la pubblicazione). */
export function withCheck(verify, check) {
  if (!verify || !check) return verify;
  const checks = [...verify.checks.filter((c) => c.id !== check.id), check];
  const status = checks.some((x) => x.level === 'fail') ? 'fail' : checks.some((x) => x.level === 'warn') ? 'warn' : 'ok';
  return { ...verify, checks, status };
}

/**
 * Riassume i controlli. m: { reproChecked, reproMismatch[], total, invalid[], stale, excluded, priceMismatch,
 *   lsCompared, lsDeviating[], coverage: {n, share}, samples[], stability: {n, changed[]}, volCoherence: {n, low[], high[]} }
 */
export function summarize(m, now = new Date()) {
  const checks = [];
  const add = (id, label, level, text) => checks.push({ id, label, level, text });
  // 1) riproducibilità
  add('repro', 'Riproducibilità dei calcoli', m.reproChecked === 0 ? 'warn' : m.reproMismatch.length ? 'fail' : 'ok',
    m.reproChecked === 0 ? 'nessuno strumento ricalcolato' : m.reproMismatch.length ? `${m.reproMismatch.length} su ${m.reproChecked} strumenti danno un risultato diverso a parità di dati: ${m.reproMismatch.slice(0, 5).join(', ')}` : `${m.reproChecked} strumenti ricalcolati con gli stessi dati: risultato identico`);
  // 2) numeri validi
  const invShare = m.total ? m.invalid.length / m.total : 0;
  add('numbers', 'Validità delle previsioni', invShare > 0.005 ? 'fail' : m.invalid.length ? 'warn' : 'ok',
    m.invalid.length ? `${m.invalid.length} previsioni su ${m.total} con valori mancanti o fuori scala: ${m.invalid.slice(0, 5).join(', ')}` : `${m.total} previsioni, nessun valore mancante o fuori scala`);
  // 3) dati
  const staleShare = m.total ? m.stale / m.total : 0;
  add('fresh', 'Quotazioni recenti', staleShare > 0.1 ? 'warn' : 'ok', `${m.total - m.stale} strumenti su ${m.total} con prezzo degli ultimi 10 giorni${m.excluded ? `; ${m.excluded} esclusi perché fermi da oltre 14 giorni` : ''}`);
  const pmShare = m.total ? m.priceMismatch / m.total : 0;
  add('price', 'Prezzo coerente con lo storico', pmShare > 0.01 ? 'warn' : 'ok', m.priceMismatch ? `${m.priceMismatch} strumenti con prezzo attuale lontano dall'ultima chiusura dello storico` : 'prezzo attuale e storico coerenti per tutti gli strumenti');
  if (m.lsCompared != null) {
    const dev = m.lsDeviating.length;
    add('ls', 'Confronto con LS Exchange (Trade Republic)', m.lsCompared && dev / m.lsCompared > 0.25 ? 'warn' : 'ok',
      m.lsCompared ? `${m.lsCompared - dev} su ${m.lsCompared} strumenti del campione entro il 3% dal prezzo di LS Exchange${dev ? ` (diversi: ${m.lsDeviating.slice(0, 5).join(', ')})` : ''}` : 'tutti i prezzi vengono già da LS Exchange o nessun confronto disponibile');
  }
  // fonte dei prezzi: LS Exchange non raggiungibile → quotazioni di riserva (si pubblica, con avviso visibile nell'app)
  if (m.lsDown) add('source', 'Fonte dei prezzi', 'warn', `LS Exchange (la borsa di Trade Republic) non risponde alle richieste automatiche: ${m.fallbackQuotes || 0} quotazioni arrivano dalla fonte di riserva (Yahoo, in parte ritardate di 15 minuti) e possono differire leggermente dai prezzi di Trade Republic${m.histFallback ? `; ${m.histFallback} storici arrivano dalla fonte di riserva e tornano a LS Exchange man mano che il PC li raccoglie` : ''}`);
  else if (m.histFallback) add('source', 'Fonte dei prezzi', 'warn', `${m.histFallback} storici arrivano dalla fonte di riserva (Yahoo) perché LS Exchange non li fornisce ai server: tornano a LS Exchange man mano che il PC li raccoglie`);
  // 4) modello
  const c = m.coverage;
  if (c?.n >= 200) add('model', 'Modello: intervalli di rendimento', c.share < 0.75 || c.share > 0.985 ? 'warn' : 'ok', `nelle ultime 4 settimane il ${pc(c.share)} dei rendimenti reali è dentro l'intervallo previsto al 90% (${c.n} strumenti)${c.share < 0.75 ? ': mercato in fase anomala o volatilità sottostimata' : ''}`);
  // 5) stabilità: a parità di storico la volatilità non può saltare. Oltre il 3% degli strumenti il problema è generale
  // (dato in ingresso sbagliato o errore di calcolo) e non si pubblica; sotto, si pubblica con l'avviso e l'elenco.
  const st = m.stability;
  if (st?.n >= 100) {
    const share = st.changed.length / st.n;
    add('stable', 'Stabilità delle previsioni', share >= 0.03 ? 'fail' : share >= 0.005 ? 'warn' : 'ok',
      st.changed.length ? `${st.changed.length} strumenti su ${st.n} (${pc(share)}) hanno la volatilità cambiata di oltre il ${Math.round(STABILITY_TOL * 100)}% rispetto all'aggiornamento precedente con lo stesso storico: ${st.changed.slice(0, 8).join(', ')}${st.changed.length > 8 ? '…' : ''}` : `${st.n} strumenti confrontati con l'aggiornamento precedente: nessuna volatilità cambiata di oltre il ${Math.round(STABILITY_TOL * 100)}% a parità di storico`);
  }
  // 6) coerenza: volatilità del modello lontana da quella realizzata (solo avviso: lo scarto può avere una causa legittima)
  const vc = m.volCoherence;
  if (vc?.n >= 100) {
    const out = vc.low.length + vc.high.length;
    add('vol', 'Volatilità coerente con lo storico', out / vc.n >= 0.01 ? 'warn' : 'ok',
      out ? `${out} strumenti su ${vc.n} con la volatilità del modello lontana da quella realizzata (${vc.low.length} sotto il ${Math.round(VOL_RATIO[0] * 100)}%, ${vc.high.length} oltre ${VOL_RATIO[1]} volte): ${[...vc.low, ...vc.high].slice(0, 8).join(', ')}${out > 8 ? '…' : ''}` : `${vc.n} strumenti: volatilità del modello sempre vicina a quella realizzata nello storico`);
  }
  // storici: salti anomali corretti dopo il confronto con una seconda fonte (lib/repair.js)
  const rp = m.repair;
  if (rp?.checked) add('hist', 'Storici confrontati con una seconda fonte', 'ok', `${rp.checked} storici con salti sospetti (prezzo che salta e rientra, rapporti da frazionamento): corretti ${rp.fixed} salti in ${rp.instruments} strumenti perché smentiti dalla seconda fonte; ${rp.unknown} strumenti hanno salti non verificabili (seconda fonte assente o non riconducibile allo stesso titolo) e restano com'erano; i crolli confermati dalla seconda fonte non si toccano`);
  // riparazione automatica: strumenti esclusi perché non validi; oltre il 2% il problema è generale e non si pubblica
  const q = m.quarantined || [];
  if (q.length) add('repair', 'Riparazione automatica', m.total && q.length / m.total > 0.02 ? 'fail' : 'warn', `${q.length} strumenti esclusi dalle previsioni perché con dati o calcolo non validi: ${q.slice(0, 8).join(', ')}${q.length > 8 ? '…' : ''}`);
  const status = checks.some((x) => x.level === 'fail') ? 'fail' : checks.some((x) => x.level === 'warn') ? 'warn' : 'ok';
  return { status, at: now.toISOString(), checks, samples: (m.samples || []).slice(0, 5) };
}
